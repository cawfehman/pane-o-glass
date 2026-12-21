import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { execFile } from "child_process";
import { promisify } from "util";
import path from "path";
import fs from "fs";

const execFileAsync = promisify(execFile);

// Cache store to minimize repeated SSH handshakes to edge firewalls
interface CacheEntry<T> {
    data: T;
    timestamp: number;
}

const SESSIONS_CACHE_FILE = path.join(process.cwd(), ".anyconnect_sessions_cache.json");
const SUMMARY_CACHE_FILE = path.join(process.cwd(), ".anyconnect_summary_cache.json");
const POOLS_CACHE_FILE = path.join(process.cwd(), ".anyconnect_pools_cache.json");

let cachedSummary: CacheEntry<any> | null = null;
let cachedPools: CacheEntry<any> | null = null;
let cachedSessions: CacheEntry<any> | null = null;
let inflightSummaryFetch: Promise<any> | null = null;
let inflightPoolsFetch: Promise<any> | null = null;
let inflightSessionsFetch: Promise<any> | null = null;

const TTL_SUMMARY_MS = 60 * 1000;   // 60 seconds fresh (SWR serves stale immediately)
const TTL_POOLS_MS = 120 * 1000;    // 2 minutes fresh (SWR serves stale immediately)
const TTL_SESSIONS_MS = 150 * 1000; // 2.5 minutes fresh (SWR serves stale immediately)
const MAX_STALE_DISK_MS = 24 * 60 * 60 * 1000; // Serve stale disk cache up to 24h while refreshing in background

function readDiskCache(filePath: string): CacheEntry<any> | null {
    try {
        if (!fs.existsSync(filePath)) return null;
        const parsed = JSON.parse(fs.readFileSync(filePath, "utf-8"));
        if (parsed?.timestamp && parsed?.data && (Date.now() - parsed.timestamp) < MAX_STALE_DISK_MS) {
            return parsed;
        }
    } catch {}
    return null;
}

function writeDiskCache(filePath: string, entry: CacheEntry<any>) {
    try {
        const tmpFile = `${filePath}.tmp.${Date.now()}`;
        fs.writeFileSync(tmpFile, JSON.stringify(entry), "utf-8");
        fs.renameSync(tmpFile, filePath);
    } catch {}
}

async function resolvePythonCommand(): Promise<string> {
    if (process.env.PYTHON_PATH) return process.env.PYTHON_PATH;
    const candidates = process.platform === "win32" ? ["python", "python3", "py"] : ["python3", "python"];
    for (const cmd of candidates) {
        try {
            await execFileAsync(cmd, ["--version"]);
            return cmd;
        } catch {}
    }
    return process.platform === "win32" ? "python" : "python3";
}

async function runFtdCli(args: string[]): Promise<any> {
    const pythonBin = await resolvePythonCommand();
    const scriptPath = path.join(process.cwd(), "services", "firewall", "ftd_client.py");
    try {
        const { stdout } = await execFileAsync(pythonBin, [scriptPath, "--json", ...args], {
            cwd: process.cwd(),
            timeout: 75000,
            maxBuffer: 50 * 1024 * 1024, // 50MB buffer to handle 1,600+ active sessions without RangeError
            env: { ...process.env, PYTHONIOENCODING: "utf-8" }
        });
        return JSON.parse(stdout);
    } catch (err: any) {
        console.error("[VPN-LIVE-CLI] Python execution error:", err.message);
        return null;
    }
}

