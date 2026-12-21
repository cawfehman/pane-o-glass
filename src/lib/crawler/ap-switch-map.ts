import type { PrismaClient } from "@prisma/client";
import fs from "fs";
import path from "path";

export interface ApUpstreamSwitch {
    apName: string;
    switchHostname: string;
    switchIp: string;
    switchPort: string;
    site: string | null;
    idf: string | null;
    platform: string | null;
}

export interface WirelessExperienceSummary {
    canonicalMac: string | null;
    grade: "EXCELLENT" | "GOOD" | "FAIR" | "POOR" | "NO_RF_DATA";
    avgRssi: number | null;
    minRssi: number | null;
    maxRssi: number | null;
    avgSnr: number | null;
    weakSamplePct: number;
    rfSampleCount: number;
    totalSightings: number;
    uniqueAps: number;
    uniqueIps: string[];
    uniqueSsids: string[];
    rfTimeline: Array<{
        seenAt: string;
        ipAddress: string;
        apName: string;
        ssid: string;
        controller: string;
        rssi: number | null;
        snr: number | null;
    }>;
}

const CACHE_TTL_MS = 5 * 60 * 1000;
const globalCache = globalThis as unknown as {
    __apUpstreamCache?: { expiresAt: number; snapshotId: string | null; map: Map<string, ApUpstreamSwitch> };
};

function parseJsonField<T>(val: any, fallback: T): T {
    if (val === null || val === undefined) return fallback;
    if (typeof val === "string") {
        try { return JSON.parse(val); } catch { return fallback; }
    }
    return val as T;
}

function normalizeApKey(name?: string | null): string {
    if (!name) return "";
    return String(name).trim().toLowerCase().split(".")[0];
}

/**
 * Resolves Wireless Access Point names to their physical upstream switch & switchport
 * using CDP/LLDP neighbor tables from the latest verified CrawlSnapshot (cached 5 min).
 */
export async function getApUpstreamSwitchMap(prisma: PrismaClient): Promise<Map<string, ApUpstreamSwitch>> {
    const now = Date.now();
    if (globalCache.__apUpstreamCache && globalCache.__apUpstreamCache.expiresAt > now) {
        return globalCache.__apUpstreamCache.map;
    }

    const map = new Map<string, ApUpstreamSwitch>();
    try {
        const latestSnap = await prisma.crawlSnapshot.findFirst({
            orderBy: { snapshotNumber: "desc" },
            select: { id: true }
        });
        if (!latestSnap) return map;

        const devices = await prisma.crawlDevice.findMany({
            where: { snapshotId: latestSnap.id, status: "REACHABLE" },
            select: {
                hostname: true,
                ipAddress: true,
                site: true,
                idf: true,
                cdpNeighbors: true
            }
        });

        for (const dev of devices) {
            const cdpList = parseJsonField<any[]>(dev.cdpNeighbors, []);
            const switchHost = String(dev.hostname || dev.ipAddress || "").split(".")[0].trim();
            for (const c of cdpList) {
                const rawHost = String(c?.destination_host || "").trim();
                if (!rawHost) continue;
                const plat = String(c?.platform || "").toLowerCase();
                const hostLower = rawHost.toLowerCase();
                const looksLikeAp =
                    Boolean(c?.is_ap) ||
                    plat.includes("air-") ||
                    plat.includes("c91") ||
                    plat.includes("mr") ||
                    plat.includes("aruba") ||
                    plat.includes("ap-") ||
                    /-ap[-_0-9]/i.test(hostLower) ||
                    hostLower.startsWith("ap-");

                if (!looksLikeAp) continue;

                const key = normalizeApKey(rawHost);
                if (!key) continue;
                if (!map.has(key)) {
                    map.set(key, {
                        apName: rawHost.split(".")[0],
                        switchHostname: switchHost,
                        switchIp: dev.ipAddress,
                        switchPort: String(c?.local_interface || "—").trim(),
                        site: dev.site || null,
                        idf: dev.idf || null,
                        platform: c?.platform || null
                    });
                }
            }
        }

        // Pass 2: MAC-to-switchport fallback for non-CDP APs (Aruba / Meraki)
        // Reads AP wired Ethernet MAC + Mgmt IP catalog written by sync-wlc-clients.js
        // and resolves each AP against wired ARP/MAC sightings in CrawlerIpSighting
        try {
            const apDirPath = path.join(process.cwd(), "data", "ap-mac-directory.json");
            if (fs.existsSync(apDirPath)) {
                const rawDir = JSON.parse(fs.readFileSync(apDirPath, "utf8")) as Record<
                    string,
                    { apName: string; apMac?: string | null; apIp?: string | null; vendor?: string }
                >;
                const unresolved = Object.entries(rawDir).filter(([key]) => !map.has(key));
                if (unresolved.length > 0) {
                    const macs = unresolved.map(([, v]) => v.apMac).filter((m): m is string => Boolean(m));
                    const ips = unresolved.map(([, v]) => v.apIp).filter((ip): ip is string => Boolean(ip));
                    const wiredMatches = await prisma.crawlerIpSighting.findMany({
                        where: {
                            recordType: "ARP",
                            OR: [
                                ...(macs.length > 0 ? [{ macAddress: { in: macs } }] : []),
                                ...(ips.length > 0 ? [{ ipAddress: { in: ips } }] : [])
                            ]
                        },
                        orderBy: { seenAt: "desc" },
                        select: {
                            macAddress: true,
                            ipAddress: true,
                            accessSwitch: true,
                            accessPort: true,
                            site: true,
                            idf: true
                        }
                    });

                    const byMac = new Map<string, (typeof wiredMatches)[0]>();
                    const byIp = new Map<string, (typeof wiredMatches)[0]>();
                    for (const row of wiredMatches) {
                        if (row.macAddress && !byMac.has(row.macAddress.toLowerCase())) {
                            byMac.set(row.macAddress.toLowerCase(), row);
                        }
                        if (row.ipAddress && !byIp.has(row.ipAddress)) {
                            byIp.set(row.ipAddress, row);
                        }
                    }

                    for (const [key, entry] of unresolved) {
                        const hit =
                            (entry.apMac ? byMac.get(entry.apMac.toLowerCase()) : undefined) ||
                            (entry.apIp ? byIp.get(entry.apIp) : undefined);
                        if (hit && hit.accessSwitch && hit.accessPort) {
                            map.set(key, {
                                apName: entry.apName,
                                switchHostname: hit.accessSwitch,
                                switchIp: hit.ipAddress,
                                switchPort: hit.accessPort,
                                site: hit.site || "CRM",
                                idf: hit.idf || null,
                                platform: entry.vendor ? `${entry.vendor} AP (MAC/ARP)` : "AP (MAC/ARP)"
                            });
                        }
                    }
                }
            }
        } catch {
            // Non-fatal fallback
        }

        globalCache.__apUpstreamCache = {
            expiresAt: now + CACHE_TTL_MS,
            snapshotId: latestSnap.id,
            map
        };
    } catch {
        // Non-fatal: return empty map if snapshot not available
    }
    return map;
}

