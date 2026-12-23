import { NextRequest, NextResponse } from "next/server";
import https from "https";
import axios from "axios";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { hasPermission } from "@/app/actions/permissions";
import { logAudit } from "@/lib/audit";
import { getPaloLiveOverview, getPaloIpsecTunnels, testPaloSecurityPolicy } from "@/lib/palo-alto-xml";

export const dynamic = "force-dynamic";

const httpsAgent = new https.Agent({ rejectUnauthorized: false });
const PALO_STREAM_ID = process.env.GRAYLOG_PALO_STREAM_ID || "693712abe0602e63517476bf";

const WINDOW_SECONDS: Record<string, number> = {
    "15m": 15 * 60,
    "1h": 60 * 60,
    "24h": 24 * 60 * 60
};

function getPrimaryGraylogConfig() {
    const baseUrl = (process.env.GRAYLOG_URL || "").replace(/^"|"$/g, "").replace(/\/$/, "");
    const rawToken = (process.env.GRAYLOG_API_TOKEN || "").replace(/^"|"$/g, "");
    if (!baseUrl || !rawToken) return null;
    const authHeader = "Basic " + Buffer.from(rawToken.includes(":") ? rawToken : `${rawToken}:token`).toString("base64");
    return { baseUrl, authHeader };
}

async function queryPaloGraylog(query: string, rangeSeconds: number, limit = 2000) {
    const cfg = getPrimaryGraylogConfig();
    if (!cfg) return { configured: false, messages: [] as any[], totalResults: 0 };
    const params = new URLSearchParams({
        query,
        range: String(rangeSeconds),
        filter: `streams:${PALO_STREAM_ID}`,
        limit: String(limit),
        sort: "timestamp:desc"
    });
    const res = await axios.get(`${cfg.baseUrl}/api/search/universal/relative?${params.toString()}`, {
        httpsAgent,
        headers: {
            Authorization: cfg.authHeader,
            Accept: "application/json",
            "X-Requested-By": "pane-o-glass"
        },
        timeout: 18000
    });
    const messages = Array.isArray(res.data?.messages) ? res.data.messages.map((m: any) => m.message || {}) : [];
    const totalResults = Number(res.data?.total_results ?? messages.length);
    return { configured: true, messages, totalResults };
}

function parsePaloAppFromCsv(raw: string): string | null {
    // Standard PAN-OS TRAFFIC CSV: col index 14 is Application (after firewall name prefix)
    const parts = raw.split(",");
    if (parts.length > 15 && parts[14]) {
        const app = parts[14].trim();
        if (app && app !== "not-applicable" && app !== "incomplete") return app;
    }
    return null;
}

function parsePaloSystemDetails(raw: string): { severity: string; description: string; subtype: string } {
    // PAN-OS SYSTEM CSV: ...,SYSTEM,<subtype>,...,<severity>,"<description>",...
    const quoteMatch = raw.match(/"([^"]+)"/);
    const parts = raw.split(",");
    const subtype = parts[4]?.trim() || "system";
    const severity = parts[13]?.trim() || "informational";
    const description = quoteMatch ? quoteMatch[1].trim() : raw.slice(0, 220);
    return { severity, description, subtype };
}

