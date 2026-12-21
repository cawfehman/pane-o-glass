import type { PrismaClient } from "@prisma/client";

export interface SubnetInfo {
    cidr: string;         // e.g. "172.20.120.0/24"
    networkLong: number;
    maskBits: number;
    gatewayIp: string;
    gatewaySwitch: string;
    gatewayInterface: string;
    vlanId: string | null;
    description: string | null;
    site: string | null;
    idf: string | null;
}

export function normalizeMacColon(raw?: string | null): string | null {
    if (!raw) return null;
    const hex = String(raw).replace(/[^a-fA-F0-9]/g, "").toLowerCase();
    if (hex.length !== 12) return null;
    return hex.match(/.{1,2}/g)!.join(":");
}

export function ipToLong(ip: string): number | null {
    const parts = ip.trim().split(".");
    if (parts.length !== 4) return null;
    let acc = 0;
    for (const p of parts) {
        const n = Number(p);
        if (!Number.isInteger(n) || n < 0 || n > 255) return null;
        acc = (acc * 256) + n;
    }
    return acc >>> 0;
}

export function longToIp(val: number): string {
    return [
        (val >>> 24) & 255,
        (val >>> 16) & 255,
        (val >>> 8) & 255,
        val & 255
    ].join(".");
}

export function subnetMaskToBits(maskStr?: string | null): number | null {
    if (!maskStr) return null;
    const clean = String(maskStr).trim();
    if (/^\/?\d{1,2}$/.test(clean)) {
        const n = parseInt(clean.replace("/", ""), 10);
        return n >= 0 && n <= 32 ? n : null;
    }
    const maskLong = ipToLong(clean);
    if (maskLong === null) return null;
    // Count leading 1 bits
    let bits = 0;
    let seenZero = false;
    for (let i = 31; i >= 0; i--) {
        const bit = (maskLong >>> i) & 1;
        if (bit === 1) {
            if (seenZero) return null; // non-contiguous mask
            bits++;
        } else {
            seenZero = true;
        }
    }
    return bits;
}

export function computeNetworkCidr(ipStr: string, cidrOrPrefix: string | number): { cidr: string; networkLong: number; maskBits: number } | null {
    const ipLong = ipToLong(ipStr);
    if (ipLong === null) return null;

    let bits: number | null = null;
    if (typeof cidrOrPrefix === "number") {
        bits = cidrOrPrefix;
    } else {
        const clean = String(cidrOrPrefix).trim();
        if (clean.includes("/")) {
            bits = parseInt(clean.split("/")[1], 10);
        } else if (/^\d+$/.test(clean)) {
            bits = parseInt(clean, 10);
        } else {
            bits = subnetMaskToBits(clean);
        }
    }
    if (bits === null || isNaN(bits) || bits < 8 || bits > 32) return null;

    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    const networkLong = (ipLong & mask) >>> 0;
    return {
        cidr: `${longToIp(networkLong)}/${bits}`,
        networkLong,
        maskBits: bits
    };
}

/**
 * Build a longest-prefix-match subnet catalog from a snapshot's reachable devices
 * using both SVI/routed interfaces (preferred) and routing table prefixes (fallback for
 * subnets whose SVI lives on a firewall or remote L3 boundary).
 */
