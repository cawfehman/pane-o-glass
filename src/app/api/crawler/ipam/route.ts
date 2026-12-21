import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { hasPermission } from "@/app/actions/permissions";
import { ensureIpSightingsBackfilled } from "@/lib/crawler/ipam-sync";
import { logAudit } from "@/lib/audit";

export const dynamic = "force-dynamic";

function usableHostsForCidr(cidr: string): number {
    const bits = parseInt(cidr.split("/")[1] || "24", 10);
    if (isNaN(bits) || bits >= 31) return bits === 31 ? 2 : 1;
    if (bits < 8) return 0;
    return Math.max(Math.pow(2, 32 - bits) - 2, 1);
}

function formatRouteDescription(desc?: string | null, gwIntf?: string | null, gwSwitch?: string | null): string | null {
    if (!desc) return null;
    const m = desc.match(/^Learned via\s+([A-Z0-9* ]+?)\s+route$/i);
    if (!m) return desc;
    const code = m[1].trim().toUpperCase();
    const map: Record<string, string> = {
        "C": "Directly Connected",
        "L": "Local Interface",
        "S": "Static Route",
        "S*": "Static Default Route",
        "D": "EIGRP Internal",
        "D EX": "EIGRP External",
        "O": "OSPF Intra-Area",
        "O IA": "OSPF Inter-Area",
        "O E1": "OSPF External (E1)",
        "O E2": "OSPF External (E2)",
        "B": "BGP",
        "R": "RIP"
    };
    const label = map[code] || `Routing Protocol (${code})`;
    const intf = gwIntf && gwIntf !== "Route" ? ` (${gwIntf})` : "";
    const sw = gwSwitch ? ` on ${gwSwitch}` : "";
    return `${label}${intf}${sw}`;
}

