import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { logAudit } from "@/lib/audit";
import { ensureSitesExistFromDevices } from "@/lib/sites";
import { hasPermission } from "@/app/actions/permissions";
import { invalidateCrawlerSnapshotCache } from "@/lib/crawlerSnapshotCache";
import { acquireCrawlLock, releaseCrawlLock } from "@/lib/crawler/crawl-lock";
import { syncSnapshotIpSightings } from "@/lib/crawler/ipam-sync";
import { spawn, execFile } from "child_process";
import { promisify } from "util";
import fs from "fs";
import path from "path";

const execFileAsync = promisify(execFile);

/**
 * Automatically resolve the correct Python executable on the host system.
 * Handles RHEL/Linux (where it is 'python3') and Windows/Virtualenv (where it is 'python').
 */
async function resolvePythonCommand(): Promise<string> {
    if (process.env.PYTHON_PATH) return process.env.PYTHON_PATH;
    const candidates = process.platform === "win32" ? ["python", "python3", "py"] : ["python3", "python"];
    for (const cmd of candidates) {
        try {
            await execFileAsync(cmd, ["--version"]);
            return cmd;
        } catch {
            // continue candidate probe
        }
    }
    return process.platform === "win32" ? "python" : "python3";
}

function normalizeHost(host: string): string {
    return host.split(".")[0].trim();
}

function correlateLinks(devices: any[]): any[] {
    const deviceMap = new Map<string, any>();
    const deviceByIp = new Map<string, any>();
    for (const d of devices) {
        deviceMap.set(d.hostname, d);
        deviceMap.set(d.hostname.toLowerCase(), d);
        if (d.ip_address) deviceByIp.set(d.ip_address, d);
        if (Array.isArray(d.alias_ips)) {
            for (const a of d.alias_ips) deviceByIp.set(a, d);
        }
        if (d.interfaces) {
            for (const intf of Object.values(d.interfaces)) {
                if ((intf as any)?.ip_address) deviceByIp.set((intf as any).ip_address, d);
            }
        }
    }

    const seenPairs = new Set<string>();
    const links: any[] = [];

    for (const dev of devices) {
        if (dev.status !== "REACHABLE") continue;

        for (const cdp of (dev.cdp_neighbors || [])) {
            if (cdp.is_ap) continue;

            const remoteHost = normalizeHost(cdp.destination_host);
            const localIntf = cdp.local_interface;
            const remoteIntf = cdp.remote_interface;

            const pairItems = [
                `${dev.hostname}:${localIntf}`,
                `${remoteHost}:${remoteIntf}`
            ].sort();
            const pairKey = pairItems.join(" <-> ");

            if (seenPairs.has(pairKey)) continue;
            seenPairs.add(pairKey);

            const srcIntf = dev.interfaces?.[localIntf];
            const remoteDev = deviceMap.get(remoteHost) || deviceMap.get(remoteHost.toLowerCase());
            const dstIntf = remoteDev?.interfaces?.[remoteIntf];

            let linkType = "L2_TRUNK";
            const isPo = localIntf.toLowerCase().startsWith("po") || remoteIntf.toLowerCase().startsWith("po");
            if (isPo) {
                linkType = "PORT_CHANNEL";
            } else if (srcIntf?.is_trunk) {
                linkType = "L2_TRUNK";
            } else if (srcIntf?.ip_address || dstIntf?.ip_address) {
                linkType = "L3_ROUTED";
            } else if (dev.role === "Router" || remoteDev?.role === "Router") {
                linkType = "L3_ROUTED";
            }

            let status = "UP";
            if (remoteDev?.status === "UNVERIFIED") {
                status = "UNVERIFIED";
            } else if (remoteDev && remoteDev.status !== "REACHABLE") {
                status = "DOWN";
            }

            links.push({
                sourceDevice: dev.hostname,
                sourceInterface: localIntf,
                sourceIp: srcIntf?.ip_address || null,
                targetDevice: remoteHost,
                targetInterface: remoteIntf,
                targetIp: dstIntf?.ip_address || null,
                linkType,
                status
            });
        }

        // Correlate EIGRP L3 routed links across WAN/boundaries
        for (const eigrp of (dev.eigrp_neighbors || [])) {
            const peerIp = eigrp.peer_ip;
            if (!peerIp) continue;
            const remoteDev = deviceByIp.get(peerIp);
            if (!remoteDev) continue;

            const remoteHost = normalizeHost(remoteDev.hostname);
            const localIntf = eigrp.local_interface;
            let remoteIntf = "unknown";
            if (remoteDev.interfaces) {
                for (const [rName, rIntf] of Object.entries(remoteDev.interfaces)) {
                    if ((rIntf as any)?.ip_address === peerIp) {
                        remoteIntf = rName;
                        break;
                    }
                }
            }

            const pairItems = [
                `${dev.hostname}:${localIntf}`,
                `${remoteHost}:${remoteIntf}`
            ].sort();
            const pairKey = pairItems.join(" <-> ");

            if (seenPairs.has(pairKey)) continue;
            seenPairs.add(pairKey);

            const srcIntf = dev.interfaces?.[localIntf];
            const dstIntf = remoteDev.interfaces?.[remoteIntf];

            let status = "UP";
            if (remoteDev.status === "UNVERIFIED") {
                status = "UNVERIFIED";
            } else if (remoteDev.status !== "REACHABLE") {
                status = "DOWN";
            }

            links.push({
                sourceDevice: dev.hostname,
                sourceInterface: localIntf,
                sourceIp: srcIntf?.ip_address || dev.ip_address,
                targetDevice: remoteHost,
                targetInterface: remoteIntf,
                targetIp: dstIntf?.ip_address || peerIp,
                linkType: "L3_ROUTED",
                status
            });
        }
    }

    return links;
}