export function buildSnapshotSubnetCatalog(devices: any[]): {
    subnets: SubnetInfo[];
    subnetByKey: Map<string, SubnetInfo>;
} {
    const subnets: SubnetInfo[] = [];
    const subnetByKey = new Map<string, SubnetInfo>();
    const seenSviCidrs = new Set<string>();
    const seenRouteCidrs = new Set<string>();

    // Pass 1: Real SVIs & routed interfaces (highest fidelity: includes VLAN ID + description)
    for (const dev of devices) {
        if (dev.status && dev.status !== "REACHABLE") continue;
        const host = String(dev.hostname || dev.ipAddress || "").split(".")[0].trim();
        const site = dev.site || dev.site_info?.site || null;
        const idf = dev.idf || dev.site_info?.idf || null;
        const intfs = parseJsonField<Record<string, any>>(dev.interfaces, {});

        for (const [intfName, intf] of Object.entries<any>(intfs)) {
            if (!intf || !intf.ip_address) continue;
            const ipAddr = String(intf.ip_address).trim();
            if (!ipAddr || ipAddr === "unassigned") continue;

            const cidrVal = intf.cidr || intf.subnet_mask || intf.mask || null;
            const net = cidrVal ? computeNetworkCidr(ipAddr, cidrVal) : null;
            if (net && net.maskBits >= 8 && net.maskBits <= 30) {
                const sInfo: SubnetInfo = {
                    cidr: net.cidr,
                    networkLong: net.networkLong,
                    maskBits: net.maskBits,
                    gatewayIp: ipAddr,
                    gatewaySwitch: host,
                    gatewayInterface: intfName,
                    vlanId: extractVlanId(intfName),
                    description: intf.description || null,
                    site,
                    idf
                };
                if (!seenSviCidrs.has(net.cidr)) {
                    seenSviCidrs.add(net.cidr);
                    subnets.push(sInfo);
                }
                subnetByKey.set(`${host.toLowerCase()}:${intfName.toLowerCase()}`, sInfo);
            }
        }
    }

    // Helper to parse route prefix/cidr/netmask consistently
    const parseRouteNet = (rt: any): { cidr: string; networkLong: number; maskBits: number } | null => {
        const rawPrefix = String(rt?.prefix || rt?.network || rt?.destination || "").trim();
        const rawCidr = String(rt?.cidr || "").trim();
        if (rawCidr.startsWith("/") && rawPrefix) {
            const bits = parseInt(rawCidr.slice(1), 10);
            if (!isNaN(bits) && bits >= 16 && bits <= 30) return computeNetworkCidr(rawPrefix, bits);
        } else if (rawCidr && rawCidr.includes("/")) {
            const [netIp, bitsStr] = rawCidr.split("/");
            const bits = parseInt(bitsStr, 10);
            if (netIp && !isNaN(bits) && bits >= 16 && bits <= 30) return computeNetworkCidr(netIp, bits);
        } else if (rawPrefix.includes("/")) {
            const [netIp, bitsStr] = rawPrefix.split("/");
            const bits = parseInt(bitsStr, 10);
            if (netIp && !isNaN(bits) && bits >= 16 && bits <= 30) return computeNetworkCidr(netIp, bits);
        } else if (rawPrefix && rt?.netmask) {
            const bits = subnetMaskToBits(String(rt.netmask));
            if (bits !== null && bits >= 16 && bits <= 30) return computeNetworkCidr(rawPrefix, bits);
        }
        return null;
    };

    const protoLabels: Record<string, string> = {
        "C": "Directly Connected",
        "L": "Local Interface",
        "S": "Static Route",
        "S*": "Static Default Route",
        "D": "EIGRP Internal",
        "D EX": "EIGRP External",
        "D*EX": "EIGRP External Candidate",
        "O": "OSPF Intra-Area",
        "O IA": "OSPF Inter-Area",
        "O E1": "OSPF External (E1)",
        "O E2": "OSPF External (E2)",
        "O N1": "OSPF NSSA (N1)",
        "O N2": "OSPF NSSA (N2)",
        "B": "BGP",
        "R": "RIP",
        "I": "IS-IS"
    };

    // Pass 2 (Tier 2): Authoritative Directly Connected (C/L) and Static (S) routes only
    for (const dev of devices) {
        if (dev.status && dev.status !== "REACHABLE") continue;
        const host = String(dev.hostname || dev.ipAddress || "").split(".")[0].trim();
        const site = dev.site || dev.site_info?.site || null;
        const idf = dev.idf || dev.site_info?.idf || null;
        const routes = parseJsonField<any[]>(dev.routes, []);

        for (const rt of routes) {
            const protoRaw = String(rt?.protocol || "").trim().toUpperCase();
            const isAuthoritative = protoRaw === "C" || protoRaw === "L" || protoRaw === "S" || protoRaw === "S*";
            if (!isAuthoritative) continue;

            const net = parseRouteNet(rt);
            if (!net || seenSviCidrs.has(net.cidr) || seenRouteCidrs.has(net.cidr)) continue;
            seenRouteCidrs.add(net.cidr);

            const outIntf = String(rt?.outgoing_interface || rt?.interface || rt?.exit_interface || "").trim();
            const nextHop = String(rt?.next_hop || "").trim();
            const protoLabel = protoLabels[protoRaw] || "Connected / Static Route";
            const viaPart = nextHop && protoRaw !== "C" && protoRaw !== "L" ? ` via ${nextHop}` : "";
            const intfPart = outIntf ? ` (${outIntf})` : "";
            subnets.push({
                cidr: net.cidr,
                networkLong: net.networkLong,
                maskBits: net.maskBits,
                gatewayIp: nextHop || longToIp(net.networkLong),
                gatewaySwitch: host,
                gatewayInterface: outIntf || "Route",
                vlanId: extractVlanId(outIntf),
                description: `${protoLabel}${viaPart}${intfPart}`,
                site,
                idf
            });
        }
    }

    // Pass 3 (Tier 3): Last-resort CIDR mask fallback for dynamic routes (EIGRP/OSPF/BGP)
    // Never stamps a random transit switch or wrong site as the gateway!
    const seenDynamicCidrs = new Set<string>();
    for (const dev of devices) {
        if (dev.status && dev.status !== "REACHABLE") continue;
        const routes = parseJsonField<any[]>(dev.routes, []);

        for (const rt of routes) {
            const protoRaw = String(rt?.protocol || "").trim().toUpperCase();
            if (protoRaw === "C" || protoRaw === "L" || protoRaw === "S" || protoRaw === "S*") continue;

            const net = parseRouteNet(rt);
            if (!net || seenSviCidrs.has(net.cidr) || seenRouteCidrs.has(net.cidr) || seenDynamicCidrs.has(net.cidr)) continue;
            seenDynamicCidrs.add(net.cidr);

            const protoLabel = protoLabels[protoRaw] || (protoRaw ? `Routing Protocol (${protoRaw})` : "Dynamic Route");
            subnets.push({
                cidr: net.cidr,
                networkLong: net.networkLong,
                maskBits: net.maskBits,
                gatewayIp: longToIp(net.networkLong),
                gatewaySwitch: "Dynamic Route (External/Firewall)",
                gatewayInterface: protoLabel,
                vlanId: null,
                description: `${protoLabel} (CIDR mask only — gateway external/uncrawled)`,
                site: null,
                idf: null
            });
        }
    }

    // Sort longest prefix first, preferring Tier 1 (SVI) > Tier 2 (Connected/Static) > Tier 3 (Dynamic) on ties
    subnets.sort((a, b) => {
        if (b.maskBits !== a.maskBits) return b.maskBits - a.maskBits;
        const tierOf = (cidr: string) => seenSviCidrs.has(cidr) ? 3 : seenRouteCidrs.has(cidr) ? 2 : 1;
        return tierOf(b.cidr) - tierOf(a.cidr);
    });

    return { subnets, subnetByKey };
}