export async function GET(request: NextRequest) {
    try {
        const session = await auth();
        const role = (session?.user as any)?.role || "USER";
        if (!session?.user || !(await hasPermission(role, "crawler", session.user.id))) {
            return NextResponse.json({ error: "Forbidden: Netcrawler permission required." }, { status: 403 });
        }

        const { searchParams } = new URL(request.url);
        const ipHistoryQuery = searchParams.get("ip")?.trim() || null;
        const macHistoryQuery = searchParams.get("mac")?.trim() || null;
        const windowParam = (searchParams.get("window") || "30d").toLowerCase(); // latest | 24h | 7d | 30d
        const snapshotIdParam = searchParams.get("snapshotId")?.trim() || null;
        const subnetFilter = searchParams.get("subnet")?.trim() || null;
        const recordTypeParam = (searchParams.get("recordType") || "ALL").toUpperCase();
        const search = (searchParams.get("q") || "").trim().toLowerCase();
        const isExport = searchParams.get("export") === "1";
        const page = Math.max(1, parseInt(searchParams.get("page") || "1", 10) || 1);
        const limit = Math.min(500, Math.max(10, parseInt(searchParams.get("limit") || "25", 10) || 25));
        const sortBy = (searchParams.get("sortBy") || "").trim();
        const sortDir = (searchParams.get("sortDir") || "desc").toLowerCase() === "asc" ? 1 : -1;
        // Per-column filters for IP / MAC Sightings
        const colIp = (searchParams.get("colIp") || "").trim().toLowerCase();
        const colMac = (searchParams.get("colMac") || "").trim().toLowerCase();
        const colSwitch = (searchParams.get("colSwitch") || "").trim().toLowerCase();
        const colSubnet = (searchParams.get("colSubnet") || "").trim().toLowerCase();
        const colSite = (searchParams.get("colSite") || "").trim().toLowerCase();

        // Ensure 30-day backfill has run once transparently
        try {
            await ensureIpSightingsBackfilled(prisma);
        } catch (schemaErr: any) {
            const msg = String(schemaErr?.message || "");
            if (msg.includes("CrawlerIpSighting") || msg.includes("does not exist")) {
                return NextResponse.json({
                    needsSchemaPush: true,
                    error: "CrawlerIpSighting table not initialized yet. Run 'npm run db:push' on the server."
                }, { status: 200 });
            }
            throw schemaErr;
        }

        const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

        // 1. If specific IP or MAC timeline requested, return full 30-day chronological sightings (+ VPN client assignments)
        if (ipHistoryQuery || macHistoryQuery) {
            logAudit(
                "IPAM_LOOKUP",
                `Queried 30-day IPAM timeline for ${ipHistoryQuery ? `IP ${ipHistoryQuery}` : `MAC ${macHistoryQuery}`}`,
                session.user.id
            ).catch(() => {});
            const whereClause: any = { seenAt: { gte: thirtyDaysAgo } };
            if (ipHistoryQuery) whereClause.ipAddress = ipHistoryQuery;
            if (macHistoryQuery) {
                const cleanHex = macHistoryQuery.replace(/[^a-fA-F0-9]/g, "").toLowerCase();
                const colonMac = cleanHex.length === 12 ? cleanHex.match(/.{1,2}/g)!.join(":") : macHistoryQuery.toLowerCase();
                whereClause.macAddress = colonMac;
            }

            const [history, vpnHistory] = await Promise.all([
                prisma.crawlerIpSighting.findMany({
                    where: whereClause,
                    orderBy: [{ seenAt: "desc" }, { snapshotNumber: "desc" }],
                    take: 200
                }),
                ipHistoryQuery
                    ? prisma.vpnEvent.findMany({
                        where: {
                            assignedIp: ipHistoryQuery,
                            createdAt: { gte: thirtyDaysAgo }
                        },
                        orderBy: { createdAt: "desc" },
                        take: 100,
                        select: {
                            id: true,
                            username: true,
                            sourceIp: true,
                            assignedIp: true,
                            vpnStream: true,
                            vpnType: true,
                            status: true,
                            createdAt: true
                        }
                    }).catch(() => [])
                    : Promise.resolve([])
            ]);

            const latestSnap = await prisma.crawlSnapshot.findFirst({
                orderBy: { snapshotNumber: "desc" },
                select: { id: true, snapshotNumber: true }
            });

            const mergedHistory = [
                ...history,
                ...vpnHistory.map(v => ({
                    id: `vpn-${v.id}`,
                    snapshotId: latestSnap?.id || "",
                    snapshotNumber: latestSnap?.snapshotNumber || 0,
                    seenAt: v.createdAt.toISOString(),
                    ipAddress: v.assignedIp || ipHistoryQuery,
                    macAddress: `VPN User: ${v.username || "unknown"} (Public: ${v.sourceIp || "—"})`,
                    recordType: "VPN_CLIENT",
                    accessSwitch: v.vpnStream || "Remote Access VPN",
                    accessPort: v.vpnType || "AnyConnect",
                    gatewaySwitch: v.vpnStream || "Remote Access VPN",
                    gatewayInterface: v.vpnType || "AnyConnect",
                    site: (v.vpnStream || "").toLowerCase().includes("wdc") ? "WDC" : "KEL"
                }))
            ].sort((a: any, b: any) => new Date(b.seenAt).getTime() - new Date(a.seenAt).getTime());

            return NextResponse.json({
                query: ipHistoryQuery || macHistoryQuery,
                history: mergedHistory
            });
        }

        // 2. Fetch available snapshots in the last 30 days
        const recentSnapshots = await prisma.crawlSnapshot.findMany({
            where: { timestamp: { gte: thirtyDaysAgo } },
            orderBy: { snapshotNumber: "desc" },
            take: 60,
            select: { id: true, snapshotNumber: true, timestamp: true, totalReachable: true }
        });

        const latestSnap = recentSnapshots[0] || null;

        // Determine time/snapshot filter
        const sightingWhere: any = { seenAt: { gte: thirtyDaysAgo } };
        let vpnStartDate = thirtyDaysAgo;
        if (snapshotIdParam) {
            sightingWhere.snapshotId = snapshotIdParam;
            const targetSnap = recentSnapshots.find(s => s.id === snapshotIdParam);
            if (targetSnap) {
                vpnStartDate = new Date(new Date(targetSnap.timestamp).getTime() - 24 * 60 * 60 * 1000);
            }
        } else if (windowParam === "latest" && latestSnap) {
            sightingWhere.snapshotId = latestSnap.id;
            vpnStartDate = new Date(Date.now() - 24 * 60 * 60 * 1000);
        } else if (windowParam === "24h") {
            vpnStartDate = new Date(Date.now() - 24 * 60 * 60 * 1000);
            sightingWhere.seenAt = { gte: vpnStartDate };
        } else if (windowParam === "7d") {
            vpnStartDate = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
            sightingWhere.seenAt = { gte: vpnStartDate };
        }

        if (subnetFilter) {
            sightingWhere.subnetCidr = subnetFilter;
        }

        const [allWindowSightings, vpnEvents] = await Promise.all([
            prisma.crawlerIpSighting.findMany({
                where: sightingWhere,
                orderBy: [{ seenAt: "desc" }, { snapshotNumber: "desc" }]
            }),
            !subnetFilter
                ? prisma.vpnEvent.findMany({
                    where: {
                        assignedIp: { not: null },
                        status: "SUCCESS",
                        createdAt: { gte: vpnStartDate }
                    },
                    orderBy: { createdAt: "desc" },
                    take: 5000,
                    select: {
                        username: true,
                        sourceIp: true,
                        assignedIp: true,
                        vpnStream: true,
                        vpnType: true,
                        createdAt: true
                    }
                }).catch(() => [])
                : Promise.resolve([])
        ]);

        // 3. Aggregate Subnets & Unique IPs
        const subnetAgg = new Map<string, {
            cidr: string;
            vlanId: string | null;
            description: string | null;
            gatewaySwitch: string | null;
            gatewayInterface: string | null;
            site: string | null;
            activeLatestIps: Set<string>;
            seenWindowIps: Set<string>;
            macs: Set<string>;
        }>();

        const ipAgg = new Map<string, {
            ipAddress: string;
            macAddress: string | null;
            macsSeen: Set<string>;
            portsSeen: Set<string>;
            recordType: string;
            subnetCidr: string | null;
            vlanId: string | null;
            vlanDescription: string | null;
            gatewaySwitch: string | null;
            gatewayInterface: string | null;
            accessSwitch: string | null;
            accessPort: string | null;
            site: string | null;
            idf: string | null;
            firstSeen: Date;
            lastSeen: Date;
            sightingCount: number;
            lastSnapshotId: string;
            lastSnapshotNumber: number;
            inLatest: boolean;
        }>();

        const latestIpsSet = new Set<string>();
        const uniqueMacsSet = new Set<string>();
        const wirelessUniqueIps = new Set<string>();

        for (const row of allWindowSightings) {
            const isLatest = latestSnap ? row.snapshotId === latestSnap.id : false;
            if (isLatest) latestIpsSet.add(row.ipAddress);
            if (row.macAddress) uniqueMacsSet.add(row.macAddress);
            if (row.recordType === "WIRELESS") wirelessUniqueIps.add(row.ipAddress);

            // Subnet rollup
            if (row.subnetCidr) {
                if (!subnetAgg.has(row.subnetCidr)) {
                    subnetAgg.set(row.subnetCidr, {
                        cidr: row.subnetCidr,
                        vlanId: row.vlanId,
                        description: row.vlanDescription,
                        gatewaySwitch: row.gatewaySwitch,
                        gatewayInterface: row.gatewayInterface,
                        site: row.site,
                        activeLatestIps: new Set(),
                        seenWindowIps: new Set(),
                        macs: new Set()
                    });
                }
                const s = subnetAgg.get(row.subnetCidr)!;
                s.seenWindowIps.add(row.ipAddress);
                if (isLatest) s.activeLatestIps.add(row.ipAddress);
                if (row.macAddress) s.macs.add(row.macAddress);
                if (!s.description && row.vlanDescription) s.description = row.vlanDescription;
                if (!s.vlanId && row.vlanId) s.vlanId = row.vlanId;
                if (!s.site && row.site) s.site = row.site;
            }

            // Per-IP rollup (ordered desc, so first row seen is most recent!)
            if (!ipAgg.has(row.ipAddress)) {
                ipAgg.set(row.ipAddress, {
                    ipAddress: row.ipAddress,
                    macAddress: row.macAddress,
                    macsSeen: new Set(row.macAddress ? [row.macAddress] : []),
                    portsSeen: new Set(row.accessSwitch && row.accessPort ? [`${row.accessSwitch}:${row.accessPort}`] : []),
                    recordType: row.recordType,
                    subnetCidr: row.subnetCidr,
                    vlanId: row.vlanId,
                    vlanDescription: row.vlanDescription,
                    gatewaySwitch: row.gatewaySwitch,
                    gatewayInterface: row.gatewayInterface,
                    accessSwitch: row.accessSwitch,
                    accessPort: row.accessPort,
                    site: row.site,
                    idf: row.idf,
                    firstSeen: row.seenAt,
                    lastSeen: row.seenAt,
                    sightingCount: 1,
                    lastSnapshotId: row.snapshotId,
                    lastSnapshotNumber: row.snapshotNumber,
                    inLatest: isLatest
                });
            } else {
                const cur = ipAgg.get(row.ipAddress)!;
                cur.sightingCount++;
                if (row.seenAt < cur.firstSeen) cur.firstSeen = row.seenAt;
                if (row.macAddress) cur.macsSeen.add(row.macAddress);
                if (row.accessSwitch && row.accessPort) cur.portsSeen.add(`${row.accessSwitch}:${row.accessPort}`);
                if (!cur.macAddress && row.macAddress) cur.macAddress = row.macAddress;
                if (isLatest) cur.inLatest = true;
            }
        }

        // Merge Remote Access VPN assigned tunnel IPs into ipAgg (ordered desc, so first seen is latest user)
        const vpnUniqueIps = new Set<string>();
        const oneDayAgoMs = Date.now() - 24 * 60 * 60 * 1000;
        for (const v of vpnEvents) {
            const ip = String(v.assignedIp || "").trim();
            if (!ip) continue;
            vpnUniqueIps.add(ip);
            const userTag = v.username ? `VPN: ${v.username}` : "VPN Client";
            const headend = v.vpnStream || "Remote Access VPN";
            const vpnSite = headend.toLowerCase().includes("wdc") ? "WDC" : "KEL";
            const isRecent = v.createdAt.getTime() >= oneDayAgoMs;

            if (!ipAgg.has(ip)) {
                ipAgg.set(ip, {
                    ipAddress: ip,
                    macAddress: userTag,
                    macsSeen: new Set([userTag]),
                    portsSeen: new Set([`${headend}:${v.vpnType || "AnyConnect"}`]),
                    recordType: "VPN_CLIENT",
                    subnetCidr: `${ip.split(".").slice(0, 3).join(".")}.0/24`,
                    vlanId: "VPN",
                    vlanDescription: `Remote Access VPN (${headend})`,
                    gatewaySwitch: headend,
                    gatewayInterface: v.vpnType || "AnyConnect",
                    accessSwitch: headend,
                    accessPort: v.sourceIp ? `Public ${v.sourceIp}` : (v.vpnType || "AnyConnect"),
                    site: vpnSite,
                    idf: "VPN",
                    firstSeen: v.createdAt,
                    lastSeen: v.createdAt,
                    sightingCount: 1,
                    lastSnapshotId: latestSnap?.id || "",
                    lastSnapshotNumber: latestSnap?.snapshotNumber || 0,
                    inLatest: isRecent
                });
            } else {
                const cur = ipAgg.get(ip)!;
                cur.sightingCount++;
                if (v.createdAt < cur.firstSeen) cur.firstSeen = v.createdAt;
                cur.macsSeen.add(userTag);
                if (isRecent) cur.inLatest = true;
            }
        }

        let subnets = Array.from(subnetAgg.values()).map(s => {
            const usable = usableHostsForCidr(s.cidr);
            const activeCount = latestSnap && !snapshotIdParam && windowParam !== "latest"
                ? s.activeLatestIps.size
                : s.seenWindowIps.size;
            return {
                cidr: s.cidr,
                vlanId: s.vlanId,
                description: formatRouteDescription(s.description, s.gatewayInterface, s.gatewaySwitch),
                gatewaySwitch: s.gatewaySwitch,
                gatewayInterface: s.gatewayInterface,
                site: s.site || "UNK",
                usableHosts: usable,
                activeCount,
                seenWindowCount: s.seenWindowIps.size,
                uniqueMacs: s.macs.size,
                utilPct: usable > 0 ? Math.min(Math.round((activeCount / usable) * 100), 100) : 0
            };
        }).sort((a, b) => b.seenWindowCount - a.seenWindowCount || a.cidr.localeCompare(b.cidr, undefined, { numeric: true }));

        let ipRecords = Array.from(ipAgg.values()).map(r => ({
            ipAddress: r.ipAddress,
            macAddress: r.macAddress,
            macChanged: r.macsSeen.size > 1,
            portMoved: r.portsSeen.size > 1,
            recordType: r.recordType,
            subnetCidr: r.subnetCidr,
            vlanId: r.vlanId,
            vlanDescription: r.vlanDescription,
            gatewaySwitch: r.gatewaySwitch,
            gatewayInterface: r.gatewayInterface,
            accessSwitch: r.accessSwitch,
            accessPort: r.accessPort,
            site: r.site || "UNK",
            idf: r.idf || "—",
            firstSeen: r.firstSeen.toISOString(),
            lastSeen: r.lastSeen.toISOString(),
            sightingCount: r.sightingCount,
            lastSnapshotId: r.lastSnapshotId,
            lastSnapshotNumber: r.lastSnapshotNumber,
            inLatest: r.inLatest
        }));

        if (search) {
            const cleanSearchMac = search.replace(/[^a-f0-9]/g, "");
            subnets = subnets.filter(s =>
                s.cidr.toLowerCase().includes(search) ||
                (s.vlanId || "").toLowerCase().includes(search) ||
                (s.description || "").toLowerCase().includes(search) ||
                (s.gatewaySwitch || "").toLowerCase().includes(search) ||
                s.site.toLowerCase().includes(search)
            );
            ipRecords = ipRecords.filter(r =>
                r.ipAddress.toLowerCase().includes(search) ||
                (r.macAddress || "").toLowerCase().includes(search) ||
                (cleanSearchMac.length >= 4 && (r.macAddress || "").replace(/:/g, "").includes(cleanSearchMac)) ||
                (r.subnetCidr || "").toLowerCase().includes(search) ||
                (r.vlanId || "").toLowerCase().includes(search) ||
                (r.accessSwitch || "").toLowerCase().includes(search) ||
                (r.accessPort || "").toLowerCase().includes(search) ||
                (r.gatewaySwitch || "").toLowerCase().includes(search) ||
                r.site.toLowerCase().includes(search)
            );
        }

        if (recordTypeParam && recordTypeParam !== "ALL") {
            if (recordTypeParam === "SVI") {
                ipRecords = ipRecords.filter(r => r.recordType === "SVI" || r.recordType === "INTERFACE");
            } else {
                ipRecords = ipRecords.filter(r => r.recordType === recordTypeParam);
            }
        }

        if (colIp) ipRecords = ipRecords.filter(r => r.ipAddress.toLowerCase().includes(colIp));
        if (colMac) {
            const cleanM = colMac.replace(/[^a-f0-9]/g, "");
            ipRecords = ipRecords.filter(r =>
                (r.macAddress || "").toLowerCase().includes(colMac) ||
                (cleanM.length >= 2 && (r.macAddress || "").replace(/:/g, "").includes(cleanM))
            );
        }
        if (colSwitch) {
            ipRecords = ipRecords.filter(r =>
                (r.accessSwitch || "").toLowerCase().includes(colSwitch) ||
                (r.accessPort || "").toLowerCase().includes(colSwitch) ||
                (r.gatewaySwitch || "").toLowerCase().includes(colSwitch)
            );
        }
        if (colSubnet) {
            ipRecords = ipRecords.filter(r =>
                (r.subnetCidr || "").toLowerCase().includes(colSubnet) ||
                (r.vlanId || "").toLowerCase().includes(colSubnet)
            );
        }
        if (colSite) {
            ipRecords = ipRecords.filter(r =>
                r.site.toLowerCase().includes(colSite) ||
                r.idf.toLowerCase().includes(colSite)
            );
        }

        if (sortBy) {
            const ipNum = (ip: string) => {
                const p = (ip || "").split("/")[0].split(".").map(Number);
                return p.length === 4 && p.every(n => !isNaN(n)) ? ((p[0] * 16777216) + (p[1] * 65536) + (p[2] * 256) + p[3]) : 0;
            };
            ipRecords.sort((a, b) => {
                let cmp = 0;
                switch (sortBy) {
                    case "ip": cmp = ipNum(a.ipAddress) - ipNum(b.ipAddress); break;
                    case "mac": cmp = (a.macAddress || "").localeCompare(b.macAddress || ""); break;
                    case "switch": cmp = `${a.accessSwitch || ""}:${a.accessPort || ""}`.localeCompare(`${b.accessSwitch || ""}:${b.accessPort || ""}`, undefined, { numeric: true }); break;
                    case "subnet": cmp = ipNum(a.subnetCidr || "") - ipNum(b.subnetCidr || ""); break;
                    case "site": cmp = `${a.site}/${a.idf}`.localeCompare(`${b.site}/${b.idf}`); break;
                    case "lastSeen": cmp = new Date(a.lastSeen).getTime() - new Date(b.lastSeen).getTime(); break;
                    default: cmp = 0;
                }
                return cmp * sortDir;
            });
        }

        const totalIpRecords = ipRecords.length;
        const startIdx = (page - 1) * limit;
        const responseIpRecords = isExport ? ipRecords : ipRecords.slice(startIdx, startIdx + limit);

        if (isExport) {
            const filterSummary = [
                subnetFilter ? `subnet=${subnetFilter}` : null,
                recordTypeParam !== "ALL" ? `type=${recordTypeParam}` : null,
                search ? `q=${search}` : null
            ].filter(Boolean).join(", ") || "all";
            logAudit(
                "IPAM_EXPORT",
                `Exported ${totalIpRecords} IPAM IP/MAC sightings (window=${windowParam}, filters: ${filterSummary})`,
                session.user.id
            ).catch(() => {});
        }

        return NextResponse.json({
            needsSchemaPush: false,
            summary: {
                totalSubnets: subnetAgg.size,
                activeIpsLatest: latestIpsSet.size,
                uniqueIpsWindow: ipAgg.size,
                uniqueMacsWindow: uniqueMacsSet.size,
                wirelessClientIpsWindow: wirelessUniqueIps.size,
                vpnClientIpsWindow: vpnUniqueIps.size,
                totalSightings: allWindowSightings.length + vpnEvents.length,
                snapshotsCovered: recentSnapshots.length
            },
            snapshots: recentSnapshots,
            subnets,
            totalIpRecords,
            page,
            limit,
            ipRecords: responseIpRecords
        });
    } catch (err: any) {
        console.error("[IPAM] Failed to query IP repository:", err);
        return NextResponse.json({ error: err.message || "Failed to load IPAM repository" }, { status: 500 });
    }
}