export interface HopSiteBreakdown {
    site: string;
    total: number;
    verified: number;
    sshErrors: number;
    timeouts: number;
    unverifiedBoundary: number;
    devices: Array<{
        hostname: string;
        ip: string;
        status: string;
        failureReason?: string;
    }>;
}

export interface HopBreakdown {
    hop: number;
    label: string;
    totalDevices: number;
    sites: HopSiteBreakdown[];
}

export function buildHopBreakdown(rawDevices: any[], overrides?: Map<string, any>): { breakdown: HopBreakdown[]; textSummary: string[] } {
    const hopMap = new Map<number, any[]>();
    for (const d of rawDevices) {
        const hop = d.hop_distance !== undefined && d.hop_distance !== null ? Number(d.hop_distance) : 0;
        if (!hopMap.has(hop)) hopMap.set(hop, []);
        hopMap.get(hop)!.push(d);
    }

    const sortedHops = Array.from(hopMap.keys()).sort((a, b) => a - b);
    const breakdown: HopBreakdown[] = [];
    const textLines: string[] = [
        "============================================================",
        "  POST-CRAWL DISCOVERY BREAKDOWN BY HOP & SITE",
        "============================================================"
    ];

    for (const hop of sortedHops) {
        const devs = hopMap.get(hop)!;
        const hopLabel = hop === 0 ? "Hop 0 (Seed Devices)" : `Hop ${hop}`;
        const siteGroupMap = new Map<string, any[]>();

        for (const d of devs) {
            const canon = (d.hostname || "").split(".")[0].split("(")[0].trim().toLowerCase();
            const ov = overrides?.get(canon) || (d.ip_address ? overrides?.get(d.ip_address.toLowerCase()) : null);
            let s = ov?.siteOverride || d.site_info?.site || d.site;
            if (!s && d.hostname) {
                const parts = d.hostname.split(".")[0].trim();
                s = parts.length >= 3 ? parts.slice(0, 3).toUpperCase() : "UNK";
            }
            s = (s || "UNKNOWN").toUpperCase();

            if (!siteGroupMap.has(s)) siteGroupMap.set(s, []);
            siteGroupMap.get(s)!.push(d);
        }

        const sites: HopSiteBreakdown[] = [];
        textLines.push(`\n[${hopLabel}] - ${devs.length} device(s) across ${siteGroupMap.size} site(s):`);

        const sortedSiteKeys = Array.from(siteGroupMap.keys()).sort();
        for (const sKey of sortedSiteKeys) {
            const sDevs = siteGroupMap.get(sKey)!;
            let verified = 0;
            let sshErrors = 0;
            let timeouts = 0;
            let unverifiedBoundary = 0;

            const devDetails = sDevs.map(d => {
                const status = (d.status || "").toUpperCase();
                const reason = d.failure_reason || d.error || "";
                if (status === "REACHABLE") {
                    verified++;
                } else if (status === "UNVERIFIED") {
                    unverifiedBoundary++;
                } else if (status === "TIMEOUT" || reason.toLowerCase().includes("timeout")) {
                    timeouts++;
                } else {
                    sshErrors++;
                }

                return {
                    hostname: d.hostname || d.ip_address || "unknown",
                    ip: d.ip_address || "",
                    status,
                    failureReason: reason || undefined
                };
            });

            sites.push({
                site: sKey,
                total: sDevs.length,
                verified,
                sshErrors,
                timeouts,
                unverifiedBoundary,
                devices: devDetails
            });

            const summaryBadges: string[] = [];
            if (verified > 0) summaryBadges.push(`${verified} verified`);
            if (sshErrors > 0) summaryBadges.push(`${sshErrors} SSH error(s)`);
            if (timeouts > 0) summaryBadges.push(`${timeouts} timeout(s)`);
            if (unverifiedBoundary > 0) summaryBadges.push(`${unverifiedBoundary} unverified (hop limit)`);

            textLines.push(`  • Site ${sKey}: ${sDevs.length} device(s) [${summaryBadges.join(", ")}]`);
            for (const d of devDetails) {
                let statusDetail = d.status;
                if (d.status === "UNVERIFIED") statusDetail = "UNVERIFIED (Hop limit reached)";
                else if (d.failureReason) statusDetail = `${d.status} (${d.failureReason})`;
                textLines.push(`    - ${d.hostname} (${d.ip}): ${statusDetail}`);
            }
        }

        breakdown.push({
            hop,
            label: hopLabel,
            totalDevices: devs.length,
            sites
        });
    }

    textLines.push("============================================================\n");
    return { breakdown, textSummary: textLines };
}

