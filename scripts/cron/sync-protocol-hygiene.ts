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
    ntlm: process.env.VECTRA_STREAM_NTLM_ID || "69309b2be0602e635171511c",
    x509: process.env.VECTRA_STREAM_X509_ID || "6b29eeca692d9711f34d2d8a"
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

const PQC_CURVE_CODES: Record<string, string> = {
    "4588": "X25519MLKEM768",
    "4587": "SecP256r1MLKEM768",
    "4589": "SecP384r1MLKEM1024",
    "25497": "X25519Kyber768Draft00"
};

function detectPqcGroups(raw: unknown): string[] {
    if (!raw) return [];
    const text = String(raw);
    const found: string[] = [];
    for (const [code, label] of Object.entries(PQC_CURVE_CODES)) {
        if (new RegExp(`\\b${code}\\b`).test(text)) found.push(label);
    }
    return found;
}

interface UpsertCryptoAsset {
    assetKey: string;
    protocol: "tls" | "ssh";
    destIp: string;
    destHostname: string | null;
    destPort: number;
    sni: string | null;
    tier: string;
    negotiatedVersion: string | null;
    cipherSuite: string | null;
    keyExchange: string | null;
    certSubject: string | null;
    certIssuer: string | null;
    isSelfSigned: boolean;
    supportsPqc: boolean;
    hasPfs: boolean;
    uniqueClients: number;
    pqcCapableClients: number;
    eventCount: number;
    lastSeen: Date;
}

