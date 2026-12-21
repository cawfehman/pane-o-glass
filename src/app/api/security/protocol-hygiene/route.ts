import { NextRequest, NextResponse } from "next/server";
import https from "https";
import axios from "axios";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { hasPermission } from "@/app/actions/permissions";
import { logAudit } from "@/lib/audit";

export const dynamic = "force-dynamic";

const httpsAgent = new https.Agent({ rejectUnauthorized: false });

const VECTRA_STREAMS = {
    tls: process.env.VECTRA_STREAM_SSL_ID || "69309b7de0602e6351715152",
    ldap: process.env.VECTRA_STREAM_LDAP_ID || "692f7522e0602e635170c1da",
    ssh: process.env.VECTRA_STREAM_SSH_ID || "692f7592e0602e635170c21e",
    ntlm: process.env.VECTRA_STREAM_NTLM_ID || "69309b2be0602e635171511c"
};

const WINDOW_DAYS: Record<string, number> = {
    "24h": 1,
    "7d": 7,
    "30d": 30,
    "90d": 90
};

function getPrimaryGraylogConfig() {
    const baseUrl = (process.env.GRAYLOG_URL || "").replace(/^"|"$/g, "").replace(/\/$/, "");
    const rawToken = (process.env.GRAYLOG_API_TOKEN || "").replace(/^"|"$/g, "");
    if (!baseUrl || !rawToken) return null;
    const authHeader = "Basic " + Buffer.from(rawToken.includes(":") ? rawToken : `${rawToken}:token`).toString("base64");
    return { baseUrl, authHeader };
}