async function persistLatestSnapshot(
    crawlerDir: string,
    seeds: string[],
    profile: string,
    maxHops: number,
    label: string,
    useMock: boolean,
    session: any,
    clientIp?: string
) {
    const snapshotsDir = path.join(crawlerDir, "snapshots");
    const files = fs.readdirSync(snapshotsDir)
        .filter(f => f.startsWith("snapshot_") && f.endsWith(".json"))
        .map(f => ({
            name: f,
            time: fs.statSync(path.join(snapshotsDir, f)).mtimeMs
        }))
        .sort((a, b) => b.time - a.time);

    if (files.length === 0) {
        throw new Error("No snapshot file was generated by the crawler worker.");
    }

    const latestSnapshotFile = path.join(snapshotsDir, files[0].name);
    const rawContent = fs.readFileSync(latestSnapshotFile, "utf-8");
    const snapshotData = JSON.parse(rawContent);
    const meta = snapshotData.metadata || snapshotData.meta || {};
    const rawDevices = Array.isArray(snapshotData.devices) ? snapshotData.devices : [];

    const lastSnap = await prisma.crawlSnapshot.findFirst({
        orderBy: { snapshotNumber: "desc" },
        select: { snapshotNumber: true }
    });
    const nextSnapshotNumber = (lastSnap?.snapshotNumber || 0) + 1;

    let snapDate = new Date();
    if (meta.timestamp) {
        try {
            const rawTs = typeof meta.timestamp === "string" ? meta.timestamp.replace(" ", "T") : meta.timestamp;
            const parsed = new Date(rawTs);
            if (!isNaN(parsed.getTime())) snapDate = parsed;
        } catch {
            snapDate = new Date();
        }
    }

    const newSnapshot = await prisma.crawlSnapshot.create({
        data: {
            snapshotNumber: nextSnapshotNumber,
            timestamp: snapDate,
            seedDevices: meta.seed_devices || seeds,
            totalDiscovered: meta.total_discovered ?? rawDevices.length,
            totalReachable: meta.total_reachable ?? rawDevices.filter((d: any) => d.status === "REACHABLE").length,
            totalUnreachable: meta.total_unreachable ?? rawDevices.filter((d: any) => d.status !== "REACHABLE" && d.status !== "UNVERIFIED").length,
            durationSeconds: meta.duration_seconds ?? 1.5,
            crawlProfile: (meta.crawl_profile || profile).toUpperCase(),
            maxHops: meta.max_hops ?? maxHops,
            reseedFrontier: meta.reseed_points || [],
        }
    });

    // Load overrides so device records and hop breakdown reflect authoritative site overrides
    const overrides = await prisma.crawlerDeviceOverride.findMany().catch(() => []);
    const overrideMap = new Map<string, any>();
    for (const ov of overrides) {
        if (ov.hostname) overrideMap.set(ov.hostname.toLowerCase(), ov);
    }

    // Query historical verified reachable devices so boundary devices at ANY hop don't dance into discovering closet
    const knownReachable = await prisma.crawlDevice.findMany({
        where: { status: "REACHABLE" },
        select: { hostname: true, ipAddress: true, site: true, idf: true, role: true },
        orderBy: { createdAt: "desc" }
    }).catch(() => []);
    const knownReachableMap = new Map<string, { site: string | null; idf: string | null; role: string | null }>();
    for (const kr of knownReachable) {
        const c = (kr.hostname || "").split(".")[0].split("(")[0].trim().toLowerCase();
        if (c && !knownReachableMap.has(c)) {
            knownReachableMap.set(c, { site: kr.site, idf: kr.idf, role: kr.role });
        }
        if (kr.ipAddress && !knownReachableMap.has(kr.ipAddress.toLowerCase())) {
            knownReachableMap.set(kr.ipAddress.toLowerCase(), { site: kr.site, idf: kr.idf, role: kr.role });
        }
    }

    for (const dev of rawDevices) {
        const shortHost = dev.hostname ? dev.hostname.split(".")[0].trim() : "";
        const fallbackSite = shortHost.length >= 3 ? shortHost.slice(0, 3).toUpperCase() : null;
        let fallbackIdf = "MDF";
        if (shortHost.includes("-")) {
            const parts = shortHost.split("-");
            if (parts.length > 1 && parts[1]) {
                fallbackIdf = parts[1].slice(0, 3).toUpperCase();
            }
        }

        const canon = (dev.hostname || "").split(".")[0].split("(")[0].trim().toLowerCase();
        const ov = overrideMap.get(canon) || (dev.ip_address ? overrideMap.get(dev.ip_address.toLowerCase()) : null);
        const histVerified = knownReachableMap.get(canon) || (dev.ip_address ? knownReachableMap.get(dev.ip_address.toLowerCase()) : null);

        // Precedence:
        // 1. Manual user override (Absolute lock)
        // 2. If device is unverified boundary neighbor, but was previously verified REACHABLE at known site/IDF -> Lock to verified historical location!
        // 3. Own site_info from hostname parsing
        // 4. Fallback site/IDF
        const resolvedSite = ov?.siteOverride
            ? String(ov.siteOverride).toUpperCase()
            : (dev.status !== "REACHABLE" && histVerified?.site
                ? histVerified.site.toUpperCase()
                : (dev.site_info?.site ? dev.site_info.site.toUpperCase() : fallbackSite));

        const resolvedIdf = ov?.idfOverride
            ? String(ov.idfOverride).toUpperCase()
            : (dev.status !== "REACHABLE" && histVerified?.idf
                ? histVerified.idf.toUpperCase()
                : (dev.site_info?.idf ? dev.site_info.idf.toUpperCase() : fallbackIdf));

        const resolvedRole = ov?.roleOverride
            || (dev.status !== "REACHABLE" && histVerified?.role ? histVerified.role : dev.role);

        // Ensure each interface has both oper_status and status populated
        const normalizedInterfaces = (() => {
            const raw = dev.interfaces || {};
            if (typeof raw !== "object" || Array.isArray(raw)) return raw;
            const out: Record<string, any> = {};
            for (const [k, v] of Object.entries(raw)) {
                if (v && typeof v === "object") {
                    const intfObj = v as any;
                    out[k] = {
                        ...intfObj,
                        status: intfObj.status || intfObj.oper_status || "down",
                        oper_status: intfObj.oper_status || intfObj.status || "down"
                    };
                } else {
                    out[k] = v;
                }
            }
            return out;
        })();

        await prisma.crawlDevice.create({
            data: {
                snapshotId: newSnapshot.id,
                hostname: dev.hostname,
                ipAddress: dev.ip_address,
                platform: dev.platform,
                osVersion: dev.os_version,
                serialNumber: dev.serial_number,
                role: resolvedRole,
                status: dev.status,
                failureReason: dev.failure_reason,
                discoveredVia: dev.discovered_via,
                credentialUsed: dev.credential_used
                    ? String(dev.credential_used).replace(/\s*\(telnet\)\s*$/i, "").trim().toUpperCase()
                    : (ov?.credentialProfile ? String(ov.credentialProfile).trim().toUpperCase() : null),
                authTimeMs: dev.auth_time_ms ?? null,
                hopDistance: dev.hop_distance ?? 0,
                isReseedFrontier: Boolean(dev.is_reseed_frontier),
                boundaryNeighbors: dev.boundary_neighbors || [],
                site: resolvedSite,
                idf: resolvedIdf,
                roleCode: dev.site_info?.role_code || null,
                iterator: dev.site_info?.iterator || null,
                interfaces: normalizedInterfaces,
                routes: dev.routes || [],
                vlans: dev.vlans || [],
                cdpNeighbors: dev.cdp_neighbors || [],
                arpTable: dev.arp_table || [],
                protocol: dev.protocol || (ov?.protocolOverride ? ov.protocolOverride.toLowerCase() : "ssh"),
                telnetDetected: Boolean(dev.telnet_detected || dev.protocol === "telnet" || ov?.protocolOverride === "TELNET"),
                isLegacySsh: Boolean(dev.is_legacy_ssh),
                sshKex: dev.ssh_kex || null,
                sshKey: dev.ssh_key || null
            }
        });
    }

    const links = correlateLinks(rawDevices);
    for (const link of links) {
        await prisma.crawlLink.create({
            data: {
                snapshotId: newSnapshot.id,
                sourceDevice: link.sourceDevice,
                sourceInterface: link.sourceInterface,
                sourceIp: link.sourceIp,
                targetDevice: link.targetDevice,
                targetInterface: link.targetInterface,
                targetIp: link.targetIp,
                linkType: link.linkType,
                status: link.status
            }
        });
    }

    const userName = (session?.user as any)?.name || (session?.user as any)?.username || "Administrator";
    await logAudit(
        'CRAWLER_TRIGGER',
        `Executed ${useMock ? 'Virtual Mock Lab' : 'Live SSH'} Network Crawl (Triggered by: ${userName}). Seeds: [${seeds.join(', ')}], Profile: ${profile.toUpperCase()}, Max Hops: ${maxHops}. Created Snapshot #${newSnapshot.snapshotNumber} with ${rawDevices.length} devices.`,
        (session?.user as any)?.id,
        clientIp || "127.0.0.1"
    );

    // Auto-register any new sites discovered from fully verified reachable devices into the authoritative Site Directory
    try {
        await ensureSitesExistFromDevices(rawDevices, session?.user as any);
    } catch (siteErr) {
        console.error("[CRAWLER] Failed auto-registering discovered sites in Site Directory:", siteErr);
    }

    // Index 30-day IPAM / ARP / MAC-to-port sightings for fast historic lookups & Path Tracer
    try {
        await syncSnapshotIpSightings(prisma, newSnapshot.id, newSnapshot.snapshotNumber, snapDate, rawDevices);
    } catch (ipamErr) {
        console.warn("[CRAWLER] Note: Could not index IP sightings:", (ipamErr as any)?.message || ipamErr);
    }

    // Auto-lock in discovered switches, working credential profiles, and Telnet flags
    for (const dev of rawDevices) {
        const canon = (dev.hostname || "").split(".")[0].split("(")[0].trim().toLowerCase();
        if (!canon) continue;

        const isReachable = dev.status === "REACHABLE";
        const isTelnet = dev.protocol === "telnet" || Boolean(dev.telnet_detected);

        if (isReachable || isTelnet) {
            try {
                const isCrmc = canon.startsWith("crm") || canon.startsWith("crmc") || (dev.site_info?.site || "").toUpperCase() === "CRM";
                const rawCred = dev.credential_used ? String(dev.credential_used).replace(/\s*\(telnet\)\s*$/i, "").trim().toUpperCase() : "";
                const workingCred = isReachable ? (rawCred || (isCrmc ? "CRMC_TACACS" : "COOPER_TACACS")) : (isCrmc ? "CRMC_TACACS" : "COOPER_TACACS");
                const proto = isTelnet ? "TELNET" : "SSH";
                const port = isTelnet ? 23 : 22;

                await prisma.crawlerDeviceOverride.upsert({
                    where: { hostname: canon },
                    create: {
                        hostname: canon,
                        rawHostname: dev.hostname,
                        ipAddress: dev.ip_address || null,
                        tag: "CUSTOM",
                        siteOverride: dev.site_info?.site || null,
                        idfOverride: dev.site_info?.idf || null,
                        roleOverride: dev.role || null,
                        credentialProfile: workingCred,
                        protocolOverride: proto,
                        portOverride: port,
                        reason: isTelnet && !isReachable
                            ? "Auto-flagged: Telnet (port 23 open), SSH disabled"
                            : `Auto-learned: Authenticated via ${workingCred} (${proto})`,
                        createdBy: userName
                    },
                    update: {
                        ...(dev.ip_address ? { ipAddress: dev.ip_address } : {}),
                        credentialProfile: workingCred,
                        protocolOverride: proto,
                        portOverride: port,
                        reason: isTelnet && !isReachable
                            ? "Auto-flagged: Telnet (port 23 open), SSH disabled"
                            : `Auto-learned: Authenticated via ${workingCred} (${proto})`
                    }
                });
            } catch {}
        }
    }

    const { breakdown: hopBreakdown, textSummary: hopTextSummary } = buildHopBreakdown(rawDevices, overrideMap);

    return {
        snapshot: newSnapshot,
        hopBreakdown,
        hopTextSummary
    };
}