export async function GET(request: NextRequest) {
    try {
        const session = await auth();
        const role = (session?.user as any)?.role || "USER";
        const userId = session?.user?.id;
        if (!session?.user) {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }
        if (!(await hasPermission(role, "palo-alto", userId))) {
            return NextResponse.json({ error: "Forbidden: Cape Palo Alto permission required" }, { status: 403 });
        }

        const { searchParams } = new URL(request.url);
        const tab = (searchParams.get("tab") || "traffic").toLowerCase();
        const windowKey = WINDOW_SECONDS[searchParams.get("window") || "1h"] ? (searchParams.get("window") || "1h") : "1h";
        const rangeSeconds = WINDOW_SECONDS[windowKey];
        const q = (searchParams.get("q") || "").trim();
        const intfFilter = (searchParams.get("interface") || "").trim();
        const zoneFilter = (searchParams.get("zone") || "").trim();
        const actionFilter = (searchParams.get("action") || "").trim().toLowerCase();
        const isExport = searchParams.get("export") === "1";
        const forceRefresh = searchParams.get("refresh") === "1";

        if (tab === "live") {
            const overview = await getPaloLiveOverview(forceRefresh);
            if (!overview) {
                return NextResponse.json({ configured: false, tab: "live", warning: "PALO_PRIMARY_URL / PALO_API_KEY not configured." });
            }
            return NextResponse.json({ ...overview, tab: "live" });
        }

        if (tab === "ipsec") {
            const ipsec = await getPaloIpsecTunnels(forceRefresh);
            if (!ipsec) {
                return NextResponse.json({ configured: false, tab: "ipsec", tunnels: [], gateways: [], warning: "PALO_PRIMARY_URL / PALO_API_KEY not configured." });
            }
            if (isExport) {
                logAudit(
                    "PALO_ALTO_EXPORT",
                    `Exported Cape Palo Alto IPsec S2S Tunnels: ${ipsec.tunnels.length} active SAs`,
                    userId
                ).catch(() => {});
            }
            return NextResponse.json({ ...ipsec, tab: "ipsec" });
        }

        if (tab === "threats") {
            const parts = ["palo_log_type:THREAT"];
            if (q) parts.push(`"${q.replace(/"/g, '\\"')}"`);
            if (intfFilter) parts.push(`(palo_ingress_interface:"${intfFilter}" OR palo_egress_interface:"${intfFilter}")`);
            if (zoneFilter) parts.push(`(palo_src_zone:"${zoneFilter}" OR palo_dst_zone:"${zoneFilter}")`);

            const res = await queryPaloGraylog(parts.join(" AND "), rangeSeconds, 800);
            if (!res.configured) {
                return NextResponse.json({ configured: false, tab: "threats", rows: [], warning: "Primary Graylog not configured." });
            }

            const sevCounts: Record<string, number> = { critical: 0, high: 0, medium: 0, low: 0, informational: 0 };
            const sigCounts = new Map<string, number>();

            const rows = res.messages.map((m: any, idx: number) => {
                const sev = String(m.palo_threat_severity || "informational").toLowerCase();
                if (sevCounts[sev] !== undefined) sevCounts[sev] += 1;
                const sig = String(m.palo_threat_detected || m.palo_threat_type || "Unknown Threat");
                sigCounts.set(sig, (sigCounts.get(sig) || 0) + 1);
                return {
                    id: `${m.timestamp || idx}-${idx}`,
                    timestamp: String(m.timestamp || ""),
                    firewall: String(m.source || "PA-3020"),
                    threat: sig,
                    threatType: String(m.palo_threat_type || "threat"),
                    severity: sev,
                    action: String(m.palo_threat_action || "alert"),
                    direction: String(m.palo_threat_direction || ""),
                    app: String(m.palo_applications || "—"),
                    rule: String(m.palo_rule_name || "—"),
                    srcIp: String(m.palo_src_ip || ""),
                    srcPort: m.palo_src_port ?? null,
                    srcZone: String(m.palo_src_zone || ""),
                    dstIp: String(m.palo_dst_ip || ""),
                    dstPort: m.palo_dst_port ?? null,
                    dstZone: String(m.palo_dst_zone || ""),
                    ingressIntf: String(m.palo_ingress_interface || ""),
                    egressIntf: String(m.palo_egress_interface || "")
                };
            });

            const topSignatures = Array.from(sigCounts.entries())
                .map(([signature, count]) => ({ signature, count }))
                .sort((a, b) => b.count - a.count)
                .slice(0, 8);

            logAudit(
                isExport ? "PALO_ALTO_EXPORT" : "PALO_ALTO_QUERY",
                `${isExport ? "Exported" : "Queried"} Cape Palo Alto THREAT (${windowKey}): ${rows.length} events`,
                userId
            ).catch(() => {});

            return NextResponse.json({
                configured: true,
                tab: "threats",
                window: windowKey,
                totalEvents: res.totalResults,
                severityCounts: sevCounts,
                topSignatures,
                rows
            });
        }

        if (tab === "system") {
            const parts = ["palo_log_type:SYSTEM"];
            if (q) parts.push(`"${q.replace(/"/g, '\\"')}"`);

            const res = await queryPaloGraylog(parts.join(" AND "), rangeSeconds, 500);
            if (!res.configured) {
                return NextResponse.json({ configured: false, tab: "system", rows: [], warning: "Primary Graylog not configured." });
            }

            const grouped = new Map<string, any>();
            for (const m of res.messages) {
                const fw = String(m.source || "PA-3020");
                const eventId = String(m.palo_event_id || "system-event");
                const parsed = parsePaloSystemDetails(String(m.message || ""));
                const key = `${fw}|${parsed.subtype}|${eventId}`;
                const existing = grouped.get(key);
                if (!existing) {
                    grouped.set(key, {
                        key,
                        firewall: fw,
                        subtype: String(m.palo_log_subtype || parsed.subtype),
                        eventId,
                        severity: parsed.severity.toLowerCase(),
                        description: parsed.description,
                        count: 1,
                        firstSeen: String(m.timestamp || ""),
                        lastSeen: String(m.timestamp || "")
                    });
                } else {
                    existing.count += 1;
                    if (String(m.timestamp || "") < existing.firstSeen) existing.firstSeen = String(m.timestamp || "");
                    if (String(m.timestamp || "") > existing.lastSeen) existing.lastSeen = String(m.timestamp || "");
                }
            }

            const rows = Array.from(grouped.values()).sort((a, b) => b.count - a.count);

            logAudit(
                isExport ? "PALO_ALTO_EXPORT" : "PALO_ALTO_QUERY",
                `${isExport ? "Exported" : "Queried"} Cape Palo Alto SYSTEM (${windowKey}): ${rows.length} unique alerts`,
                userId
            ).catch(() => {});

            return NextResponse.json({
                configured: true,
                tab: "system",
                window: windowKey,
                totalEvents: res.totalResults,
                rows
            });
        }

        // Default: TRAFFIC + Interface Throughput / Utilization + Top Talkers + Top Rules
        const parts = ["palo_log_type:TRAFFIC"];
        if (q) {
            const esc = q.replace(/"/g, '\\"');
            if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(q)) {
                parts.push(`(palo_src_ip:"${esc}" OR palo_dst_ip:"${esc}" OR palo_nat_src_ip:"${esc}" OR palo_nat_dst_ip:"${esc}")`);
            } else {
                parts.push(`"${esc}"`);
            }
        }
        if (intfFilter) {
            parts.push(`(palo_ingress_interface:"${intfFilter}" OR palo_egress_interface:"${intfFilter}")`);
        }
        if (zoneFilter) {
            parts.push(`(palo_src_zone:"${zoneFilter}" OR palo_dst_zone:"${zoneFilter}")`);
        }
        if (actionFilter === "allow" || actionFilter === "deny") {
            parts.push(`palo_action:${actionFilter}`);
        }

        const res = await queryPaloGraylog(parts.join(" AND "), rangeSeconds, 2500);
        if (!res.configured) {
            return NextResponse.json({ configured: false, tab: "traffic", interfaces: [], topTalkers: [], topRules: [], rows: [], warning: "Primary Graylog not configured." });
        }

        const msgs = res.messages;
        let minTs = Infinity;
        let maxTs = 0;
        let allowCount = 0;
        let denyCount = 0;
        let totalTrafficBytes = 0;

        interface IntfAcc {
            name: string;
            ingressBytes: number;
            egressBytes: number;
            totalBytes: number;
            packets: number;
            sessions: number;
            denies: number;
            zones: Set<string>;
        }
        const intfMap = new Map<string, IntfAcc>();
        const talkerMap = new Map<string, { ip: string; zone: string; bytesSent: number; bytesReceived: number; totalBytes: number; sessions: number; denies: number }>();
        const ruleMap = new Map<string, { rule: string; allow: number; deny: number; totalBytes: number }>();
        const zoneSet = new Set<string>();

        const ensureIntf = (name: string) => {
            let acc = intfMap.get(name);
            if (!acc) {
                acc = { name, ingressBytes: 0, egressBytes: 0, totalBytes: 0, packets: 0, sessions: 0, denies: 0, zones: new Set() };
                intfMap.set(name, acc);
            }
            return acc;
        };

        const rows = msgs.map((m: any, idx: number) => {
            const tsMs = m.timestamp ? new Date(m.timestamp).getTime() : 0;
            if (tsMs > 0) {
                if (tsMs < minTs) minTs = tsMs;
                if (tsMs > maxTs) maxTs = tsMs;
            }
            const bytesSent = Number(m.palo_bytes_sent || 0);
            const bytesReceived = Number(m.palo_bytes_received || 0);
            const totalBytes = Number(m.palo_total_bytes || (bytesSent + bytesReceived));
            const packets = Number(m.palo_total_packets || 0);
            const action = String(m.palo_action || "allow").toLowerCase();
            const isDeny = action !== "allow";
            if (isDeny) denyCount++; else allowCount++;
            totalTrafficBytes += totalBytes;

            const inIntf = String(m.palo_ingress_interface || "").trim();
            const outIntf = String(m.palo_egress_interface || "").trim();
            const srcZone = String(m.palo_src_zone || "").trim();
            const dstZone = String(m.palo_dst_zone || "").trim();
            if (srcZone) zoneSet.add(srcZone);
            if (dstZone) zoneSet.add(dstZone);

            if (inIntf) {
                const acc = ensureIntf(inIntf);
                acc.ingressBytes += bytesSent;
                acc.egressBytes += bytesReceived;
                acc.totalBytes += totalBytes;
                acc.packets += packets;
                acc.sessions += 1;
                if (isDeny) acc.denies += 1;
                if (srcZone) acc.zones.add(srcZone);
            }
            if (outIntf && outIntf !== inIntf) {
                const acc = ensureIntf(outIntf);
                acc.egressBytes += bytesSent;
                acc.ingressBytes += bytesReceived;
                acc.totalBytes += totalBytes;
                acc.packets += packets;
                acc.sessions += 1;
                if (isDeny) acc.denies += 1;
                if (dstZone) acc.zones.add(dstZone);
            }

            const srcIp = String(m.palo_src_ip || "").trim();
            if (srcIp) {
                const t = talkerMap.get(srcIp) || { ip: srcIp, zone: srcZone || "—", bytesSent: 0, bytesReceived: 0, totalBytes: 0, sessions: 0, denies: 0 };
                t.bytesSent += bytesSent;
                t.bytesReceived += bytesReceived;
                t.totalBytes += totalBytes;
                t.sessions += 1;
                if (isDeny) t.denies += 1;
                talkerMap.set(srcIp, t);
            }

            const rule = String(m.palo_security_rule || "unknown");
            const rAcc = ruleMap.get(rule) || { rule, allow: 0, deny: 0, totalBytes: 0 };
            if (isDeny) rAcc.deny += 1; else rAcc.allow += 1;
            rAcc.totalBytes += totalBytes;
            ruleMap.set(rule, rAcc);

            return {
                id: `${m.timestamp || idx}-${idx}`,
                timestamp: String(m.timestamp || ""),
                firewall: String(m.source || "PA-3020"),
                action,
                rule,
                app: parsePaloAppFromCsv(String(m.message || "")) || String(m.palo_protocol || "—"),
                protocol: String(m.palo_protocol || ""),
                srcIp,
                srcPort: m.palo_src_port ?? null,
                srcZone,
                natSrcIp: m.palo_nat_src_ip || null,
                dstIp: String(m.palo_dst_ip || ""),
                dstPort: m.palo_dst_port ?? null,
                dstZone,
                ingressIntf: inIntf,
                egressIntf: outIntf,
                bytesSent,
                bytesReceived,
                totalBytes,
                packets
            };
        });

        // Compute observed sample span in seconds so Mbps calculation reflects actual live throughput!
        const observedSpanSec = minTs < Infinity && maxTs > minTs ? Math.max(1, (maxTs - minTs) / 1000) : rangeSeconds;
        // PA-3020 physical interfaces are 1 Gbps (1000 Mbps)
        const LINK_CAPACITY_MBPS = 1000;

        const interfaces = Array.from(intfMap.values())
            .map(i => {
                const estMbps = Number(((i.totalBytes * 8) / (observedSpanSec * 1_000_000)).toFixed(2));
                const estIngressMbps = Number(((i.ingressBytes * 8) / (observedSpanSec * 1_000_000)).toFixed(2));
                const estEgressMbps = Number(((i.egressBytes * 8) / (observedSpanSec * 1_000_000)).toFixed(2));
                const utilPct = Number(Math.min(100, (estMbps / LINK_CAPACITY_MBPS) * 100).toFixed(2));
                return {
                    name: i.name,
                    zones: Array.from(i.zones),
                    ingressBytes: i.ingressBytes,
                    egressBytes: i.egressBytes,
                    totalBytes: i.totalBytes,
                    packets: i.packets,
                    sessions: i.sessions,
                    denies: i.denies,
                    estMbps,
                    estIngressMbps,
                    estEgressMbps,
                    utilPct,
                    linkCapacityMbps: LINK_CAPACITY_MBPS
                };
            })
            .sort((a, b) => b.totalBytes - a.totalBytes);

        // Enrich top 10 talkers with IPAM site/MAC
        const topTalkersRaw = Array.from(talkerMap.values())
            .sort((a, b) => b.totalBytes - a.totalBytes)
            .slice(0, 10);
        const talkerIps = topTalkersRaw.map(t => t.ip);
        const ipamMap = new Map<string, { site: string | null; macAddress: string | null }>();
        if (talkerIps.length > 0) {
            const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
            const sightings = await prisma.crawlerIpSighting.findMany({
                where: { ipAddress: { in: talkerIps }, seenAt: { gte: thirtyDaysAgo } },
                orderBy: { seenAt: "desc" },
                select: { ipAddress: true, site: true, macAddress: true }
            }).catch(() => []);
            for (const s of sightings) {
                if (!ipamMap.has(s.ipAddress)) ipamMap.set(s.ipAddress, { site: s.site || null, macAddress: s.macAddress || null });
            }
        }
        const topTalkers = topTalkersRaw.map(t => ({
            ...t,
            site: ipamMap.get(t.ip)?.site || null,
            macAddress: ipamMap.get(t.ip)?.macAddress || null
        }));

        const topRules = Array.from(ruleMap.values())
            .sort((a, b) => (b.allow + b.deny) - (a.allow + a.deny))
            .slice(0, 10);

        logAudit(
            isExport ? "PALO_ALTO_EXPORT" : "PALO_ALTO_QUERY",
            `${isExport ? "Exported" : "Queried"} Cape Palo Alto TRAFFIC (${windowKey}, q="${q || "all"}"): ${rows.length} sessions`,
            userId
        ).catch(() => {});

        return NextResponse.json({
            configured: true,
            tab: "traffic",
            window: windowKey,
            totalEvents: res.totalResults,
            sampledSessions: rows.length,
            observedSpanSec: Math.round(observedSpanSec),
            summary: {
                allowCount,
                denyCount,
                totalBytes: totalTrafficBytes,
                estTotalMbps: Number(((totalTrafficBytes * 8) / (observedSpanSec * 1_000_000)).toFixed(2))
            },
            zones: Array.from(zoneSet).sort(),
            interfaces,
            topTalkers,
            topRules,
            rows
        });
    } catch (err: any) {
        console.error("[PALO-ALTO] Error:", err);
        return NextResponse.json({ error: err.message || "Failed to query Cape Palo Alto logs" }, { status: 500 });
    }
}