function tierRank(tier: string): number {
    // Higher rank = stronger posture; keep best observed negotiated capability for an asset
    const order: Record<string, number> = {
        LEGACY: 1,
        TLS_1_2_STATIC_RSA: 2,
        TLS_1_2_ECDHE: 3,
        TLS_1_3: 4,
        PQC_HYBRID: 5,
        SSH_WEAK: 1,
        SSH_MODERN: 3,
        SSH_PQC: 5
    };
    return order[tier] || 0;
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

        const [tlsMsgs, ldapMsgs, sshMsgs, ntlmMsgs, cbomTlsMsgs, cbomSshMsgs, x509Msgs] = await Promise.all([
            queryGraylog(VECTRA_STREAMS.tls, "ssl_version_num:<771 AND ssl_version_num:>0", rangeSeconds, 2000).catch(() => []),
            queryGraylog(VECTRA_STREAMS.ldap, "ldap_encrypted_sasl_payload_count:0 AND (dest_port:389 OR dest_port:3268)", rangeSeconds, 2000).catch(() => []),
            queryGraylog(VECTRA_STREAMS.ssh, "ssh_version:1 OR ssh_kex_alg:*sha1* OR ssh_kex_alg:*group1* OR ssh_mac_alg:*sha1* OR ssh_mac_alg:*md5* OR ssh_cipher_alg:*cbc* OR ssh_cipher_alg:*arcfour* OR ssh_cipher_alg:*3des* OR ssh_host_key_alg:ssh-rsa", rangeSeconds, 2000).catch(() => []),
            queryGraylog(VECTRA_STREAMS.ntlm, "(_exists_:ntlm_username AND NOT ntlm_username:null) OR ntlm_success:true OR (ntlm_success:false AND ntlm_status:>0)", rangeSeconds, 2000).catch(() => []),
            queryGraylog(VECTRA_STREAMS.tls, "local_dest:true AND ssl_version_num:>0", rangeSeconds, 3000).catch(() => []),
            queryGraylog(VECTRA_STREAMS.ssh, "local_dest:true", rangeSeconds, 1500).catch(() => []),
            queryGraylog(VECTRA_STREAMS.x509, "local_dest:true AND x509_basic_constraints_ca:false", rangeSeconds, 3000).catch(() => [])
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

        // 5. Passive CBOM & PQC Readiness Inventory (Internal TLS & SSH Servers)
        const cryptoAssets = new Map<string, UpsertCryptoAsset>();
        const assetClients = new Map<string, Set<string>>();
        const assetPqcClients = new Map<string, Set<string>>();
        let sampledTlsFlows = 0;
        let pqcCapableClientFlows = 0;

        for (const m of cbomTlsMsgs) {
            const destIp = cleanStr(m.dest_ip);
            const destPort = Number(m.dest_port || 443);
            if (!destIp) continue;
            sampledTlsFlows++;

            const clientPqcGroups = detectPqcGroups(m.ssl_client_curve_num);
            if (clientPqcGroups.length > 0) pqcCapableClientFlows++;

            const sni = cleanStr(m.ssl_server_name);
            const verNum = Number(m.ssl_version_num || 0);
            const verStr = cleanStr(m.ssl_version) || (verNum === 772 ? "TLS1.3" : verNum === 771 ? "TLS1.2" : verNum === 770 ? "TLS1.1" : verNum === 769 ? "TLS1.0" : verNum === 768 ? "SSLv3" : "Unknown");
            const cipher = cleanStr(m.ssl_cipher);
            const curve = cleanStr(m.ssl_curve);
            const subject = cleanStr(m.ssl_subject)?.slice(0, 220) || null;
            const issuer = cleanStr(m.ssl_issuer)?.slice(0, 220) || null;
            const isSelfSigned = Boolean(subject && issuer && subject === issuer);

            const serverPqc = Boolean(curve && /mlkem|kyber|4587|4588|4589|25497/i.test(curve));
            const isTls13 = verNum === 772 || /1\.3/i.test(verStr);
            const isLegacy = (verNum > 0 && verNum < 771) || /ssl|1\.0|1\.1/i.test(verStr);
            const isStaticRsa = !isTls13 && !isLegacy && Boolean(cipher && /^TLS_RSA_/i.test(cipher));
            const hasPfs = isTls13 || (!isStaticRsa && !isLegacy);

            const tier = serverPqc
                ? "PQC_HYBRID"
                : isTls13
                ? "TLS_1_3"
                : isLegacy
                ? "LEGACY"
                : isStaticRsa
                ? "TLS_1_2_STATIC_RSA"
                : "TLS_1_2_ECDHE";

            const keyExchange = serverPqc
                ? curve
                : isStaticRsa
                ? "Static RSA (No PFS)"
                : (curve && !/unknown/i.test(curve) ? curve : isTls13 ? "ECDHE (TLS 1.3)" : "ECDHE");

            const assetKey = `tls|${destIp}:${destPort}|${sni || ""}`;
            if (!assetClients.has(assetKey)) assetClients.set(assetKey, new Set());
            if (!assetPqcClients.has(assetKey)) assetPqcClients.set(assetKey, new Set());
            const srcIp = cleanStr(m.src_ip);
            if (srcIp) {
                assetClients.get(assetKey)!.add(srcIp);
                if (clientPqcGroups.length > 0) assetPqcClients.get(assetKey)!.add(srcIp);
            }

            const ts = m.timestamp ? new Date(m.timestamp) : now;
            const cur = cryptoAssets.get(assetKey);
            if (!cur) {
                cryptoAssets.set(assetKey, {
                    assetKey,
                    protocol: "tls",
                    destIp,
                    destHostname: cleanStr(m.dest_hostname),
                    destPort,
                    sni,
                    tier,
                    negotiatedVersion: verStr,
                    cipherSuite: cipher,
                    keyExchange,
                    certSubject: subject,
                    certIssuer: issuer,
                    isSelfSigned,
                    supportsPqc: serverPqc,
                    hasPfs,
                    uniqueClients: assetClients.get(assetKey)!.size,
                    pqcCapableClients: assetPqcClients.get(assetKey)!.size,
                    eventCount: 1,
                    lastSeen: ts
                });
            } else {
                cur.eventCount += 1;
                cur.uniqueClients = assetClients.get(assetKey)!.size;
                cur.pqcCapableClients = assetPqcClients.get(assetKey)!.size;
                if (tierRank(tier) > tierRank(cur.tier)) {
                    cur.tier = tier;
                    cur.negotiatedVersion = verStr;
                    cur.cipherSuite = cipher || cur.cipherSuite;
                    cur.keyExchange = keyExchange || cur.keyExchange;
                    cur.supportsPqc = cur.supportsPqc || serverPqc;
                    cur.hasPfs = cur.hasPfs || hasPfs;
                }
                if (isSelfSigned) cur.isSelfSigned = true;
                if (!cur.certIssuer && issuer) cur.certIssuer = issuer;
                if (!cur.certSubject && subject) cur.certSubject = subject;
                if (ts > cur.lastSeen) cur.lastSeen = ts;
            }
        }

        for (const m of cbomSshMsgs) {
            const destIp = cleanStr(m.dest_ip);
            const destPort = Number(m.dest_port || 22);
            if (!destIp) continue;
            const kex = cleanStr(m.ssh_kex_alg) || "";
            const mac = cleanStr(m.ssh_mac_alg) || "";
            const cipher = cleanStr(m.ssh_cipher_alg) || "";
            const hostKey = cleanStr(m.ssh_host_key_alg) || "";
            const ver = String(m.ssh_version || "2");

            const isPqc = /mlkem|sntrup761/i.test(kex);
            const isWeak =
                ver === "1" ||
                /sha1|group1/i.test(kex) ||
                /sha1|md5/i.test(mac) ||
                /cbc|arcfour|3des/i.test(cipher) ||
                hostKey.toLowerCase() === "ssh-rsa";
            const tier = isPqc ? "SSH_PQC" : isWeak ? "SSH_WEAK" : "SSH_MODERN";
            const assetKey = `ssh|${destIp}:${destPort}`;

            if (!assetClients.has(assetKey)) assetClients.set(assetKey, new Set());
            const srcIp = cleanStr(m.src_ip);
            if (srcIp) assetClients.get(assetKey)!.add(srcIp);

            const ts = m.timestamp ? new Date(m.timestamp) : now;
            const cur = cryptoAssets.get(assetKey);
            if (!cur) {
                cryptoAssets.set(assetKey, {
                    assetKey,
                    protocol: "ssh",
                    destIp,
                    destHostname: cleanStr(m.dest_hostname),
                    destPort,
                    sni: cleanStr(m.ssh_server)?.slice(0, 120) || null,
                    tier,
                    negotiatedVersion: `SSHv${ver}`,
                    cipherSuite: cipher || null,
                    keyExchange: kex || null,
                    certSubject: hostKey || null,
                    certIssuer: null,
                    isSelfSigned: false,
                    supportsPqc: isPqc,
                    hasPfs: ver !== "1",
                    uniqueClients: assetClients.get(assetKey)!.size,
                    pqcCapableClients: isPqc ? assetClients.get(assetKey)!.size : 0,
                    eventCount: 1,
                    lastSeen: ts
                });
            } else {
                cur.eventCount += 1;
                cur.uniqueClients = assetClients.get(assetKey)!.size;
                if (tierRank(tier) > tierRank(cur.tier)) {
                    cur.tier = tier;
                    cur.supportsPqc = cur.supportsPqc || isPqc;
                    cur.keyExchange = kex || cur.keyExchange;
                    cur.cipherSuite = cipher || cur.cipherSuite;
                }
                if (ts > cur.lastSeen) cur.lastSeen = ts;
            }
        }

        // 6. X.509 Certificate Lifecycle Inventory (Internal Leaf Server Certificates)
        const certMap = new Map<string, any>();
        for (const m of x509Msgs) {
            const destIp = cleanStr(m.dest_ip);
            const destPort = Number(m.dest_port || 443);
            if (!destIp) continue;

            const serial = cleanStr(m.x509_certificate_serial);
            const cn = cleanStr(m.x509_certificate_cn);
            const subject = cleanStr(m.x509_certificate_subject)?.slice(0, 260) || null;
            const issuer = cleanStr(m.x509_certificate_issuer)?.slice(0, 260) || null;
            const sanDns = cleanStr(m.x509_san_dns)?.slice(0, 260) || null;
            const keyType = cleanStr(m.x509_certificate_key_type) || cleanStr(m.x509_certificate_key_alg);
            const keyLength = m.x509_certificate_key_length ? Number(m.x509_certificate_key_length) || null : null;
            const curve = cleanStr(m.x509_certificate_curve);
            const sigAlg = cleanStr(m.x509_certificate_sig_alg);

            const nbNum = Number(m.x509_certificate_not_valid_before);
            const naNum = Number(m.x509_certificate_not_valid_after);
            const notBefore = Number.isFinite(nbNum) && nbNum > 0 ? new Date(nbNum > 1e11 ? nbNum : nbNum * 1000) : null;
            const notAfter = Number.isFinite(naNum) && naNum > 0 ? new Date(naNum > 1e11 ? naNum : naNum * 1000) : null;
            const validityDays = notBefore && notAfter ? Math.round((notAfter.getTime() - notBefore.getTime()) / (24 * 60 * 60 * 1000)) : null;

            const isSelfSigned =
                m.x509_certificate_self_issued === true ||
                String(m.x509_certificate_self_issued).toLowerCase() === "true" ||
                Boolean(subject && issuer && subject === issuer);
            const isCa =
                m.x509_basic_constraints_ca === true ||
                String(m.x509_basic_constraints_ca).toLowerCase() === "true";

            const isWeakKey = Boolean(
                keyLength &&
                ((keyType && /rsa/i.test(keyType) && keyLength < 2048) ||
                    (keyType && /ec/i.test(keyType) && keyLength < 256))
            );
            const isWeakSig = Boolean(sigAlg && /sha1|md5|md2/i.test(sigAlg));
            const certKey = `${destIp}:${destPort}|${serial || cn || "unknown"}`;
            const ts = m.timestamp ? new Date(m.timestamp) : now;

            const cur = certMap.get(certKey);
            if (!cur) {
                certMap.set(certKey, {
                    certKey,
                    serial,
                    commonName: cn,
                    subject,
                    issuer,
                    sanDns,
                    destIp,
                    destHostname: cleanStr(m.dest_hostname),
                    destPort,
                    localDest: m.local_dest === true || String(m.local_dest).toLowerCase() === "true",
                    notBefore,
                    notAfter,
                    validityDays,
                    isSelfSigned,
                    isCa,
                    keyType,
                    keyLength,
                    curve,
                    sigAlg,
                    isWeakKey,
                    isWeakSig,
                    eventCount: 1,
                    lastSeen: ts
                });
            } else {
                cur.eventCount += 1;
                if (ts > cur.lastSeen) cur.lastSeen = ts;
            }
        }

        // Batch-enrich IPs from IPAM (findings + CBOM assets + X.509 certificates)
        const ips = Array.from(
            new Set([
                ...Array.from(findings.values()).map(f => f.enrichIp).filter((ip): ip is string => Boolean(ip)),
                ...Array.from(cryptoAssets.values()).map(a => a.destIp),
                ...Array.from(certMap.values()).map(c => c.destIp)
            ])
        );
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

        // Check existing remediated findings for regression detection
        const findingKeys = Array.from(findings.keys());
        const existingMap = new Map<string, { remediationStatus: string; statusUpdatedAt: Date | null }>();
        if (findingKeys.length > 0) {
            const existingRows = await prisma.protocolHygieneFinding.findMany({
                where: { findingKey: { in: findingKeys } },
                select: { findingKey: true, remediationStatus: true, statusUpdatedAt: true }
            }).catch(() => []);
            for (const er of existingRows) {
                existingMap.set(er.findingKey, { remediationStatus: er.remediationStatus, statusUpdatedAt: er.statusUpdatedAt });
            }
        }

        // Upsert deduplicated findings into PostgreSQL (with regression detection)
        let upserted = 0;
        let regressions = 0;
        for (const f of findings.values()) {
            const info = f.enrichIp ? ipamMap.get(f.enrichIp) : null;
            const prev = existingMap.get(f.findingKey);
            const isRegression =
                prev?.remediationStatus === "VERIFIED_REMEDIATED" &&
                (!prev.statusUpdatedAt || f.lastSeen.getTime() > prev.statusUpdatedAt.getTime());
            if (isRegression) regressions++;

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
                    lastSeen: f.lastSeen,
                    ...(isRegression ? { remediationStatus: "REGRESSED", regressedAt: f.lastSeen } : {})
                }
            });
            upserted++;
        }

        // Auto-verify IN_PROGRESS findings that have been quiet on the wire for >= 14 days
        const fourteenDaysAgo = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);
        const autoVerified = await prisma.protocolHygieneFinding.updateMany({
            where: { remediationStatus: "IN_PROGRESS", lastSeen: { lt: fourteenDaysAgo } },
            data: {
                remediationStatus: "VERIFIED_REMEDIATED",
                statusUpdatedBy: "system:auto-verify",
                statusUpdatedAt: now
            }
        }).catch(() => ({ count: 0 }));

        // Upsert Passive CBOM CryptoAssetInventory
        let cbomUpserted = 0;
        for (const a of cryptoAssets.values()) {
            const info = ipamMap.get(a.destIp) || null;
            await prisma.cryptoAssetInventory.upsert({
                where: { assetKey: a.assetKey },
                create: {
                    assetKey: a.assetKey,
                    protocol: a.protocol,
                    destIp: a.destIp,
                    destHostname: a.destHostname,
                    destPort: a.destPort,
                    sni: a.sni,
                    tier: a.tier,
                    negotiatedVersion: a.negotiatedVersion,
                    cipherSuite: a.cipherSuite,
                    keyExchange: a.keyExchange,
                    certSubject: a.certSubject,
                    certIssuer: a.certIssuer,
                    isSelfSigned: a.isSelfSigned,
                    supportsPqc: a.supportsPqc,
                    hasPfs: a.hasPfs,
                    site: info?.site || null,
                    idf: info?.idf || null,
                    macAddress: info?.macAddress || null,
                    uniqueClients: a.uniqueClients,
                    pqcCapableClients: a.pqcCapableClients,
                    eventCount: a.eventCount,
                    firstSeen: a.lastSeen,
                    lastSeen: a.lastSeen
                },
                update: {
                    destHostname: a.destHostname || undefined,
                    tier: a.tier,
                    negotiatedVersion: a.negotiatedVersion || undefined,
                    cipherSuite: a.cipherSuite || undefined,
                    keyExchange: a.keyExchange || undefined,
                    certSubject: a.certSubject || undefined,
                    certIssuer: a.certIssuer || undefined,
                    isSelfSigned: a.isSelfSigned,
                    supportsPqc: a.supportsPqc,
                    hasPfs: a.hasPfs,
                    site: info?.site || undefined,
                    idf: info?.idf || undefined,
                    macAddress: info?.macAddress || undefined,
                    uniqueClients: a.uniqueClients,
                    pqcCapableClients: a.pqcCapableClients,
                    eventCount: { increment: a.eventCount },
                    lastSeen: a.lastSeen
                }
            });
            cbomUpserted++;
        }

        // Upsert X.509 Certificate Inventory
        let certsUpserted = 0;
        for (const c of certMap.values()) {
            const info = ipamMap.get(c.destIp) || null;
            await prisma.certificateInventory.upsert({
                where: { certKey: c.certKey },
                create: {
                    certKey: c.certKey,
                    serial: c.serial,
                    commonName: c.commonName,
                    subject: c.subject,
                    issuer: c.issuer,
                    sanDns: c.sanDns,
                    destIp: c.destIp,
                    destHostname: c.destHostname,
                    destPort: c.destPort,
                    localDest: c.localDest,
                    notBefore: c.notBefore,
                    notAfter: c.notAfter,
                    validityDays: c.validityDays,
                    isSelfSigned: c.isSelfSigned,
                    isCa: c.isCa,
                    keyType: c.keyType,
                    keyLength: c.keyLength,
                    curve: c.curve,
                    sigAlg: c.sigAlg,
                    isWeakKey: c.isWeakKey,
                    isWeakSig: c.isWeakSig,
                    site: info?.site || null,
                    idf: info?.idf || null,
                    macAddress: info?.macAddress || null,
                    eventCount: c.eventCount,
                    firstSeen: c.lastSeen,
                    lastSeen: c.lastSeen
                },
                update: {
                    destHostname: c.destHostname || undefined,
                    commonName: c.commonName || undefined,
                    sanDns: c.sanDns || undefined,
                    notBefore: c.notBefore || undefined,
                    notAfter: c.notAfter || undefined,
                    validityDays: c.validityDays ?? undefined,
                    isSelfSigned: c.isSelfSigned,
                    isWeakKey: c.isWeakKey,
                    isWeakSig: c.isWeakSig,
                    site: info?.site || undefined,
                    idf: info?.idf || undefined,
                    macAddress: info?.macAddress || undefined,
                    eventCount: { increment: c.eventCount },
                    lastSeen: c.lastSeen
                }
            });
            certsUpserted++;
        }

        // Prune findings, CBOM assets & certs older than 90 days; snapshots older than 365 days
        const ninetyDaysAgo = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
        const oneYearAgo = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000);
        await Promise.all([
            prisma.protocolHygieneFinding.deleteMany({ where: { lastSeen: { lt: ninetyDaysAgo } } }).catch(() => {}),
            prisma.cryptoAssetInventory.deleteMany({ where: { lastSeen: { lt: ninetyDaysAgo } } }).catch(() => {}),
            prisma.certificateInventory.deleteMany({ where: { lastSeen: { lt: ninetyDaysAgo } } }).catch(() => {}),
            prisma.pqcReadinessSnapshot.deleteMany({ where: { timestamp: { lt: oneYearAgo } } }).catch(() => {})
        ]);

        // Record PQC Readiness Snapshot from 30-day active CBOM + finding status counts
        const thirtyDaysAgoSnap = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
        const [activeAssets, openFindingsCount, remediatedFindingsCount] = await Promise.all([
            prisma.cryptoAssetInventory.findMany({
                where: { lastSeen: { gte: thirtyDaysAgoSnap } },
                select: { protocol: true, tier: true, isSelfSigned: true }
            }).catch(() => []),
            prisma.protocolHygieneFinding.count({
                where: { lastSeen: { gte: thirtyDaysAgoSnap }, remediationStatus: { in: ["OPEN", "IN_PROGRESS", "REGRESSED"] } }
            }).catch(() => 0),
            prisma.protocolHygieneFinding.count({
                where: { remediationStatus: "VERIFIED_REMEDIATED" }
            }).catch(() => 0)
        ]);

        const tlsAssets = activeAssets.filter(x => x.protocol === "tls");
        const sshAssets = activeAssets.filter(x => x.protocol === "ssh");
        await prisma.pqcReadinessSnapshot.create({
            data: {
                timestamp: now,
                totalTlsServers: tlsAssets.length,
                pqcHybridServers: tlsAssets.filter(x => x.tier === "PQC_HYBRID").length,
                tls13Servers: tlsAssets.filter(x => x.tier === "TLS_1_3").length,
                tls12EcdheServers: tlsAssets.filter(x => x.tier === "TLS_1_2_ECDHE").length,
                tls12StaticRsaServers: tlsAssets.filter(x => x.tier === "TLS_1_2_STATIC_RSA").length,
                legacyTlsServers: tlsAssets.filter(x => x.tier === "LEGACY").length,
                selfSignedServers: tlsAssets.filter(x => x.isSelfSigned).length,
                totalSshServers: sshAssets.length,
                pqcSshServers: sshAssets.filter(x => x.tier === "SSH_PQC").length,
                weakSshServers: sshAssets.filter(x => x.tier === "SSH_WEAK").length,
                sampledTlsFlows,
                pqcCapableClientFlows,
                openFindings: openFindingsCount,
                remediatedFindings: remediatedFindingsCount
            }
        }).catch(e => console.warn("[HYGIENE-SYNC] Failed to record PQC snapshot:", e.message));

        const elapsed = ((Date.now() - startMs) / 1000).toFixed(1);
        const msg = `Rolled up ${upserted} findings (${regressions} regressed, ${autoVerified.count} auto-verified) + ${cbomUpserted} CBOM assets + ${certsUpserted} X.509 certs (PQC client flows: ${pqcCapableClientFlows}/${sampledTlsFlows}) in ${elapsed}s.`;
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