export function findLongestPrefixSubnet(ipStr: string, subnets: SubnetInfo[]): SubnetInfo | null {
    const ipLong = ipToLong(ipStr);
    if (ipLong === null) return null;
    for (const s of subnets) {
        const mask = s.maskBits === 0 ? 0 : (~0 << (32 - s.maskBits)) >>> 0;
        if (((ipLong & mask) >>> 0) === s.networkLong) {
            return s;
        }
    }
    return null;
}

export function extractVlanId(intfName?: string | null): string | null {
    if (!intfName) return null;
    const m = String(intfName).match(/^(?:vlan|vl)\s*(\d+)/i);
    return m ? m[1] : null;
}

function parseJsonField<T>(val: any, fallback: T): T {
    if (val === null || val === undefined) return fallback;
    if (typeof val === "string") {
        try { return JSON.parse(val); } catch { return fallback; }
    }
    return val as T;
}

/**
 * Extract all SVI/routed subnets, ARP entries, and physical MAC-table access port bindings
 * from a snapshot's devices and persist them into CrawlerIpSighting (30-day rolling retention).
 */
export async function syncSnapshotIpSightings(
    prisma: PrismaClient,
    snapshotId: string,
    snapshotNumber: number,
    seenAt: Date,
    devices: any[]
): Promise<number> {
    if (!devices || devices.length === 0) return 0;

    // 1. Build Subnet catalog from all device interfaces (SVIs & routed interfaces) + routes
    //    AND build MAC -> Physical Access Port lookup from mac_table (excluding trunks & switch uplinks)
    const { subnets, subnetByKey } = buildSnapshotSubnetCatalog(devices);
    const macAccessPortMap = new Map<string, { switchHost: string; port: string; vlan: string | null; site: string | null; idf: string | null; score: number }>();

    for (const dev of devices) {
        if (dev.status && dev.status !== "REACHABLE") continue;
        const host = String(dev.hostname || dev.ipAddress || "").split(".")[0].trim();
        const site = dev.site || dev.site_info?.site || null;
        const idf = dev.idf || dev.site_info?.idf || null;

        const intfs = parseJsonField<Record<string, any>>(dev.interfaces, {});
        const cdpNeighbors = parseJsonField<any[]>(dev.cdpNeighbors || dev.cdp_neighbors, []);
        const uplinkPorts = new Set<string>();
        for (const c of cdpNeighbors) {
            if (c?.local_interface && !c?.is_ap) {
                uplinkPorts.add(String(c.local_interface).toLowerCase());
            }
        }

        // Index MAC table entries (only non-trunk, non-Port-channel, non-CDP-switch-uplink physical access ports)
        const macTable = parseJsonField<any[]>(dev.macTable || dev.mac_table, []);
        for (const entry of macTable) {
            const mac = normalizeMacColon(entry?.mac_address || entry?.mac);
            const port = String(entry?.port || entry?.interface || "").trim();
            if (!mac || !port) continue;
            const portLower = port.toLowerCase();
            if (
                portLower.startsWith("po") ||
                portLower.startsWith("cpu") ||
                portLower.startsWith("vl") ||
                portLower === "drop" ||
                portLower === "sup-eth1"
            ) {
                continue;
            }

            const intfMeta = intfs[port] || Object.entries(intfs).find(([k]) => k.toLowerCase() === portLower)?.[1];
            const isTrunk = Boolean(intfMeta?.is_trunk);
            const isSwitchUplink = uplinkPorts.has(portLower);
            // Prefer true L2 access ports (score 3) > non-uplink ports (score 2) > trunk fallback (score 1)
            const score = (!isTrunk && !isSwitchUplink) ? 3 : (!isSwitchUplink ? 2 : 1);
            if (score < 2) continue; // skip switch-to-switch trunk uplinks

            const existing = macAccessPortMap.get(mac);
            if (!existing || score > existing.score) {
                macAccessPortMap.set(mac, {
                    switchHost: host,
                    port,
                    vlan: entry?.vlan ? String(entry.vlan) : null,
                    site,
                    idf,
                    score
                });
            }
        }
    }

    const findBestSubnet = (ipStr: string, gwSwitch?: string, gwIntf?: string): SubnetInfo | null => {
        if (gwSwitch && gwIntf) {
            const direct = subnetByKey.get(`${gwSwitch.toLowerCase()}:${gwIntf.toLowerCase()}`);
            if (direct) return direct;
        }
        return findLongestPrefixSubnet(ipStr, subnets);
    };

    // 2. Build deduplicated sighting rows for this snapshot
    const rows: Array<{
        snapshotId: string;
        snapshotNumber: number;
        seenAt: Date;
        ipAddress: string;
        macAddress: string | null;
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
    }> = [];

    const seenKey = new Set<string>();

    for (const dev of devices) {
        if (dev.status && dev.status !== "REACHABLE") continue;
        const host = String(dev.hostname || dev.ipAddress || "").split(".")[0].trim();
        const site = dev.site || dev.site_info?.site || null;
        const idf = dev.idf || dev.site_info?.idf || null;

        // A. Record SVI / Routed Interface IPs (so even quiet subnets with 0 ARP entries appear in IPAM!)
        const intfs = parseJsonField<Record<string, any>>(dev.interfaces, {});
        for (const [intfName, intf] of Object.entries<any>(intfs)) {
            if (!intf || !intf.ip_address) continue;
            const ipAddr = String(intf.ip_address).trim();
            if (!ipAddr || ipAddr === "unassigned" || !ipToLong(ipAddr)) continue;

            const key = `INTF:${ipAddr}:${host}`;
            if (seenKey.has(key)) continue;
            seenKey.add(key);

            const vlanId = extractVlanId(intfName);
            const sub = findBestSubnet(ipAddr, host, intfName);
            rows.push({
                snapshotId,
                snapshotNumber,
                seenAt,
                ipAddress: ipAddr,
                macAddress: normalizeMacColon(intf.mac_address),
                recordType: vlanId || intf.is_svi ? "SVI" : "INTERFACE",
                subnetCidr: sub?.cidr || null,
                vlanId: vlanId || sub?.vlanId || null,
                vlanDescription: intf.description || sub?.description || null,
                gatewaySwitch: host,
                gatewayInterface: intfName,
                accessSwitch: host,
                accessPort: intfName,
                site,
                idf
            });
        }

        // B. Record ARP table endpoint sightings (correlated with physical access port if seen in MAC table!)
        const arpEntries = parseJsonField<any[]>(dev.arpTable || dev.arp_table, []);
        for (const arp of arpEntries) {
            const ipAddr = String(arp?.ip_address || arp?.ip || "").trim();
            if (!ipAddr || !ipToLong(ipAddr)) continue;
            const mac = normalizeMacColon(arp?.mac_address || arp?.mac);
            const gwIntf = String(arp?.interface || "").trim() || null;

            const key = `ARP:${ipAddr}:${mac || "nomac"}`;
            if (seenKey.has(key)) continue;
            seenKey.add(key);

            const sub = findBestSubnet(ipAddr, host, gwIntf || undefined);
            const accessMatch = mac ? macAccessPortMap.get(mac) : null;

            rows.push({
                snapshotId,
                snapshotNumber,
                seenAt,
                ipAddress: ipAddr,
                macAddress: mac,
                recordType: "ARP",
                subnetCidr: sub?.cidr || null,
                vlanId: extractVlanId(gwIntf) || accessMatch?.vlan || sub?.vlanId || null,
                vlanDescription: sub?.description || null,
                gatewaySwitch: host,
                gatewayInterface: gwIntf,
                accessSwitch: accessMatch?.switchHost || host,
                accessPort: accessMatch?.port || gwIntf,
                site: accessMatch?.site || sub?.site || site,
                idf: accessMatch?.idf || sub?.idf || idf
            });
        }
    }

    if (rows.length === 0) return 0;

    // Replace any existing wired rows for this snapshotId (preserve WIRELESS sightings!)
    await prisma.crawlerIpSighting.deleteMany({
        where: { snapshotId, recordType: { in: ["ARP", "SVI", "INTERFACE"] } }
    });
    const BATCH = 1000;
    for (let i = 0; i < rows.length; i += BATCH) {
        await prisma.crawlerIpSighting.createMany({
            data: rows.slice(i, i + BATCH)
        });
    }

    // Prune sightings older than 30 days
    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    await prisma.crawlerIpSighting.deleteMany({
        where: { seenAt: { lt: thirtyDaysAgo } }
    }).catch(() => {});

    return rows.length;
}