export async function GET(req: NextRequest) {
    try {
        const session = await auth();
        const hostHeader = req.headers.get("host") || "";
        const isLoopback = hostHeader.includes("127.0.0.1") || hostHeader.includes("localhost");

        if (!session?.user && !isLoopback) {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }

        const { searchParams } = new URL(req.url);
        const action = searchParams.get("action") || "all";
        const query = (searchParams.get("q") || "").trim();
        const firewall = searchParams.get("firewall") || "ra";
        const refresh = searchParams.get("refresh") === "true";
        const now = Date.now();

        // 1. Live Lookup for a specific user or IP address
        if (action === "lookup" || (query && action !== "all")) {
            const isIp = /^(?:[0-9]{1,3}\.){3}[0-9]{1,3}$/.test(query);
            const cliArgs = [
                "--action", "ra_sessions",
                "--target", firewall
            ];

            if (isIp) {
                cliArgs.push("--ip", query);
            } else {
                cliArgs.push("--username", query);
            }

            const rawResults = await runFtdCli(cliArgs);
            const liveMatches: any[] = [];

            if (Array.isArray(rawResults)) {
                for (const r of rawResults) {
                    if (r.success && Array.isArray(r.sessions)) {
                        for (const s of r.sessions) {
                            liveMatches.push(s);
                        }
                    }
                }
            }

            return NextResponse.json({
                success: true,
                query,
                isLiveActive: liveMatches.length > 0,
                activeCount: liveMatches.length,
                sessions: liveMatches,
                timestamp: new Date().toISOString()
            });
        }

        // Helper fetchers with Stale-While-Revalidate + disk persistence
        const fetchSummaryLive = async () => {
            const raw = await runFtdCli(["--action", "ra_summary", "--target", firewall]);
            const gateways = Array.isArray(raw) ? raw : [];

            // Distinguish Active vs Standby nodes to prevent double-counting replicated sessions
            const activeGateways = gateways.filter((g) => g.haRole === "ACTIVE" || (!g.haRole && (g.activeAnyConnect || 0) > 0));
            const standbyGateways = gateways.filter((g) => g.haRole === "STANDBY");

            const totalActive = activeGateways.reduce((acc, g) => acc + (g.activeAnyConnect || 0), 0);
            const totalStandbySynced = standbyGateways.reduce((acc, g) => acc + (g.standbyAnyConnect || 0), 0);
            const totalPeak = activeGateways.reduce((acc, g) => acc + (g.peakAnyConnect || 0), 0);
            const totalCapacity = activeGateways.reduce((acc, g) => acc + (g.deviceCapacity || 10000), 0);

            const data = {
                success: true,
                totalActive,
                totalStandbySynced,
                totalPeak,
                totalCapacity,
                gateways,
                timestamp: new Date().toISOString()
            };

            cachedSummary = { data, timestamp: Date.now() };
            writeDiskCache(SUMMARY_CACHE_FILE, cachedSummary);
            return data;
        };

        const getSummarySWR = async () => {
            if (!cachedSummary) cachedSummary = readDiskCache(SUMMARY_CACHE_FILE);
            const isFresh = cachedSummary && (Date.now() - cachedSummary.timestamp) < TTL_SUMMARY_MS;
            if (!refresh && isFresh) return { ...cachedSummary!.data, cached: true };
            if (!refresh && cachedSummary) {
                if (!inflightSummaryFetch) {
                    inflightSummaryFetch = fetchSummaryLive().finally(() => { inflightSummaryFetch = null; });
                }
                return { ...cachedSummary.data, cached: true, stale: true };
            }
            if (inflightSummaryFetch) return await inflightSummaryFetch;
            inflightSummaryFetch = fetchSummaryLive().finally(() => { inflightSummaryFetch = null; });
            return await inflightSummaryFetch;
        };

        const fetchPoolsLive = async () => {
            const raw = await runFtdCli(["--action", "ra_pools", "--target", firewall]);
            const pools: any[] = [];
            if (Array.isArray(raw)) {
                for (const r of raw) {
                    if (r.success && Array.isArray(r.pools)) {
                        pools.push(...r.pools);
                    }
                }
            }

            // Deduplicate across HA pairs by poolName to avoid doubling cluster subnet capacity
            const uniquePoolsMap = new Map<string, any>();
            for (const p of pools) {
                if (!uniquePoolsMap.has(p.poolName)) {
                    uniquePoolsMap.set(p.poolName, p);
                }
            }
            const clusterPools = Array.from(uniquePoolsMap.values());

            const totalIps = clusterPools.reduce((acc, p) => acc + (p.totalIps || 0), 0);
            const usedIps = clusterPools.reduce((acc, p) => acc + (p.usedIps || 0), 0);
            const freeIps = clusterPools.reduce((acc, p) => acc + (p.freeIps || 0), 0);
            const utilizationPercent = totalIps > 0 ? Number(((usedIps / totalIps) * 100).toFixed(1)) : 0;

            const data = {
                success: true,
                pools,
                summary: {
                    totalIps,
                    usedIps,
                    freeIps,
                    utilizationPercent
                },
                timestamp: new Date().toISOString()
            };

            cachedPools = { data, timestamp: Date.now() };
            writeDiskCache(POOLS_CACHE_FILE, cachedPools);
            return data;
        };

        const getPoolsSWR = async () => {
            if (!cachedPools) cachedPools = readDiskCache(POOLS_CACHE_FILE);
            const isFresh = cachedPools && (Date.now() - cachedPools.timestamp) < TTL_POOLS_MS;
            if (!refresh && isFresh) return { ...cachedPools!.data, cached: true };
            if (!refresh && cachedPools) {
                if (!inflightPoolsFetch) {
                    inflightPoolsFetch = fetchPoolsLive().finally(() => { inflightPoolsFetch = null; });
                }
                return { ...cachedPools.data, cached: true, stale: true };
            }
            if (inflightPoolsFetch) return await inflightPoolsFetch;
            inflightPoolsFetch = fetchPoolsLive().finally(() => { inflightPoolsFetch = null; });
            return await inflightPoolsFetch;
        };

        // 2. Summary Request (SWR)
        if (action === "summary") {
            return NextResponse.json(await getSummarySWR());
        }

        // 3. Pools Request (SWR)
        if (action === "pools") {
            return NextResponse.json(await getPoolsSWR());
        }

        // 4. Full Sessions List (Stale-While-Revalidate Engine)
        if (action === "sessions") {
            if (!cachedSessions) {
                cachedSessions = readDiskCache(SESSIONS_CACHE_FILE);
            }
            const isFresh = cachedSessions && (now - cachedSessions.timestamp) < TTL_SESSIONS_MS;

            // 1. If fresh cache exists and not forced refresh, return immediately (<10ms)
            if (!refresh && isFresh) {
                return NextResponse.json({ ...cachedSessions!.data, cached: true });
            }

            // Function to perform the live multi-firewall retrieval and deduplication
            const doFetch = async () => {
                const raw = await runFtdCli(["--action", "ra_sessions", "--target", firewall]);
                const sessions: any[] = [];
                if (Array.isArray(raw)) {
                    for (const r of raw) {
                        if (r.success && Array.isArray(r.sessions)) {
                            sessions.push(...r.sessions);
                        }
                    }
                }

                // Deduplicate across HA / load-balanced cluster members
                const seen = new Set<string>();
                const deduplicated: any[] = [];
                for (const s of sessions) {
                    const key = s.auditSessionId ? `${s.auditSessionId}` : `${s.username}-${s.assignedIp || s.publicIp}`;
                    if (!seen.has(key)) {
                        seen.add(key);
                        deduplicated.push(s);
                    }
                }

                // Sort by throughput (highest traffic first)
                deduplicated.sort((a, b) => ((b.bytesTx || 0) + (b.bytesRx || 0)) - ((a.bytesTx || 0) + (a.bytesRx || 0)));

                const result = {
                    success: true,
                    totalSessions: deduplicated.length,
                    sessions: deduplicated,
                    timestamp: new Date().toISOString()
                };

                cachedSessions = { data: result, timestamp: Date.now() };

                // Persist to shared disk cache
                try {
                    const tmpFile = `${SESSIONS_CACHE_FILE}.tmp.${Date.now()}`;
                    fs.writeFileSync(tmpFile, JSON.stringify(cachedSessions), "utf-8");
                    fs.renameSync(tmpFile, SESSIONS_CACHE_FILE);
                } catch {}

                // Track in BackgroundJob for System Health dashboard monitor
                try {
                    const { prisma } = await import("@/lib/prisma");
                    await prisma.backgroundJob.upsert({
                        where: { name: "AnyConnect Cache Pre-Warm" },
                        create: {
                            name: "AnyConnect Cache Pre-Warm",
                            lastRun: new Date(),
                            status: "SUCCESS",
                            message: `Warmed ${deduplicated.length} active sessions across cluster nodes`
                        },
                        update: {
                            lastRun: new Date(),
                            status: "SUCCESS",
                            message: `Warmed ${deduplicated.length} active sessions across cluster nodes`
                        }
                    });
                } catch {}

                return result;
            };

            // 2. If we have existing cached data (even if stale) and not forced, return immediately (<10ms)
            // and trigger background revalidation without blocking the user
            if (!refresh && cachedSessions) {
                if (!inflightSessionsFetch) {
                    inflightSessionsFetch = doFetch().finally(() => {
                        inflightSessionsFetch = null;
                    });
                }
                return NextResponse.json({ ...cachedSessions.data, cached: true, stale: true });
            }

            // 3. Cold start or forced refresh: await retrieval or join inflight fetch
            if (inflightSessionsFetch) {
                const data = await inflightSessionsFetch;
                return NextResponse.json(data);
            }

            inflightSessionsFetch = doFetch().finally(() => {
                inflightSessionsFetch = null;
            });
            const data = await inflightSessionsFetch;
            return NextResponse.json(data);
        }

        // 5. Default "all" dashboard package (combines summary + pools in parallel with SWR)
        const [summaryRes, poolsRes] = await Promise.all([
            getSummarySWR(),
            getPoolsSWR()
        ]);

        return NextResponse.json({
            success: true,
            summary: summaryRes,
            pools: poolsRes,
            timestamp: new Date().toISOString()
        });
    } catch (err: any) {
        console.error("[VPN-LIVE-API] Error:", err);
        return NextResponse.json({
            success: false,
            error: err.message || "Failed to retrieve live VPN telemetry"
        }, { status: 500 });
    }
}