export async function POST(request: NextRequest) {
    try {
        const session = await auth();
        const role = (session?.user as any)?.role || "USER";
        const userId = session?.user?.id;
        if (!session?.user) {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }
        if (!(await hasPermission(role, "palo-alto", userId))) {
            return NextResponse.json({ error: "Forbidden: Cape Palo Alto permission required" }, { status: 403 });
        }

        const body = await request.json();
        const sourceIp = String(body?.sourceIp || "").trim();
        const destinationIp = String(body?.destinationIp || "").trim();
        const destinationPort = Number(body?.destinationPort || 443);
        const protocol = Number(body?.protocol ?? 6);
        const fromZone = body?.fromZone ? String(body.fromZone).trim() : undefined;
        const toZone = body?.toZone ? String(body.toZone).trim() : undefined;
        const application = body?.application ? String(body.application).trim() : undefined;

        const result = await testPaloSecurityPolicy({
            sourceIp,
            destinationIp,
            destinationPort,
            protocol,
            fromZone,
            toZone,
            application
        });

        await logAudit(
            "PALO_ALTO_POLICY_TEST",
            `Tested PA-3020 policy match ${sourceIp} -> ${destinationIp}:${destinationPort} (proto ${protocol}): ${result.matched ? result.rules.map(r => `${r.name} [${r.action}]`).join(", ") : "NO MATCH"}`,
            userId
        ).catch(() => {});

        return NextResponse.json({ ok: true, ...result });
    } catch (err: any) {
        console.error("[PALO-ALTO POLICY TEST] Error:", err);
        return NextResponse.json({ error: err.message || "Policy match test failed" }, { status: 400 });
    }
}