/**
 * Automatically backfill CrawlerIpSighting from existing CrawlSnapshots within the last 30 days
 * when the table is empty (runs once transparently on first IPAM tab load).
 */
export async function ensureIpSightingsBackfilled(prisma: PrismaClient): Promise<number> {
    const existingWiredCount = await prisma.crawlerIpSighting.count({
        where: { recordType: { in: ["ARP", "SVI", "INTERFACE"] } }
    });
    if (existingWiredCount > 0) return existingWiredCount;

    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const recentSnapshots = await prisma.crawlSnapshot.findMany({
        where: { timestamp: { gte: thirtyDaysAgo } },
        orderBy: { snapshotNumber: "desc" },
        take: 30,
        select: { id: true, snapshotNumber: true, timestamp: true }
    });

    let totalInserted = 0;
    for (const snap of recentSnapshots) {
        const devs = await prisma.crawlDevice.findMany({
            where: { snapshotId: snap.id, status: "REACHABLE" },
            select: {
                hostname: true,
                ipAddress: true,
                status: true,
                site: true,
                idf: true,
                interfaces: true,
                routes: true,
                arpTable: true,
                cdpNeighbors: true
            }
        });
        totalInserted += await syncSnapshotIpSightings(
            prisma,
            snap.id,
            snap.snapshotNumber,
            snap.timestamp,
            devs
        );
    }
    return totalInserted;
}