export async function POST(request: NextRequest) {
    let lockCrawlerDir: string | null = null;
    let lockToken: string | null = null;
    const releaseLockOnce = () => {
        if (lockCrawlerDir && lockToken) {
            releaseCrawlLock(lockCrawlerDir, lockToken);
            lockToken = null;
        }
    };

    try {
        const session = await auth();
        const role = (session?.user as any)?.role || 'USER';
        if (!session?.user || !(await hasPermission(role, 'crawler', session.user.id))) {
            return NextResponse.json({ error: "Forbidden: Netcrawler permission required." }, { status: 403 });
        }

        const forwardedFor = request.headers.get("x-forwarded-for");
        const clientIp = forwardedFor ? forwardedFor.split(",")[0].trim() : (request.headers.get("x-real-ip") || "127.0.0.1");
        const userName = (session?.user as any)?.name || (session?.user as any)?.username || "Administrator";

        const body = await request.json().catch(() => ({}));
        const useMock = body.useMock !== false;
        const seeds = Array.isArray(body.seeds) && body.seeds.length > 0 ? body.seeds : ["10.100.1.1"];
        const workers = body.workers || 10;
        const profile = typeof body.profile === "string" ? body.profile.toLowerCase() : "intensive";
        const rawHops = body.maxHops !== undefined && body.maxHops !== null ? Number(body.maxHops) : 0;
        const maxHops = Math.min(Math.max(isNaN(rawHops) ? 0 : rawHops, 0), 10);
        const enableLldp = Boolean(body.enableLldp);
        const enableEigrp = body.enableEigrp !== false;
        const allowTelnet = Boolean(body.allowTelnet);

        const crawlerDir = path.join(process.cwd(), "services", "crawler");
        const lockResult = acquireCrawlLock(crawlerDir, userName, "gui", seeds);
        if (!lockResult.acquired) {
            const holder = lockResult.holder;
            const startedWhen = holder?.startedAt ? new Date(holder.startedAt).toLocaleTimeString() : "recently";
            const who = holder ? `${holder.startedBy} (${holder.source.toUpperCase()})` : "another process";
            return NextResponse.json(
                {
                    error: `A network crawl is already running — started by ${who} at ${startedWhen}. Please wait for it to finish before starting another.`
                },
                { status: 409 }
            );
        }
        lockCrawlerDir = crawlerDir;
        lockToken = lockResult.lock.token;
        const pythonBin = await resolvePythonCommand();

        const args = ["main.py", "crawl"];
        if (useMock) {
            args.push("--mock");
        } else {
            args.push("--seeds", seeds.join(","), "--workers", String(workers));
        }

        args.push("--profile", profile);
        args.push("--max-hops", String(maxHops));
        if (enableLldp) {
            args.push("--enable-lldp");
        }
        if (!enableEigrp) {
            args.push("--no-eigrp");
        }
        if (allowTelnet) {
            args.push("--allow-telnet");
        }

        // Export device overrides to pass to crawler engine
        const rawOverrides = await prisma.crawlerDeviceOverride.findMany().catch(() => []);
        const deviceOverridesMap: Record<string, any> = {};
        for (const ov of rawOverrides) {
            const entry = {
                credentialProfile: ov.credentialProfile || null,
                protocolOverride: ov.protocolOverride || null,
                portOverride: ov.portOverride || null,
                siteOverride: ov.siteOverride || null,
                idfOverride: ov.idfOverride || null,
                roleOverride: ov.roleOverride || null,
                excludeFromCrawl: Boolean(ov.excludeFromCrawl),
            };
            if (ov.hostname) deviceOverridesMap[ov.hostname.toLowerCase()] = entry;
            if (ov.ipAddress) deviceOverridesMap[ov.ipAddress] = entry;
            if (ov.rawHostname) deviceOverridesMap[ov.rawHostname.toLowerCase()] = entry;
        }

        const overridesFile = path.join(crawlerDir, "data", "device_overrides.json");
        try {
            const dataDir = path.dirname(overridesFile);
            if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
            fs.writeFileSync(overridesFile, JSON.stringify(deviceOverridesMap, null, 2), "utf-8");
            if (fs.existsSync(overridesFile)) {
                args.push("--device-overrides-json", overridesFile);
            }
        } catch (e) {}

        const customEnv: Record<string, string> = {
            PYTHONPATH: crawlerDir,
            PYTHONUNBUFFERED: "1",
            PYTHONIOENCODING: "utf-8",
            NO_COLOR: "1", // Disable ANSI escape sequences for pure clean streaming logs
            NETCRAWL_DISABLE_SQLITE: "1" // Rely 100% on PostgreSQL, avoid redundant SQLite disk writes during web crawls
        };
        if (allowTelnet) customEnv.NETCRAWL_ALLOW_TELNET = "1";
        if (body.username) customEnv.NETCRAWL_USER = String(body.username).trim();
        if (body.password) customEnv.NETCRAWL_PASS = String(body.password);
        if (body.secret) customEnv.NETCRAWL_SECRET = String(body.secret);
        if (Array.isArray(body.fallbackCredentials) && body.fallbackCredentials.length > 0) {
            customEnv.NETCRAWL_FALLBACK_JSON = JSON.stringify(body.fallbackCredentials);
        }

        console.log(`[CRAWLER-TRIGGER] Using python: ${pythonBin} | args: ${args.join(" ")} in ${crawlerDir}`);

        const runsDir = path.join(crawlerDir, "logs", "runs");
        if (!fs.existsSync(runsDir)) {
            try { fs.mkdirSync(runsDir, { recursive: true }); } catch {}
        }

        // Prune logs older than 7 days
        try {
            const now = Date.now();
            const maxAgeMs = 7 * 24 * 60 * 60 * 1000;
            if (fs.existsSync(runsDir)) {
                for (const file of fs.readdirSync(runsDir)) {
                    if (!file.endsWith(".log")) continue;
                    const fullPath = path.join(runsDir, file);
                    const stat = fs.statSync(fullPath);
                    if (now - stat.mtimeMs > maxAgeMs) {
                        try { fs.unlinkSync(fullPath); } catch {}
                    }
                }
            }
        } catch (e) {
            console.error("Failed to prune old crawler run logs:", e);
        }

        const knownSecrets: string[] = [];
        if (body.password) knownSecrets.push(String(body.password));
        if (body.secret) knownSecrets.push(String(body.secret));
        if (Array.isArray(body.fallbackCredentials)) {
            for (const fb of body.fallbackCredentials) {
                if (fb.password) knownSecrets.push(String(fb.password));
                if (fb.secret) knownSecrets.push(String(fb.secret));
            }
        }

        const maskSecretsInLine = (line: string): string => {
            let sanitized = line;
            for (const secret of knownSecrets) {
                if (secret && typeof secret === "string" && secret.trim().length >= 2) {
                    sanitized = sanitized.split(secret).join("********");
                }
            }
            // Pattern-based masking for password echoes or tokens in terminal session buffers
            sanitized = sanitized.replace(/((?:password|passwd|pwd|secret)\s*[:=]\s*)(\S+)/gi, "$1[REDACTED]");
            return sanitized;
        };

        const runLogLines: string[] = [
            `============================================================`,
            `  NETCRAWL EXECUTION AUDIT LOG`,
            `============================================================`,
            `Timestamp:    ${new Date().toISOString()}`,
            `Triggered By: ${userName} (IP: ${clientIp})`,
            `Seed Devices: ${seeds.join(", ")}`,
            `Profile:      ${profile.toUpperCase()}`,
            `Max Hops:     ${maxHops}`,
            `Mode:         ${useMock ? "VIRTUAL LAB SIMULATION" : "LIVE CISCO SSH"}${allowTelnet ? " [TELNET FALLBACK PERMITTED]" : ""}`,
            `Primary User: ${body.username || "server-default"}`,
            `Fallbacks:    ${Array.isArray(body.fallbackCredentials) && body.fallbackCredentials.length > 0 ? body.fallbackCredentials.map((f: any) => f.username).join(", ") : "None configured"}`,
            `Telnet Opt-In: ${allowTelnet ? "Enabled (Cleartext port 23 allowed)" : "Disabled (Safe port 23 probe only)"}`,
            `Python Exec:  ${pythonBin}`,
            `============================================================\n`
        ];

        const encoder = new TextEncoder();
        let activeProc: ReturnType<typeof spawn> | null = null;
        let keepAliveTimer: NodeJS.Timeout | null = null;
        const stopKeepAlive = () => {
            if (keepAliveTimer) {
                clearInterval(keepAliveTimer);
                keepAliveTimer = null;
            }
        };

        const stream = new ReadableStream({
            start(controller) {
                const sendEvent = (obj: any) => {
                    try {
                        controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
                    } catch {
                        // stream might be closed by client
                    }
                };

                // Send SSE keepalive comments every 15s so Nginx/proxies never time out during quiet SSH waits
                keepAliveTimer = setInterval(() => {
                    try {
                        controller.enqueue(encoder.encode(`: keepalive\n\n`));
                    } catch {
                        stopKeepAlive();
                    }
                }, 15000);

                const logAndSend = (type: string, message: string) => {
                    const stamped = `[${new Date().toISOString().substring(11, 19)}] [${type.toUpperCase()}] ${message}`;
                    runLogLines.push(stamped);
                    sendEvent({ type, [type === "log" || type === "stderr" ? "line" : "message"]: message });
                };

                logAndSend("status", `[INIT] Resolved Python: ${pythonBin} | Profile: ${profile.toUpperCase()} | Depth: ${maxHops} Hop(s)${allowTelnet ? " | Telnet: ENABLED" : ""}`);

                if (!useMock) {
                    const fallbackCount = Array.isArray(body.fallbackCredentials) ? body.fallbackCredentials.length : 0;
                    logAndSend("status", `[SSH] Connecting to seed(s): ${seeds.join(", ")} (User: ${body.username || "server-default"}, ${fallbackCount} fallback(s))...`);
                }

                const proc = spawn(pythonBin, args, {
                    cwd: crawlerDir,
                    env: {
                        ...process.env,
                        ...customEnv
                    }
                });
                activeProc = proc;

                proc.stdout.on("data", (chunk: Buffer) => {
                    const text = chunk.toString("utf-8");
                    const lines = text.split(/\r?\n/).filter(l => l.trim().length > 0);
                    for (const line of lines) {
                        const cleanLine = maskSecretsInLine(line.trim());
                        runLogLines.push(`[${new Date().toISOString().substring(11, 19)}] ${cleanLine}`);
                        sendEvent({ type: "log", line: cleanLine });
                    }
                });

                proc.stderr.on("data", (chunk: Buffer) => {
                    const text = chunk.toString("utf-8");
                    const lines = text.split(/\r?\n/).filter(l => l.trim().length > 0);
                    for (const line of lines) {
                        const cleanLine = maskSecretsInLine(line.trim());
                        runLogLines.push(`[${new Date().toISOString().substring(11, 19)}] [STDERR] ${cleanLine}`);
                        sendEvent({ type: "stderr", line: cleanLine });
                    }
                });

                proc.on("error", (err) => {
                    stopKeepAlive();
                    activeProc = null;
                    const errMsg = `Failed to spawn crawler binary (${pythonBin}): ${err.message}`;
                    runLogLines.push(`[ERROR] ${errMsg}`);
                    sendEvent({ type: "error", error: errMsg });
                    try {
                        const errLogFile = path.join(runsDir, `crawl_error_${Date.now()}.log`);
                        fs.writeFileSync(errLogFile, runLogLines.join("\n"), "utf-8");
                    } catch {}
                    releaseLockOnce();
                    try { controller.close(); } catch {}
                });

                proc.on("close", async (code, signal) => {
                    stopKeepAlive();
                    activeProc = null;
                    runLogLines.push(`\n[EXIT] Process exited with return code: ${code} (signal: ${signal || "none"})`);

                    if (code !== 0) {
                        const reason = signal ? `signal ${signal}` : `error code ${code}`;
                        const errMsg = `Crawler process exited with ${reason}. Review logs above for details.`;
                        sendEvent({ type: "error", error: errMsg });
                        try {
                            const errLogFile = path.join(runsDir, `crawl_error_${Date.now()}.log`);
                            fs.writeFileSync(errLogFile, runLogLines.join("\n"), "utf-8");
                        } catch {}
                        releaseLockOnce();
                        try { controller.close(); } catch {}
                        return;
                    }

                    try {
                        sendEvent({ type: "status", message: `[DB] Parsing crawler snapshot and persisting to PostgreSQL...` });
                        const { snapshot: newSnapshot, hopBreakdown, hopTextSummary } = await persistLatestSnapshot(
                            crawlerDir,
                            seeds,
                            profile,
                            maxHops,
                            body.name || "Crawl Snapshot",
                            useMock,
                            session,
                            clientIp
                        );

                        // Invalidate cached server-side snapshots so next fetch retrieves fresh crawl data
                        invalidateCrawlerSnapshotCache();

                        // Stream structured hop breakdown lines into console and run audit log
                        for (const line of hopTextSummary) {
                            runLogLines.push(line);
                            sendEvent({ type: "log", line });
                        }

                        // Save run log file named after snapshot for easy retrieval
                        const snapLogFile = path.join(runsDir, `crawl_snapshot_${newSnapshot.id}.log`);
                        fs.writeFileSync(snapLogFile, runLogLines.join("\n"), "utf-8");

                        sendEvent({
                            type: "done",
                            snapshotId: newSnapshot.id,
                            snapshotNumber: newSnapshot.snapshotNumber,
                            totalDiscovered: newSnapshot.totalDiscovered,
                            totalReachable: newSnapshot.totalReachable,
                            totalUnreachable: newSnapshot.totalUnreachable,
                            logFile: `crawl_snapshot_${newSnapshot.id}.log`,
                            hopBreakdown
                        });
                    } catch (persistErr: any) {
                        const saveErrMsg = `Failed saving snapshot to database: ${persistErr.message}`;
                        runLogLines.push(`[ERROR] ${saveErrMsg}`);
                        sendEvent({ type: "error", error: saveErrMsg });
                        try {
                            const fallbackLogFile = path.join(runsDir, `crawl_run_${Date.now()}.log`);
                            fs.writeFileSync(fallbackLogFile, runLogLines.join("\n"), "utf-8");
                        } catch {}
                    } finally {
                        releaseLockOnce();
                        try { controller.close(); } catch {}
                    }
                });
            },
            cancel() {
                // Only fires when the client actually aborts/closes the SSE response stream
                stopKeepAlive();
                runLogLines.push(`[${new Date().toISOString().substring(11, 19)}] [ABORT] SSE stream closed by client — terminating crawler.`);
                if (activeProc) {
                    try { activeProc.kill("SIGTERM"); } catch {}
                    activeProc = null;
                }
                releaseLockOnce();
            }
        });

        return new Response(stream, {
            headers: {
                "Content-Type": "text/event-stream; charset=utf-8",
                "Cache-Control": "no-cache, no-transform",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no"
            }
        });
    } catch (error: any) {
        releaseLockOnce();
        console.error("Failed to execute network crawl:", error);
        return NextResponse.json({
            error: `Crawl execution failed: ${error.message || String(error)}`
        }, { status: 500 });
    }
}
