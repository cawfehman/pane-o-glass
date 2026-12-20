import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { exec } from "child_process";
import { promisify } from "util";
import { prisma } from "@/lib/prisma";
import os from "os";
import axios from "axios";
import * as https from "https";
import { getRotatingPassword } from "@/lib/rotatingPassword";
import { getSqliteTelemetry } from "@/lib/sqliteTelemetry";
import { getCpuUsagePercent, getDiskUsage, getMemoryUsage, getSystemLoad, getNodeProcessStats, maybeAutoRecordSystemSnapshot } from "@/lib/systemMetricsHistory";
import { getIpLocateCreditStatus } from "@/lib/iplocate-credits";

const execAsync = promisify(exec);

export const dynamic = "force-dynamic";

export async function GET() {
    try {
        const session = await auth();
        const isAdmin = (session?.user as any)?.role === 'ADMIN';

        if (!isAdmin) {
            return new NextResponse("Unauthorized", { status: 401 });
        }

        // Run all independent health probes, host metrics, DB queries, and telemetry in parallel
        const graylogPromise = (async () => {
            const results: any[] = [];
            if (!process.env.GRAYLOG_URL || !process.env.GRAYLOG_API_TOKEN) return results;
            const rawUrl = process.env.GRAYLOG_URL;
            const baseUrl = rawUrl.replace(/^"|"$/g, '').endsWith('/') ? rawUrl.replace(/^"|"$/g, '').slice(0, -1) : rawUrl.replace(/^"|"$/g, '');
            const token = process.env.GRAYLOG_API_TOKEN.replace(/^"|"$/g, '');
            const authHeader = token.includes(":") 
                ? `Basic ${Buffer.from(token).toString("base64")}`
                : `Basic ${Buffer.from(`${token}:token`).toString("base64")}`;
            const agent = new https.Agent({ rejectUnauthorized: false });

            const urlsToQuery: string[] = baseUrl.includes("graylog-01")
                ? [baseUrl, baseUrl.replace("graylog-01", "graylog-02"), baseUrl.replace("graylog-01", "graylog-03")]
                : [baseUrl];

            await Promise.all(urlsToQuery.map(async (url) => {
                const nodeHealth: any = { status: "OFFLINE", url };
                const start = Date.now();
                try {
                    const [sysRes, journalRes] = await Promise.all([
                        axios.get(`${url}/api/system`, {
                            headers: { "Authorization": authHeader, "Accept": "application/json", "X-Requested-By": "cli" },
                            httpsAgent: agent,
                            timeout: 2000
                        }),
                        axios.get(`${url}/api/system/journal`, {
                            headers: { "Authorization": authHeader, "Accept": "application/json", "X-Requested-By": "cli" },
                            httpsAgent: agent,
                            timeout: 2000
                        }).catch(() => null)
                    ]);

                    if (sysRes.status === 200) {
                        nodeHealth.status = "ONLINE";
                        nodeHealth.latency = `${Date.now() - start}ms`;
                        nodeHealth.version = sysRes.data?.version || "Unknown";
                        nodeHealth.nodeId = sysRes.data?.node_id || "Unknown";
                        if (journalRes && journalRes.status === 200) {
                            nodeHealth.journal = {
                                enabled: journalRes.data?.enabled ?? false,
                                uncommittedEntries: journalRes.data?.uncommitted_journal_entries ?? 0,
                                sizeBytes: journalRes.data?.journal_size ?? 0,
                                sizeLimitBytes: journalRes.data?.journal_size_limit ?? 0,
                                oldestSegment: journalRes.data?.oldest_segment || null,
                                appendPerSec: journalRes.data?.append_events_per_second ?? 0,
                                readPerSec: journalRes.data?.read_events_per_second ?? 0
                            };
                        }
                    } else {
                        nodeHealth.status = "DEGRADED";
                        nodeHealth.error = `Response code: ${sysRes.status}`;
                    }
                } catch (err: any) {
                    nodeHealth.status = "OFFLINE";
                    nodeHealth.error = err.message || "Network timeout";
                }
                results.push(nodeHealth);
            }));

            results.sort((a: any, b: any) => a.url.localeCompare(b.url));
            return results;
        })();

        const linuxPsPromise = os.platform() === 'linux'
            ? Promise.all([
                execAsync('ps -eo pid,ppid,cmd,%mem,%cpu --sort=-%cpu | head -n 11').then(r => parsePsOutput(r.stdout)).catch(() => []),
                execAsync('ps -eo pid,ppid,cmd,%mem,%cpu --sort=-%mem | head -n 11').then(r => parsePsOutput(r.stdout)).catch(() => [])
            ])
            : Promise.resolve([[], []] as [any[], any[]]);

        const [
            graylogHealth,
            cpuPercent,
            [processesCpu, processesMem],
            totalProbes,
            cronJobs,
            topSources,
            sqliteTelemetry,
            creditInfo,
            pendingQueueCount,
            totalShunCount,
            ipamTelemetry
        ] = await Promise.all([
            graylogPromise,
            getCpuUsagePercent(),
            linuxPsPromise,
            prisma.healthProbe.count().catch(() => 0),
            prisma.backgroundJob.findMany({ orderBy: { name: 'asc' } }).catch(() => []),
            prisma.healthProbe.groupBy({
                by: ['ipAddress'],
                _count: { ipAddress: true },
                orderBy: { _count: { ipAddress: 'desc' } },
                take: 10
            }).catch(() => []),
            getSqliteTelemetry().catch((dbErr) => {
                console.error("[Health] Failed to collect DB telemetry:", dbErr);
                return null;
            }),
            getIpLocateCreditStatus().catch(() => null),
            prisma.shunDatabaseIp.count({ where: { enrichedAt: null } }).catch(() => 0),
            prisma.shunDatabaseIp.count().catch(() => 0),
            (async () => {
                try {
                    const [totalRows, wirelessRows, snapshotsCount, bounds] = await Promise.all([
                        prisma.crawlerIpSighting.count(),
                        prisma.crawlerIpSighting.count({ where: { recordType: "WIRELESS" } }),
                        prisma.crawlSnapshot.count(),
                        prisma.crawlerIpSighting.aggregate({
                            _min: { seenAt: true },
                            _max: { seenAt: true }
                        })
                    ]);
                    return {
                        totalRows,
                        wiredRows: Math.max(0, totalRows - wirelessRows),
                        wirelessRows,
                        snapshotsCount,
                        oldestSeenAt: bounds._min.seenAt ? bounds._min.seenAt.toISOString() : null,
                        newestSeenAt: bounds._max.seenAt ? bounds._max.seenAt.toISOString() : null
                    };
                } catch {
                    return null;
                }
            })()
        ]);

        const diskUsageInfo = getDiskUsage();
        const memoryInfo = getMemoryUsage();
        const systemLoad = getSystemLoad();
        const nodeStats = getNodeProcessStats();

        // In the background, auto-record snapshot for historical trendlines
        maybeAutoRecordSystemSnapshot().catch(() => {});

        const metrics: any = {
            osType: os.type(),
            osRelease: os.release(),
            uptime: os.uptime(),
            cpuUsage: cpuPercent,
            memTotal: memoryInfo.totalBytes,
            memFree: memoryInfo.freeBytes,
            memUsedGB: memoryInfo.usedGB,
            memTotalGB: memoryInfo.totalGB,
            memPercent: memoryInfo.percent,
            swapUsage: {
                totalGB: memoryInfo.swapTotalGB,
                usedGB: memoryInfo.swapUsedGB,
                percent: memoryInfo.swapPercent
            },
            systemLoad,
            nodeProcess: nodeStats,
            diskUsage: `${diskUsageInfo.percent}%`,
            diskTotalGB: diskUsageInfo.totalGB,
            diskUsedGB: diskUsageInfo.usedGB,
            diskFreeGB: diskUsageInfo.freeGB,
            processesCpu,
            processesMem,
            totalProbes,
            cronJobs,
            topProbes: topSources.map((s: any) => ({
                ip: s.ipAddress,
                count: s._count.ipAddress
            })),
            graylogHealth,
            rotatingPassword: getRotatingPassword(0),
            sqlite: sqliteTelemetry,
            ipamTelemetry,
            iplocate: creditInfo ? {
                ...creditInfo,
                queueBacklog: {
                    pending: pendingQueueCount,
                    total: totalShunCount
                }
            } : null
        };

        return NextResponse.json(metrics);

    } catch (error) {
        console.error("Health API Error:", error);
        return new NextResponse("Internal Server Error", { status: 500 });
    }
}

// Helper to parse `ps` command output
function parsePsOutput(output: string) {
    const lines = output.trim().split('\n');
    lines.shift(); // Remove header
    return lines.map(line => {
        const parts = line.trim().split(/\s+/);
        if (parts.length < 5) return null;

        const cpu = parts.pop();
        const mem = parts.pop();
        const cmd = parts.slice(2).join(' ');

        const displayCmd = cmd.length > 50 ? "..." + cmd.slice(-47) : cmd;

        return {
            pid: parts[0],
            cmd: displayCmd,
            mem: mem,
            cpu: cpu
        };
    }).filter(Boolean);
}
