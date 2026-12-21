import {
    SiteMetadataLookup,
    getCanonicalHostname,
    parseDeviceSiteAndIdf,
    parseFloorFromIdf,
    detectSwitchStack
} from "@/components/crawler/TopologyGraph";

export type MapScope =
    | { level: "enterprise" }
    | { level: "group"; groupKey: string; label: string }
    | { level: "site"; siteCode: string; parentGroupKey?: string; parentGroupLabel?: string }
    | { level: "idf"; siteCode: string; idfCode: string; parentGroupKey?: string; parentGroupLabel?: string }
    | { level: "switch"; hostname: string; siteCode?: string; idfCode?: string; parentGroupKey?: string; parentGroupLabel?: string };

export type DetailDensity = "auto" | "high" | "operational" | "engineering";
export type ResolvedDetailDensity = "high" | "operational" | "engineering";

export interface MemberPhysicalLink {
    sourceDevice: string;
    sourceInterface: string;
    sourceIp: string | null;
    targetDevice: string;
    targetInterface: string;
    targetIp: string | null;
    linkType: string;
    status: string;
    speedMbps: number;
    speedLabel: string;
}

export interface AtlasNode {
    id: string;
    kind: "group" | "site" | "idf" | "switch" | "peer";
    label: string;
    sublabel: string;
    x: number;
    y: number;
    width: number;
    height: number;
    isHub?: boolean;
    isRemoteWan?: boolean;
    isPeerAnchor?: boolean;
    isAp?: boolean;
    drillTarget?: MapScope;
    // Summary stats
    siteCount: number;
    closetCount: number;
    switchCount: number;
    reachableCount: number;
    unreachableCount: number;
    warningCount: number; // telnet / legacy ssh / auth issues
    role?: string;
    ipAddress?: string;
    model?: string;
    osVersion?: string;
    stackSize?: number;
    floorNum?: number;
    floorLabel?: string;
    rawDevice?: any;
}

export interface AtlasEdge {
    id: string;
    sourceId: string;
    targetId: string;
    linkCount: number;
    totalSpeedMbps: number;
    totalSpeedLabel: string;
    dominantSpeedTier: "100g" | "40g" | "25g" | "10g" | "1g" | "unknown";
    hasL3: boolean;
    hasPortChannel: boolean;
    hasDown: boolean;
    summaryLabel: string;
    members: MemberPhysicalLink[];
}

export interface ScopedAtlasGraph {
    scope: MapScope;
    scopeKey: string;
    resolvedDetail: ResolvedDetailDensity;
    breadcrumbs: Array<{ label: string; scope: MapScope }>;
    nodes: AtlasNode[];
    edges: AtlasEdge[];
    stats: {
        nodesCount: number;
        peersCount: number;
        linksCount: number;
        physicalLinksCount: number;
    };
}

/**
 * Parse link speed in Mbps from Cisco interface name and/or crawled interface object.
 */
export function parseInterfaceSpeedMbps(intfName?: string | null, intfObj?: any): number {
    // 1. Check explicit crawled speed string (e.g. "10000Mb/s", "25Gb/s", "1000", "100Gb/s")
    const rawSpeed = intfObj?.speed ? String(intfObj.speed).trim().toLowerCase() : "";
    if (rawSpeed && rawSpeed !== "auto" && rawSpeed !== "unknown") {
        const gMatch = rawSpeed.match(/(\d+(?:\.\d+)?)\s*g/);
        if (gMatch) return Math.round(parseFloat(gMatch[1]) * 1000);
        const mMatch = rawSpeed.match(/(\d+(?:\.\d+)?)\s*m/);
        if (mMatch) return Math.round(parseFloat(mMatch[1]));
        const numOnly = rawSpeed.match(/^(\d+)$/);
        if (numOnly) {
            const val = parseInt(numOnly[1], 10);
            if (val > 0 && val <= 400000) return val;
        }
    }

    // 2. Infer from Cisco interface naming prefix
    const n = String(intfName || "").trim().toLowerCase();
    if (/^(hundredg|hu|fh|fourhundredg)/.test(n)) return 100000;
    if (/^(fortyg|fo)/.test(n)) return 40000;
    if (/^(twentyfiveg|twe)/.test(n)) return 25000;
    if (/^(teng|te)/.test(n)) return 10000;
    if (/^(fiveg|fi)/.test(n)) return 5000;
    if (/^(twog|two)/.test(n)) return 2500;
    if (/^(gig|gi|eth)/.test(n)) return 1000;
    if (/^(fast|fa)/.test(n)) return 100;
    return 0;
}

export function formatSpeedMbps(mbps: number): string {
    if (!mbps || mbps <= 0) return "";
    if (mbps >= 1000) {
        const g = mbps / 1000;
        return Number.isInteger(g) ? `${g}G` : `${g.toFixed(1)}G`;
    }
    return `${mbps}M`;
}

export function getSpeedTier(mbps: number): AtlasEdge["dominantSpeedTier"] {
    if (mbps >= 100000) return "100g";
    if (mbps >= 40000) return "40g";
    if (mbps >= 25000) return "25g";
    if (mbps >= 10000) return "10g";
    if (mbps > 0) return "1g";
    return "unknown";
}

export function getScopeKey(scope: MapScope): string {
    switch (scope.level) {
        case "enterprise": return "enterprise";
        case "group": return `group:${scope.groupKey}`;
        case "site": return `site:${scope.siteCode}`;
        case "idf": return `idf:${scope.siteCode}:${scope.idfCode}`;
        case "switch": return `switch:${scope.hostname}`;
    }
}

