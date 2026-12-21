/**
 * Lightweight Deduplicated Protocol Hygiene Rollup (Primary Graylog Vectra Streams -> PostgreSQL)
 * Designed to run hourly (or every 30m) via cron:
 *   0 * * * * cd /opt/linux-dash && /usr/bin/node dist-scripts/cron/sync-protocol-hygiene.js >> /opt/linux-dash/logs/protocol-hygiene.log 2>&1
 *
 * Queries Primary Graylog for Legacy TLS (<1.2), Cleartext LDAP (389/3268), Weak SSH, and NTLM Failures,
 * upserts only unique offending endpoints/flows into ProtocolHygieneFinding (90-day retention),
 * and eliminates concurrent Graylog query load when multiple analysts use the dashboard.
 */
import dotenv from "dotenv";
dotenv.config();
import { hydrateEncryptedEnv } from "../../src/lib/env-cipher";
hydrateEncryptedEnv();

import https from "https";
import axios from "axios";
import { prisma } from "../../src/lib/prisma";

const httpsAgent = new https.Agent({ rejectUnauthorized: false });

const VECTRA_STREAMS = {
    tls: process.env.VECTRA_STREAM_SSL_ID || "69309b7de0602e6351715152",
    ldap: process.env.VECTRA_STREAM_LDAP_ID || "692f7522e0602e635170c1da",
    ssh: process.env.VECTRA_STREAM_SSH_ID || "692f7592e0602e635170c21e",
    ntlm: process.env.VECTRA_STREAM_NTLM_ID || "69309b2be0602e635171511c"
};

function getPrimaryGraylogConfig() {
    const baseUrl = (process.env.GRAYLOG_URL || "").replace(/^"|"$/g, "").replace(/\/$/, "");
    const rawToken = (process.env.GRAYLOG_API_TOKEN || "").replace(/^"|"$/g, "");
    if (!baseUrl || !rawToken) return null;
    const authHeader = "Basic " + Buffer.from(rawToken.includes(":") ? rawToken : `${rawToken}:token`).toString("base64");
    return { baseUrl, authHeader };
}

async function queryGraylog(streamId: string, query: string, rangeSeconds: number, limit = 2000) {
    const cfg = getPrimaryGraylogConfig();
    if (!cfg) return [];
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
        timeout: 25000
    });
    return Array.isArray(res.data?.messages) ? res.data.messages.map((m: any) => m.message || {}) : [];
}

interface UpsertFinding {
    findingKey: string;
    category: "tls" | "ldap" | "ssh" | "ntlm";
    destIp: string | null;
    destHostname: string | null;
    destPort: number | null;
    srcIp: string | null;
    srcHostname: string | null;
    localDest: boolean;
    protocolLabel: string | null;
    detail: string | null;
    secondaryInfo: string | null;
    weaknesses: string[];
    uniqueClients: number;
    eventCount: number;
    failureCount: number;
    successCount: number;
    lastSeen: Date;
    enrichIp: string | null;
}

function cleanStr(val: unknown): string | null {
    if (val === null || val === undefined) return null;
    const s = String(val).trim();
    if (!s || s.toLowerCase() === "null" || s.toLowerCase() === "undefined" || s === "-") return null;
    return s;
}

function decodeNtlmStatus(status: unknown): string | null {
    const n = Number(status);
    if (!Number.isFinite(n) || n === 0) return null;
    const map: Record<number, string> = {
        3221225494: "LOGON_FAILURE (0xC000006D)",
        3221225581: "NO_SUCH_USER (0xC0000064)",
        3221225578: "WRONG_PASSWORD (0xC000006A)",
        3221225583: "ACCOUNT_RESTRICTION (0xC000006E)",
        3221225586: "ACCOUNT_DISABLED (0xC0000072)",
        3221226036: "ACCOUNT_LOCKED_OUT (0xC0000234)",
        3221225506: "ACCESS_DENIED (0xC0000022)"
    };
    return map[n] || `NTSTATUS ${n}`;
}