export function lookupApUpstream(map: Map<string, ApUpstreamSwitch>, apName?: string | null): ApUpstreamSwitch | null {
    if (!apName) return null;
    const key = normalizeApKey(apName);
    if (!key) return null;
    return map.get(key) || null;
}

/**
 * Computes a 30-day Historical Wireless Experience summary pinned strictly to a single
 * physical endpoint MAC address (surviving DHCP IP renewals cleanly).
 */
export function computeWirelessExperience(
    canonicalMac: string | null,
    rows: Array<{
        seenAt: Date;
        ipAddress: string;
        accessSwitch: string | null;
        accessPort: string | null;
        gatewaySwitch: string | null;
        rssi?: number | null;
        snr?: number | null;
    }>
): WirelessExperienceSummary {
    const rssiVals: number[] = [];
    const snrVals: number[] = [];
    let weakCount = 0;
    const apSet = new Set<string>();
    const ipSet = new Set<string>();
    const ssidSet = new Set<string>();

    const rfTimeline = rows.slice(0, 60).map(r => {
        const apName = r.accessSwitch || r.gatewaySwitch || "—";
        const ssid = String(r.accessPort || "").replace(/^SSID:\s*/i, "").trim() || "Unknown";
        const rssi = typeof r.rssi === "number" ? r.rssi : null;
        const snr = typeof r.snr === "number" ? r.snr : null;
        if (apName !== "—") apSet.add(apName);
        if (r.ipAddress) ipSet.add(r.ipAddress);
        if (ssid !== "Unknown") ssidSet.add(ssid);
        if (rssi !== null) {
            rssiVals.push(rssi);
            if (rssi < -72) weakCount++;
        }
        if (snr !== null) snrVals.push(snr);
        return {
            seenAt: r.seenAt.toISOString(),
            ipAddress: r.ipAddress,
            apName,
            ssid,
            controller: r.gatewaySwitch || "WLC",
            rssi,
            snr
        };
    });

    // Also include remaining rows beyond 60 in aggregate stats
    for (let i = 60; i < rows.length; i++) {
        const r = rows[i];
        if (r.accessSwitch) apSet.add(r.accessSwitch);
        if (r.ipAddress) ipSet.add(r.ipAddress);
        const ssid = String(r.accessPort || "").replace(/^SSID:\s*/i, "").trim();
        if (ssid) ssidSet.add(ssid);
        if (typeof r.rssi === "number") {
            rssiVals.push(r.rssi);
            if (r.rssi < -72) weakCount++;
        }
        if (typeof r.snr === "number") snrVals.push(r.snr);
    }

    const avgRssi = rssiVals.length > 0 ? Math.round(rssiVals.reduce((a, b) => a + b, 0) / rssiVals.length) : null;
    const minRssi = rssiVals.length > 0 ? Math.min(...rssiVals) : null;
    const maxRssi = rssiVals.length > 0 ? Math.max(...rssiVals) : null;
    const avgSnr = snrVals.length > 0 ? Math.round(snrVals.reduce((a, b) => a + b, 0) / snrVals.length) : null;
    const weakSamplePct = rssiVals.length > 0 ? Math.round((weakCount / rssiVals.length) * 100) : 0;

    let grade: WirelessExperienceSummary["grade"] = "NO_RF_DATA";
    if (avgRssi !== null) {
        if (avgRssi >= -63 && weakSamplePct <= 5) grade = "EXCELLENT";
        else if (avgRssi >= -68 && weakSamplePct <= 20) grade = "GOOD";
        else if (avgRssi >= -74 && weakSamplePct <= 45) grade = "FAIR";
        else grade = "POOR";
    }

    return {
        canonicalMac,
        grade,
        avgRssi,
        minRssi,
        maxRssi,
        avgSnr,
        weakSamplePct,
        rfSampleCount: rssiVals.length,
        totalSightings: rows.length,
        uniqueAps: apSet.size,
        uniqueIps: Array.from(ipSet),
        uniqueSsids: Array.from(ssidSet),
        rfTimeline
    };
}