export function resolveDetailDensity(scope: MapScope, density: DetailDensity): ResolvedDetailDensity {
    if (density !== "auto") return density;
    if (scope.level === "enterprise" || scope.level === "group") return "high";
    if (scope.level === "site" || scope.level === "idf") return "operational";
    return "engineering";
}

function getInterfaceObj(dev: any, intfName: string): any {
    if (!dev?.interfaces || !intfName) return null;
    const intfs = typeof dev.interfaces === "string"
        ? (() => { try { return JSON.parse(dev.interfaces); } catch { return {}; } })()
        : dev.interfaces;
    if (!intfs || typeof intfs !== "object") return null;
    if (intfs[intfName]) return intfs[intfName];
    const lower = intfName.toLowerCase();
    for (const [k, v] of Object.entries(intfs)) {
        if (k.toLowerCase() === lower) return v;
    }
    return null;
}

function hasHygieneWarning(dev: any): boolean {
    if (!dev) return false;
    if (dev.status && dev.status !== "REACHABLE" && dev.status !== "UNVERIFIED") return true;
    if (dev.protocol === "telnet" || dev.telnetDetected) return true;
    if (dev.isLegacySsh) return true;
    return false;
}

/**
 * Resolve every device's canonical site, IDF, and smart neighbor-aware Group:
 * - Explicit Site Directory folderPath ALWAYS wins (so fixing/categorizing a site immediately places it in its real group).
 * - Unassigned sites inspect their connected neighbor links (and discoveredVia parent) to attach as
 *   "Remote WAN (<Parent Group>)" off the exact hub/group they actually connect to (e.g. Campus vs Cape).
 */