async function run() {
    const startMs = Date.now();
    const now = new Date();
    const lookbackArg = process.argv.find(a => a.startsWith("--hours="));
    const lookbackHours = lookbackArg ? Math.max(1, Math.min(168, Number(lookbackArg.split("=")[1]) || 2)) : 2;
    const rangeSeconds = lookbackHours * 3600;

    if (!getPrimaryGraylogConfig()) {
        console.warn("[HYGIENE-SYNC] Primary Graylog credentials not configured; skipping.");
        return;
    }

    let exitCode = 0;
    try {
        console.log(`[${now.toISOString()}] [HYGIENE-SYNC] Starting Protocol Hygiene rollup (lookback=${lookbackHours}h)...`);

        const [tlsMsgs, ldapMsgs, sshMsgs, ntlmMsgs] = await Promise.all([
            queryGraylog(VECTRA_STREAMS.tls, "ssl_version_num:<771 AND ssl_version_num:>0", rangeSeconds, 2000).catch(() => []),
            queryGraylog(VECTRA_STREAMS.ldap, "ldap_encrypted_sasl_payload_count:0 AND (dest_port:389 OR dest_port:3268)", rangeSeconds, 2000).catch(() => []),
            queryGraylog(VECTRA_STREAMS.ssh, "ssh_version:1 OR ssh_kex_alg:*sha1* OR ssh_kex_alg:*group1* OR ssh_mac_alg:*sha1* OR ssh_mac_alg:*md5* OR ssh_cipher_alg:*cbc* OR ssh_cipher_alg:*arcfour* OR ssh_cipher_alg:*3des* OR ssh_host_key_alg:ssh-rsa", rangeSeconds, 2000).catch(() => []),
            queryGraylog(VECTRA_STREAMS.ntlm, "(_exists_:ntlm_username AND NOT ntlm_username:null) OR ntlm_success:true OR (ntlm_success:false AND ntlm_status:>0)", rangeSeconds, 2000).catch(() => [])
        ]);

        const findings = new Map<string, UpsertFinding>();

        // 1. Legacy TLS (< 1.2)
        const tlsClients = new Map<string, Set<string>>();
        for (const m of tlsMsgs) {
            const destIp = String(m.dest_ip || "").trim();
            const destPort = Number(m.dest_port || 0);
            if (!destIp) continue;
            const sni = String(m.ssl_server_name || "").trim() || null;
            const ver = String(m.ssl_version || (m.ssl_version_num === 769 ? "TLS1.0" : m.ssl_version_num === 770 ? "TLS1.1" : m.ssl_version_num === 768 ? "SSLv3" : "Legacy TLS")).trim();
            const key = `tls|${destIp}:${destPort}|${sni || ""}|${ver}`;
            if (!tlsClients.has(key)) tlsClients.set(key, new Set());
            if (m.src_ip) tlsClients.get(key)!.add(String(m.src_ip));

            const ts = m.timestamp ? new Date(m.timestamp) : now;
            const cur = findings.get(key);
            if (!cur) {
                findings.set(key, {
                    findingKey: key,
                    category: "tls",
                    destIp,
                    destHostname: cleanStr(m.dest_hostname),
                    destPort,
                    srcIp: cleanStr(m.src_ip),
                    srcHostname: cleanStr(m.src_hostname),
                    localDest: Boolean(m.local_dest),
                    protocolLabel: ver,
                    detail: sni || (m.ssl_cipher ? String(m.ssl_cipher) : null),
                    secondaryInfo: m.ssl_cipher ? String(m.ssl_cipher) : (m.ssl_subject ? String(m.ssl_subject).slice(0, 180) : null),
                    weaknesses: [ver],
                    uniqueClients: tlsClients.get(key)!.size,
                    eventCount: 1,
                    failureCount: 0,
                    successCount: 0,
                    lastSeen: ts,
                    enrichIp: destIp
                });
            } else {
                cur.eventCount += 1;
                cur.uniqueClients = tlsClients.get(key)!.size;
                if (ts > cur.lastSeen) cur.lastSeen = ts;
            }
        }

        // 2. Cleartext / Unsigned LDAP
        for (const m of ldapMsgs) {
            const srcIp = String(m.src_ip || "").trim();
            const destIp = String(m.dest_ip || "").trim();
            const destPort = Number(m.dest_port || 389);
            if (!srcIp || !destIp) continue;
            const key = `ldap|${srcIp}->${destIp}:${destPort}`;
            const ts = m.timestamp ? new Date(m.timestamp) : now;
            const errs = Number(m.ldap_bind_error_count || 0) + Number(m.ldap_logon_failure_error_count || 0);
            const cur = findings.get(key);
            if (!cur) {
                findings.set(key, {
                    findingKey: key,
                    category: "ldap",
                    destIp,
                    destHostname: cleanStr(m.dest_hostname),
                    destPort,
                    srcIp,
                    srcHostname: cleanStr(m.src_hostname),
                    localDest: true,
                    protocolLabel: `LDAP:${destPort}`,
                    detail: m.ldap_query ? String(m.ldap_query).slice(0, 160) : null,
                    secondaryInfo: null,
                    weaknesses: [`Cleartext Port ${destPort}`],
                    uniqueClients: 1,
                    eventCount: 1,
                    failureCount: errs,
                    successCount: 0,
                    lastSeen: ts,
                    enrichIp: srcIp
                });
            } else {
                cur.eventCount += 1;
                cur.failureCount += errs;
                if (!cur.detail && m.ldap_query) cur.detail = String(m.ldap_query).slice(0, 160);
                if (ts > cur.lastSeen) cur.lastSeen = ts;
            }
        }

        // 3. Weak / Legacy SSH
        const sshClients = new Map<string, Set<string>>();
        for (const m of sshMsgs) {
            const destIp = String(m.dest_ip || "").trim();
            const destPort = Number(m.dest_port || 22);
            if (!destIp) continue;
            const weak: string[] = [];
            if (String(m.ssh_version) === "1") weak.push("SSHv1");
            if (/sha1|group1/i.test(String(m.ssh_kex_alg || ""))) weak.push(`KEX:${m.ssh_kex_alg}`);
            if (/sha1|md5/i.test(String(m.ssh_mac_alg || ""))) weak.push(`MAC:${m.ssh_mac_alg}`);
            if (/cbc|arcfour|3des/i.test(String(m.ssh_cipher_alg || ""))) weak.push(`Cipher:${m.ssh_cipher_alg}`);
            if (String(m.ssh_host_key_alg || "").toLowerCase() === "ssh-rsa") weak.push("HostKey:ssh-rsa");
            if (weak.length === 0) continue;

            const key = `ssh|${destIp}:${destPort}|${m.ssh_server || ""}`;
            if (!sshClients.has(key)) sshClients.set(key, new Set());
            if (m.src_ip) sshClients.get(key)!.add(String(m.src_ip));

            const ts = m.timestamp ? new Date(m.timestamp) : now;
            const cur = findings.get(key);
            if (!cur) {
                findings.set(key, {
                    findingKey: key,
                    category: "ssh",
                    destIp,
                    destHostname: cleanStr(m.dest_hostname),
                    destPort,
                    srcIp: cleanStr(m.src_ip),
                    srcHostname: cleanStr(m.src_hostname),
                    localDest: Boolean(m.local_dest ?? true),
                    protocolLabel: `SSHv${m.ssh_version || "2"}`,
                    detail: m.ssh_server ? String(m.ssh_server).slice(0, 140) : null,
                    secondaryInfo: m.ssh_client ? String(m.ssh_client).slice(0, 100) : null,
                    weaknesses: Array.from(new Set(weak)),
                    uniqueClients: sshClients.get(key)!.size,
                    eventCount: 1,
                    failureCount: 0,
                    successCount: 0,
                    lastSeen: ts,
                    enrichIp: destIp
                });
            } else {
                cur.eventCount += 1;
                cur.uniqueClients = sshClients.get(key)!.size;
                cur.weaknesses = Array.from(new Set([...cur.weaknesses, ...weak]));
                if (ts > cur.lastSeen) cur.lastSeen = ts;
            }
        }

        // 4. NTLM Hotspots (named accounts, anonymous successes, and confirmed non-zero NTSTATUS failures)
        for (const m of ntlmMsgs) {
            const srcIp = cleanStr(m.src_ip);
            const destIp = cleanStr(m.dest_ip);
            const destPort = Number(m.dest_port || 445);
            const rawUser = cleanStr(m.ntlm_username);
            const rawDomain = cleanStr(m.ntlm_domain);
            const ntlmStatus = Number(m.ntlm_status ?? 0);
            const isSuccess = m.ntlm_success === true || String(m.ntlm_success).toLowerCase() === "true";

            // Drop only pure SPNEGO / incomplete probe noise (blank username + not success + status 0)
            if (!rawUser && !isSuccess && ntlmStatus === 0) continue;
            if (!srcIp || !destIp) continue;

            const isConfirmedFail = !isSuccess && (ntlmStatus > 0 || Boolean(rawUser));
            const user = rawUser || "(anonymous)";
            const acct = rawDomain ? `${rawDomain}\\${user}` : user;
            const key = `ntlm|${srcIp}->${destIp}|${acct}`;
            const ts = m.timestamp ? new Date(m.timestamp) : now;
            const statusText = decodeNtlmStatus(ntlmStatus);
            const weakness = !rawUser && isSuccess
                ? "Anonymous Null-Session Allowed"
                : isConfirmedFail
                ? (statusText || "NTLM Auth Failure")
                : "Active NTLM Auth";

            const cur = findings.get(key);
            if (!cur) {
                findings.set(key, {
                    findingKey: key,
                    category: "ntlm",
                    destIp,
                    destHostname: cleanStr(m.dest_hostname),
                    destPort,
                    srcIp,
                    srcHostname: cleanStr(m.src_hostname) || cleanStr(m.ntlm_hostname),
                    localDest: true,
                    protocolLabel: "NTLM",
                    detail: acct,
                    secondaryInfo: statusText,
                    weaknesses: [weakness],
                    uniqueClients: 1,
                    eventCount: 1,
                    failureCount: isConfirmedFail ? 1 : 0,
                    successCount: isSuccess ? 1 : 0,
                    lastSeen: ts,
                    enrichIp: srcIp
                });
            } else {
                cur.eventCount += 1;
                if (isConfirmedFail) cur.failureCount += 1;
                if (isSuccess) cur.successCount += 1;
                if (statusText && !cur.secondaryInfo) cur.secondaryInfo = statusText;
                if (!cur.weaknesses.includes(weakness)) cur.weaknesses.push(weakness);
                if (ts > cur.lastSeen) cur.lastSeen = ts;
            }
        }

        // Batch-enrich IPs from IPAM
        const ips = Array.from(new Set(Array.from(findings.values()).map(f => f.enrichIp).filter((ip): ip is string => Boolean(ip))));
        const ipamMap = new Map<string, { site: string | null; idf: string | null; macAddress: string | null }>();
        if (ips.length > 0) {
            const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
            const rows = await prisma.crawlerIpSighting.findMany({
                where: { ipAddress: { in: ips.slice(0, 1000) }, seenAt: { gte: thirtyDaysAgo } },
                orderBy: { seenAt: "desc" },
                select: { ipAddress: true, site: true, idf: true, macAddress: true }
            }).catch(() => []);
            for (const r of rows) {
                if (!ipamMap.has(r.ipAddress)) {
                    ipamMap.set(r.ipAddress, { site: r.site || null, idf: r.idf || null, macAddress: r.macAddress || null });
                }
            }
        }

        // Upsert deduplicated findings into PostgreSQL
        let upserted = 0;
        for (const f of findings.values()) {
            const info = f.enrichIp ? ipamMap.get(f.enrichIp) : null;
            await prisma.protocolHygieneFinding.upsert({
                where: { findingKey: f.findingKey },
                create: {
                    findingKey: f.findingKey,
                    category: f.category,
                    destIp: f.destIp,
                    destHostname: f.destHostname,
                    destPort: f.destPort,
                    srcIp: f.srcIp,
                    srcHostname: f.srcHostname,
                    localDest: f.localDest,
                    protocolLabel: f.protocolLabel,
                    detail: f.detail,
                    secondaryInfo: f.secondaryInfo,
                    weaknesses: f.weaknesses,
                    site: info?.site || null,
                    idf: info?.idf || null,
                    macAddress: info?.macAddress || null,
                    uniqueClients: f.uniqueClients,
                    eventCount: f.eventCount,
                    failureCount: f.failureCount,
                    successCount: f.successCount,
                    firstSeen: f.lastSeen,
                    lastSeen: f.lastSeen
                },
                update: {
                    destHostname: f.destHostname || undefined,
                    srcHostname: f.srcHostname || undefined,
                    detail: f.detail || undefined,
                    secondaryInfo: f.secondaryInfo || undefined,
                    weaknesses: f.weaknesses,
                    site: info?.site || undefined,
                    idf: info?.idf || undefined,
                    macAddress: info?.macAddress || undefined,
                    uniqueClients: f.uniqueClients,
                    eventCount: { increment: f.eventCount },
                    failureCount: { increment: f.failureCount },
                    successCount: { increment: f.successCount },
                    lastSeen: f.lastSeen
                }
            });
            upserted++;
        }

        // Prune findings older than 90 days
        const ninetyDaysAgo = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
        await prisma.protocolHygieneFinding.deleteMany({ where: { lastSeen: { lt: ninetyDaysAgo } } }).catch(() => {});

        const elapsed = ((Date.now() - startMs) / 1000).toFixed(1);
        const msg = `Rolled up ${upserted} unique findings (TLS=${tlsMsgs.length}, LDAP=${ldapMsgs.length}, SSH=${sshMsgs.length}, NTLM=${ntlmMsgs.length} raw events) in ${elapsed}s.`;
        console.log(`[${new Date().toISOString()}] [HYGIENE-SYNC] ${msg}`);

        await prisma.backgroundJob.upsert({
            where: { name: "Protocol Hygiene Sync" },
            create: { name: "Protocol Hygiene Sync", lastRun: now, status: "SUCCESS", message: msg },
            update: { lastRun: now, status: "SUCCESS", message: msg }
        });
    } catch (err: any) {
        exitCode = 1;
        console.error("[HYGIENE-SYNC] Error:", err);
        await prisma.backgroundJob.upsert({
            where: { name: "Protocol Hygiene Sync" },
            create: { name: "Protocol Hygiene Sync", lastRun: new Date(), status: "FAILURE", message: err?.message || "Sync failed" },
            update: { lastRun: new Date(), status: "FAILURE", message: err?.message || "Sync failed" }
        }).catch(() => {});
    } finally {
        await prisma.$disconnect();
    }
    process.exit(exitCode);
}

run();