async function queryPrimaryGraylog(streamId: string, query: string, rangeSeconds: number, limit = 1000) {
    const cfg = getPrimaryGraylogConfig();
    if (!cfg) return { configured: false, messages: [] as any[], totalResults: 0 };
    const params = new URLSearchParams({
        query,
        range: String(rangeSeconds),
        filter: `streams:${streamId}`,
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

function cleanField(val: unknown): string | null {
    if (val === null || val === undefined) return null;
    const s = String(val).trim();
    if (!s || s.toLowerCase() === "null" || s.toLowerCase() === "undefined" || s === "-") return null;
    return s;
}

export async function GET(request: NextRequest) {
    try {
        const session = await auth();
        const role = (session?.user as any)?.role || "USER";
        const userId = session?.user?.id;
        if (!session?.user) {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }
        if (!(await hasPermission(role, "protocol-hygiene", userId))) {
            return NextResponse.json({ error: "Forbidden: Protocol Hygiene permission required" }, { status: 403 });
        }

        const { searchParams } = new URL(request.url);
        const category = (searchParams.get("category") || "tls").toLowerCase();
        const windowKey = WINDOW_DAYS[searchParams.get("window") || "30d"] ? (searchParams.get("window") || "30d") : "30d";
        const days = WINDOW_DAYS[windowKey];
        const localOnly = searchParams.get("localOnly") !== "0";
        const includeAnonymous = searchParams.get("includeAnonymous") === "1";
        const forceLive = searchParams.get("live") === "1";
        const isExport = searchParams.get("export") === "1";

        if (!["tls", "ldap", "ssh", "ntlm"].includes(category)) {
            return NextResponse.json({ error: "Invalid category (expected tls, ldap, ssh, or ntlm)" }, { status: 400 });
        }

        const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
        const quietCutoffMs = Date.now() - 7 * 24 * 60 * 60 * 1000;

        // 1. Instant PostgreSQL Rollup Read (default path: <30ms, zero Graylog load under concurrency)
        if (!forceLive) {
            try {
                const [dbRows, categoryCountsRaw, syncJob] = await Promise.all([
                    prisma.protocolHygieneFinding.findMany({
                        where: {
                            category,
                            lastSeen: { gte: since },
                            ...(category === "tls" && localOnly ? { localDest: true } : {}),
                            ...(category === "ntlm" && !includeAnonymous
                                ? {
                                    AND: [
                                        { detail: { not: null } },
                                        { detail: { not: "(anonymous)" } },
                                        { NOT: { detail: { endsWith: "\\(anonymous)" } } }
                                    ]
                                }
                                : {})
                        },
                        orderBy: [{ lastSeen: "desc" }, { eventCount: "desc" }],
                        take: 2000
                    }),
                    prisma.protocolHygieneFinding.groupBy({
                        by: ["category"],
                        where: { lastSeen: { gte: since } },
                        _count: { _all: true }
                    }),
                    prisma.backgroundJob.findUnique({ where: { name: "Protocol Hygiene Sync" } }).catch(() => null)
                ]);

                const categoryCounts: Record<string, number> = { tls: 0, ldap: 0, ssh: 0, ntlm: 0 };
                for (const c of categoryCountsRaw) {
                    categoryCounts[c.category] = c._count._all;
                }

                // If rollup has run at least once (or table has rows), serve straight from PostgreSQL!
                if (syncJob || dbRows.length > 0 || Object.values(categoryCounts).some(n => n > 0)) {
                    const rows = dbRows.map(r => {
                        const isQuiet7d = r.lastSeen.getTime() < quietCutoffMs;
                        return {
                            key: r.findingKey,
                            category: r.category,
                            destIp: r.destIp,
                            destHostname: cleanField(r.destHostname),
                            destPort: r.destPort,
                            srcIp: r.srcIp,
                            srcHostname: cleanField(r.srcHostname),
                            localDest: r.localDest,
                            sslVersion: r.protocolLabel,
                            sni: r.category === "tls" ? r.detail : null,
                            sslCipher: r.category === "tls" ? r.secondaryInfo : null,
                            sampleQuery: r.category === "ldap" ? r.detail : null,
                            sshServer: r.category === "ssh" ? r.detail : null,
                            sshVersion: r.protocolLabel,
                            username: r.category === "ntlm" ? (r.detail || "(anonymous)") : null,
                            weaknesses: r.weaknesses || [],
                            site: r.site,
                            idf: r.idf,
                            macAddress: r.macAddress,
                            uniqueClients: r.uniqueClients,
                            eventCount: r.eventCount,
                            failureCount: r.failureCount,
                            successCount: r.successCount,
                            bindErrors: r.failureCount,
                            logonFailures: 0,
                            firstSeen: r.firstSeen.toISOString(),
                            lastSeen: r.lastSeen.toISOString(),
                            isQuiet7d
                        };
                    });

                    if (isExport) {
                        logAudit(
                            "PROTOCOL_HYGIENE_EXPORT",
                            `Exported Protocol Hygiene [${category.toUpperCase()}] (${windowKey}): ${rows.length} findings (DB rollup)`,
                            userId
                        ).catch(() => {});
                    }

                    return NextResponse.json({
                        source: "database",
                        configured: true,
                        category,
                        window: windowKey,
                        syncJob: syncJob ? {
                            lastRun: syncJob.lastRun,
                            status: syncJob.status,
                            message: syncJob.message
                        } : null,
                        categoryCounts,
                        uniqueFindings: rows.length,
                        totalEvents: rows.reduce((sum, r) => sum + (r.eventCount || 0), 0),
                        rows
                    });
                }
            } catch {
                // Table may not be pushed yet — fall through to live Graylog query
            }
        }

        // 2. Live Graylog Fallback (only before first cron run OR when user explicitly clicks "Live Scan")
        const rangeSeconds = Math.min(days, 7) * 24 * 60 * 60;
        const q =
            category === "tls"
                ? (localOnly ? "local_dest:true AND ssl_version_num:<771 AND ssl_version_num:>0" : "ssl_version_num:<771 AND ssl_version_num:>0")
                : category === "ldap"
                ? "ldap_encrypted_sasl_payload_count:0 AND (dest_port:389 OR dest_port:3268)"
                : category === "ssh"
                ? "ssh_version:1 OR ssh_kex_alg:*sha1* OR ssh_kex_alg:*group1* OR ssh_mac_alg:*sha1* OR ssh_mac_alg:*md5* OR ssh_cipher_alg:*cbc* OR ssh_cipher_alg:*arcfour* OR ssh_cipher_alg:*3des* OR ssh_host_key_alg:ssh-rsa"
                : includeAnonymous
                ? "ntlm_success:false OR (_exists_:ntlm_username AND NOT ntlm_username:null)"
                : "(_exists_:ntlm_username AND NOT ntlm_username:null) OR (ntlm_success:false AND ntlm_status:>0)";

        const graylogRes = await queryPrimaryGraylog(
            VECTRA_STREAMS[category as keyof typeof VECTRA_STREAMS],
            q,
            rangeSeconds,
            1000
        );

        if (!graylogRes.configured) {
            return NextResponse.json({
                source: "live",
                configured: false,
                category,
                window: windowKey,
                uniqueFindings: 0,
                totalEvents: 0,
                rows: [],
                warning: "Primary Graylog credentials are not configured."
            });
        }

        const grouped = new Map<string, any>();
        for (const m of graylogRes.messages) {
            const destIp = String(m.dest_ip || "").trim();
            const srcIp = String(m.src_ip || "").trim();
            const destPort = Number(m.dest_port || 0);
            if (!destIp) continue;

            if (category === "tls") {
                const sni = String(m.ssl_server_name || "").trim() || null;
                const ver = String(m.ssl_version || "Legacy TLS").trim();
                const key = `tls|${destIp}:${destPort}|${sni || ""}|${ver}`;
                const cur = grouped.get(key);
                if (!cur) {
                    grouped.set(key, {
                        key, destIp, destHostname: m.dest_hostname || null, destPort, sni,
                        sslVersion: ver, sslCipher: m.ssl_cipher || null, localDest: Boolean(m.local_dest),
                        uniqueClients: 1, eventCount: 1, firstSeen: m.timestamp, lastSeen: m.timestamp, isQuiet7d: false
                    });
                } else {
                    cur.eventCount += 1;
                }
            } else if (category === "ldap") {
                if (!srcIp) continue;
                const key = `ldap|${srcIp}->${destIp}:${destPort}`;
                const cur = grouped.get(key);
                if (!cur) {
                    grouped.set(key, {
                        key, srcIp, srcHostname: m.src_hostname || null, destIp, destHostname: m.dest_hostname || null,
                        destPort, sampleQuery: m.ldap_query ? String(m.ldap_query).slice(0, 140) : null,
                        bindErrors: Number(m.ldap_bind_error_count || 0), logonFailures: Number(m.ldap_logon_failure_error_count || 0),
                        eventCount: 1, firstSeen: m.timestamp, lastSeen: m.timestamp, isQuiet7d: false
                    });
                } else {
                    cur.eventCount += 1;
                }
            } else if (category === "ssh") {
                const weak: string[] = [];
                if (String(m.ssh_version) === "1") weak.push("SSHv1");
                if (/sha1|group1/i.test(String(m.ssh_kex_alg || ""))) weak.push(`KEX:${m.ssh_kex_alg}`);
                if (/sha1|md5/i.test(String(m.ssh_mac_alg || ""))) weak.push(`MAC:${m.ssh_mac_alg}`);
                if (/cbc|arcfour|3des/i.test(String(m.ssh_cipher_alg || ""))) weak.push(`Cipher:${m.ssh_cipher_alg}`);
                if (String(m.ssh_host_key_alg || "").toLowerCase() === "ssh-rsa") weak.push("HostKey:ssh-rsa");
                if (weak.length === 0) continue;
                const key = `ssh|${destIp}:${destPort}|${m.ssh_server || ""}`;
                const cur = grouped.get(key);
                if (!cur) {
                    grouped.set(key, {
                        key, destIp, destHostname: m.dest_hostname || null, destPort, sshServer: m.ssh_server || null,
                        weaknesses: weak, uniqueClients: 1, eventCount: 1, firstSeen: m.timestamp, lastSeen: m.timestamp, isQuiet7d: false
                    });
                } else {
                    cur.eventCount += 1;
                }
            } else {
                if (!srcIp) continue;
                const rawUser = cleanField(m.ntlm_username);
                const rawDomain = cleanField(m.ntlm_domain);
                const ntlmStatus = Number(m.ntlm_status ?? 0);
                const isSuccess = m.ntlm_success === true || String(m.ntlm_success).toLowerCase() === "true";
                if (!includeAnonymous && !rawUser) continue;
                const user = rawUser || "(anonymous)";
                const acct = rawDomain ? `${rawDomain}\\${user}` : user;
                const key = `ntlm|${srcIp}->${destIp}|${acct}`;
                const cur = grouped.get(key);
                const isFail = !isSuccess && (ntlmStatus > 0 || Boolean(rawUser));
                if (!cur) {
                    grouped.set(key, {
                        key, srcIp, srcHostname: cleanField(m.src_hostname) || cleanField(m.ntlm_hostname),
                        destIp, destHostname: cleanField(m.dest_hostname),
                        destPort, username: acct,
                        failureCount: isFail ? 1 : 0,
                        successCount: isSuccess ? 1 : 0,
                        eventCount: 1,
                        firstSeen: m.timestamp, lastSeen: m.timestamp, isQuiet7d: false
                    });
                } else {
                    cur.eventCount += 1;
                    if (isFail) cur.failureCount += 1;
                    if (isSuccess) cur.successCount += 1;
                }
            }
        }

        const rows = Array.from(grouped.values()).sort((a, b) => b.eventCount - a.eventCount);
        logAudit(
            isExport ? "PROTOCOL_HYGIENE_EXPORT" : "PROTOCOL_HYGIENE_SCAN",
            `Live Protocol Hygiene scan [${category.toUpperCase()}] (${windowKey}): ${rows.length} findings`,
            userId
        ).catch(() => {});

        return NextResponse.json({
            source: "live",
            configured: true,
            category,
            window: windowKey,
            uniqueFindings: rows.length,
            totalEvents: graylogRes.totalResults,
            rows
        });
    } catch (err: any) {
        console.error("[PROTOCOL-HYGIENE] Error:", err);
        return NextResponse.json({ error: err.message || "Failed to load protocol hygiene data" }, { status: 500 });
    }
}