export function buildScopedAtlasGraph(
    rawDevices: any[],
    rawLinks: any[],
    siteDirectory: Record<string, SiteMetadataLookup> = {},
    scope: MapScope,
    detailDensity: DetailDensity = "auto",
    customOffsets: Record<string, { dx: number; dy: number }> = {}
): ScopedAtlasGraph {
    const resolvedDetail = resolveDetailDensity(scope, detailDensity);

    // 1. Deduplicate active non-vendor devices
    const deviceByCanon = new Map<string, any>();
    const canonByLower = new Map<string, string>();
    for (const d of rawDevices) {
        if (d.excludeFromTopology || d.isVendorManaged || d.tag === "VENDOR_MANAGED") continue;
        const canon = getCanonicalHostname(d.hostname || d.ipAddress || "");
        if (!canon) continue;
        const lower = canon.toLowerCase();
        if (!deviceByCanon.has(canon)) {
            const { site, idf } = parseDeviceSiteAndIdf(d.hostname, d.siteOverride || d.site, d.idfOverride || d.idf);
            deviceByCanon.set(canon, { ...d, canonicalHostname: canon, _site: site, _idf: idf });
            canonByLower.set(lower, canon);
        }
    }
    const devices = Array.from(deviceByCanon.values());

    // 2. Build normalized physical links with inferred speeds
    const physicalLinks: MemberPhysicalLink[] = [];
    const seenLinkPairs = new Set<string>();
    const siteNeighborCounts = new Map<string, Map<string, number>>();

    const addSiteAdj = (sA: string, sB: string) => {
        if (sA === sB) return;
        if (!siteNeighborCounts.has(sA)) siteNeighborCounts.set(sA, new Map());
        if (!siteNeighborCounts.has(sB)) siteNeighborCounts.set(sB, new Map());
        siteNeighborCounts.get(sA)!.set(sB, (siteNeighborCounts.get(sA)!.get(sB) || 0) + 1);
        siteNeighborCounts.get(sB)!.set(sA, (siteNeighborCounts.get(sB)!.get(sA) || 0) + 1);
    };

    for (const l of rawLinks) {
        const srcLower = getCanonicalHostname(l.sourceDevice || "").toLowerCase();
        const dstLower = getCanonicalHostname(l.targetDevice || "").toLowerCase();
        const srcCanon = canonByLower.get(srcLower);
        const dstCanon = canonByLower.get(dstLower);
        if (!srcCanon || !dstCanon || srcCanon === dstCanon) continue;

        const srcIntf = l.sourceInterface || "unknown";
        const dstIntf = l.targetInterface || "unknown";
        const pairKey = [`${srcCanon}:${srcIntf.toLowerCase()}`, `${dstCanon}:${dstIntf.toLowerCase()}`].sort().join("<->");
        if (seenLinkPairs.has(pairKey)) continue;
        seenLinkPairs.add(pairKey);

        const srcDev = deviceByCanon.get(srcCanon)!;
        const dstDev = deviceByCanon.get(dstCanon)!;
        const srcSpeed = parseInterfaceSpeedMbps(srcIntf, getInterfaceObj(srcDev, srcIntf));
        const dstSpeed = parseInterfaceSpeedMbps(dstIntf, getInterfaceObj(dstDev, dstIntf));
        const speedMbps = Math.max(srcSpeed, dstSpeed);

        physicalLinks.push({
            sourceDevice: srcCanon,
            sourceInterface: srcIntf,
            sourceIp: l.sourceIp || null,
            targetDevice: dstCanon,
            targetInterface: dstIntf,
            targetIp: l.targetIp || null,
            linkType: l.linkType || "L2_TRUNK",
            status: l.status || "UP",
            speedMbps,
            speedLabel: formatSpeedMbps(speedMbps)
        });

        addSiteAdj(srcDev._site, dstDev._site);
    }

    // Also use discoveredVia parent for sites that don't yet have explicit CrawlLink edges (e.g. EIGRP-only branches)
    for (const dev of devices) {
        if (!dev.discoveredVia) continue;
        const parentToken = String(dev.discoveredVia).split(/[\s(:]/)[0].trim().toLowerCase();
        const parentCanon = canonByLower.get(parentToken);
        if (parentCanon) {
            const parentDev = deviceByCanon.get(parentCanon);
            if (parentDev && parentDev._site !== dev._site) {
                addSiteAdj(dev._site, parentDev._site);
                // Synthesize a logical EIGRP/discovered link if no physical link exists between these two devices
                const pairKey = [`${parentCanon}:discovered`, `${dev.canonicalHostname}:uplink`].sort().join("<->");
                const hasExisting = physicalLinks.some(
                    pl => (pl.sourceDevice === parentCanon && pl.targetDevice === dev.canonicalHostname) ||
                          (pl.targetDevice === parentCanon && pl.sourceDevice === dev.canonicalHostname)
                );
                if (!hasExisting && !seenLinkPairs.has(pairKey)) {
                    seenLinkPairs.add(pairKey);
                    physicalLinks.push({
                        sourceDevice: parentCanon,
                        sourceInterface: "WAN/EIGRP",
                        sourceIp: parentDev.ipAddress || null,
                        targetDevice: dev.canonicalHostname,
                        targetInterface: "Uplink",
                        targetIp: dev.ipAddress || null,
                        linkType: "L3_ROUTED",
                        status: dev.status === "REACHABLE" ? "UP" : "DOWN",
                        speedMbps: 1000,
                        speedLabel: "1G"
                    });
                }
            }
        }
    }

    // 3. Assign every Site to an authoritative Group (or neighbor-aware "Remote WAN (<Parent Group>)")
    const siteExplicitGroup = new Map<string, string>();
    const allSitesSet = new Set<string>();
    for (const dev of devices) {
        allSitesSet.add(dev._site);
        const meta = siteDirectory[dev._site] || siteDirectory[dev._site.toUpperCase()];
        const fp = meta?.folderPath?.trim();
        if (fp) {
            // Top-level group name
            siteExplicitGroup.set(dev._site, fp.split("/")[0].trim());
        }
    }

    const siteToGroup = new Map<string, { groupKey: string; groupLabel: string; isRemoteWan: boolean; parentGroup?: string }>();
    for (const sCode of allSitesSet) {
        const explicit = siteExplicitGroup.get(sCode);
        if (explicit) {
            siteToGroup.set(sCode, { groupKey: explicit, groupLabel: explicit, isRemoteWan: false });
        }
    }

    // Resolve Unassigned sites via BFS/neighbor votes to their real upstream categorized Group
    const unassignedSites = Array.from(allSitesSet).filter(s => !siteToGroup.has(s));
    for (const sCode of unassignedSites) {
        // BFS up to 3 site hops to find nearest categorized parent group
        const visited = new Set<string>([sCode]);
        const queue: Array<{ s: string; dist: number }> = [{ s: sCode, dist: 0 }];
        const groupVotes = new Map<string, number>();

        while (queue.length > 0) {
            const { s, dist } = queue.shift()!;
            if (dist >= 3) continue;
            const nbrs = siteNeighborCounts.get(s);
            if (!nbrs) continue;
            for (const [nb, weight] of nbrs.entries()) {
                const nbGroup = siteExplicitGroup.get(nb);
                if (nbGroup) {
                    const score = weight * (4 - dist);
                    groupVotes.set(nbGroup, (groupVotes.get(nbGroup) || 0) + score);
                } else if (!visited.has(nb)) {
                    visited.add(nb);
                    queue.push({ s: nb, dist: dist + 1 });
                }
            }
        }

        if (groupVotes.size > 0) {
            const bestParent = Array.from(groupVotes.entries()).sort((a, b) => b[1] - a[1])[0][0];
            siteToGroup.set(sCode, {
                groupKey: `WAN:${bestParent}`,
                groupLabel: `Remote WAN (${bestParent})`,
                isRemoteWan: true,
                parentGroup: bestParent
            });
        } else {
            siteToGroup.set(sCode, {
                groupKey: "Unassigned",
                groupLabel: "Unassigned (Isolated)",
                isRemoteWan: true
            });
        }
    }

    // Attach resolved group info onto each device
    for (const dev of devices) {
        const g = siteToGroup.get(dev._site) || { groupKey: "Unassigned", groupLabel: "Unassigned (Isolated)", isRemoteWan: true };
        dev._groupKey = g.groupKey;
        dev._groupLabel = g.groupLabel;
        dev._isRemoteWan = g.isRemoteWan;
    }

    // Helper: aggregate physical links between container IDs
    const aggregateEdges = (
        linksToMap: MemberPhysicalLink[],
        mapDeviceToContainerId: (canonHost: string) => string | null
    ): AtlasEdge[] => {
        const bundleMap = new Map<string, { src: string; dst: string; members: MemberPhysicalLink[] }>();
        for (const pl of linksToMap) {
            const cA = mapDeviceToContainerId(pl.sourceDevice);
            const cB = mapDeviceToContainerId(pl.targetDevice);
            if (!cA || !cB || cA === cB) continue;
            const [src, dst] = [cA, cB].sort();
            const key = `${src}__${dst}`;
            if (!bundleMap.has(key)) bundleMap.set(key, { src, dst, members: [] });
            bundleMap.get(key)!.members.push(pl);
        }

        const edges: AtlasEdge[] = [];
        for (const [key, b] of bundleMap.entries()) {
            let totalSpeed = 0;
            let maxSingleSpeed = 0;
            let hasL3 = false;
            let hasPo = false;
            let hasDown = false;
            for (const m of b.members) {
                totalSpeed += m.speedMbps;
                if (m.speedMbps > maxSingleSpeed) maxSingleSpeed = m.speedMbps;
                if (m.linkType === "L3_ROUTED") hasL3 = true;
                if (m.linkType === "PORT_CHANNEL") hasPo = true;
                if (m.status === "DOWN") hasDown = true;
            }
            const totalLabel = formatSpeedMbps(totalSpeed);
            const tier = getSpeedTier(maxSingleSpeed || totalSpeed);

            let summaryLabel = "";
            if (resolvedDetail === "high") {
                summaryLabel = totalLabel
                    ? (b.members.length > 1 ? `${totalLabel} (${b.members.length})` : totalLabel)
                    : `${b.members.length} link${b.members.length === 1 ? "" : "s"}`;
            } else if (resolvedDetail === "operational") {
                const typeTag = hasPo ? "LAG" : hasL3 ? "L3" : "Trunk";
                summaryLabel = totalLabel
                    ? `${b.members.length}× • ${totalLabel} ${typeTag}`
                    : `${b.members.length} ${typeTag}`;
            } else {
                // Engineering: show exact ports for 1 link, or compact port summary for multi-link
                if (b.members.length === 1) {
                    const m = b.members[0];
                    const shortS = m.sourceInterface.replace(/GigabitEthernet/i, "Gi").replace(/TenGigabitEthernet/i, "Te").replace(/TwentyFiveGigE/i, "Twe").replace(/FortyGigabitEthernet/i, "Fo").replace(/HundredGigE/i, "Hu");
                    const shortD = m.targetInterface.replace(/GigabitEthernet/i, "Gi").replace(/TenGigabitEthernet/i, "Te").replace(/TwentyFiveGigE/i, "Twe").replace(/FortyGigabitEthernet/i, "Fo").replace(/HundredGigE/i, "Hu");
                    summaryLabel = `${shortS} ↔ ${shortD}${m.speedLabel ? ` (${m.speedLabel})` : ""}`;
                } else {
                    summaryLabel = `${b.members.length} links • ${totalLabel || "Multi-Port"} (click)`;
                }
            }

            edges.push({
                id: key,
                sourceId: b.src,
                targetId: b.dst,
                linkCount: b.members.length,
                totalSpeedMbps: totalSpeed,
                totalSpeedLabel: totalLabel,
                dominantSpeedTier: tier,
                hasL3,
                hasPortChannel: hasPo,
                hasDown,
                summaryLabel,
                members: b.members
            });
        }
        return edges;
    };

    const nodes: AtlasNode[] = [];
    let edges: AtlasEdge[] = [];
    const breadcrumbs: Array<{ label: string; scope: MapScope }> = [
        { label: "Enterprise", scope: { level: "enterprise" } }
    ];

    // =========================================================================
    // LEVEL 0: ENTERPRISE OVERVIEW (Groups + Neighbor-Aware Remote WAN Groups)
    // =========================================================================
    if (scope.level === "enterprise") {
        const groupDevs = new Map<string, any[]>();
        for (const d of devices) {
            if (!groupDevs.has(d._groupKey)) groupDevs.set(d._groupKey, []);
            groupDevs.get(d._groupKey)!.push(d);
        }

        const primaryGroups: AtlasNode[] = [];
        const remoteGroups: AtlasNode[] = [];

        for (const [gKey, gDevices] of groupDevs.entries()) {
            const sites = new Set(gDevices.map(d => d._site));
            const closets = new Set(gDevices.map(d => `${d._site}:${d._idf}`));
            const reachable = gDevices.filter(d => d.status === "REACHABLE").length;
            const warnings = gDevices.filter(hasHygieneWarning).length;
            const isRemote = Boolean(gDevices[0]?._isRemoteWan);
            const label = gDevices[0]?._groupLabel || gKey;
            const isCore = gKey.toLowerCase() === "campus" || sites.has("KEL");

            const node: AtlasNode = {
                id: `group:${gKey}`,
                kind: "group",
                label,
                sublabel: `${sites.size} site${sites.size === 1 ? "" : "s"} • ${gDevices.length} switches`,
                x: 0,
                y: 0,
                width: isCore ? 260 : 230,
                height: 102,
                isHub: isCore,
                isRemoteWan: isRemote,
                drillTarget: { level: "group", groupKey: gKey, label },
                siteCount: sites.size,
                closetCount: closets.size,
                switchCount: gDevices.length,
                reachableCount: reachable,
                unreachableCount: gDevices.length - reachable,
                warningCount: warnings
            };

            if (isRemote) remoteGroups.push(node);
            else primaryGroups.push(node);
        }

        // Deterministic radial layout: Core group (Campus) in center, other primary groups in inner ring, Remote WAN groups in outer ring near their parent
        primaryGroups.sort((a, b) => (b.isHub ? 1 : 0) - (a.isHub ? 1 : 0) || b.switchCount - a.switchCount);
        const centerX = 560;
        const centerY = 300;
        const groupPositions = new Map<string, { x: number; y: number }>();

        primaryGroups.forEach((n, idx) => {
            if (idx === 0) {
                n.x = centerX - n.width / 2;
                n.y = centerY - n.height / 2;
            } else {
                const ringCount = Math.max(primaryGroups.length - 1, 1);
                const angle = ((idx - 1) / ringCount) * Math.PI * 2 - Math.PI / 4;
                n.x = Math.round(centerX + Math.cos(angle) * 390 - n.width / 2);
                n.y = Math.round(centerY + Math.sin(angle) * 230 - n.height / 2);
            }
            groupPositions.set(n.id.replace("group:", ""), { x: n.x + n.width / 2, y: n.y + n.height / 2 });
            nodes.push(n);
        });

        remoteGroups.forEach((n, idx) => {
            const gKey = n.id.replace("group:", "");
            const parentKey = gKey.startsWith("WAN:") ? gKey.slice(4) : null;
            const parentPos = parentKey ? groupPositions.get(parentKey) : null;
            if (parentPos) {
                const dx = parentPos.x - centerX;
                const dy = parentPos.y - centerY;
                const angle = Math.abs(dx) < 20 && Math.abs(dy) < 20
                    ? Math.PI / 2 + idx * 0.45
                    : Math.atan2(dy, dx);
                n.x = Math.round(parentPos.x + Math.cos(angle) * 290 - n.width / 2);
                n.y = Math.round(parentPos.y + Math.sin(angle) * 195 - n.height / 2);
            } else {
                n.x = Math.round(centerX - 300 + idx * 270);
                n.y = centerY + 340;
            }
            nodes.push(n);
        });

        edges = aggregateEdges(physicalLinks, (canon) => {
            const d = deviceByCanon.get(canon);
            return d ? `group:${d._groupKey}` : null;
        });
    }

    // =========================================================================
    // LEVEL 1: GROUP VIEW (Sites inside Group + Connected External Group Peers)
    // =========================================================================
    else if (scope.level === "group") {
        breadcrumbs.push({ label: scope.label, scope });
        const inGroup = devices.filter(d => d._groupKey === scope.groupKey);
        const siteDevs = new Map<string, any[]>();
        for (const d of inGroup) {
            if (!siteDevs.has(d._site)) siteDevs.set(d._site, []);
            siteDevs.get(d._site)!.push(d);
        }

        const siteNodes: AtlasNode[] = [];
        for (const [sCode, sDevices] of siteDevs.entries()) {
            const meta = siteDirectory[sCode] || siteDirectory[sCode.toUpperCase()];
            const closets = new Set(sDevices.map(d => d._idf));
            const reachable = sDevices.filter(d => d.status === "REACHABLE").length;
            const warnings = sDevices.filter(hasHygieneWarning).length;
            const isHub = Boolean(meta?.isHub) || ["KEL", "CRM", "WDC", "RDG", "VMM"].includes(sCode);

            siteNodes.push({
                id: `site:${sCode}`,
                kind: "site",
                label: sCode,
                sublabel: meta?.name && meta.name !== sCode ? meta.name : `${closets.size} closet${closets.size === 1 ? "" : "s"} • ${sDevices.length} sw`,
                x: 0,
                y: 0,
                width: isHub ? 240 : 210,
                height: 94,
                isHub,
                drillTarget: { level: "site", siteCode: sCode, parentGroupKey: scope.groupKey, parentGroupLabel: scope.label },
                siteCount: 1,
                closetCount: closets.size,
                switchCount: sDevices.length,
                reachableCount: reachable,
                unreachableCount: sDevices.length - reachable,
                warningCount: warnings
            });
        }

        // Hub first, then by switch count; arrange in clean grid (hub centered on top row if <= 10, else balanced grid)
        siteNodes.sort((a, b) => (b.isHub ? 1 : 0) - (a.isHub ? 1 : 0) || b.switchCount - a.switchCount || a.label.localeCompare(b.label));
        const cols = Math.min(Math.max(Math.ceil(Math.sqrt(siteNodes.length)), 2), 5);
        siteNodes.forEach((n, idx) => {
            const col = idx % cols;
            const row = Math.floor(idx / cols);
            n.x = 120 + col * 265;
            n.y = 140 + row * 155;
            nodes.push(n);
        });

        // Discover external peer Groups connected to any switch in this Group
        const peerGroups = new Map<string, { label: string; count: number }>();
        const inGroupSet = new Set(inGroup.map(d => d.canonicalHostname));
        for (const pl of physicalLinks) {
            const srcIn = inGroupSet.has(pl.sourceDevice);
            const dstIn = inGroupSet.has(pl.targetDevice);
            if (srcIn === dstIn) continue;
            const other = deviceByCanon.get(srcIn ? pl.targetDevice : pl.sourceDevice);
            if (!other || other._groupKey === scope.groupKey) continue;
            if (!peerGroups.has(other._groupKey)) {
                peerGroups.set(other._groupKey, { label: other._groupLabel, count: 0 });
            }
            peerGroups.get(other._groupKey)!.count++;
        }

        const peerList = Array.from(peerGroups.entries());
        const rightEdgeX = 120 + cols * 265 + 70;
        peerList.forEach(([pgKey, info], idx) => {
            nodes.push({
                id: `peer-group:${pgKey}`,
                kind: "peer",
                label: `↗ ${info.label}`,
                sublabel: `${info.count} uplink${info.count === 1 ? "" : "s"} • Click to jump`,
                x: rightEdgeX,
                y: 140 + idx * 115,
                width: 210,
                height: 76,
                isPeerAnchor: true,
                drillTarget: { level: "group", groupKey: pgKey, label: info.label },
                siteCount: 0,
                closetCount: 0,
                switchCount: 0,
                reachableCount: 0,
                unreachableCount: 0,
                warningCount: 0
            });
        });

        edges = aggregateEdges(physicalLinks, (canon) => {
            const d = deviceByCanon.get(canon);
            if (!d) return null;
            if (d._groupKey === scope.groupKey) return `site:${d._site}`;
            if (peerGroups.has(d._groupKey)) return `peer-group:${d._groupKey}`;
            return null;
        });
    }

    // =========================================================================
    // LEVEL 2: SITE VIEW (Floors / Closets / IDFs + Peer Site Uplink Anchors)
    // =========================================================================
    else if (scope.level === "site") {
        const gInfo = siteToGroup.get(scope.siteCode);
        const pGroupKey = scope.parentGroupKey || gInfo?.groupKey || "Unassigned";
        const pGroupLabel = scope.parentGroupLabel || gInfo?.groupLabel || pGroupKey;
        breadcrumbs.push({ label: pGroupLabel, scope: { level: "group", groupKey: pGroupKey, label: pGroupLabel } });
        breadcrumbs.push({ label: scope.siteCode, scope });

        const inSite = devices.filter(d => d._site === scope.siteCode);
        const idfDevs = new Map<string, any[]>();
        for (const d of inSite) {
            if (!idfDevs.has(d._idf)) idfDevs.set(d._idf, []);
            idfDevs.get(d._idf)!.push(d);
        }

        const idfNodes: AtlasNode[] = [];
        for (const [idfCode, devs] of idfDevs.entries()) {
            const fInfo = parseFloorFromIdf(idfCode);
            const reachable = devs.filter(d => d.status === "REACHABLE").length;
            const warnings = devs.filter(hasHygieneWarning).length;
            const isMdf = idfCode === "MDF" || idfCode.includes("MC") || devs.some(d => d.role === "Router" || d.hostname.toLowerCase().includes("core"));

            idfNodes.push({
                id: `idf:${scope.siteCode}:${idfCode}`,
                kind: "idf",
                label: idfCode,
                sublabel: `${fInfo.floorLabel} • ${devs.length} switch${devs.length === 1 ? "" : "es"}`,
                x: 0,
                y: 0,
                width: isMdf ? 230 : 205,
                height: 92,
                isHub: isMdf,
                floorNum: fInfo.floorNum,
                floorLabel: fInfo.floorLabel,
                drillTarget: { level: "idf", siteCode: scope.siteCode, idfCode, parentGroupKey: pGroupKey, parentGroupLabel: pGroupLabel },
                siteCount: 1,
                closetCount: 1,
                switchCount: devs.length,
                reachableCount: reachable,
                unreachableCount: devs.length - reachable,
                warningCount: warnings
            });
        }

        // Stack by floor number (highest floor on top, MDF/Ground in middle, Basement at bottom)
        const floorBuckets = new Map<number, AtlasNode[]>();
        for (const n of idfNodes) {
            const fn = n.floorNum ?? 1;
            if (!floorBuckets.has(fn)) floorBuckets.set(fn, []);
            floorBuckets.get(fn)!.push(n);
        }
        const sortedFloors = Array.from(floorBuckets.keys()).sort((a, b) => b - a);
        let rowY = 120;
        let maxRowWidth = 520;
        for (const fn of sortedFloors) {
            const rowNodes = floorBuckets.get(fn)!.sort((a, b) => a.label.localeCompare(b.label));
            rowNodes.forEach((n, idx) => {
                n.x = 120 + idx * 255;
                n.y = rowY;
                nodes.push(n);
            });
            maxRowWidth = Math.max(maxRowWidth, 120 + rowNodes.length * 255);
            rowY += 145;
        }

        // Discover external Peer Sites connected to this Site
        const inSiteSet = new Set(inSite.map(d => d.canonicalHostname));
        const peerSites = new Map<string, number>();
        for (const pl of physicalLinks) {
            const srcIn = inSiteSet.has(pl.sourceDevice);
            const dstIn = inSiteSet.has(pl.targetDevice);
            if (srcIn === dstIn) continue;
            const other = deviceByCanon.get(srcIn ? pl.targetDevice : pl.sourceDevice);
            if (!other || other._site === scope.siteCode) continue;
            peerSites.set(other._site, (peerSites.get(other._site) || 0) + 1);
        }

        Array.from(peerSites.entries())
            .sort((a, b) => b[1] - a[1])
            .slice(0, 14)
            .forEach(([pSite, cnt], idx) => {
                const pMeta = siteDirectory[pSite] || siteDirectory[pSite.toUpperCase()];
                const pG = siteToGroup.get(pSite);
                nodes.push({
                    id: `peer-site:${pSite}`,
                    kind: "peer",
                    label: `↗ ${pSite}`,
                    sublabel: pMeta?.name && pMeta.name !== pSite ? `${pMeta.name} (${cnt})` : `${cnt} link${cnt === 1 ? "" : "s"}`,
                    x: maxRowWidth + 90,
                    y: 120 + idx * 96,
                    width: 210,
                    height: 72,
                    isPeerAnchor: true,
                    drillTarget: { level: "site", siteCode: pSite, parentGroupKey: pG?.groupKey, parentGroupLabel: pG?.groupLabel },
                    siteCount: 1,
                    closetCount: 0,
                    switchCount: 0,
                    reachableCount: 0,
                    unreachableCount: 0,
                    warningCount: 0
                });
            });

        edges = aggregateEdges(physicalLinks, (canon) => {
            const d = deviceByCanon.get(canon);
            if (!d) return null;
            if (d._site === scope.siteCode) return `idf:${scope.siteCode}:${d._idf}`;
            if (peerSites.has(d._site)) return `peer-site:${d._site}`;
            return null;
        });
    }

    // =========================================================================
    // LEVEL 3: CLOSET / IDF VIEW (Switches inside Closet + Neighbor Anchors)
    // =========================================================================
    else if (scope.level === "idf") {
        const gInfo = siteToGroup.get(scope.siteCode);
        const pGroupKey = scope.parentGroupKey || gInfo?.groupKey || "Unassigned";
        const pGroupLabel = scope.parentGroupLabel || gInfo?.groupLabel || pGroupKey;
        breadcrumbs.push({ label: pGroupLabel, scope: { level: "group", groupKey: pGroupKey, label: pGroupLabel } });
        breadcrumbs.push({ label: scope.siteCode, scope: { level: "site", siteCode: scope.siteCode, parentGroupKey: pGroupKey, parentGroupLabel: pGroupLabel } });
        breadcrumbs.push({ label: `Closet ${scope.idfCode}`, scope });

        const inIdf = devices
            .filter(d => d._site === scope.siteCode && d._idf === scope.idfCode)
            .sort((a, b) => a.canonicalHostname.localeCompare(b.canonicalHostname, undefined, { numeric: true }));

        const cols = Math.min(Math.max(Math.ceil(Math.sqrt(inIdf.length)), 2), 4);
        inIdf.forEach((d, idx) => {
            const st = detectSwitchStack(d);
            const col = idx % cols;
            const row = Math.floor(idx / cols);
            const isApNode = Boolean(d.isAp || d.role === "Access Point");
            nodes.push({
                id: `sw:${d.canonicalHostname}`,
                kind: "switch",
                label: d.canonicalHostname,
                sublabel: `${d.ipAddress || "No IP"} • ${d.platform || d.role || "Switch"}`,
                x: 120 + col * 270,
                y: 130 + row * 145,
                width: 235,
                height: isApNode ? 76 : 96,
                isHub: d.role === "Router" || d.role === "L3 Switch",
                isAp: isApNode,
                drillTarget: isApNode ? undefined : { level: "switch", hostname: d.canonicalHostname, siteCode: scope.siteCode, idfCode: scope.idfCode, parentGroupKey: pGroupKey, parentGroupLabel: pGroupLabel },
                siteCount: 1,
                closetCount: 1,
                switchCount: 1,
                reachableCount: d.status === "REACHABLE" ? 1 : 0,
                unreachableCount: d.status === "REACHABLE" ? 0 : 1,
                warningCount: hasHygieneWarning(d) ? 1 : 0,
                role: d.role,
                ipAddress: d.ipAddress,
                model: d.platform,
                osVersion: d.osVersion,
                stackSize: st.isStack ? st.stackSize : undefined,
                rawDevice: d
            });
        });

        // Neighbor Closets / External Sites connected to switches in this closet
        const inIdfSet = new Set(inIdf.map(d => d.canonicalHostname));
        const peerAnchors = new Map<string, { label: string; sublabel: string; target: MapScope }>();
        for (const pl of physicalLinks) {
            const srcIn = inIdfSet.has(pl.sourceDevice);
            const dstIn = inIdfSet.has(pl.targetDevice);
            if (srcIn === dstIn) continue;
            const other = deviceByCanon.get(srcIn ? pl.targetDevice : pl.sourceDevice);
            if (!other) continue;
            const key = other._site === scope.siteCode ? `idf:${other._site}:${other._idf}` : `site:${other._site}`;
            if (!peerAnchors.has(key)) {
                const oG = siteToGroup.get(other._site);
                peerAnchors.set(key, other._site === scope.siteCode
                    ? {
                        label: `↗ Closet ${other._idf}`,
                        sublabel: `${other._site} • Neighbor Closet`,
                        target: { level: "idf", siteCode: other._site, idfCode: other._idf, parentGroupKey: pGroupKey, parentGroupLabel: pGroupLabel }
                    }
                    : {
                        label: `↗ ${other._site}`,
                        sublabel: `Remote Site (${other.canonicalHostname})`,
                        target: { level: "site", siteCode: other._site, parentGroupKey: oG?.groupKey, parentGroupLabel: oG?.groupLabel }
                    }
                );
            }
        }

        const rightX = 120 + cols * 270 + 80;
        Array.from(peerAnchors.entries()).slice(0, 14).forEach(([pKey, info], idx) => {
            nodes.push({
                id: `peer-nbr:${pKey}`,
                kind: "peer",
                label: info.label,
                sublabel: info.sublabel,
                x: rightX,
                y: 130 + idx * 96,
                width: 220,
                height: 74,
                isPeerAnchor: true,
                drillTarget: info.target,
                siteCount: 0,
                closetCount: 0,
                switchCount: 0,
                reachableCount: 0,
                unreachableCount: 0,
                warningCount: 0
            });
        });

        edges = aggregateEdges(physicalLinks, (canon) => {
            if (inIdfSet.has(canon)) return `sw:${canon}`;
            const other = deviceByCanon.get(canon);
            if (!other) return null;
            const key = other._site === scope.siteCode ? `idf:${other._site}:${other._idf}` : `site:${other._site}`;
            return peerAnchors.has(key) ? `peer-nbr:${key}` : null;
        });
    }

    // =========================================================================
    // LEVEL 4: SWITCH FOCUS VIEW (Single Switch + Direct Connected Neighbors)
    // =========================================================================
    else if (scope.level === "switch") {
        const focusDev = deviceByCanon.get(scope.hostname) || deviceByCanon.get(canonByLower.get(scope.hostname.toLowerCase()) || "");
        const sCode = focusDev?._site || scope.siteCode || "UNK";
        const iCode = focusDev?._idf || scope.idfCode || "MDF";
        const gInfo = siteToGroup.get(sCode);
        const pGroupKey = scope.parentGroupKey || gInfo?.groupKey || "Unassigned";
        const pGroupLabel = scope.parentGroupLabel || gInfo?.groupLabel || pGroupKey;

        breadcrumbs.push({ label: pGroupLabel, scope: { level: "group", groupKey: pGroupKey, label: pGroupLabel } });
        breadcrumbs.push({ label: sCode, scope: { level: "site", siteCode: sCode, parentGroupKey: pGroupKey, parentGroupLabel: pGroupLabel } });
        breadcrumbs.push({ label: `Closet ${iCode}`, scope: { level: "idf", siteCode: sCode, idfCode: iCode, parentGroupKey: pGroupKey, parentGroupLabel: pGroupLabel } });
        breadcrumbs.push({ label: focusDev?.canonicalHostname || scope.hostname, scope });

        if (focusDev) {
            const centerX = 560;
            const centerY = 300;
            const st = detectSwitchStack(focusDev);
            nodes.push({
                id: `sw:${focusDev.canonicalHostname}`,
                kind: "switch",
                label: focusDev.canonicalHostname,
                sublabel: `${focusDev.ipAddress || "No IP"} • ${focusDev.platform || focusDev.role || "Switch"}`,
                x: centerX - 130,
                y: centerY - 52,
                width: 260,
                height: 104,
                isHub: true,
                siteCount: 1,
                closetCount: 1,
                switchCount: 1,
                reachableCount: focusDev.status === "REACHABLE" ? 1 : 0,
                unreachableCount: focusDev.status === "REACHABLE" ? 0 : 1,
                warningCount: hasHygieneWarning(focusDev) ? 1 : 0,
                role: focusDev.role,
                ipAddress: focusDev.ipAddress,
                model: focusDev.platform,
                osVersion: focusDev.osVersion,
                stackSize: st.isStack ? st.stackSize : undefined,
                rawDevice: focusDev
            });

            // Collect direct neighbor devices
            const neighborSet = new Set<string>();
            for (const pl of physicalLinks) {
                if (pl.sourceDevice === focusDev.canonicalHostname) neighborSet.add(pl.targetDevice);
                else if (pl.targetDevice === focusDev.canonicalHostname) neighborSet.add(pl.sourceDevice);
            }

            const neighbors = Array.from(neighborSet)
                .map(c => deviceByCanon.get(c))
                .filter(Boolean)
                .sort((a, b) => a.canonicalHostname.localeCompare(b.canonicalHostname));

            const radiusX = Math.max(380, Math.min(540, neighbors.length * 36));
            const radiusY = Math.max(230, Math.min(360, neighbors.length * 24));
            neighbors.forEach((nb, idx) => {
                const angle = (idx / Math.max(neighbors.length, 1)) * Math.PI * 2 - Math.PI / 2;
                const nbSt = detectSwitchStack(nb);
                const nbG = siteToGroup.get(nb._site);
                const nbIsAp = Boolean(nb.isAp || nb.role === "Access Point");
                nodes.push({
                    id: `sw:${nb.canonicalHostname}`,
                    kind: "switch",
                    label: nb.canonicalHostname,
                    sublabel: nbIsAp
                        ? `Wireless AP • ${nb.ipAddress || "No IP"}`
                        : `${nb._site}/${nb._idf} • ${nb.ipAddress || "No IP"}`,
                    x: Math.round(centerX + Math.cos(angle) * radiusX - 115),
                    y: Math.round(centerY + Math.sin(angle) * radiusY - (nbIsAp ? 38 : 46)),
                    width: 230,
                    height: nbIsAp ? 76 : 92,
                    isAp: nbIsAp,
                    drillTarget: nbIsAp ? undefined : { level: "switch", hostname: nb.canonicalHostname, siteCode: nb._site, idfCode: nb._idf, parentGroupKey: nbG?.groupKey, parentGroupLabel: nbG?.groupLabel },
                    siteCount: 1,
                    closetCount: 1,
                    switchCount: 1,
                    reachableCount: nb.status === "REACHABLE" ? 1 : 0,
                    unreachableCount: nb.status === "REACHABLE" ? 0 : 1,
                    warningCount: hasHygieneWarning(nb) ? 1 : 0,
                    role: nb.role,
                    ipAddress: nb.ipAddress,
                    model: nb.platform,
                    osVersion: nb.osVersion,
                    stackSize: nbSt.isStack ? nbSt.stackSize : undefined,
                    rawDevice: nb
                });
            });

            const focusOnlyLinks = physicalLinks.filter(
                pl => pl.sourceDevice === focusDev.canonicalHostname || pl.targetDevice === focusDev.canonicalHostname
            );
            edges = aggregateEdges(focusOnlyLinks, (canon) =>
                canon === focusDev.canonicalHostname || neighborSet.has(canon) ? `sw:${canon}` : null
            );
        }
    }

    // Apply any saved per-scope node offsets
    for (const n of nodes) {
        const off = customOffsets[n.id];
        if (off) {
            n.x += off.dx;
            n.y += off.dy;
        }
    }

    const peersCount = nodes.filter(n => n.isPeerAnchor).length;
    const physicalLinksCount = edges.reduce((sum, e) => sum + e.linkCount, 0);

    return {
        scope,
        scopeKey: getScopeKey(scope),
        resolvedDetail,
        breadcrumbs,
        nodes,
        edges,
        stats: {
            nodesCount: nodes.length - peersCount,
            peersCount,
            linksCount: edges.length,
            physicalLinksCount
        }
    };
}
