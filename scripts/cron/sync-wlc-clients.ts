/**
 * Lightweight 30-Minute WLC Wireless Client Sync
 * Walks Cisco AireOS / Catalyst 9800 AIRESPACE-WIRELESS-MIB via snmpbulkwalk
 * and records IP -> MAC -> AP Name -> SSID -> Site/Floor into CrawlerIpSighting (30-day rolling retention).
 *
 * Smart daily deduplication: updates seenAt if the same IP+MAC+AP+SSID was already seen today;
 * inserts a new row whenever a device roams to a different AP/SSID or on a new day.
 */
import dotenv from "dotenv";
dotenv.config();
import { hydrateEncryptedEnv } from "@/lib/env-cipher";
hydrateEncryptedEnv();

import { execFile } from "child_process";
import { promisify } from "util";
import axios from "axios";
import { prisma } from "@/lib/prisma";

const execFileAsync = promisify(execFile);

interface WlcTarget {
    name: string;
    ip: string;
}

function cleanEnv(val?: string): string {
    return (val || "").replace(/^["']|["']$/g, "").trim();
}

function oidSuffixToMac(oid: string, prefix: string): string | null {
    const cleanOid = oid.startsWith(".") ? oid : `.${oid}`;
    const cleanPrefix = prefix.startsWith(".") ? prefix : `.${prefix}`;
    if (!cleanOid.startsWith(cleanPrefix + ".")) return null;
    const suffix = cleanOid.slice(cleanPrefix.length + 1).split(".");
    if (suffix.length < 6) return null;
    const octets = suffix.slice(-6).map(n => parseInt(n, 10));
    if (octets.some(n => isNaN(n) || n < 0 || n > 255)) return null;
    return octets.map(n => n.toString(16).padStart(2, "0")).join(":");
}

function parseHexMacValue(raw: string): string | null {
    const clean = raw.replace(/^["']|["']$/g, "").trim();
    const hex = clean.replace(/[^a-fA-F0-9]/g, "").toLowerCase();
    if (hex.length === 12) {
        return hex.match(/.{1,2}/g)!.join(":");
    }
    return null;
}

function deriveSiteAndIdfFromAp(apName?: string | null): { site: string | null; idf: string | null } {
    if (!apName) return { site: null, idf: null };
    const clean = apName.split(".")[0].trim();
    const parts = clean.split(/[-_]/).filter(Boolean);
    if (parts.length >= 2 && parts[0].length >= 2 && parts[0].length <= 5) {
        return {
            site: parts[0].slice(0, 4).toUpperCase(),
            idf: parts[1].slice(0, 6).toUpperCase()
        };
    }
    if (clean.length >= 3) {
        return { site: clean.slice(0, 3).toUpperCase(), idf: "WIFI" };
    }
    return { site: null, idf: "WIFI" };
}

async function snmpWalkOid(ip: string, community: string, oid: string): Promise<Array<{ oid: string; value: string }>> {
    try {
        const { stdout } = await execFileAsync(
            "snmpbulkwalk",
            ["-v2c", "-c", community, "-Cr25", "-t", "4", "-r", "1", "-Onq", ip, oid],
            { maxBuffer: 32 * 1024 * 1024, timeout: 45000 }
        );
        const results: Array<{ oid: string; value: string }> = [];
        for (const line of stdout.split(/\r?\n/)) {
            const trimmed = line.trim();
            if (!trimmed || trimmed.includes("No Such Object") || trimmed.includes("No Such Instance")) continue;
            const firstSpace = trimmed.indexOf(" ");
            if (firstSpace === -1) continue;
            const k = trimmed.slice(0, firstSpace).trim();
            const v = trimmed.slice(firstSpace + 1).trim().replace(/^"|"$/g, "");
            results.push({ oid: k, value: v });
        }
        return results;
    } catch (err: any) {
        console.warn(`[WLC-SYNC] Walk failed for ${ip} (${oid}): ${err?.message || err}`);
        return [];
    }
}

async function pollController(ctrl: WlcTarget, community: string) {
    const OID_AP_NAME = ".1.3.6.1.4.1.14179.2.2.1.1.3";
    const OID_CL_IP = ".1.3.6.1.4.1.14179.2.1.4.1.2";
    const OID_CL_AP_MAC = ".1.3.6.1.4.1.14179.2.1.4.1.4";
    const OID_CL_SSID = ".1.3.6.1.4.1.14179.2.1.4.1.7";
    const OID_CL_INTF = ".1.3.6.1.4.1.14179.2.1.4.1.27";

    const [apRows, ipRows, apMacRows, ssidRows, intfRows] = await Promise.all([
        snmpWalkOid(ctrl.ip, community, OID_AP_NAME),
        snmpWalkOid(ctrl.ip, community, OID_CL_IP),
        snmpWalkOid(ctrl.ip, community, OID_CL_AP_MAC),
        snmpWalkOid(ctrl.ip, community, OID_CL_SSID),
        snmpWalkOid(ctrl.ip, community, OID_CL_INTF)
    ]);

    const apNameByMac = new Map<string, string>();
    for (const r of apRows) {
        const mac = oidSuffixToMac(r.oid, OID_AP_NAME);
        if (mac && r.value) apNameByMac.set(mac, r.value.trim());
    }

    const clApMac = new Map<string, string>();
    for (const r of apMacRows) {
        const mac = oidSuffixToMac(r.oid, OID_CL_AP_MAC);
        const apMac = parseHexMacValue(r.value);
        if (mac && apMac) clApMac.set(mac, apMac);
    }

    const clSsid = new Map<string, string>();
    for (const r of ssidRows) {
        const mac = oidSuffixToMac(r.oid, OID_CL_SSID);
        if (mac && r.value) clSsid.set(mac, r.value.trim());
    }

    const clIntf = new Map<string, string>();
    for (const r of intfRows) {
        const mac = oidSuffixToMac(r.oid, OID_CL_INTF);
        if (mac && r.value) clIntf.set(mac, r.value.trim());
    }

    const clients: Array<{
        ip: string;
        mac: string;
        wlcName: string;
        apName: string | null;
        ssid: string | null;
        wlcIntf: string | null;
        site: string | null;
        idf: string | null;
    }> = [];

    const ipv4Re = /^(\d{1,3}\.){3}\d{1,3}$/;
    for (const r of ipRows) {
        const ip = r.value.trim();
        if (!ip || ip === "0.0.0.0" || !ipv4Re.test(ip)) continue;
        const mac = oidSuffixToMac(r.oid, OID_CL_IP);
        if (!mac) continue;
        const apMac = clApMac.get(mac);
        const apName = (apMac ? apNameByMac.get(apMac) : null) || null;
        const ssid = clSsid.get(mac) || null;
        const wlcIntf = clIntf.get(mac) || null;
        const { site, idf } = deriveSiteAndIdfFromAp(apName);
        clients.push({ ip, mac, wlcName: ctrl.name, apName, ssid, wlcIntf, site, idf });
    }

    return { apCount: apNameByMac.size, clients };
}

async function pollArubaController(ctrl: WlcTarget, community: string) {
    // Aruba WLSX-USER-MIB (wlsxUserEntry: .1.3.6.1.4.1.14823.2.2.1.4.1.2.1)
    // Index suffix is <6-octet-MAC>.<4-octet-IP> (e.g. 0.3.127.1.225.29.192.168.48.67)
    // Verified live against CRMC Aruba AOS controllers:
    //   .4  = nUserRole        (e.g. "CRMC-Internal" — fallback if ESSID unavailable)
    //   .10 = nUserApLocation  (AP Name, e.g. "f4:2e:7f:cd:6f:e4-515")
    //   .11 = nUserApBSSID     (AP Radio BSSID hex, e.g. "6C C4 9F 9F 41 C5")
    //   .17 = nUserCurrentVlan (VLAN ID, e.g. 200)
    // Aruba WLSX-WLAN-MIB:
    //   .1.3.6.1.4.1.14823.2.2.1.5.2.1.7.1.2 = wlanAPESSID (indexed by BSSID)
    const OID_USER_ROLE = ".1.3.6.1.4.1.14823.2.2.1.4.1.2.1.4";
    const OID_USER_AP = ".1.3.6.1.4.1.14823.2.2.1.4.1.2.1.10";
    const OID_USER_BSSID = ".1.3.6.1.4.1.14823.2.2.1.4.1.2.1.11";
    const OID_USER_VLAN = ".1.3.6.1.4.1.14823.2.2.1.4.1.2.1.17";
    const OID_BSSID_ESSID = ".1.3.6.1.4.1.14823.2.2.1.5.2.1.7.1.2";

    const [apRows, roleRows, bssidRows, vlanRows, essidRows] = await Promise.all([
        snmpWalkOid(ctrl.ip, community, OID_USER_AP),
        snmpWalkOid(ctrl.ip, community, OID_USER_ROLE),
        snmpWalkOid(ctrl.ip, community, OID_USER_BSSID),
        snmpWalkOid(ctrl.ip, community, OID_USER_VLAN),
        snmpWalkOid(ctrl.ip, community, OID_BSSID_ESSID)
    ]);

    const extractIndex = (oid: string, prefix: string): string | null => {
        const cleanOid = oid.startsWith(".") ? oid : `.${oid}`;
        const cleanPrefix = prefix.startsWith(".") ? prefix : `.${prefix}`;
        return cleanOid.startsWith(cleanPrefix + ".") ? cleanOid.slice(cleanPrefix.length + 1) : null;
    };

    const parseArubaIndex = (idx: string): { mac: string; ip: string } | null => {
        const parts = idx.split(".").map(n => parseInt(n, 10));
        if (parts.length < 10 || parts.slice(0, 10).some(n => isNaN(n) || n < 0 || n > 255)) return null;
        const mac = parts.slice(0, 6).map(n => n.toString(16).padStart(2, "0")).join(":");
        const ip = parts.slice(6, 10).join(".");
        if (ip === "0.0.0.0") return null;
        return { mac, ip };
    };

    const essidByBssid = new Map<string, string>();
    for (const r of essidRows) {
        const bssid = oidSuffixToMac(r.oid, OID_BSSID_ESSID);
        if (bssid && r.value) essidByBssid.set(bssid, r.value.trim());
    }

    const roleByIdx = new Map<string, string>();
    for (const r of roleRows) {
        const idx = extractIndex(r.oid, OID_USER_ROLE);
        if (idx && r.value) roleByIdx.set(idx, r.value.trim());
    }

    const bssidByIdx = new Map<string, string>();
    for (const r of bssidRows) {
        const idx = extractIndex(r.oid, OID_USER_BSSID);
        const bssid = parseHexMacValue(r.value);
        if (idx && bssid) bssidByIdx.set(idx, bssid);
    }

    const vlanByIdx = new Map<string, string>();
    for (const r of vlanRows) {
        const idx = extractIndex(r.oid, OID_USER_VLAN);
        const vlanNum = parseInt(r.value.trim(), 10);
        if (idx && !isNaN(vlanNum) && vlanNum > 0) vlanByIdx.set(idx, `VLAN ${vlanNum}`);
    }

    const clients: Array<{
        ip: string;
        mac: string;
        wlcName: string;
        apName: string | null;
        ssid: string | null;
        wlcIntf: string | null;
        site: string | null;
        idf: string | null;
    }> = [];

    const seenAps = new Set<string>();
    const primaryRows = apRows.length > 0 ? apRows : roleRows;
    const primaryOid = apRows.length > 0 ? OID_USER_AP : OID_USER_ROLE;

    for (const r of primaryRows) {
        const idx = extractIndex(r.oid, primaryOid);
        if (!idx) continue;
        const parsed = parseArubaIndex(idx);
        if (!parsed) continue;

        const apName = apRows.length > 0 ? (r.value.trim() || null) : null;
        if (apName) seenAps.add(apName);
        const bssid = bssidByIdx.get(idx);
        const essid = (bssid ? essidByBssid.get(bssid) : null) || roleByIdx.get(idx) || null;
        const vlan = vlanByIdx.get(idx) || null;
        const derived = deriveSiteAndIdfFromAp(apName);
        clients.push({
            ip: parsed.ip,
            mac: parsed.mac,
            wlcName: ctrl.name,
            apName: apName || ctrl.name,
            ssid: essid,
            wlcIntf: vlan,
            site: "CRM",
            idf: derived.idf || "WIFI"
        });
    }

    return { apCount: seenAps.size, clients };
}

async function pollMerakiWireless(apiKey: string) {
    const clients: Array<{
        ip: string;
        mac: string;
        wlcName: string;
        apName: string | null;
        ssid: string | null;
        wlcIntf: string | null;
        site: string | null;
        idf: string | null;
    }> = [];

    if (!apiKey) return { apCount: 0, clients };

    const headers = {
        "X-Cisco-Meraki-API-Key": apiKey,
        "Accept": "application/json"
    };
    const ipv4Re = /^(\d{1,3}\.){3}\d{1,3}$/;
    const seenAps = new Set<string>();

    try {
        const orgsRes = await axios.get("https://api.meraki.com/api/v1/organizations", { headers, timeout: 15000 });
        const orgs = Array.isArray(orgsRes.data) ? orgsRes.data : [];

        for (const org of orgs) {
            const netsRes = await axios.get(`https://api.meraki.com/api/v1/organizations/${org.id}/networks`, { headers, timeout: 15000 }).catch(() => null);
            const networks = Array.isArray(netsRes?.data) ? netsRes.data : [];
            const wirelessNets = networks.filter((n: any) =>
                Array.isArray(n.productTypes) && n.productTypes.includes("wireless")
            );

            for (const net of wirelessNets) {
                // Respect Meraki API 10 req/s rate limit with brief pacing + 429 retry
                await new Promise(r => setTimeout(r, 150));
                const url = `https://api.meraki.com/api/v1/networks/${net.id}/clients?timespan=2400&perPage=1000`;
                let clRes = await axios.get(url, { headers, timeout: 20000 }).catch(async (err: any) => {
                    if (err?.response?.status === 429) {
                        const retrySec = Math.min(5, Number(err.response.headers?.["retry-after"]) || 2);
                        await new Promise(r => setTimeout(r, retrySec * 1000));
                        return axios.get(url, { headers, timeout: 20000 }).catch(() => null);
                    }
                    return null;
                });
                const rawClients = Array.isArray(clRes?.data) ? clRes.data : [];

                for (const cl of rawClients) {
                    // Only wireless clients (have ssid or wireless connection)
                    if (!cl?.ssid && String(cl?.recentDeviceConnection || "").toLowerCase() !== "wireless") continue;
                    const ip = String(cl.ip || "").trim();
                    const mac = parseHexMacValue(String(cl.mac || ""));
                    if (!ip || !mac || ip === "0.0.0.0" || !ipv4Re.test(ip)) continue;

                    const apName = String(cl.recentDeviceName || "").trim() || null;
                    if (apName) seenAps.add(apName);
                    const ssid = String(cl.ssid || "").trim() || null;
                    const vlan = cl.vlan !== undefined && cl.vlan !== null ? `VLAN ${cl.vlan}` : null;
                    const derived = deriveSiteAndIdfFromAp(apName || String(net.name || ""));
                    const netLower = String(net.name || "").toLowerCase();
                    const site = (netLower.includes("crmc") || netLower.includes("cape"))
                        ? "CRM"
                        : (derived.site || "MERAKI");

                    clients.push({
                        ip,
                        mac,
                        wlcName: `Meraki (${net.name || "Wireless"})`,
                        apName: apName || `Meraki AP (${net.name || "Wireless"})`,
                        ssid,
                        wlcIntf: vlan,
                        site,
                        idf: derived.idf || "WIFI"
                    });
                }
            }
        }
    } catch (err: any) {
        console.warn(`[WLC-SYNC] Meraki wireless poll skipped: ${err?.message || err}`);
    }

    return { apCount: seenAps.size, clients };
}

async function run() {
    const startMs = Date.now();
    const community = cleanEnv(process.env.WLC_SNMP_COMMUNITY);
    if (!community) {
        console.error("[WLC-SYNC] Missing WLC_SNMP_COMMUNITY in .env — aborting.");
        process.exit(1);
    }

    const controllers: WlcTarget[] = [];
    const campusIp = cleanEnv(process.env.WLC_CAMPUS_IP);
    const ambIp = cleanEnv(process.env.WLC_AMB_IP);
    const wlc9800Ip = cleanEnv(process.env.WLC_9800_IP);
    if (campusIp) controllers.push({ name: "KEL-2MC-WLC-CAMPUS", ip: campusIp });
    if (ambIp) controllers.push({ name: "KEL-2MC-WLC-AMB", ip: ambIp });
    if (wlc9800Ip) controllers.push({ name: "WLC-AMB-9800", ip: wlc9800Ip });

    const arubaIps = cleanEnv(process.env.ARUBA_WLC_IP).split(",").map(s => s.trim()).filter(Boolean);
    const arubaComm = cleanEnv(process.env.ARUBA_SNMP_COMMUNITY) || community;
    const arubaControllers: WlcTarget[] = arubaIps.map((ip, i) => ({
        name: arubaIps.length > 1 ? `CRMC-ARUBA-WLC-${i + 1}` : "CRMC-ARUBA-WLC",
        ip
    }));

    const merakiApiKey = cleanEnv(process.env.MERAKI_API_KEY);
    if (controllers.length === 0 && arubaControllers.length === 0 && !merakiApiKey) {
        console.warn("[WLC-SYNC] No WLC IPs, ARUBA_WLC_IP, or MERAKI_API_KEY configured in .env.");
        process.exit(0);
    }

    try {
        const latestSnap = await prisma.crawlSnapshot.findFirst({
            orderBy: { snapshotNumber: "desc" },
            select: { id: true, snapshotNumber: true }
        });
        if (!latestSnap) {
            console.warn("[WLC-SYNC] No CrawlSnapshot exists yet — run an initial network crawl first.");
            process.exit(0);
        }

        const [ciscoResults, arubaResults, merakiResult] = await Promise.all([
            Promise.all(controllers.map(c => pollController(c, community))),
            Promise.all(arubaControllers.map(c => pollArubaController(c, arubaComm))),
            pollMerakiWireless(merakiApiKey)
        ]);
        const allClients = [
            ...ciscoResults.flatMap(r => r.clients),
            ...arubaResults.flatMap(r => r.clients),
            ...merakiResult.clients
        ];
        const totalAps =
            ciscoResults.reduce((sum, r) => sum + r.apCount, 0) +
            arubaResults.reduce((sum, r) => sum + r.apCount, 0) +
            merakiResult.apCount;

        const now = new Date();
        const startOfToday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

        // Load today's existing WIRELESS sightings so we only insert new devices or AP roams
        const todayExisting = await prisma.crawlerIpSighting.findMany({
            where: {
                recordType: "WIRELESS",
                seenAt: { gte: startOfToday }
            },
            select: { id: true, ipAddress: true, macAddress: true, accessSwitch: true, accessPort: true }
        });

        const existingMap = new Map<string, string>();
        for (const row of todayExisting) {
            const key = `${row.ipAddress}|${row.macAddress || ""}|${row.accessSwitch || ""}|${row.accessPort || ""}`;
            existingMap.set(key, row.id);
        }

        const toInsert: any[] = [];
        const toTouchIds: string[] = [];
        const batchSeen = new Set<string>();

        for (const cl of allClients) {
            const accessSwitch = cl.apName || cl.wlcName;
            const accessPort = cl.ssid ? `SSID: ${cl.ssid}` : "Wireless";
            const key = `${cl.ip}|${cl.mac}|${accessSwitch}|${accessPort}`;
            if (batchSeen.has(key)) continue;
            batchSeen.add(key);

            const existingId = existingMap.get(key);
            if (existingId) {
                toTouchIds.push(existingId);
            } else {
                toInsert.push({
                    snapshotId: latestSnap.id,
                    snapshotNumber: latestSnap.snapshotNumber,
                    seenAt: now,
                    ipAddress: cl.ip,
                    macAddress: cl.mac,
                    recordType: "WIRELESS",
                    subnetCidr: `${cl.ip.split(".").slice(0, 3).join(".")}.0/24`,
                    vlanId: cl.wlcIntf || "WIFI",
                    vlanDescription: cl.ssid ? `Wireless SSID: ${cl.ssid}` : "Wireless Client",
                    gatewaySwitch: cl.wlcName,
                    gatewayInterface: cl.wlcIntf || "Wireless",
                    accessSwitch,
                    accessPort,
                    site: cl.site || "KEL",
                    idf: cl.idf || "WIFI"
                });
            }
        }

        const BATCH = 1000;
        for (let i = 0; i < toInsert.length; i += BATCH) {
            await prisma.crawlerIpSighting.createMany({ data: toInsert.slice(i, i + BATCH) });
        }

        for (let i = 0; i < toTouchIds.length; i += BATCH) {
            await prisma.crawlerIpSighting.updateMany({
                where: { id: { in: toTouchIds.slice(i, i + BATCH) } },
                data: { seenAt: now }
            });
        }

        // Prune wireless sightings older than 30 days
        const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
        await prisma.crawlerIpSighting.deleteMany({
            where: { recordType: "WIRELESS", seenAt: { lt: thirtyDaysAgo } }
        }).catch(() => {});

        const ciscoCount = ciscoResults.reduce((s, r) => s + r.clients.length, 0);
        const arubaCount = arubaResults.reduce((s, r) => s + r.clients.length, 0);
        const merakiCount = merakiResult.clients.length;
        const elapsedSec = ((Date.now() - startMs) / 1000).toFixed(1);
        const msg = `Synced ${allClients.length} wireless clients (Cisco: ${ciscoCount}, Aruba: ${arubaCount}, Meraki: ${merakiCount}) across ${totalAps} APs (${toInsert.length} new/roamed, ${toTouchIds.length} refreshed) in ${elapsedSec}s.`;
        console.log(`[${now.toISOString()}] [WLC-SYNC] ${msg}`);

        await prisma.backgroundJob.upsert({
            where: { name: "WLC Wireless IP Sync" },
            create: { name: "WLC Wireless IP Sync", lastRun: now, status: "SUCCESS", message: msg },
            update: { lastRun: now, status: "SUCCESS", message: msg }
        });
    } catch (err: any) {
        console.error("[WLC-SYNC] Error:", err);
        await prisma.backgroundJob.upsert({
            where: { name: "WLC Wireless IP Sync" },
            create: { name: "WLC Wireless IP Sync", lastRun: new Date(), status: "FAILURE", message: err?.message || "WLC sync failed" },
            update: { lastRun: new Date(), status: "FAILURE", message: err?.message || "WLC sync failed" }
        }).catch(() => {});
        process.exit(1);
    } finally {
        await prisma.$disconnect();
    }
}

run();
