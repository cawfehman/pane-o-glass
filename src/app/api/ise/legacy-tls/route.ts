import { NextRequest, NextResponse } from "next/server";
import https from "https";
import axios from "axios";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { hasPermission } from "@/app/actions/permissions";
import { isLegacyTlsVersion, normalizeTlsVersion, parseCalledStationId } from "@/lib/ise";
import { getApUpstreamSwitchMap, lookupApUpstream } from "@/lib/crawler/ap-switch-map";
import { logAudit } from "@/lib/audit";

export const dynamic = "force-dynamic";

const OG_GRAYLOG_ISE_STREAM_ID = process.env.OG_GRAYLOG_ISE_STREAM_ID || "60ff11b8950aa8572f333457";
const httpsAgent = new https.Agent({ rejectUnauthorized: false });

const WINDOW_SECONDS: Record<string, number> = {
    "24h": 24 * 60 * 60,
    "7d": 7 * 24 * 60 * 60,
    "30d": 30 * 24 * 60 * 60
};

function normalizeMac(raw?: string | null): string | null {
    if (!raw) return null;
    const hex = String(raw).replace(/[^a-fA-F0-9]/g, "").toLowerCase();
    if (hex.length !== 12) return null;
    return hex.match(/.{1,2}/g)!.join(":");
}

