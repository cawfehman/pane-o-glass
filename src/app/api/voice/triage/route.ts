import { NextRequest, NextResponse } from "next/server";
import https from "https";
import axios from "axios";
import { auth } from "@/lib/auth";
import { hasPermission } from "@/app/actions/permissions";
import { logAudit } from "@/lib/audit";

export const dynamic = "force-dynamic";

const httpsAgent = new https.Agent({ rejectUnauthorized: false });
const OG_VOICE_STREAM_ID = process.env.OG_GRAYLOG_VOICE_STREAM_ID || "5d027c9fb20902c955023133";
const OG_UNITY_STREAM_ID = process.env.OG_GRAYLOG_UNITY_STREAM_ID || "69331fdc5ea0bf2cfd1cc744";

const WINDOW_SECONDS: Record<string, number> = {
    "1h": 60 * 60,
    "24h": 24 * 60 * 60,
    "7d": 7 * 24 * 60 * 60
};

// Cisco IOS VOIPAAA DisconnectCause is logged in hex (Q.850 cause codes)
const Q850_CAUSES: Record<string, { label: string; isNormal: boolean }> = {
    "10": { label: "Normal Clearing (16)", isNormal: true },
    "11": { label: "User Busy (17)", isNormal: true },
    "12": { label: "No User Responding (18)", isNormal: false },
    "13": { label: "No Answer (19)", isNormal: true },
    "15": { label: "Call Rejected (21)", isNormal: false },
    "1C": { label: "Invalid Number Format (28)", isNormal: false },
    "1F": { label: "Normal, Unspecified (31)", isNormal: true },
    "22": { label: "No Circuit / Channel Available (34)", isNormal: false },
    "26": { label: "Network Out of Order (38)", isNormal: false },
    "29": { label: "Temporary Failure (41)", isNormal: false },
    "2A": { label: "Switching Equipment Congestion (42)", isNormal: false },
    "2C": { label: "Requested Channel Unavailable (44)", isNormal: false },
    "2F": { label: "Resource Unavailable (47)", isNormal: false },
    "3F": { label: "Service/Option Not Available (63)", isNormal: false },
    "41": { label: "Bearer Capability Not Implemented (65)", isNormal: false },
    "58": { label: "Incompatible Destination / Codec (88)", isNormal: false },
    "66": { label: "Recovery on Timer Expiry (102)", isNormal: false },
    "6F": { label: "Protocol Error (111)", isNormal: false },
    "7F": { label: "Interworking Unspecified (127)", isNormal: false },
    "1": { label: "Unallocated / Unassigned Number (1)", isNormal: false },
    "3": { label: "No Route to Destination (3)", isNormal: false }
};

function decodeDisconnectCause(rawCode?: string | null): { code: string | null; label: string; isNormal: boolean } {
    if (!rawCode) return { code: null, label: "—", isNormal: true };
    const clean = rawCode.trim().toUpperCase().replace(/^0X/, "").replace(/^0+/, "") || "0";
    const match = Q850_CAUSES[clean];
    if (match) return { code: clean, label: match.label, isNormal: match.isNormal };
    return { code: clean, label: `Cause 0x${clean}`, isNormal: clean === "0" };
}

function parseIosTimestamp(raw?: string | null): number | null {
    if (!raw) return null;
    // Format: "14:20:23.226 EST Mon Dec 21 2026"
    const m = raw.trim().match(/^(\d{2}:\d{2}:\d{2}(?:\.\d+)?)\s+\S+\s+\S+\s+([A-Za-z]{3}\s+\d{1,2}\s+\d{4})$/);
    if (!m) return null;
    const d = new Date(`${m[2]} ${m[1]}`);
    return isNaN(d.getTime()) ? null : d.getTime();
}

function getOgGraylogConfig() {
    const baseUrl = (process.env.OG_GRAYLOG_URL || "https://graylog.cooperhealth.edu:9000").replace(/^"|"$/g, "").replace(/\/$/, "");
    const rawToken = (process.env.OG_GRAYLOG_API_TOKEN || "").replace(/^"|"$/g, "");
    if (!baseUrl || !rawToken) return null;
    const authHeader = "Basic " + Buffer.from(rawToken.includes(":") ? rawToken : `${rawToken}:token`).toString("base64");
    return { baseUrl, authHeader };
}

