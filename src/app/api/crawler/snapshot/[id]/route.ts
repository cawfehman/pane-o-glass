import { NextRequest, NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { hasPermission } from "@/app/actions/permissions";
import { getCachedSnapshot, setCachedSnapshot } from "@/lib/crawlerSnapshotCache";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET(
    request: NextRequest,
    context: { params: Promise<{ id: string }> }
) {
    try {
        const session = await auth();
        const role = (session?.user as any)?.role || 'USER';
        if (!session?.user || !(await hasPermission(role, 'crawler'))) {
            return NextResponse.json({ error: "Forbidden: Netcrawler permission required." }, { status: 403 });
        }

        const resolvedParams = context?.params ? await context.params : (context as any);
        const id = resolvedParams?.id || "";
        const cleanId = (id || "").trim();
        const isMaster = cleanId.toLowerCase() === "master";

        const forceRefresh = request.nextUrl.searchParams.get("refresh") === "true";
        if (!forceRefresh) {
            const cached = getCachedSnapshot(cleanId);
            if (cached) {
                return NextResponse.json(cached, {
                    headers: {
                        "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
                        "X-Crawler-Cache": "HIT"
                    }
                });
            }
        }

        let snapshot: any = null;
        let devices: any[] = [];
        let links: any[] = [];
        const masterVerifiedMap = new Map<string, string>();

        if (isMaster) {
            const latestSnapshot = await prisma.crawlSnapshot.findFirst({
                orderBy: { snapshotNumber: "desc" }
            });

            if (!latestSnapshot) {
                return NextResponse.json({ error: "No snapshots available to construct Master Topology" }, { status: 404 });
            }

            // Fetch all devices across snapshots, newest first
            const allDevices = await prisma.crawlDevice.findMany({
                include: {
                    snapshot: {
                        select: {
                            id: true,
                            snapshotNumber: true,
                            timestamp: true
                        }
                    }
                },
                orderBy: [
                    { snapshot: { snapshotNumber: "desc" } },
                    { createdAt: "desc" }
                ]
            });

            const deviceMap = new Map<string, any>();
            for (const dev of allDevices) {
                const canon = (dev.hostname || "").split(".")[0].split("(")[0].trim().toLowerCase();
                const key = canon || (dev.ipAddress || "").trim();
                if (!key) continue;

                // Track latest verified reachable timestamp for lastVerifiedAt
                if (dev.status === "REACHABLE" && !masterVerifiedMap.has(dev.hostname)) {
                    const ts = dev.snapshot?.timestamp || dev.createdAt;
                    masterVerifiedMap.set(dev.hostname, ts ? new Date(ts).toISOString() : new Date().toISOString());
                }

                // In Master Topology: A verified REACHABLE record ALWAYS trumps an UNVERIFIED boundary sighting!
                // This permanently stops boundary neighbors from dancing or demoting known verified switches.
                if (!deviceMap.has(key)) {
                    deviceMap.set(key, dev);
                } else {
                    const existing = deviceMap.get(key);
                    if (existing.status !== "REACHABLE" && dev.status === "REACHABLE") {
                        deviceMap.set(key, dev);
                    }
                }
            }

            devices = Array.from(deviceMap.values());

            // Fetch all links across snapshots, newest first
            const allLinks = await prisma.crawlLink.findMany({
                include: {
                    snapshot: {
                        select: {
                            id: true,
                            snapshotNumber: true,
                            timestamp: true
                        }
                    }
                },
                orderBy: [
                    { snapshot: { snapshotNumber: "desc" } },
                    { createdAt: "desc" }
                ]
            });

            const linkMap = new Map<string, any>();
            for (const link of allLinks) {
                const srcCanon = (link.sourceDevice || "").split(".")[0].split("(")[0].trim().toLowerCase();
                const dstCanon = (link.targetDevice || "").split(".")[0].split("(")[0].trim().toLowerCase();

                if (!deviceMap.has(srcCanon) && !deviceMap.has(dstCanon)) {
                    continue;
                }

                const pairKey = [
                    `${srcCanon}:${(link.sourceInterface || "").toLowerCase()}`,
                    `${dstCanon}:${(link.targetInterface || "").toLowerCase()}`
                ].sort().join(" <-> ");

                if (!linkMap.has(pairKey)) {
                    linkMap.set(pairKey, link);
                }
            }

            links = Array.from(linkMap.values());

            snapshot = {
                id: "master",
                snapshotNumber: "Master",
                timestamp: latestSnapshot.timestamp,
                crawlProfile: "MASTER",
                maxHops: null,
                seedDevices: ["Master Cumulative"],
                totalDiscovered: devices.length,
                totalReachable: devices.filter(d => d.status === "REACHABLE").length,
                totalUnreachable: devices.filter(d => d.status !== "REACHABLE").length,
                durationSeconds: 0,
                reseedFrontier: latestSnapshot.reseedFrontier || [],
                isMaster: true,
                devices,
                links
            };
        } else {
            const isNumeric = /^\d+$/.test(cleanId);
            const numId = isNumeric ? parseInt(cleanId, 10) : NaN;

            snapshot = await prisma.crawlSnapshot.findFirst({
                where: isNumeric ? { OR: [{ id: cleanId }, { snapshotNumber: numId }] } : { id: cleanId },
                include: {
                    devices: true,
                    links: true
                }
            });

            if (!snapshot) {
                return NextResponse.json({ error: `Snapshot '${cleanId}' not found` }, { status: 404 });
            }

            devices = snapshot.devices;
            links = snapshot.links;
        }

        // Calculate summary counters
        const routers = devices.filter(d => d.role === "Router").length;
        const l3Switches = devices.filter(d => d.role === "L3 Switch").length;
        const l2Switches = devices.filter(d => d.role === "L2 Switch").length;
        const reachable = devices.filter(d => d.status === "REACHABLE").length;
        const unreachable = devices.filter(d => d.status !== "REACHABLE").length;

        // Load site directory to enrich site containers with facility names and reconcile verified devices
        let siteDirectory: Record<string, {
            name: string;
            address?: string;
            status?: string;
            notes?: string;
            locationType?: string;
            city?: string;
            folderPath?: string;
            isHub?: boolean;
        }> = {};
        let snapshotFolders: string[] = [];
        try {
            const { getCurrentSiteMap } = await import("@/lib/sites");
            const siteMap = await getCurrentSiteMap();
            siteMap.forEach((meta, code) => {
                siteDirectory[code.toUpperCase()] = {
                    name: meta.name,
                    address: meta.address,
                    status: meta.status,
                    notes: meta.notes,
                    locationType: meta.locationType,
                    city: meta.city,
                    folderPath: meta.folderPath,
                    isHub: meta.isHub
                };
            });
            snapshotFolders = (siteMap as any).folders || [];
        } catch (e) {
            console.warn("Failed to load site directory for crawler:", e);
        }

        // Compute last verified timestamp for each device
        // If REACHABLE in this snapshot, verified date is this snapshot's timestamp
        // If UNVERIFIED/unreachable, look up the most recent snapshot where this device was REACHABLE
        const hostnamesNeedingLookup = devices
            .filter(d => d.status !== "REACHABLE")
            .map(d => d.hostname);

        const historicalSuccesses = hostnamesNeedingLookup.length > 0
            ? await prisma.crawlDevice.findMany({
                where: {
                    hostname: { in: hostnamesNeedingLookup },
                    status: "REACHABLE"
                },
                select: {
                    hostname: true,
                    ipAddress: true,
                    site: true,
                    idf: true,
                    role: true,
                    createdAt: true,
                    snapshot: {
                        select: { timestamp: true }
                    }
                },
                orderBy: {
                    createdAt: "desc"
                }
            }).catch(() => [])
            : [];

        const historicalVerifiedMap = new Map<string, { site: string | null; idf: string | null; role: string | null; timestamp: string }>();
        for (const record of historicalSuccesses) {
            const c = (record.hostname || "").split(".")[0].split("(")[0].trim().toLowerCase();
            const ts = record.snapshot?.timestamp || record.createdAt;
            const tsStr = ts ? ts.toISOString() : record.createdAt.toISOString();
            if (c && !historicalVerifiedMap.has(c)) {
                historicalVerifiedMap.set(c, { site: record.site, idf: record.idf, role: record.role, timestamp: tsStr });
            }
            if (record.ipAddress && !historicalVerifiedMap.has(record.ipAddress.toLowerCase())) {
                historicalVerifiedMap.set(record.ipAddress.toLowerCase(), { site: record.site, idf: record.idf, role: record.role, timestamp: tsStr });
            }
        }

        // Build CDP platform & connected peer port description lookup from all reachable neighbor tables
        // Also track discovering closets so unverified devices inherit their neighbor's closet instead of creating phantom IDFs/sites
        const cdpPlatformMap = new Map<string, string>();
        const cdpPortMap = new Map<string, string>();
        const cdpDescMap = new Map<string, string>();

        interface DiscoveringClosetRecord {
            site: string;
            idf: string;
            discoveringHostname: string;
            platform: string | null;
        }
        const discoveringClosetsMap = new Map<string, DiscoveringClosetRecord[]>();

        for (const dev of devices) {
            if (dev.status === "REACHABLE" && dev.cdpNeighbors) {
                const devSite = dev.site ? String(dev.site).trim().toUpperCase() : "UNKNOWN";
                const devIdf = dev.idf ? String(dev.idf).trim().toUpperCase() : "MAIN";

                let intfs: Record<string, any> = {};
                try {
                    intfs = typeof dev.interfaces === "string" 
                        ? JSON.parse(dev.interfaces) 
                        : (dev.interfaces || {});
                } catch {
                    intfs = {};
                }

                let neighbors: any[] = [];
                try {
                    neighbors = Array.isArray(dev.cdpNeighbors)
                        ? dev.cdpNeighbors
                        : typeof dev.cdpNeighbors === "string"
                        ? JSON.parse(dev.cdpNeighbors)
                        : [];
                } catch {
                    neighbors = [];
                }

                if (Array.isArray(neighbors)) {
                    for (const n of neighbors) {
                        if (!n || typeof n !== "object") continue;
                        const canon = n.destination_host ? String(n.destination_host).split(".")[0].split("(")[0].trim().toLowerCase() : null;
                        const ip = n.management_ip ? String(n.management_ip).trim() : null;

                        if (n.platform) {
                            if (canon && !cdpPlatformMap.has(canon)) cdpPlatformMap.set(canon, String(n.platform));
                            if (ip && !cdpPlatformMap.has(ip)) cdpPlatformMap.set(ip, String(n.platform));
                        }

                        const closetRecord: DiscoveringClosetRecord = {
                            site: devSite,
                            idf: devIdf,
                            discoveringHostname: dev.hostname,
                            platform: n.platform ? String(n.platform).trim() : null
                        };
                        if (canon) {
                            if (!discoveringClosetsMap.has(canon)) discoveringClosetsMap.set(canon, []);
                            discoveringClosetsMap.get(canon)!.push(closetRecord);
                        }
                        if (ip) {
                            if (!discoveringClosetsMap.has(ip)) discoveringClosetsMap.set(ip, []);
                            discoveringClosetsMap.get(ip)!.push(closetRecord);
                        }

                        if (n.local_interface) {
                            const localIntfName = String(n.local_interface);
                            if (canon && !cdpPortMap.has(canon)) cdpPortMap.set(canon, localIntfName);
                            if (ip && !cdpPortMap.has(ip)) cdpPortMap.set(ip, localIntfName);

                            let matchedIntf = intfs && typeof intfs === "object" ? intfs[localIntfName] : null;
                            if (!matchedIntf && intfs && typeof intfs === "object") {
                                const targetKey = localIntfName.toLowerCase();
                                for (const [k, v] of Object.entries(intfs)) {
                                    if (k.toLowerCase() === targetKey || k.toLowerCase().replace(/gigabitethernet/i, "gi") === targetKey.replace(/gigabitethernet/i, "gi")) {
                                        matchedIntf = v;
                                        break;
                                    }
                                }
                            }

                            const desc = matchedIntf?.description;
                            if (desc) {
                                if (canon && !cdpDescMap.has(canon)) cdpDescMap.set(canon, String(desc));
                                if (ip && !cdpDescMap.has(ip)) cdpDescMap.set(ip, String(desc));
                            }
                        }
                    }
                }
            }
        }

        // Fetch overrides + active wireless AP telemetry + management IP -> MAC lookup
        let overrides: any[] = [];
        const activeApNames = new Set<string>();
        const mgmtMacByIp = new Map<string, string>();
        try {
            const deviceMgmtIps = Array.from(new Set(
                (devices || []).map((d: any) => d.ipAddress).filter((ip: any): ip is string => Boolean(ip && typeof ip === "string"))
            ));
            const [ovRows, recentWirelessAps, ipMacRows] = await Promise.all([
                prisma.crawlerDeviceOverride.findMany().catch(() => []),
                prisma.crawlerIpSighting.findMany({
                    where: {
                        recordType: "WIRELESS",
                        seenAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) },
                        accessSwitch: { not: null }
                    },
                    distinct: ["accessSwitch"],
                    select: { accessSwitch: true }
                }).catch(() => []),
                deviceMgmtIps.length > 0
                    ? prisma.crawlerIpSighting.findMany({
                        where: {
                            ipAddress: { in: deviceMgmtIps },
                            macAddress: { not: null }
                        },
                        orderBy: { seenAt: "desc" },
                        select: { ipAddress: true, macAddress: true }
                    }).catch(() => [])
                    : Promise.resolve([])
            ]);
            overrides = ovRows;
            for (const row of recentWirelessAps) {
                if (row.accessSwitch) activeApNames.add(row.accessSwitch.trim().toLowerCase());
            }
            for (const row of ipMacRows as any[]) {
                if (row.ipAddress && row.macAddress && !mgmtMacByIp.has(row.ipAddress)) {
                    mgmtMacByIp.set(row.ipAddress, row.macAddress);
                }
            }
            // Also include live Aruba AP directory written every 30m by sync-wlc-clients
            const apDirPath = path.join(process.cwd(), "services", "crawler", "data", "ap-mac-directory.json");
            if (fs.existsSync(apDirPath)) {
                const rawDir = JSON.parse(fs.readFileSync(apDirPath, "utf-8"));
                const entries = Array.isArray(rawDir?.aps) ? rawDir.aps : (Array.isArray(rawDir) ? rawDir : Object.values(rawDir || {}));
                for (const entry of entries as any[]) {
                    const n = String(entry?.apName || entry?.name || "").trim().toLowerCase();
                    if (n) activeApNames.add(n);
                }
            }
        } catch (e) {
            console.warn("Could not query crawler overrides / AP directory:", e);
        }
        const overrideMap = new Map<string, any>();
        for (const ov of overrides) {
            if (ov?.hostname) {
                overrideMap.set(ov.hostname.toLowerCase(), ov);
            }
        }

        const latestVerifiedMap = new Map<string, string>();
        if (isMaster) {
            masterVerifiedMap.forEach((v, k) => latestVerifiedMap.set(k, v));
        } else {
            for (const record of historicalSuccesses) {
                if (record?.hostname && !latestVerifiedMap.has(record.hostname)) {
                    const ts = record.snapshot?.timestamp || record.createdAt;
                    latestVerifiedMap.set(record.hostname, ts ? ts.toISOString() : record.createdAt.toISOString());
                }
            }
        }

        const enrichedDevices = devices.map(d => {
            let lastVerifiedAt: string | null = null;
            if (d.status === "REACHABLE") {
                const ts = isMaster ? (d.snapshot?.timestamp || d.createdAt) : (snapshot.timestamp || d.createdAt);
                lastVerifiedAt = ts ? new Date(ts).toISOString() : new Date().toISOString();
            } else if (latestVerifiedMap.has(d.hostname)) {
                lastVerifiedAt = latestVerifiedMap.get(d.hostname)!;
            }

            const canon = (d.hostname || "").split(".")[0].split("(")[0].trim().toLowerCase();
            const ip = (d.ipAddress || "").trim();
            const cdpPlatform = d.platform || cdpPlatformMap.get(canon) || (ip ? cdpPlatformMap.get(ip) : null) || null;
            const cdpPort = cdpPortMap.get(canon) || (ip ? cdpPortMap.get(ip) : null) || null;
            const peerDesc = cdpDescMap.get(canon) || (ip ? cdpDescMap.get(ip) : null) || null;
            const override = overrideMap.get(canon) || (ip ? overrideMap.get(ip) : null);
            const histVerified = historicalVerifiedMap.get(canon) || (ip ? historicalVerifiedMap.get(ip) : null);

            let site = override?.siteOverride ? String(override.siteOverride).trim().toUpperCase() : d.site;
            let idf = override?.idfOverride ? String(override.idfOverride).trim().toUpperCase() : d.idf;
            let role = override?.roleOverride || d.role;
            let isMultiCloset = false;
            let flaggedForInvestigation = false;
            let investigationReason: string | null = null;
            let discoveredClosets: Array<{ site: string; idf: string; discoveringSwitches: string[] }> = [];

            // Precedence for resolving site and IDF:
            // 1. Explicit user override in CrawlerDeviceOverride (Locked)
            // 2. If unverified boundary neighbor at ANY hop, but device was previously verified REACHABLE at known site/IDF -> Lock to verified historical location!
            // 3. Fallback to discovered closet only for completely new / unknown devices
            if (d.status !== "REACHABLE" && !override?.siteOverride && !override?.idfOverride) {
                if (histVerified?.site) {
                    // Lock to known verified historical location - permanently prevent dancing switches!
                    site = histVerified.site.toUpperCase();
                    idf = histVerified.idf ? histVerified.idf.toUpperCase() : idf;
                    role = histVerified.role || role;
                    isMultiCloset = false;
                    flaggedForInvestigation = false;
                } else {
                    const neighborClosets = [
                        ...(discoveringClosetsMap.get(canon) || []),
                        ...(ip ? (discoveringClosetsMap.get(ip) || []) : [])
                    ];

                    if (neighborClosets.length > 0) {
                        const uniqueClosetMap = new Map<string, { site: string; idf: string; discoveringSwitches: string[] }>();
                        for (const nc of neighborClosets) {
                            const key = `${nc.site}::${nc.idf}`;
                            if (!uniqueClosetMap.has(key)) {
                                uniqueClosetMap.set(key, {
                                    site: nc.site,
                                    idf: nc.idf,
                                    discoveringSwitches: [nc.discoveringHostname]
                                });
                            } else {
                                const entry = uniqueClosetMap.get(key)!;
                                if (!entry.discoveringSwitches.includes(nc.discoveringHostname)) {
                                    entry.discoveringSwitches.push(nc.discoveringHostname);
                                }
                            }
                        }

                        discoveredClosets = Array.from(uniqueClosetMap.values());

                        if (discoveredClosets.length === 1) {
                            // Inherit discovering neighbor's site and IDF - avoid creating phantom sites/IDFs
                            site = discoveredClosets[0].site;
                            idf = discoveredClosets[0].idf;
                            isMultiCloset = false;
                            flaggedForInvestigation = false;
                        } else if (discoveredClosets.length > 1) {
                            // Multi-closet conflict! Discovered across multiple distinct closets
                            isMultiCloset = true;
                            flaggedForInvestigation = true;
                            site = discoveredClosets[0].site;
                            idf = discoveredClosets[0].idf;
                            const closetSummary = discoveredClosets.map(c => `${c.site}/${c.idf} (via ${c.discoveringSwitches.join(', ')})`).join(' and ');
                            investigationReason = `Multi-closet conflict: Discovered by neighbors in multiple closets (${closetSummary}). Unverified device cannot be authoritatively placed into a single closet.`;
                        }
                    }
                }
            }

            // Correlate AP identity & live status against 30-min Aruba/Cisco/Meraki wireless telemetry
            const hostLower = String(d.hostname || "").trim().toLowerCase();
            const platLower = String(cdpPlatform || d.platform || "").toLowerCase();
            const matchedLiveAp = activeApNames.has(hostLower) || activeApNames.has(canon.toLowerCase());
            const looksLikeAp = matchedLiveAp
                || role === "Access Point"
                || /(?:^|[-_])(?:ap|mr\d{2}|505|515|535|555|615|635|655|305|315|325|335)(?:$|[-_])/i.test(hostLower)
                || /^[0-9a-f]{2}(?::[0-9a-f]{2}){5}-/i.test(hostLower)
                || /(?:aruba|aironet|access point|ap-cos|meraki mr)/i.test(platLower);

            let effectiveStatus = d.status;
            let effectiveFailureReason = (d as any).failureReason ?? null;
            if (looksLikeAp) {
                role = override?.roleOverride || "Access Point";
                if (matchedLiveAp && effectiveStatus !== "REACHABLE") {
                    effectiveStatus = "REACHABLE";
                    effectiveFailureReason = null;
                }
            }

            // Resolve primary device MAC from interfaces (mgmt SVI / first physical) or IPAM ARP table
            let resolvedMac: string | null = (d as any).macAddress || null;
            if (!resolvedMac) {
                let parsedIntfs: Record<string, any> = {};
                try {
                    parsedIntfs = typeof d.interfaces === "string" ? JSON.parse(d.interfaces) : (d.interfaces || {});
                } catch {}
                const intfVals = Object.values<any>(parsedIntfs || {});
                const mgmtIntf = d.ipAddress ? intfVals.find(i => i?.ip_address === d.ipAddress && (i?.mac_address || i?.macAddress)) : null;
                const anyIntf = intfVals.find(i => i?.mac_address || i?.macAddress);
                resolvedMac = mgmtIntf?.mac_address || mgmtIntf?.macAddress || anyIntf?.mac_address || anyIntf?.macAddress || (d.ipAddress ? (mgmtMacByIp.get(d.ipAddress) || null) : null);
            }

            return {
                ...d,
                macAddress: resolvedMac,
                status: effectiveStatus,
                failureReason: effectiveFailureReason,
                isAp: looksLikeAp,
                apLiveVerified: matchedLiveAp,
                site,
                idf,
                role,
                isMultiCloset,
                flaggedForInvestigation,
                investigationReason,
                discoveredClosets,
                platform: cdpPlatform,
                discoveredPort: (d as any).discoveredPort || cdpPort || null,
                peerInterfaceDescription: peerDesc,
                lastVerifiedAt,
                tag: override?.tag || null,
                isVendorManaged: override?.tag === "VENDOR_MANAGED",
                isIgnored: override?.tag === "IGNORED",
                isCustomOverride: Boolean(override?.siteOverride || override?.idfOverride || override?.roleOverride || override?.credentialProfile || override?.protocolOverride),
                siteOverride: override?.siteOverride || null,
                idfOverride: override?.idfOverride || null,
                roleOverride: override?.roleOverride || null,
                credentialProfile: override?.credentialProfile || null,
                protocolOverride: override?.protocolOverride || (d as any).protocol || null,
                portOverride: override?.portOverride || null,
                overrideReason: override?.reason || null,
                excludeFromTopology: override ? override.excludeFromTopology : false,
                excludeFromFailures: override ? override.excludeFromFailures : false,
                excludeFromCrawl: override ? Boolean(override.excludeFromCrawl) : false
            };
        });

        // Filter Wireless APs out of Topology Map & Site Manager (AP->Switchport data remains in switch cdpNeighbors & Wireless Monitor)
        const apHostSet = new Set<string>();
        const filteredDevices = enrichedDevices.filter((dev: any) => {
            if (dev.isAp) {
                if (dev.hostname) apHostSet.add(String(dev.hostname).toLowerCase());
                return false;
            }
            return true;
        });

        const rawLinks = links || snapshot.links || [];
        const filteredLinks = rawLinks.filter((l: any) => {
            const src = String(l.sourceHostname || l.source || "").toLowerCase();
            const dst = String(l.targetHostname || l.target || "").toLowerCase();
            return !apHostSet.has(src) && !apHostSet.has(dst);
        });

        // Collect unique sites & subnets from filteredDevices (eliminating phantom AP sites like 2N-)
        const sites = new Set<string>();
        const subnets = new Set<string>();

        for (const dev of filteredDevices) {
            if (dev.site) sites.add(dev.site);
            let intfs: Record<string, any> = {};
            try {
                intfs = typeof dev.interfaces === "string" ? JSON.parse(dev.interfaces) : (dev.interfaces || {});
            } catch {
                intfs = {};
            }
            if (intfs && typeof intfs === "object") {
                for (const intf of Object.values<any>(intfs)) {
                    if (intf && intf.ip_address && intf.cidr) {
                        subnets.add(`${intf.ip_address}${intf.cidr}`);
                    }
                }
            }
        }

        const responseData = {
            metadata: {
                id: snapshot.id,
                snapshotNumber: snapshot.snapshotNumber,
                timestamp: snapshot.timestamp,
                seedDevices: snapshot.seedDevices,
                totalDiscovered: snapshot.totalDiscovered,
                totalReachable: snapshot.totalReachable,
                totalUnreachable: snapshot.totalUnreachable,
                durationSeconds: snapshot.durationSeconds,
                crawlProfile: snapshot.crawlProfile,
                maxHops: snapshot.maxHops,
                reseedFrontier: snapshot.reseedFrontier || [],
            },
            summary: {
                totalDevices: filteredDevices.length,
                reachable: filteredDevices.filter((d: any) => d.status === "REACHABLE").length,
                unreachable: filteredDevices.filter((d: any) => d.status !== "REACHABLE" && !d.excludeFromFailures).length,
                routers,
                l3Switches,
                l2Switches,
                totalLinks: filteredLinks.length,
                siteCount: sites.size,
                sites: Array.from(sites).sort(),
                subnetCount: subnets.size
            },
            siteDirectory,
            folders: snapshotFolders,
            devices: filteredDevices,
            links: filteredLinks
        };

        setCachedSnapshot(cleanId, responseData);
        if (isMaster) {
            setCachedSnapshot("master", responseData);
        }

        return NextResponse.json(responseData, {
            headers: {
                "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
                "X-Crawler-Cache": "MISS"
            }
        });
    } catch (error: any) {
        console.error("Failed to fetch snapshot details:", error);
        return NextResponse.json({ error: error?.message || "Internal Server Error" }, { status: 500 });
    }
}