function extractKv(raw: string, keys: string[]): string | null {
    for (const key of keys) {
        // Match Key=Value up to comma, newline, or end of string (handles values with spaces inside ISE logs)
        const re = new RegExp(`(?:^|[,\\s;:])${key}=([^,\\r\\n]+)`, "i");
        const m = raw.match(re);
        if (m && m[1]) {
            const val = m[1].trim().replace(/^["']|["']$/g, "");
            if (val && val !== "N/A" && val !== "None" && val !== "-") return val;
        }
    }
    return null;
}

function classifyTlsBucket(ver: string): "tls10" | "tls11" | "ssl3" | "other" {
    const lower = ver.toLowerCase().replace(/\s+/g, "");
    if (lower.includes("1.0") || lower === "tlsv1" || lower === "tls1" || lower === "tlsv10") return "tls10";
    if (lower.includes("1.1") || lower === "tlsv11") return "tls11";
    if (lower.includes("ssl")) return "ssl3";
    return "other";
}

export async function GET(request: NextRequest) {
    try {
        const session = await auth();
        const role = (session?.user as any)?.role || "USER";
        const userId = session?.user?.id;
        if (!session?.user) {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }
        if (!(await hasPermission(role, "ise", userId))) {
            return NextResponse.json({ error: "Forbidden: Cisco ISE permission required" }, { status: 403 });
        }

        const { searchParams } = new URL(request.url);
        const windowKey = WINDOW_SECONDS[searchParams.get("window") || "7d"] ? (searchParams.get("window") || "7d") : "7d";
        const rangeSeconds = WINDOW_SECONDS[windowKey];
        const isExport = searchParams.get("export") === "1";

        const ogUrl = (process.env.OG_GRAYLOG_URL || "https://graylog.cooperhealth.edu:9000").replace(/\/$/, "");
        const ogToken = process.env.OG_GRAYLOG_API_TOKEN || "";

        if (!ogToken) {
            return NextResponse.json({
                configured: false,
                window: windowKey,
                generatedAt: new Date().toISOString(),
                summary: {
                    totalEndpoints: 0,
                    totalEvents: 0,
                    tls10Count: 0,
                    tls11Count: 0,
                    ssl3Count: 0,
                    otherLegacyCount: 0,
                    topProfiles: [],
                    topSites: []
                },
                endpoints: [],
                warning: "Graylog API token is not configured in environment."
            });
        }

        const authHeader = "Basic " + Buffer.from(`${ogToken}:token`).toString("base64");
        const query =
            `CISE_Passed_Authentications AND (` +
            `"TLSVersion=TLSv1.0" OR "TLSVersion=TLSv1.1" OR "TLSVersion=SSLv3" OR "TLSVersion=SSLv2" OR ` +
            `"TLSVersion=TLS 1.0" OR "TLSVersion=TLS 1.1" OR ` +
            `TLSVersion:TLSv1.0 OR TLSVersion:TLSv1.1 OR TLSVersion:SSLv3)`;

        const params = new URLSearchParams({
            query,
            range: rangeSeconds.toString(),
            filter: `streams:${OG_GRAYLOG_ISE_STREAM_ID}`,
            limit: "1500",
            sort: "timestamp:desc"
        });

        let messages: any[] = [];
        let totalResults = 0;
        try {
            const res = await axios.get(`${ogUrl}/api/search/universal/relative?${params.toString()}`, {
                httpsAgent,
                headers: {
                    Authorization: authHeader,
                    Accept: "application/json",
                    "X-Requested-By": "pane-o-glass"
                },
                timeout: 15000
            });
            messages = Array.isArray(res.data?.messages) ? res.data.messages : [];
            totalResults = Number(res.data?.total_results ?? messages.length);
        } catch (err: any) {
            console.error("[ISE-LEGACY-TLS] Graylog query failed:", err?.message || err);
            return NextResponse.json(
                { error: "Failed to query ISE authentication log archive. Verify Graylog connectivity." },
                { status: 502 }
            );
        }

        interface AggEndpoint {
            key: string;
            macAddress: string | null;
            ipAddress: string | null;
            userName: string | null;
            tlsVersion: string;
            tlsBucket: "tls10" | "tls11" | "ssl3" | "other";
            tlsCipher: string | null;
            eapTunnel: string | null;
            endpointProfile: string;
            nasName: string | null;
            ssid: string | null;
            apName: string | null;
            authCount: number;
            firstSeen: string;
            lastSeen: string;
        }

        const byEndpoint = new Map<string, AggEndpoint>();

        for (const item of messages) {
            const msg = item?.message || {};
            const raw = String(msg.message || "");
            const ts = String(msg.timestamp || new Date().toISOString());

            const tlsVersion = normalizeTlsVersion(
                msg.TLSVersion || msg.tls_version || extractKv(raw, ["TLSVersion", "TLS-Version"])
            );
            if (!tlsVersion || !isLegacyTlsVersion(tlsVersion)) continue;

            const tlsCipher = normalizeTlsVersion(
                msg.TLSCipher || msg.tls_cipher || extractKv(raw, ["TLSCipher", "TLS-Cipher"])
            );
            const eapTunnel = normalizeTlsVersion(
                msg.EapTunnel || msg.EapAuthentication || extractKv(raw, ["EapTunnel", "EapAuthentication", "AuthenticationMethod"])
            );

            const rawMac =
                msg["Calling-Station-Id"] ||
                msg.calling_station_id ||
                extractKv(raw, ["Calling-Station-Id", "EndPointMACAddress"]);
            const macAddress = normalizeMac(rawMac);

            const ipAddress =
                msg["Framed-IP-Address"] ||
                msg.framed_ip_address ||
                extractKv(raw, ["Framed-IP-Address", "FramedIPAddress"]) ||
                null;

            const userName =
                msg.UserName ||
                msg["User-Name"] ||
                extractKv(raw, ["UserName", "User-Name"]) ||
                null;

            const endpointProfile =
                msg.EndPointMatchedProfile ||
                msg.EndPointProfile ||
                extractKv(raw, ["EndPointMatchedProfile", "EndPointProfilerProfile", "EndPointProfile", "Device-Type"]) ||
                "Unknown";

            const nasName =
                msg.NetworkDeviceName ||
                msg["NAS-Identifier"] ||
                extractKv(raw, ["NetworkDeviceName", "NAS-Identifier"]) ||
                null;

            const calledStation =
                msg["Called-Station-Id"] ||
                extractKv(raw, ["Called-Station-Id"]) ||
                "";
            const parsedCalled = calledStation ? parseCalledStationId(calledStation, nasName || "N/A") : { ssid: "N/A", apName: "N/A", siteCode: "N/A" };
            const ssid = parsedCalled.ssid !== "N/A" ? parsedCalled.ssid : null;
            const apName = parsedCalled.apName !== "N/A" && parsedCalled.apName !== nasName ? parsedCalled.apName : null;

            const key = macAddress || (userName ? `user:${userName.toLowerCase()}` : (ipAddress ? `ip:${ipAddress}` : null));
            if (!key) continue;

            const existing = byEndpoint.get(key);
            if (!existing) {
                byEndpoint.set(key, {
                    key,
                    macAddress,
                    ipAddress,
                    userName,
                    tlsVersion,
                    tlsBucket: classifyTlsBucket(tlsVersion),
                    tlsCipher,
                    eapTunnel,
                    endpointProfile,
                    nasName,
                    ssid,
                    apName,
                    authCount: 1,
                    firstSeen: ts,
                    lastSeen: ts
                });
            } else {
                existing.authCount += 1;
                if (ts > existing.lastSeen) {
                    existing.lastSeen = ts;
                    if (ipAddress) existing.ipAddress = ipAddress;
                    if (userName) existing.userName = userName;
                    if (tlsCipher) existing.tlsCipher = tlsCipher;
                    if (ssid) existing.ssid = ssid;
                    if (apName) existing.apName = apName;
                    if (nasName) existing.nasName = nasName;
                }
                if (ts < existing.firstSeen) {
                    existing.firstSeen = ts;
                }
                if (existing.endpointProfile === "Unknown" && endpointProfile !== "Unknown") {
                    existing.endpointProfile = endpointProfile;
                }
            }
        }

        // Batch-enrich matched MACs with IPAM Site, IDF, Subnet, Access Switch/Port, and AP Upstream Switch
        const macs = Array.from(byEndpoint.values())
            .map(e => e.macAddress)
            .filter((m): m is string => Boolean(m));

        const sightingByMac = new Map<string, any>();
        let apSwitchMap = new Map<string, any>();

        if (macs.length > 0) {
            const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
            const [sightings, apMap] = await Promise.all([
                prisma.crawlerIpSighting.findMany({
                    where: {
                        seenAt: { gte: thirtyDaysAgo },
                        macAddress: { in: macs, mode: "insensitive" }
                    },
                    orderBy: { seenAt: "desc" },
                    take: Math.min(macs.length * 4, 4000),
                    select: {
                        macAddress: true,
                        ipAddress: true,
                        recordType: true,
                        subnetCidr: true,
                        vlanId: true,
                        accessSwitch: true,
                        accessPort: true,
                        site: true,
                        idf: true,
                        seenAt: true
                    }
                }).catch(() => []),
                getApUpstreamSwitchMap(prisma)
            ]);
            apSwitchMap = apMap;

            for (const s of sightings) {
                const m = normalizeMac(s.macAddress);
                if (m && !sightingByMac.has(m)) {
                    sightingByMac.set(m, s);
                }
            }
        }

        const profileCounts = new Map<string, number>();
        const siteCounts = new Map<string, number>();
        let tls10Count = 0;
        let tls11Count = 0;
        let ssl3Count = 0;
        let otherLegacyCount = 0;

        const endpoints = Array.from(byEndpoint.values()).map(e => {
            const s = e.macAddress ? sightingByMac.get(e.macAddress) : null;
            const resolvedAp = e.apName || (s?.recordType === "WIRELESS" ? s.accessSwitch : null);
            const apUp = lookupApUpstream(apSwitchMap, resolvedAp);

            const site = s?.site || apUp?.site || null;
            const idf = s?.idf || apUp?.idf || null;
            const ipAddress = e.ipAddress || s?.ipAddress || null;
            const connectionType = (e.ssid || resolvedAp || s?.recordType === "WIRELESS") ? "WIRELESS" : "WIRED";
            const switchHostname = connectionType === "WIRELESS"
                ? (apUp?.switchHostname || null)
                : (s?.accessSwitch || e.nasName || null);
            const switchPort = connectionType === "WIRELESS"
                ? (apUp?.switchPort || null)
                : (s?.accessPort || null);

            if (e.tlsBucket === "tls10") tls10Count++;
            else if (e.tlsBucket === "tls11") tls11Count++;
            else if (e.tlsBucket === "ssl3") ssl3Count++;
            else otherLegacyCount++;

            profileCounts.set(e.endpointProfile, (profileCounts.get(e.endpointProfile) || 0) + 1);
            if (site) siteCounts.set(site, (siteCounts.get(site) || 0) + 1);

            return {
                macAddress: e.macAddress,
                ipAddress,
                userName: e.userName,
                tlsVersion: e.tlsVersion,
                tlsBucket: e.tlsBucket,
                tlsCipher: e.tlsCipher,
                eapTunnel: e.eapTunnel,
                endpointProfile: e.endpointProfile,
                connectionType,
                ssid: e.ssid,
                apName: resolvedAp,
                nasName: e.nasName,
                switchHostname,
                switchPort,
                site,
                idf,
                subnetCidr: s?.subnetCidr || null,
                vlanId: s?.vlanId || null,
                authCount: e.authCount,
                firstSeen: e.firstSeen,
                lastSeen: e.lastSeen
            };
        }).sort((a, b) => b.lastSeen.localeCompare(a.lastSeen));

        const topProfiles = Array.from(profileCounts.entries())
            .map(([profile, count]) => ({ profile, count }))
            .sort((a, b) => b.count - a.count)
            .slice(0, 6);

        const topSites = Array.from(siteCounts.entries())
            .map(([site, count]) => ({ site, count }))
            .sort((a, b) => b.count - a.count)
            .slice(0, 6);

        logAudit(
            isExport ? "ISE_LEGACY_TLS_EXPORT" : "ISE_LEGACY_TLS_SCAN",
            `${isExport ? "Exported" : "Scanned"} Legacy EAP TLS (< 1.2) endpoints (${windowKey}): ${endpoints.length} unique endpoints (${totalResults} events)`,
            userId
        ).catch(() => {});

        return NextResponse.json({
            configured: true,
            window: windowKey,
            generatedAt: new Date().toISOString(),
            truncated: totalResults > messages.length,
            summary: {
                totalEndpoints: endpoints.length,
                totalEvents: totalResults,
                tls10Count,
                tls11Count,
                ssl3Count,
                otherLegacyCount,
                topProfiles,
                topSites
            },
            endpoints
        });
    } catch (err: any) {
        console.error("[ISE-LEGACY-TLS] Error:", err);
        return NextResponse.json({ error: err.message || "Failed to scan legacy TLS endpoints" }, { status: 500 });
    }
}
