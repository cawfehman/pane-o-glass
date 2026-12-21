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

const WINDOW_SECONDS: Record<string, number> = {
    "1h": 60 * 60,
    "24h": 24 * 60 * 60,
    "7d": 7 * 24 * 60 * 60
};

function getPrimaryGraylogConfig() {
    const baseUrl = (process.env.GRAYLOG_URL || "").replace(/^"|"$/g, "").replace(/\/$/, "");
    const rawToken = (process.env.GRAYLOG_API_TOKEN || "").replace(/^"|"$/g, "");
    if (!baseUrl || !rawToken) return null;
    const authHeader = "Basic " + Buffer.from(rawToken.includes(":") ? rawToken : `${rawToken}:token`).toString("base64");
    return { baseUrl, authHeader };
}

async function queryPrimaryGraylog(streamId: string, query: string, rangeSeconds: number, limit = 1500) {
    const cfg = getPrimaryGraylogConfig();
    if (!cfg) {
        return { configured: false, messages: [] as any[], totalResults: 0 };
    }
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

async function enrichIpsFromIpam(ips: string[]) {
    const uniqueIps = Array.from(new Set(ips.filter(ip => ip && /^(?:\d{1,3}\.){3}\d{1,3}$/.test(ip)))).slice(0, 500);
    const map = new Map<string, { site: string | null; idf: string | null; macAddress: string | null; accessSwitch: string | null; accessPort: string | null }>();
    if (uniqueIps.length === 0) return map;

    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const rows = await prisma.crawlerIpSighting.findMany({
        where: { ipAddress: { in: uniqueIps }, seenAt: { gte: thirtyDaysAgo } },
        orderBy: { seenAt: "desc" },
        take: uniqueIps.length * 2,
        select: {
            ipAddress: true,
            macAddress: true,
            site: true,
            idf: true,
            accessSwitch: true,
            accessPort: true
        }
    }).catch(() => []);

    for (const r of rows) {
        if (!map.has(r.ipAddress)) {
            map.set(r.ipAddress, {
                site: r.site || null,
                idf: r.idf || null,
                macAddress: r.macAddress || null,
                accessSwitch: r.accessSwitch || null,
                accessPort: r.accessPort || null
            });
        }
    }
    return map;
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
        const windowKey = WINDOW_SECONDS[searchParams.get("window") || "24h"] ? (searchParams.get("window") || "24h") : "24h";
        const rangeSeconds = WINDOW_SECONDS[windowKey];
        const localOnly = searchParams.get("localOnly") !== "0"; // default true for TLS
        const failuresOnly = searchParams.get("failuresOnly") !== "0"; // default true for NTLM
        const isExport = searchParams.get("export") === "1";

        if (!["tls", "ldap", "ssh", "ntlm"].includes(category)) {
            return NextResponse.json({ error: "Invalid category (expected tls, ldap, ssh, or ntlm)" }, { status: 400 });
        }

        let graylogRes: { configured: boolean; messages: any[]; totalResults: number };
        try {
            if (category === "tls") {
                const q = localOnly
                    ? "local_dest:true AND ssl_version_num:<771 AND ssl_version_num:>0"
                    : "ssl_version_num:<771 AND ssl_version_num:>0";
                graylogRes = await queryPrimaryGraylog(VECTRA_STREAMS.tls, q, rangeSeconds, 1500);
            } else if (category === "ldap") {
                const q = "ldap_encrypted_sasl_payload_count:0 AND (dest_port:389 OR dest_port:3268)";
                graylogRes = await queryPrimaryGraylog(VECTRA_STREAMS.ldap, q, rangeSeconds, 1500);
            } else if (category === "ssh") {
                const q = "ssh_version:1 OR ssh_kex_alg:*sha1* OR ssh_kex_alg:*group1* OR ssh_mac_alg:*sha1* OR ssh_mac_alg:*md5* OR ssh_cipher_alg:*cbc* OR ssh_cipher_alg:*arcfour* OR ssh_cipher_alg:*3des* OR ssh_host_key_alg:ssh-rsa";
                graylogRes = await queryPrimaryGraylog(VECTRA_STREAMS.ssh, q, rangeSeconds, 1500);
            } else {
                const q = failuresOnly ? "ntlm_success:false" : "*";
                graylogRes = await queryPrimaryGraylog(VECTRA_STREAMS.ntlm, q, rangeSeconds, 1500);
            }
        } catch (err: any) {
            console.error(`[PROTOCOL-HYGIENE] Graylog error (${category}):`, err?.message || err);
            return NextResponse.json(
                { error: "Failed to query Primary Graylog Vectra Stream. Verify Graylog connectivity." },
                { status: 502 }
            );
        }

        if (!graylogRes.configured) {
            return NextResponse.json({
                configured: false,
                category,
                window: windowKey,
                totalEvents: 0,
                rows: [],
                warning: "Primary Graylog credentials are not configured in environment."
            });
        }

        const msgs = graylogRes.messages;
        let rows: any[] = [];
        const ipsToEnrich: string[] = [];

        if (category === "tls") {
            const grouped = new Map<string, any>();
            for (const m of msgs) {
                const destIp = String(m.dest_ip || "").trim();
                const destPort = Number(m.dest_port || 0);
                const sni = String(m.ssl_server_name || "").trim() || null;
                const version = String(m.ssl_version || (m.ssl_version_num === 769 ? "TLS1.0" : m.ssl_version_num === 770 ? "TLS1.1" : m.ssl_version_num === 768 ? "SSLv3" : "Legacy TLS")).trim();
                const key = `${destIp}:${destPort}|${sni || ""}|${version}`;
                if (!destIp) continue;
                ipsToEnrich.push(destIp);
                if (m.src_ip) ipsToEnrich.push(String(m.src_ip));

                const existing = grouped.get(key);
                if (!existing) {
                    grouped.set(key, {
                        key,
                        destIp,
                        destHostname: m.dest_hostname || null,
                        destPort,
                        sni,
                        sslVersion: version,
                        sslCipher: m.ssl_cipher || null,
                        sslSubject: m.ssl_subject || null,
                        sslIssuer: m.ssl_issuer || null,
                        localDest: Boolean(m.local_dest),
                        srcIps: new Set<string>(m.src_ip ? [String(m.src_ip)] : []),
                        sampleSrcIp: m.src_ip || null,
                        sampleSrcHost: m.src_hostname || null,
                        eventCount: 1,
                        lastSeen: m.timestamp
                    });
                } else {
                    existing.eventCount += 1;
                    if (m.src_ip) existing.srcIps.add(String(m.src_ip));
                    if (m.timestamp > existing.lastSeen) existing.lastSeen = m.timestamp;
                    if (!existing.sslSubject && m.ssl_subject) existing.sslSubject = m.ssl_subject;
                    if (!existing.sslCipher && m.ssl_cipher) existing.sslCipher = m.ssl_cipher;
                }
            }

            const ipamMap = await enrichIpsFromIpam(ipsToEnrich);
            rows = Array.from(grouped.values()).map(g => {
                const destInfo = ipamMap.get(g.destIp);
                return {
                    key: g.key,
                    destIp: g.destIp,
                    destHostname: g.destHostname,
                    destPort: g.destPort,
                    sni: g.sni,
                    sslVersion: g.sslVersion,
                    sslCipher: g.sslCipher,
                    sslSubject: g.sslSubject,
                    sslIssuer: g.sslIssuer,
                    localDest: g.localDest,
                    uniqueClients: g.srcIps.size,
                    sampleSrcIp: g.sampleSrcIp,
                    sampleSrcHost: g.sampleSrcHost,
                    site: destInfo?.site || null,
                    idf: destInfo?.idf || null,
                    macAddress: destInfo?.macAddress || null,
                    eventCount: g.eventCount,
                    lastSeen: g.lastSeen
                };
            }).sort((a, b) => b.eventCount - a.eventCount);
        } else if (category === "ldap") {
            const grouped = new Map<string, any>();
            for (const m of msgs) {
                const srcIp = String(m.src_ip || "").trim();
                const destIp = String(m.dest_ip || "").trim();
                const destPort = Number(m.dest_port || 389);
                if (!srcIp || !destIp) continue;
                ipsToEnrich.push(srcIp, destIp);
                const key = `${srcIp}->${destIp}:${destPort}`;
                const existing = grouped.get(key);
                if (!existing) {
                    grouped.set(key, {
                        key,
                        srcIp,
                        srcHostname: m.src_hostname || null,
                        destIp,
                        destHostname: m.dest_hostname || null,
                        destPort,
                        sampleQuery: m.ldap_query ? String(m.ldap_query).slice(0, 140) : null,
                        bindErrors: Number(m.ldap_bind_error_count || 0),
                        logonFailures: Number(m.ldap_logon_failure_error_count || 0),
                        eventCount: 1,
                        lastSeen: m.timestamp
                    });
                } else {
                    existing.eventCount += 1;
                    existing.bindErrors += Number(m.ldap_bind_error_count || 0);
                    existing.logonFailures += Number(m.ldap_logon_failure_error_count || 0);
                    if (!existing.sampleQuery && m.ldap_query) existing.sampleQuery = String(m.ldap_query).slice(0, 140);
                    if (m.timestamp > existing.lastSeen) existing.lastSeen = m.timestamp;
                }
            }
            const ipamMap = await enrichIpsFromIpam(ipsToEnrich);
            rows = Array.from(grouped.values()).map(g => {
                const srcInfo = ipamMap.get(g.srcIp);
                return {
                    ...g,
                    site: srcInfo?.site || null,
                    idf: srcInfo?.idf || null,
                    macAddress: srcInfo?.macAddress || null
                };
            }).sort((a, b) => b.eventCount - a.eventCount);
        } else if (category === "ssh") {
            const grouped = new Map<string, any>();
            for (const m of msgs) {
                const destIp = String(m.dest_ip || "").trim();
                const destPort = Number(m.dest_port || 22);
                if (!destIp) continue;
                ipsToEnrich.push(destIp);
                const weaknesses: string[] = [];
                if (String(m.ssh_version) === "1") weaknesses.push("SSHv1");
                if (/sha1|group1/i.test(String(m.ssh_kex_alg || ""))) weaknesses.push(`KEX:${m.ssh_kex_alg}`);
                if (/sha1|md5/i.test(String(m.ssh_mac_alg || ""))) weaknesses.push(`MAC:${m.ssh_mac_alg}`);
                if (/cbc|arcfour|3des/i.test(String(m.ssh_cipher_alg || ""))) weaknesses.push(`Cipher:${m.ssh_cipher_alg}`);
                if (String(m.ssh_host_key_alg || "").toLowerCase() === "ssh-rsa") weaknesses.push("HostKey:ssh-rsa");
                if (weaknesses.length === 0) continue;

                const key = `${destIp}:${destPort}|${m.ssh_server || ""}`;
                const existing = grouped.get(key);
                if (!existing) {
                    grouped.set(key, {
                        key,
                        destIp,
                        destHostname: m.dest_hostname || null,
                        destPort,
                        sshServer: m.ssh_server || null,
                        sshClient: m.ssh_client || null,
                        sshVersion: m.ssh_version || "2",
                        weaknesses: new Set<string>(weaknesses),
                        srcIps: new Set<string>(m.src_ip ? [String(m.src_ip)] : []),
                        eventCount: 1,
                        lastSeen: m.timestamp
                    });
                } else {
                    existing.eventCount += 1;
                    for (const w of weaknesses) existing.weaknesses.add(w);
                    if (m.src_ip) existing.srcIps.add(String(m.src_ip));
                    if (m.timestamp > existing.lastSeen) existing.lastSeen = m.timestamp;
                }
            }
            const ipamMap = await enrichIpsFromIpam(ipsToEnrich);
            rows = Array.from(grouped.values()).map(g => {
                const destInfo = ipamMap.get(g.destIp);
                return {
                    key: g.key,
                    destIp: g.destIp,
                    destHostname: g.destHostname,
                    destPort: g.destPort,
                    sshServer: g.sshServer,
                    sshClient: g.sshClient,
                    sshVersion: g.sshVersion,
                    weaknesses: Array.from(g.weaknesses),
                    uniqueClients: g.srcIps.size,
                    site: destInfo?.site || null,
                    idf: destInfo?.idf || null,
                    macAddress: destInfo?.macAddress || null,
                    eventCount: g.eventCount,
                    lastSeen: g.lastSeen
                };
            }).sort((a, b) => b.eventCount - a.eventCount);
        } else {
            // NTLM
            const grouped = new Map<string, any>();
            for (const m of msgs) {
                const srcIp = String(m.src_ip || "").trim();
                const destIp = String(m.dest_ip || "").trim();
                const user = String(m.ntlm_username || "").trim() || "(anonymous)";
                const domain = String(m.ntlm_domain || "").trim() || null;
                if (!srcIp || !destIp) continue;
                ipsToEnrich.push(srcIp, destIp);
                const key = `${srcIp}->${destIp}|${domain || ""}\\${user}`;
                const ok = m.ntlm_success === true || String(m.ntlm_success).toLowerCase() === "true";
                const existing = grouped.get(key);
                if (!existing) {
                    grouped.set(key, {
                        key,
                        srcIp,
                        srcHostname: m.src_hostname || m.ntlm_hostname || null,
                        destIp,
                        destHostname: m.dest_hostname || null,
                        destPort: Number(m.dest_port || 445),
                        username: user,
                        domain,
                        successCount: ok ? 1 : 0,
                        failureCount: ok ? 0 : 1,
                        lastStatus: m.ntlm_status !== undefined ? String(m.ntlm_status) : null,
                        eventCount: 1,
                        lastSeen: m.timestamp
                    });
                } else {
                    existing.eventCount += 1;
                    if (ok) existing.successCount += 1;
                    else existing.failureCount += 1;
                    if (m.timestamp > existing.lastSeen) existing.lastSeen = m.timestamp;
                }
            }
            const ipamMap = await enrichIpsFromIpam(ipsToEnrich);
            rows = Array.from(grouped.values()).map(g => {
                const srcInfo = ipamMap.get(g.srcIp);
                return {
                    ...g,
                    site: srcInfo?.site || null,
                    idf: srcInfo?.idf || null,
                    macAddress: srcInfo?.macAddress || null
                };
            }).sort((a, b) => b.failureCount - a.failureCount || b.eventCount - a.eventCount);
        }

        logAudit(
            isExport ? "PROTOCOL_HYGIENE_EXPORT" : "PROTOCOL_HYGIENE_SCAN",
            `${isExport ? "Exported" : "Scanned"} Protocol Hygiene [${category.toUpperCase()}] (${windowKey}): ${rows.length} unique findings (${graylogRes.totalResults} total events)`,
            userId
        ).catch(() => {});

        return NextResponse.json({
            configured: true,
            category,
            window: windowKey,
            generatedAt: new Date().toISOString(),
            totalEvents: graylogRes.totalResults,
            sampledEvents: msgs.length,
            uniqueFindings: rows.length,
            rows
        });
    } catch (err: any) {
        console.error("[PROTOCOL-HYGIENE] Error:", err);
        return NextResponse.json({ error: err.message || "Failed to load protocol hygiene data" }, { status: 500 });
    }
}