export async function GET(request: NextRequest) {
    try {
        const session = await auth();
        const role = (session?.user as any)?.role || "USER";
        const userId = session?.user?.id;
        if (!session?.user) {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }
        if (!(await hasPermission(role, "voice", userId))) {
            return NextResponse.json({ error: "Forbidden: Cisco Voice permission required" }, { status: 403 });
        }

        const { searchParams } = new URL(request.url);
        const tab = (searchParams.get("tab") || "cdr").toLowerCase();
        const windowKey = WINDOW_SECONDS[searchParams.get("window") || "24h"] ? (searchParams.get("window") || "24h") : "24h";
        const rangeSeconds = WINDOW_SECONDS[windowKey];
        const q = (searchParams.get("q") || "").trim();
        const gateway = (searchParams.get("gateway") || "").trim();
        const failuresOnly = searchParams.get("failuresOnly") === "1";
        const issueFilter = (searchParams.get("issue") || "all").toLowerCase(); // CDR: all|abnormal|oneway|noaudio|short ; Unity: all|failures|config
        const isExport = searchParams.get("export") === "1";

        const cfg = getOgGraylogConfig();
        if (!cfg) {
            return NextResponse.json({
                configured: false,
                tab,
                window: windowKey,
                totalEvents: 0,
                rows: [],
                warning: "OG Graylog API token is not configured in environment."
            });
        }

        if (tab === "unity") {
            const parts: string[] = [];
            if (q) {
                const escaped = q.replace(/"/g, '\\"');
                parts.push(`"${escaped}"`);
            }
            if (failuresOnly || issueFilter === "failures") {
                parts.push(`"EventStatus=Failure"`);
            } else if (issueFilter === "config") {
                parts.push(`("ConfigurationUpdate" OR "Admin" OR "Delete" OR "Create")`);
            }
            const query = parts.length > 0 ? parts.join(" AND ") : "*";

            const params = new URLSearchParams({
                query,
                range: String(rangeSeconds),
                filter: `streams:${OG_UNITY_STREAM_ID}`,
                limit: "1000",
                sort: "timestamp:desc"
            });

            const res = await axios.get(`${cfg.baseUrl}/api/search/universal/relative?${params.toString()}`, {
                httpsAgent,
                headers: {
                    Authorization: cfg.authHeader,
                    Accept: "application/json",
                    "X-Requested-By": "pane-o-glass"
                },
                timeout: 15000
            });

            const msgs = Array.isArray(res.data?.messages) ? res.data.messages.map((m: any) => m.message || {}) : [];
            const failUserCounts = new Map<string, number>();
            let failureCount = 0;
            let configChangeCount = 0;
            const resourceCounts = new Map<string, number>();

            const rows = msgs.map((m: any, idx: number) => {
                const raw = String(m.message || "");
                const grab = (k: string) => {
                    const match = raw.match(new RegExp(`\\[${k}=([^\\]]+)\\]`, "i"));
                    return match ? match[1].trim() : null;
                };
                const eventStatus = grab("EventStatus") || "Unknown";
                const isFailure = eventStatus.toLowerCase() === "failure";
                const userIdVal = grab("UserID") || "—";
                const eventTypeVal = grab("EventType") || "AdministrativeEvent";
                const resourceVal = grab("ResourceAccessed") || "—";
                const auditCategory = grab("AuditCategory") || null;
                const auditDetails = grab("AuditDetails") || null;

                if (isFailure) {
                    failureCount++;
                    if (userIdVal !== "—") {
                        failUserCounts.set(userIdVal, (failUserCounts.get(userIdVal) || 0) + 1);
                    }
                }
                if (/config|update|create|delete|modify/i.test(eventTypeVal)) {
                    configChangeCount++;
                }
                if (resourceVal !== "—") {
                    resourceCounts.set(resourceVal, (resourceCounts.get(resourceVal) || 0) + 1);
                }

                return {
                    id: `${m.timestamp || idx}-${idx}`,
                    timestamp: String(m.timestamp || ""),
                    userId: userIdVal,
                    eventType: eventTypeVal,
                    resource: resourceVal,
                    status: eventStatus,
                    isFailure,
                    clientAddress: grab("ClientAddress") || "—",
                    severity: grab("Severity") || String(m.level ?? ""),
                    auditCategory,
                    auditDetails,
                    rawMessage: raw.replace(/\s+/g, " ").slice(0, 380)
                };
            });

            const topFailingUsers = Array.from(failUserCounts.entries())
                .map(([userId, count]) => ({ userId, count }))
                .sort((a, b) => b.count - a.count)
                .slice(0, 8);

            const topResources = Array.from(resourceCounts.entries())
                .map(([resource, count]) => ({ resource, count }))
                .sort((a, b) => b.count - a.count)
                .slice(0, 5);

            logAudit(
                isExport ? "VOICE_EXPORT" : "VOICE_CDR_QUERY",
                `${isExport ? "Exported" : "Queried"} Cisco Unity Audit (${windowKey}, q="${q || "all"}"): ${rows.length} events`,
                userId
            ).catch(() => {});

            return NextResponse.json({
                configured: true,
                tab: "unity",
                window: windowKey,
                totalEvents: Number(res.data?.total_results ?? rows.length),
                unitySummary: {
                    sampledEvents: rows.length,
                    failureCount,
                    uniqueFailingUsers: failUserCounts.size,
                    configChangeCount,
                    topFailingUsers,
                    topResources
                },
                rows
            });
        }

        // Default: CUBE / VGW Call History (CDR)
        // Note: Avoid leading wildcards (*digits*) because Graylog disables allow_leading_wildcard_searches by default.
        const parts: string[] = [];
        if (q) {
            const digitsOnly = q.replace(/[^\d]/g, "");
            const escaped = q.replace(/"/g, '\\"');
            if (digitsOnly.length >= 4 && digitsOnly.length <= 15 && digitsOnly === q.replace(/[\s\-().+]/g, "")) {
                parts.push(`("${digitsOnly}" OR calling_number:${digitsOnly}* OR called_number:${digitsOnly}*)`);
            } else {
                parts.push(`("${escaped}" OR feature_correlation_id:"${escaped}")`);
            }
        }
        if (gateway) {
            parts.push(`source:"${gateway.replace(/"/g, '\\"')}"`);
        }

        // Push diagnostic filters directly into Graylog so they search the entire window (not just the latest 200 calls)
        if (failuresOnly || issueFilter === "abnormal") {
            parts.push(`"VOIP_CALL_HISTORY" AND NOT "DisconnectCause 10" AND NOT "DisconnectCause 1F"`);
        } else if (issueFilter === "noaudio") {
            parts.push(`"VOIP_CALL_HISTORY" AND "TransmitPackets 0" AND "ReceivePackets 0"`);
        } else if (issueFilter === "oneway") {
            parts.push(`"VOIP_CALL_HISTORY" AND (("TransmitPackets 0" AND NOT "ReceivePackets 0") OR ("ReceivePackets 0" AND NOT "TransmitPackets 0"))`);
        } else if (!q) {
            // Unfiltered browse: focus on VOIP_CALL_HISTORY so 2,000 legs yields ~1,000 correlated calls
            parts.push(`"VOIP_CALL_HISTORY"`);
        }

        const query = parts.length > 0 ? parts.join(" AND ") : "*";

        const params = new URLSearchParams({
            query,
            range: String(rangeSeconds),
            filter: `streams:${OG_VOICE_STREAM_ID}`,
            limit: q ? "1000" : "2000",
            sort: "timestamp:desc"
        });

        const res = await axios.get(`${cfg.baseUrl}/api/search/universal/relative?${params.toString()}`, {
            httpsAgent,
            headers: {
                Authorization: cfg.authHeader,
                Accept: "application/json",
                "X-Requested-By": "pane-o-glass"
            },
            timeout: 15000
        });

        const msgs = Array.isArray(res.data?.messages) ? res.data.messages.map((m: any) => m.message || {}) : [];

        // Group legs by ConnectionId / feature_correlation_id
        const callsMap = new Map<string, any>();
        const gatewaysSet = new Set<string>();

        for (const m of msgs) {
            const raw = String(m.message || "");
            const srcGw = String(m.source || "unknown").replace(/:$/, "");
            if (srcGw) gatewaysSet.add(srcGw);

            const connMatch = raw.match(/ConnectionId\s+([A-Fa-f0-9]+)/i) || raw.match(/fcid:([A-Fa-f0-9]+)/i);
            const corrId = String(m.feature_correlation_id || (connMatch ? connMatch[1] : "") || "").trim() || `${srcGw}-${m.timestamp}`;

            const callingMatch = raw.match(/cgn:([^\s,]+)/i);
            const calledMatch = raw.match(/cdn:([^\s,]+)/i);
            const peerAddrMatch = raw.match(/PeerAddress\s+([^\s,]+)/i);
            const causeMatch = raw.match(/DisconnectCause\s+([0-9A-Fa-f]+)/i);
            const causeTextMatch = raw.match(/DisconnectText\s+([^,]+)/i);
            const legTypeMatch = raw.match(/CallLegType\s+(\d+)/i);
            const callOriginMatch = raw.match(/CallOrigin\s+(\d+)/i);
            const setupMatch = raw.match(/SetupTime\s+([^,]+)/i);
            const connectMatch = raw.match(/ConnectTime\s+([^,]+)/i);
            const discMatch = raw.match(/DisconnectTime\s+([^,]+)/i);
            const txPktsMatch = raw.match(/TransmitPackets\s+(\d+)/i);
            const rxPktsMatch = raw.match(/ReceivePackets\s+(\d+)/i);
            const txBytesMatch = raw.match(/TransmitBytes\s+(\d+)/i);
            const rxBytesMatch = raw.match(/ReceiveBytes\s+(\d+)/i);

            const callOrigin = callOriginMatch ? Number(callOriginMatch[1]) : null; // 1 = Originate (Outbound), 2 = Answer (Inbound)
            const peerAddr = peerAddrMatch ? peerAddrMatch[1].trim() : null;
            const callingNumber = String(m.calling_number || (callingMatch ? callingMatch[1] : "") || (callOrigin === 2 ? (peerAddr || "") : "")).trim() || null;
            const calledNumber = String(m.called_number || (calledMatch ? calledMatch[1] : "") || (callOrigin === 1 ? (peerAddr || "") : "")).trim() || null;
            const decodedCause = decodeDisconnectCause(causeMatch ? causeMatch[1] : null);
            const causeLabel = causeTextMatch ? causeTextMatch[1].trim() : decodedCause.label;

            const setupMs = parseIosTimestamp(setupMatch ? setupMatch[1] : null);
            const connectMs = parseIosTimestamp(connectMatch ? connectMatch[1] : null);
            const discMs = parseIosTimestamp(discMatch ? discMatch[1] : null);
            const durationSec = connectMs !== null && discMs !== null ? Math.max(0, Number(((discMs - connectMs) / 1000).toFixed(1))) : null;
            const ringSec = setupMs !== null && connectMs !== null ? Math.max(0, Number(((connectMs - setupMs) / 1000).toFixed(1))) : null;

            const txPackets = txPktsMatch ? Number(txPktsMatch[1]) : null;
            const rxPackets = rxPktsMatch ? Number(rxPktsMatch[1]) : null;
            const txBytes = txBytesMatch ? Number(txBytesMatch[1]) : null;
            const rxBytes = rxBytesMatch ? Number(rxBytesMatch[1]) : null;

            const legEntry = {
                timestamp: String(m.timestamp || ""),
                gateway: srcGw,
                eventType: raw.includes("VOIP_CALL_HISTORY") ? "CALL_HISTORY" : raw.includes("VOIP_FEAT_HISTORY") ? "FEAT_HISTORY" : "SYSLOG",
                legType: legTypeMatch ? (legTypeMatch[1] === "2" ? "VoIP/SIP" : legTypeMatch[1] === "1" ? "POTS/TDM" : `Leg ${legTypeMatch[1]}`) : null,
                direction: callOrigin === 2 ? "Inbound" : callOrigin === 1 ? "Outbound" : null,
                peerAddress: peerAddr,
                featureName: m.feature_name || null,
                causeCode: decodedCause.code,
                causeLabel: decodedCause.code ? causeLabel : null,
                setupTime: setupMatch ? setupMatch[1].trim() : null,
                connectTime: connectMatch ? connectMatch[1].trim() : null,
                disconnectTime: discMatch ? discMatch[1].trim() : null,
                durationSec,
                ringSec,
                txPackets,
                rxPackets,
                txBytes,
                rxBytes,
                raw: raw.replace(/\s+/g, " ").slice(0, 420)
            };

            const existing = callsMap.get(corrId);
            if (!existing) {
                callsMap.set(corrId, {
                    correlationId: corrId,
                    gateway: srcGw,
                    callingNumber,
                    calledNumber,
                    causeCode: decodedCause.code,
                    causeLabel: decodedCause.code ? causeLabel : "In-Progress / Feature",
                    isAbnormal: Boolean(decodedCause.code && !decodedCause.isNormal),
                    durationSec,
                    ringSec,
                    txPackets,
                    rxPackets,
                    hasMediaStats: txPackets !== null && rxPackets !== null,
                    timestamp: String(m.timestamp || ""),
                    legCount: 1,
                    legs: [legEntry]
                });
            } else {
                existing.legCount += 1;
                existing.legs.push(legEntry);
                if (!existing.callingNumber && callingNumber) existing.callingNumber = callingNumber;
                if (!existing.calledNumber && calledNumber) existing.calledNumber = calledNumber;
                if (durationSec !== null && (existing.durationSec === null || durationSec > existing.durationSec)) {
                    existing.durationSec = durationSec;
                }
                if (ringSec !== null && (existing.ringSec === null || ringSec > existing.ringSec)) {
                    existing.ringSec = ringSec;
                }
                if (txPackets !== null && rxPackets !== null) {
                    existing.hasMediaStats = true;
                    existing.txPackets = Math.max(existing.txPackets ?? 0, txPackets);
                    existing.rxPackets = Math.max(existing.rxPackets ?? 0, rxPackets);
                }
                if (!existing.causeCode && decodedCause.code) {
                    existing.causeCode = decodedCause.code;
                    existing.causeLabel = causeLabel;
                    existing.isAbnormal = !decodedCause.isNormal;
                } else if (decodedCause.code && !decodedCause.isNormal) {
                    existing.isAbnormal = true;
                    existing.causeCode = decodedCause.code;
                    existing.causeLabel = causeLabel;
                }
                if (String(m.timestamp || "") > existing.timestamp) {
                    existing.timestamp = String(m.timestamp || "");
                }
            }
        }

        const allCalls = Array.from(callsMap.values()).map(call => {
            const dur = call.durationSec;
            const tx = call.txPackets ?? 0;
            const rx = call.rxPackets ?? 0;
            const isOneWayAudio = Boolean(
                call.hasMediaStats &&
                (dur === null || dur >= 2) &&
                ((tx >= 20 && rx === 0) || (rx >= 20 && tx === 0))
            );
            const isZeroAudio = Boolean(call.hasMediaStats && dur !== null && tx === 0 && rx === 0);
            const isShortDrop = Boolean(dur !== null && dur > 0 && dur < 3);
            const audioHealth: "TWO_WAY" | "ONE_WAY" | "NO_AUDIO" | "UNKNOWN" =
                !call.hasMediaStats
                    ? "UNKNOWN"
                    : isOneWayAudio
                    ? "ONE_WAY"
                    : isZeroAudio
                    ? "NO_AUDIO"
                    : "TWO_WAY";
            return {
                ...call,
                audioHealth,
                isOneWayAudio,
                isZeroAudio,
                isShortDrop
            };
        }).sort((a, b) => b.timestamp.localeCompare(a.timestamp));

        const gwBreakdownMap = new Map<string, { gateway: string; calls: number; abnormal: number }>();
        for (const c of allCalls) {
            const cur = gwBreakdownMap.get(c.gateway) || { gateway: c.gateway, calls: 0, abnormal: 0 };
            cur.calls += 1;
            if (c.isAbnormal) cur.abnormal += 1;
            gwBreakdownMap.set(c.gateway, cur);
        }

        const summary = {
            totalCalls: allCalls.length,
            abnormalCount: allCalls.filter(c => c.isAbnormal).length,
            oneWayAudioCount: allCalls.filter(c => c.isOneWayAudio).length,
            zeroAudioCount: allCalls.filter(c => c.isZeroAudio).length,
            shortDropCount: allCalls.filter(c => c.isShortDrop).length,
            avgDurationSec: (() => {
                const withDur = allCalls.filter(c => typeof c.durationSec === "number" && c.durationSec > 0);
                if (!withDur.length) return 0;
                return Math.round(withDur.reduce((s, c) => s + c.durationSec, 0) / withDur.length);
            })(),
            byGateway: Array.from(gwBreakdownMap.values()).sort((a, b) => b.calls - a.calls)
        };

        let rows = allCalls;
        if (failuresOnly || issueFilter === "abnormal") {
            rows = rows.filter(r => r.isAbnormal);
        } else if (issueFilter === "oneway") {
            rows = rows.filter(r => r.isOneWayAudio);
        } else if (issueFilter === "noaudio") {
            rows = rows.filter(r => r.isZeroAudio);
        } else if (issueFilter === "short") {
            rows = rows.filter(r => r.isShortDrop);
        }

        logAudit(
            isExport ? "VOICE_EXPORT" : "VOICE_CDR_QUERY",
            `${isExport ? "Exported" : "Queried"} Cisco Voice CDR (${windowKey}, q="${q || "all"}"): ${rows.length} calls (${msgs.length} raw legs)`,
            userId
        ).catch(() => {});

        return NextResponse.json({
            configured: true,
            tab: "cdr",
            window: windowKey,
            totalEvents: Number(res.data?.total_results ?? msgs.length),
            gateways: Array.from(gatewaysSet).sort(),
            summary,
            abnormalCount: summary.abnormalCount,
            rows
        });
    } catch (err: any) {
        console.error("[VOICE-TRIAGE] Error:", err);
        return NextResponse.json({ error: err.message || "Failed to query Cisco Voice / Unity logs" }, { status: 500 });
    }
}
