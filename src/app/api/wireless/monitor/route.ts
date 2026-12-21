import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { hasPermission } from "@/app/actions/permissions";
import { fetchWlcClientTelemetry } from "@/lib/wlc";
import { logAudit } from "@/lib/audit";
import { getApUpstreamSwitchMap, lookupApUpstream } from "@/lib/crawler/ap-switch-map";

export const dynamic = "force-dynamic";

function inferVendor(controllerName?: string | null): string {
    const c = String(controllerName || "").toLowerCase();
    if (c.includes("aruba")) return "Aruba";
    if (c.includes("meraki")) return "Meraki";
    if (c.includes("9800")) return "Cisco 9800";
    return "Cisco AireOS";
}

function cleanSsid(accessPort?: string | null): string {
    const raw = String(accessPort || "").trim();
    if (!raw) return "Unknown";
    return raw.replace(/^SSID:\s*/i, "").trim() || "Unknown";
}

export async function GET(request: NextRequest) {
    try {
        const session = await auth();
        const role = (session?.user as any)?.role || "USER";
        if (!session?.user || !(await hasPermission(role, "wireless", session.user.id))) {
            return NextResponse.json({ error: "Forbidden" }, { status: 403 });
        }

        const { searchParams } = new URL(request.url);
        const liveMac = searchParams.get("liveMac")?.trim();

        // On-demand live SNMP RSSI/SNR/Status probe + 30-day RF & roaming history for a single wireless MAC
        if (liveMac) {
            const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
            const [telemetry, historyRows] = await Promise.all([
                fetchWlcClientTelemetry(liveMac),
                prisma.crawlerIpSighting.findMany({
                    where: {
                        recordType: "WIRELESS",
                        macAddress: { equals: liveMac, mode: "insensitive" },
                        seenAt: { gte: thirtyDaysAgo }
                    },
                    orderBy: { seenAt: "desc" },
                    take: 60,
                    select: {
                        seenAt: true,
                        ipAddress: true,
                        accessSwitch: true,
                        accessPort: true,
                        gatewaySwitch: true,
                        rssi: true,
                        snr: true
                    }
                }).catch(() => [])
            ]);
            const history = historyRows.map(h => ({
                seenAt: h.seenAt.toISOString(),
                ipAddress: h.ipAddress,
                apName: h.accessSwitch || h.gatewaySwitch || "—",
                ssid: cleanSsid(h.accessPort),
                controller: h.gatewaySwitch || "WLC",
                rssi: h.rssi ?? null,
                snr: h.snr ?? null
            }));
            logAudit(
                "WIRELESS_LIVE_PROBE",
                `Live wireless signal probe for MAC ${liveMac} (${telemetry?.found ? `${telemetry.wlcName || "WLC"}, RSSI: ${telemetry.rssi ?? "—"} dBm` : "not associated"})`,
                session.user.id
            ).catch(() => {});
            return NextResponse.json({ telemetry, history });
        }

        const windowParam = (searchParams.get("window") || "24h").toLowerCase(); // live | 24h | 7d | 30d
        const controllerFilter = searchParams.get("controller")?.trim() || null;
        const ssidFilter = searchParams.get("ssid")?.trim() || null;
        const siteFilter = searchParams.get("site")?.trim() || null;
        const apFilter = searchParams.get("ap")?.trim() || null;
        const weakOnly = searchParams.get("weakOnly") === "1";
        const q = (searchParams.get("q") || "").trim().toLowerCase();
        const isExport = searchParams.get("export") === "1";
        const page = Math.max(1, parseInt(searchParams.get("page") || "1", 10) || 1);
        const limit = Math.min(500, Math.max(10, parseInt(searchParams.get("limit") || "25", 10) || 25));
        const sortBy = (searchParams.get("sortBy") || "").trim();
        const sortDir = (searchParams.get("sortDir") || "desc").toLowerCase() === "asc" ? 1 : -1;
        // Per-column filters for Wireless Clients
        const colClient = (searchParams.get("colClient") || "").trim().toLowerCase();
        const colAp = (searchParams.get("colAp") || "").trim().toLowerCase();
        const colSsid = (searchParams.get("colSsid") || "").trim().toLowerCase();
        const colSite = (searchParams.get("colSite") || "").trim().toLowerCase();
        const colCtrl = (searchParams.get("colCtrl") || "").trim().toLowerCase();

        const now = Date.now();
        const sevenDaysAgo = new Date(now - 7 * 24 * 60 * 60 * 1000);
        const windowStart = windowParam === "live"
            ? new Date(now - 90 * 60 * 1000)
            : windowParam === "24h"
            ? new Date(now - 24 * 60 * 60 * 1000)
            : windowParam === "7d"
            ? sevenDaysAgo
            : new Date(now - 30 * 24 * 60 * 60 * 1000);

        // Fetch sync job status + sightings + cached AP->Upstream Switch map
        let syncJob: any = null;
        let rows: any[] = [];
        let apSwitchMap = new Map<string, any>();
        try {
            const [job, sightings, swMap] = await Promise.all([
                prisma.backgroundJob.findUnique({ where: { name: "WLC Wireless IP Sync" } }).catch(() => null),
                prisma.crawlerIpSighting.findMany({
                    where: {
                        recordType: "WIRELESS",
                        seenAt: { gte: windowStart < sevenDaysAgo ? windowStart : sevenDaysAgo }
                    },
                    orderBy: { seenAt: "desc" },
                    take: 35000
                }),
                getApUpstreamSwitchMap(prisma)
            ]);
            syncJob = job;
            rows = sightings;
            apSwitchMap = swMap;
        } catch (err: any) {
            const msg = String(err?.message || "");
            if (msg.includes("CrawlerIpSighting") || msg.includes("does not exist")) {
                return NextResponse.json({ needsSchemaPush: true });
            }
            throw err;
        }

        // Determine "active/latest" cutoff (within 65 min of the most recent sync timestamp)
        const latestSeenMs = rows.length > 0 ? new Date(rows[0].seenAt).getTime() : now;
        const activeCutoffMs = latestSeenMs - 65 * 60 * 1000;

        // Rollups
        const controllerMap = new Map<string, { name: string; vendor: string; activeMacs: Set<string>; windowMacs: Set<string>; aps: Set<string> }>();
        const ssidMap = new Map<string, { ssid: string; activeMacs: Set<string>; windowMacs: Set<string> }>();
        const siteMap = new Map<string, { site: string; activeMacs: Set<string>; windowMacs: Set<string>; aps: Set<string> }>();
        const apMap = new Map<string, {
            apName: string;
            controller: string;
            vendor: string;
            site: string;
            idf: string;
            activeMacs: Set<string>;
            recent7dMacs: Set<string>;
            ssids: Set<string>;
            rssiSum: number;
            rssiCount: number;
            weakMacs: Set<string>;
            lastSeen: Date;
        }>();
        const clientMap = new Map<string, {
            ipAddress: string;
            macAddress: string;
            apName: string;
            ssid: string;
            controller: string;
            vendor: string;
            site: string;
            idf: string;
            vlan: string;
            lastSeen: Date;
            apsSeen: Set<string>;
            isActive: boolean;
            rssi: number | null;
            snr: number | null;
        }>();

        const activeClientsSet = new Set<string>();
        const windowClientsSet = new Set<string>();
        const activeApsSet = new Set<string>();

        type VendorBucket = "cisco" | "aruba" | "meraki";
        const toVendorBucket = (v: string): VendorBucket => {
            const lv = v.toLowerCase();
            if (lv.includes("meraki")) return "meraki";
            if (lv.includes("aruba")) return "aruba";
            return "cisco";
        };
        const makeVendorAcc = () => ({
            activeClients: new Set<string>(),
            windowClients: new Set<string>(),
            activeAps: new Set<string>(),
            totalAps: new Set<string>(),
            controllers: new Set<string>(),
            ssids: new Set<string>(),
            goneDarkAps: 0
        });
        const vendorAcc: Record<VendorBucket, ReturnType<typeof makeVendorAcc>> = {
            cisco: makeVendorAcc(),
            aruba: makeVendorAcc(),
            meraki: makeVendorAcc()
        };

        for (const r of rows) {
            const seenMs = new Date(r.seenAt).getTime();
            const inSelectedWindow = seenMs >= windowStart.getTime();
            const isActive = seenMs >= activeCutoffMs;
            const mac = r.macAddress || r.ipAddress;
            const ctrl = r.gatewaySwitch || "WLC";
            const vendor = inferVendor(ctrl);
            const apName = r.accessSwitch || ctrl;
            const ssid = cleanSsid(r.accessPort);
            const site = (r.site || "UNK").toUpperCase();
            const idf = (r.idf || "WIFI").toUpperCase();

            // Always track AP 7-day baseline for Gone-Dark detection
            if (!apMap.has(apName)) {
                apMap.set(apName, {
                    apName,
                    controller: ctrl,
                    vendor,
                    site,
                    idf,
                    activeMacs: new Set(),
                    recent7dMacs: new Set(),
                    ssids: new Set(),
                    rssiSum: 0,
                    rssiCount: 0,
                    weakMacs: new Set(),
                    lastSeen: new Date(r.seenAt)
                });
            }
            const apEntry = apMap.get(apName)!;
            const vBucket = toVendorBucket(vendor);
            vendorAcc[vBucket].totalAps.add(apName);
            apEntry.recent7dMacs.add(mac);
            if (isActive) {
                apEntry.activeMacs.add(mac);
                activeApsSet.add(apName);
                vendorAcc[vBucket].activeAps.add(apName);
                if (typeof r.rssi === "number") {
                    apEntry.rssiSum += r.rssi;
                    apEntry.rssiCount += 1;
                    if (r.rssi < -72) apEntry.weakMacs.add(mac);
                }
            }
            if (ssid !== "Unknown") apEntry.ssids.add(ssid);

            if (!inSelectedWindow) continue;

            windowClientsSet.add(mac);
            vendorAcc[vBucket].windowClients.add(mac);
            vendorAcc[vBucket].controllers.add(ctrl);
            if (ssid !== "Unknown") vendorAcc[vBucket].ssids.add(ssid);
            if (isActive) {
                activeClientsSet.add(mac);
                vendorAcc[vBucket].activeClients.add(mac);
            }

            // Controller rollup
            if (!controllerMap.has(ctrl)) {
                controllerMap.set(ctrl, { name: ctrl, vendor, activeMacs: new Set(), windowMacs: new Set(), aps: new Set() });
            }
            const cEntry = controllerMap.get(ctrl)!;
            cEntry.windowMacs.add(mac);
            if (isActive) cEntry.activeMacs.add(mac);
            cEntry.aps.add(apName);

            // SSID rollup
            if (!ssidMap.has(ssid)) {
                ssidMap.set(ssid, { ssid, activeMacs: new Set(), windowMacs: new Set() });
            }
            const sEntry = ssidMap.get(ssid)!;
            sEntry.windowMacs.add(mac);
            if (isActive) sEntry.activeMacs.add(mac);

            // Site rollup
            if (!siteMap.has(site)) {
                siteMap.set(site, { site, activeMacs: new Set(), windowMacs: new Set(), aps: new Set() });
            }
            const stEntry = siteMap.get(site)!;
            stEntry.windowMacs.add(mac);
            if (isActive) stEntry.activeMacs.add(mac);
            stEntry.aps.add(apName);

            // Client rollup (ordered desc, first seen is most recent AP/IP)
            if (!clientMap.has(mac)) {
                clientMap.set(mac, {
                    ipAddress: r.ipAddress,
                    macAddress: r.macAddress || "—",
                    apName,
                    ssid,
                    controller: ctrl,
                    vendor,
                    site,
                    idf,
                    vlan: r.vlanId || "WIFI",
                    lastSeen: new Date(r.seenAt),
                    apsSeen: new Set([apName]),
                    isActive,
                    rssi: typeof r.rssi === "number" ? r.rssi : null,
                    snr: typeof r.snr === "number" ? r.snr : null
                });
            } else {
                const cl = clientMap.get(mac)!;
                cl.apsSeen.add(apName);
                if (isActive) cl.isActive = true;
                if (cl.rssi === null && typeof r.rssi === "number") cl.rssi = r.rssi;
                if (cl.snr === null && typeof r.snr === "number") cl.snr = r.snr;
            }
        }

        const controllers = Array.from(controllerMap.values())
            .map(c => ({
                name: c.name,
                vendor: c.vendor,
                activeClients: c.activeMacs.size,
                windowClients: c.windowMacs.size,
                apCount: c.aps.size
            }))
            .sort((a, b) => b.activeClients - a.activeClients);

        const ssids = Array.from(ssidMap.values())
            .map(s => ({
                ssid: s.ssid,
                activeClients: s.activeMacs.size,
                windowClients: s.windowMacs.size
            }))
            .sort((a, b) => b.activeClients - a.activeClients || b.windowClients - a.windowClients);

        const sites = Array.from(siteMap.values())
            .map(s => ({
                site: s.site,
                apCount: s.aps.size,
                activeClients: s.activeMacs.size,
                windowClients: s.windowMacs.size
            }))
            .sort((a, b) => b.activeClients - a.activeClients || b.windowClients - a.windowClients);

        const apsAll = Array.from(apMap.values()).map(a => {
            const up = lookupApUpstream(apSwitchMap, a.apName);
            return {
                apName: a.apName,
                controller: a.controller,
                vendor: a.vendor,
                site: a.site,
                idf: a.idf,
                activeClients: a.activeMacs.size,
                recent7dClients: a.recent7dMacs.size,
                avgRssi: a.rssiCount > 0 ? Math.round(a.rssiSum / a.rssiCount) : null,
                weakClients: a.weakMacs.size,
                upstreamSwitch: up ? {
                    switchHostname: up.switchHostname,
                    switchPort: up.switchPort,
                    switchIp: up.switchIp
                } : null,
                ssids: Array.from(a.ssids),
                lastSeen: a.lastSeen.toISOString(),
                isGoneDark: a.activeMacs.size === 0 && a.recent7dMacs.size >= 3 && (latestSeenMs - a.lastSeen.getTime()) > 2 * 60 * 60 * 1000
            };
        });

        const matchesApSearch = (a: any) => {
            if (!q) return true;
            return (
                a.apName.toLowerCase().includes(q) ||
                a.controller.toLowerCase().includes(q) ||
                a.site.toLowerCase().includes(q) ||
                a.idf.toLowerCase().includes(q) ||
                (a.upstreamSwitch?.switchHostname || "").toLowerCase().includes(q) ||
                (a.upstreamSwitch?.switchPort || "").toLowerCase().includes(q) ||
                (a.ssids || []).some((s: string) => s.toLowerCase().includes(q))
            );
        };

        const busiestAps = [...apsAll]
            .filter(a =>
                (!controllerFilter || a.controller === controllerFilter) &&
                (!siteFilter || a.site === siteFilter) &&
                (!ssidFilter || a.ssids.includes(ssidFilter)) &&
                matchesApSearch(a)
            )
            .sort((a, b) => b.activeClients - a.activeClients || b.recent7dClients - a.recent7dClients);

        const goneDarkAps = apsAll
            .filter(a =>
                a.isGoneDark &&
                (!controllerFilter || a.controller === controllerFilter) &&
                (!siteFilter || a.site === siteFilter) &&
                matchesApSearch(a)
            )
            .sort((a, b) => b.recent7dClients - a.recent7dClients);

        let clients = Array.from(clientMap.values()).map(cl => ({
            ipAddress: cl.ipAddress,
            macAddress: cl.macAddress,
            apName: cl.apName,
            ssid: cl.ssid,
            controller: cl.controller,
            vendor: cl.vendor,
            site: cl.site,
            idf: cl.idf,
            vlan: cl.vlan,
            lastSeen: cl.lastSeen.toISOString(),
            roamCount: cl.apsSeen.size,
            isActive: cl.isActive,
            rssi: cl.rssi,
            snr: cl.snr
        }));

        const weakSignalCount = clients.filter(c => c.rssi !== null && c.rssi < -72).length;

        if (controllerFilter) clients = clients.filter(c => c.controller === controllerFilter);
        if (ssidFilter) clients = clients.filter(c => c.ssid === ssidFilter);
        if (siteFilter) clients = clients.filter(c => c.site === siteFilter);
        if (apFilter) clients = clients.filter(c => c.apName === apFilter);
        if (weakOnly) clients = clients.filter(c => c.rssi !== null && c.rssi < -72);
        if (q) {
            const cleanMac = q.replace(/[^a-f0-9]/g, "");
            clients = clients.filter(c =>
                c.ipAddress.toLowerCase().includes(q) ||
                c.macAddress.toLowerCase().includes(q) ||
                (cleanMac.length >= 4 && c.macAddress.replace(/:/g, "").includes(cleanMac)) ||
                c.apName.toLowerCase().includes(q) ||
                c.ssid.toLowerCase().includes(q) ||
                c.site.toLowerCase().includes(q) ||
                c.controller.toLowerCase().includes(q)
            );
        }

        for (const ap of apsAll) {
            if (ap.isGoneDark) {
                vendorAcc[toVendorBucket(ap.vendor)].goneDarkAps += 1;
            }
        }

        const vendorSummary = {
            cisco: {
                activeClients: vendorAcc.cisco.activeClients.size,
                uniqueClientsWindow: vendorAcc.cisco.windowClients.size,
                activeAps: vendorAcc.cisco.activeAps.size,
                totalApsKnown: vendorAcc.cisco.totalAps.size,
                controllersCount: vendorAcc.cisco.controllers.size,
                ssidsCount: vendorAcc.cisco.ssids.size,
                goneDarkApsCount: vendorAcc.cisco.goneDarkAps
            },
            aruba: {
                activeClients: vendorAcc.aruba.activeClients.size,
                uniqueClientsWindow: vendorAcc.aruba.windowClients.size,
                activeAps: vendorAcc.aruba.activeAps.size,
                totalApsKnown: vendorAcc.aruba.totalAps.size,
                controllersCount: vendorAcc.aruba.controllers.size,
                ssidsCount: vendorAcc.aruba.ssids.size,
                goneDarkApsCount: vendorAcc.aruba.goneDarkAps
            },
            meraki: {
                activeClients: vendorAcc.meraki.activeClients.size,
                uniqueClientsWindow: vendorAcc.meraki.windowClients.size,
                activeAps: vendorAcc.meraki.activeAps.size,
                totalApsKnown: vendorAcc.meraki.totalAps.size,
                controllersCount: vendorAcc.meraki.controllers.size,
                ssidsCount: vendorAcc.meraki.ssids.size,
                goneDarkApsCount: vendorAcc.meraki.goneDarkAps
            }
        };

        if (colClient) {
            const cleanM = colClient.replace(/[^a-f0-9]/g, "");
            clients = clients.filter(c =>
                c.ipAddress.toLowerCase().includes(colClient) ||
                c.macAddress.toLowerCase().includes(colClient) ||
                (cleanM.length >= 2 && c.macAddress.replace(/:/g, "").includes(cleanM))
            );
        }
        if (colAp) clients = clients.filter(c => c.apName.toLowerCase().includes(colAp));
        if (colSsid) {
            clients = clients.filter(c =>
                c.ssid.toLowerCase().includes(colSsid) ||
                c.vlan.toLowerCase().includes(colSsid)
            );
        }
        if (colSite) {
            clients = clients.filter(c =>
                c.site.toLowerCase().includes(colSite) ||
                c.idf.toLowerCase().includes(colSite)
            );
        }
        if (colCtrl) {
            clients = clients.filter(c =>
                c.controller.toLowerCase().includes(colCtrl) ||
                c.vendor.toLowerCase().includes(colCtrl)
            );
        }

        if (sortBy) {
            const ipNum = (ip: string) => {
                const p = ip.split(".").map(Number);
                return p.length === 4 && p.every(n => !isNaN(n)) ? ((p[0] * 16777216) + (p[1] * 65536) + (p[2] * 256) + p[3]) : 0;
            };
            clients.sort((a, b) => {
                let cmp = 0;
                switch (sortBy) {
                    case "ip": cmp = ipNum(a.ipAddress) - ipNum(b.ipAddress); break;
                    case "ap": cmp = a.apName.localeCompare(b.apName, undefined, { numeric: true }); break;
                    case "ssid": cmp = a.ssid.localeCompare(b.ssid); break;
                    case "site": cmp = `${a.site}/${a.idf}`.localeCompare(`${b.site}/${b.idf}`); break;
                    case "controller": cmp = a.controller.localeCompare(b.controller); break;
                    case "lastSeen": cmp = new Date(a.lastSeen).getTime() - new Date(b.lastSeen).getTime(); break;
                    case "rssi": cmp = (a.rssi ?? -999) - (b.rssi ?? -999); break;
                    default: cmp = 0;
                }
                return cmp * sortDir;
            });
        }

        const totalClients = clients.length;
        const startIdx = (page - 1) * limit;
        const responseClients = isExport ? clients : clients.slice(startIdx, startIdx + limit);

        if (isExport) {
            const filterSummary = [
                controllerFilter ? `controller=${controllerFilter}` : null,
                ssidFilter ? `ssid=${ssidFilter}` : null,
                siteFilter ? `site=${siteFilter}` : null,
                apFilter ? `ap=${apFilter}` : null,
                weakOnly ? "weakOnly=1" : null,
                q ? `q=${q}` : null
            ].filter(Boolean).join(", ") || "all";
            logAudit(
                "WIRELESS_EXPORT",
                `Exported ${totalClients} wireless client records (window=${windowParam}, filters: ${filterSummary})`,
                session.user.id
            ).catch(() => {});
        }

        // Fetch 30-minute WirelessTelemetrySnapshot history for Peak / Average & Trend analytics
        const statsLookbackMs =
            windowParam === "30d" ? 30 * 24 * 60 * 60 * 1000 :
            windowParam === "7d" ? 7 * 24 * 60 * 60 * 1000 :
            24 * 60 * 60 * 1000;
        const statsSince = new Date(Date.now() - statsLookbackMs);
        const snapRows = await prisma.wirelessTelemetrySnapshot.findMany({
            where: { timestamp: { gte: statsSince } },
            orderBy: { timestamp: "asc" },
            select: {
                timestamp: true,
                activeClients: true,
                uniqueClients24h: true,
                activeAps: true,
                ciscoClients: true,
                arubaClients: true,
                merakiClients: true,
                ciscoAps: true,
                arubaAps: true,
                merakiAps: true,
                avgRssi: true,
                weakClients: true,
                apCounts: true
            }
        }).catch(() => []);

        const apStatsAcc = new Map<string, { peak: number; sum: number; count: number }>();
        let peakActiveClients = 0, peakActiveClientsAt: string | null = null, sumActiveClients = 0, minActiveClients = Infinity;
        let peakUnique24h = 0, peakUnique24hAt: string | null = null, sumUnique24h = 0, minUnique24h = Infinity;
        let peakActiveAps = 0, peakActiveApsAt: string | null = null, sumActiveAps = 0, minActiveAps = Infinity;
        let peakAvgAssoc = 0, peakAvgAssocAt: string | null = null, sumAvgAssoc = 0, minAvgAssoc = Infinity;
        let peakSingleApCount = 0, peakSingleApName: string | null = null, peakSingleApAt: string | null = null;
        let peakWeakClients = 0, sumWeakClients = 0;
        let sumAvgRssi = 0, rssiSnapCount = 0, worstAvgRssi: number | null = null;
        const vStats = {
            cisco: { peakClients: 0, sumClients: 0, peakAps: 0, sumAps: 0 },
            aruba: { peakClients: 0, sumClients: 0, peakAps: 0, sumAps: 0 },
            meraki: { peakClients: 0, sumClients: 0, peakAps: 0, sumAps: 0 }
        };

        for (const s of snapRows) {
            const ts = s.timestamp.toISOString();
            sumActiveClients += s.activeClients;
            if (s.activeClients >= peakActiveClients) { peakActiveClients = s.activeClients; peakActiveClientsAt = ts; }
            if (s.activeClients < minActiveClients) minActiveClients = s.activeClients;

            sumUnique24h += s.uniqueClients24h;
            if (s.uniqueClients24h >= peakUnique24h) { peakUnique24h = s.uniqueClients24h; peakUnique24hAt = ts; }
            if (s.uniqueClients24h < minUnique24h) minUnique24h = s.uniqueClients24h;

            sumActiveAps += s.activeAps;
            if (s.activeAps >= peakActiveAps) { peakActiveAps = s.activeAps; peakActiveApsAt = ts; }
            if (s.activeAps < minActiveAps) minActiveAps = s.activeAps;

            const avgAssoc = s.activeAps > 0 ? Number((s.activeClients / s.activeAps).toFixed(1)) : 0;
            sumAvgAssoc += avgAssoc;
            if (avgAssoc >= peakAvgAssoc) { peakAvgAssoc = avgAssoc; peakAvgAssocAt = ts; }
            if (avgAssoc < minAvgAssoc) minAvgAssoc = avgAssoc;

            sumWeakClients += s.weakClients;
            if (s.weakClients > peakWeakClients) peakWeakClients = s.weakClients;

            if (typeof s.avgRssi === "number") {
                sumAvgRssi += s.avgRssi;
                rssiSnapCount++;
                if (worstAvgRssi === null || s.avgRssi < worstAvgRssi) worstAvgRssi = s.avgRssi;
            }

            vStats.cisco.sumClients += s.ciscoClients;
            vStats.cisco.peakClients = Math.max(vStats.cisco.peakClients, s.ciscoClients);
            vStats.cisco.sumAps += s.ciscoAps;
            vStats.cisco.peakAps = Math.max(vStats.cisco.peakAps, s.ciscoAps);

            vStats.aruba.sumClients += s.arubaClients;
            vStats.aruba.peakClients = Math.max(vStats.aruba.peakClients, s.arubaClients);
            vStats.aruba.sumAps += s.arubaAps;
            vStats.aruba.peakAps = Math.max(vStats.aruba.peakAps, s.arubaAps);

            vStats.meraki.sumClients += s.merakiClients;
            vStats.meraki.peakClients = Math.max(vStats.meraki.peakClients, s.merakiClients);
            vStats.meraki.sumAps += s.merakiAps;
            vStats.meraki.peakAps = Math.max(vStats.meraki.peakAps, s.merakiAps);

            if (s.apCounts && typeof s.apCounts === "object") {
                for (const [apName, cnt] of Object.entries(s.apCounts as Record<string, number>)) {
                    const n = Number(cnt) || 0;
                    const cur = apStatsAcc.get(apName) || { peak: 0, sum: 0, count: 0 };
                    if (n > cur.peak) cur.peak = n;
                    if (n >= peakSingleApCount) {
                        peakSingleApCount = n;
                        peakSingleApName = apName;
                        peakSingleApAt = ts;
                    }
                    cur.sum += n;
                    cur.count += 1;
                    apStatsAcc.set(apName, cur);
                }
            }
        }

        const nSnaps = snapRows.length;
        const fleetStats = nSnaps > 0 ? {
            sampleCount: nSnaps,
            activeClients: {
                peak: peakActiveClients,
                peakAt: peakActiveClientsAt,
                avg: Math.round(sumActiveClients / nSnaps),
                min: minActiveClients === Infinity ? 0 : minActiveClients
            },
            uniqueClients24h: {
                peak: peakUnique24h,
                peakAt: peakUnique24hAt,
                avg: Math.round(sumUnique24h / nSnaps),
                min: minUnique24h === Infinity ? 0 : minUnique24h
            },
            activeAps: {
                peak: peakActiveAps,
                peakAt: peakActiveApsAt,
                avg: Math.round(sumActiveAps / nSnaps),
                min: minActiveAps === Infinity ? 0 : minActiveAps
            },
            apAssociations: {
                avgPerAp: Number((sumAvgAssoc / nSnaps).toFixed(1)),
                peakAvgPerAp: peakAvgAssoc,
                peakAvgPerApAt: peakAvgAssocAt,
                minAvgPerAp: minAvgAssoc === Infinity ? 0 : minAvgAssoc,
                busiestApPeak: peakSingleApCount,
                busiestApName: peakSingleApName,
                busiestApAt: peakSingleApAt
            },
            avgRssi: {
                avg: rssiSnapCount > 0 ? Math.round(sumAvgRssi / rssiSnapCount) : null,
                worst: worstAvgRssi
            },
            weakClients: {
                peak: peakWeakClients,
                avg: Math.round(sumWeakClients / nSnaps)
            },
            byVendor: {
                cisco: {
                    peakClients: vStats.cisco.peakClients,
                    avgClients: Math.round(vStats.cisco.sumClients / nSnaps),
                    peakAps: vStats.cisco.peakAps,
                    avgAps: Math.round(vStats.cisco.sumAps / nSnaps)
                },
                aruba: {
                    peakClients: vStats.aruba.peakClients,
                    avgClients: Math.round(vStats.aruba.sumClients / nSnaps),
                    peakAps: vStats.aruba.peakAps,
                    avgAps: Math.round(vStats.aruba.sumAps / nSnaps)
                },
                meraki: {
                    peakClients: vStats.meraki.peakClients,
                    avgClients: Math.round(vStats.meraki.sumClients / nSnaps),
                    peakAps: vStats.meraki.peakAps,
                    avgAps: Math.round(vStats.meraki.sumAps / nSnaps)
                }
            }
        } : null;

        // Downsample trend series to at most 96 points for fast rendering
        const step = Math.max(1, Math.ceil(nSnaps / 96));
        const trend = snapRows
            .filter((_, idx) => idx % step === 0 || idx === nSnaps - 1)
            .map(s => ({
                timestamp: s.timestamp.toISOString(),
                activeClients: s.activeClients,
                uniqueClients24h: s.uniqueClients24h,
                activeAps: s.activeAps,
                avgAssocPerAp: s.activeAps > 0 ? Number((s.activeClients / s.activeAps).toFixed(1)) : 0,
                ciscoClients: s.ciscoClients,
                arubaClients: s.arubaClients,
                merakiClients: s.merakiClients,
                avgRssi: s.avgRssi,
                weakClients: s.weakClients
            }));

        const busiestApsEnriched = busiestAps.map(ap => {
            const st = apStatsAcc.get(ap.apName);
            return {
                ...ap,
                peakClients: st ? Math.max(st.peak, ap.activeClients) : ap.activeClients,
                avgClients: st && st.count > 0 ? Math.round(st.sum / st.count) : ap.activeClients
            };
        });

        return NextResponse.json({
            needsSchemaPush: false,
            syncJob: syncJob ? {
                lastRun: syncJob.lastRun,
                status: syncJob.status,
                message: syncJob.message
            } : null,
            summary: {
                activeClients: activeClientsSet.size,
                uniqueClientsWindow: windowClientsSet.size,
                activeAps: activeApsSet.size,
                totalApsKnown: apMap.size,
                ssidsCount: ssids.length,
                controllersCount: controllers.length,
                goneDarkApsCount: goneDarkAps.length,
                weakSignalCount
            },
            fleetStats,
            trend,
            vendorSummary,
            controllers,
            ssids,
            sites,
            busiestAps: busiestApsEnriched,
            goneDarkAps,
            totalClients,
            page,
            limit,
            clients: responseClients
        });
    } catch (err: any) {
        console.error("[WIRELESS-MONITOR] Error:", err);
        return NextResponse.json({ error: err.message || "Failed to load wireless telemetry" }, { status: 500 });
    }
}
