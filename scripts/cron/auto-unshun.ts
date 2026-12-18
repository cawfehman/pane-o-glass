import { NodeSSH } from 'node-ssh';
import { PrismaClient } from '@prisma/client';
import path from 'path';
import fs from 'fs';
import os from 'os';
import axios from 'axios';
import https from 'https';
import { Client } from 'ldapts';
import dotenv from 'dotenv';
dotenv.config({ path: path.resolve(__dirname, '../../.env') });
import { hydrateEncryptedEnv } from "@/lib/env-cipher";
hydrateEncryptedEnv();
import { runCitrixLoginAutoShunCycle } from '../../src/lib/netscaler-login-triage';
import { getAdaptiveSearchWindow } from '../../src/lib/graylog-backlog-guardian';
import { replicateShunToFleet } from '../../src/lib/universal-shun-sync';
import { isPrivateIp } from '../../src/lib/iplocate';
import { updateCreditInfoFromHeaders } from '../../src/lib/iplocate-credits';
import { isResidential } from '../../src/lib/isp-classification';
import { runSubnetCondensation } from '../../src/lib/subnet-condenser';

async function checkCitrixSuccessHistory(ip: string, username?: string): Promise<{ hasCitrixSuccess: boolean; exactUserMatch: boolean }> {
    const rawUrl = process.env.GRAYLOG_URL || process.env.OG_GRAYLOG_URL;
    const rawToken = process.env.GRAYLOG_API_TOKEN || process.env.OG_GRAYLOG_API_TOKEN;
    if (!rawUrl || !rawToken) return { hasCitrixSuccess: false, exactUserMatch: false };

    const url = rawUrl.replace(/^"|"$/g, '').endsWith('/') ? rawUrl.replace(/^"|"$/g, '').slice(0, -1) : rawUrl.replace(/^"|"$/g, '');
    const token = rawToken.replace(/^"|"$/g, '');
    const authHeader = token.includes(":") 
        ? `Basic ${Buffer.from(token).toString("base64")}`
        : `Basic ${Buffer.from(`${token}:token`).toString("base64")}`;
    
    const agent = new https.Agent({ rejectUnauthorized: false });
    const baseSuccessQuery = `(client_ip:"${ip}" OR source_ip:"${ip}") AND (ns_action:(LOGIN OR ICASTART) OR "response-200")`;
    
    try {
        const res = await axios.get(`${url}/api/search/universal/relative`, {
            params: {
                query: baseSuccessQuery,
                range: 604800, // 7-day lookback matching residential DHCP lease
                limit: 50,
                fields: "username,ns_username,client_ip,source_ip,timestamp"
            },
            headers: {
                Authorization: authHeader,
                Accept: "application/json",
                "X-Requested-By": "guardian-auto-unshun"
            },
            httpsAgent: agent,
            timeout: 10000
        });

        const messages = res.data?.messages || [];
        const hasCitrixSuccess = messages.length > 0;
        let exactUserMatch = false;

        if (username && hasCitrixSuccess) {
            const cleanU = username.toLowerCase().endsWith("@cooperhealth.edu") ? username.slice(0, -17).toLowerCase() : username.toLowerCase();
            exactUserMatch = messages.some((m: any) => {
                const msgU = (m.message?.username || m.message?.ns_username || "").toLowerCase();
                return msgU === cleanU || msgU.startsWith(`${cleanU}@`);
            });
        }

        return { hasCitrixSuccess, exactUserMatch };
    } catch (e: any) {
        return { hasCitrixSuccess: false, exactUserMatch: false };
    }
}

async function isAccountUnderMultiIpSpray(username: string, lookbackMinutes: number = 60): Promise<boolean> {
    const cleanU = username.toLowerCase().endsWith("@cooperhealth.edu") ? username.slice(0, -17).toLowerCase() : username.toLowerCase();
    const cutoff = new Date(Date.now() - lookbackMinutes * 60 * 1000);

    try {
        const vpnDistinct = await prisma.vpnEvent.findMany({
            where: {
                username: { contains: cleanU, mode: "insensitive" },
                status: "FAILURE",
                createdAt: { gte: cutoff }
            },
            select: { sourceIp: true },
            distinct: ["sourceIp"]
        });

        if (vpnDistinct.length >= 2) {
            return true;
        }

        const rawUrl = process.env.GRAYLOG_URL || process.env.OG_GRAYLOG_URL;
        const rawToken = process.env.GRAYLOG_API_TOKEN || process.env.OG_GRAYLOG_API_TOKEN;
        if (rawUrl && rawToken) {
            const url = rawUrl.replace(/^"|"$/g, '').endsWith('/') ? rawUrl.replace(/^"|"$/g, '').slice(0, -1) : rawUrl.replace(/^"|"$/g, '');
            const token = rawToken.replace(/^"|"$/g, '');
            const authHeader = token.includes(":") 
                ? `Basic ${Buffer.from(token).toString("base64")}`
                : `Basic ${Buffer.from(`${token}:token`).toString("base64")}`;
            
            const agent = new https.Agent({ rejectUnauthorized: false });
            const res = await axios.get(`${url}/api/search/universal/relative`, {
                params: {
                    query: `(username:"${cleanU}" OR ns_username:"${cleanU}") AND (ns_action:LOGIN_FAILED OR LOGIN_FAILED OR "Failed policy")`,
                    range: lookbackMinutes * 60,
                    limit: 50,
                    fields: "client_ip,source_ip,src_ip"
                },
                headers: {
                    Authorization: authHeader,
                    Accept: "application/json",
                    "X-Requested-By": "guardian-auto-unshun"
                },
                httpsAgent: agent,
                timeout: 8000
            });

            const messages = res.data?.messages || [];
            const ipSet = new Set<string>();
            for (const m of messages) {
                const srcIp = m.message?.client_ip || m.message?.source_ip || m.message?.src_ip;
                if (srcIp && !isPrivateIp(srcIp)) ipSet.add(srcIp);
            }

            if (ipSet.size >= 2) {
                return true;
            }
        }
    } catch {}

    return false;
}


async function crossReplicateShun(ip: string, reason: string) {
    try {
        console.log(`[GUARDIAN][UNIVERSAL-SYNC] Cross-replicating retained shun for ${ip} across fleet...`);
        const result = await replicateShunToFleet(ip, {
            reason: `[Guardian Universal Fleet Replicate] ${reason}`,
            userId: 'Guardian',
            clientIp: 'guardian-cron'
        });
        if (result.successfulNodes.length > 0) {
            console.log(`[GUARDIAN][UNIVERSAL-SYNC] Successfully replicated ${ip} to ${result.successfulNodes.length} firewalls: ${result.successfulNodes.join(', ')}`);
        }
    } catch (e: any) {
        console.error(`[GUARDIAN][UNIVERSAL-SYNC] Cross-replication error for ${ip}:`, e.message);
    }
}

async function isAdUserValid(username: any) {
    const url = process.env.AD_URL!;
    const bindDN = process.env.AD_BIND_DN!;
    const bindPassword = process.env.AD_BIND_PASSWORD!;
    const baseDN = process.env.AD_BASE_DN!;
    const rejectUnauthorized = process.env.AD_LDAPS_REJECT_UNAUTHORIZED! !== "false";

    if (!url || !bindDN || !bindPassword || !baseDN) {
        console.error("[GUARDIAN] AD configuration missing in environment variables.");
        return false;
    }

    const cleanUsername = username.toLowerCase().endsWith("@cooperhealth.edu")
        ? username.slice(0, -17)
        : username;

    const client = new Client({
        url,
        tlsOptions: url.startsWith("ldaps") ? { rejectUnauthorized } : undefined,
        timeout: 5000,
        connectTimeout: 5000,
    });

    try {
        await client.bind(bindDN, bindPassword);
        const { searchEntries } = await client.search(baseDN, {
            filter: `(|(sAMAccountName=${cleanUsername})(userPrincipalName=${cleanUsername}@cooperhealth.edu)(userPrincipalName=${username}))`,
            scope: "sub",
            attributes: ["dn"],
        });
        return searchEntries.length > 0;
    } catch (err: any) {
        console.error(`[GUARDIAN] AD check error for ${username}:`, err.message);
        return false;
    } finally {
        try {
            await client.unbind();
        } catch (e: any) {}
    }
}

const originalLog = console.log;
const originalError = console.error;

function getLogFile() {
    const today = new Date().toISOString().split('T')[0];
    return path.resolve(__dirname, `guardian-${today}.log`);
}

function cleanOldLogs() {
    try {
        const files = fs.readdirSync(__dirname);
        const logPattern = /^guardian-\d{4}-\d{2}-\d{2}\.log$/;
        const now = Date.now();
        const maxAgeMs = 14 * 24 * 60 * 60 * 1000;

        for (const file of files) {
            if (logPattern.test(file)) {
                const filePath = path.resolve(__dirname, file);
                const stats = fs.statSync(filePath);
                if (now - stats.mtimeMs > maxAgeMs) {
                    fs.unlinkSync(filePath);
                }
            }
        }
    } catch (e: any) {
        originalError("[GUARDIAN] Failed to clean old logs:", e.message);
    }
}

// Clean old logs once when the script starts
cleanOldLogs();

function formatMsg(msg: any) {
    const ts = new Date().toISOString();
    return `[${ts}] ${msg}`;
}

console.log = (...args) => {
    const msg = args.join(' ');
    const formatted = formatMsg(msg);
    originalLog(formatted);
    fs.appendFileSync(getLogFile(), formatted + '\n');
};

console.error = (...args) => {
    const msg = args.join(' ');
    const formatted = formatMsg(msg);
    originalError(formatted);
    fs.appendFileSync(getLogFile(), formatted + '\n');
};

const prisma = new PrismaClient();

// Standalone IP Metadata Lookup
async function getIpInfo(ip: any) {
    if (!ip) return null;
    try {
        const cached = await prisma.ipLookupCache.findUnique({ where: { ip } });
        if (cached) {
            try {
                const d = JSON.parse(cached.rawJson);
                return {
                    asn: d.asn?.asn || d.asn || d.as_number || null,
                    as_name: d.asn?.name || d.company?.name || d.org || d.as_name || null,
                    as_domain: d.asn?.domain || d.company?.domain || d.as_domain || null,
                    country: d.country || null,
                    country_code: d.country_code || cached.countryCode || null
                };
            } catch {
                if (cached.countryCode) {
                    return {
                        asn: null, as_name: null, as_domain: null, country: null, country_code: cached.countryCode
                    };
                }
            }
        }
    } catch {}
    try {
        const response = await axios.get(`https://ipapi.co/${ip}/json/`, { timeout: 5000 });
        const d = response.data;
        return {
            // @ts-ignore
      asn: d.asn,
            // @ts-ignore
      as_name: d.org,
            // @ts-ignore
      as_domain: d.asn,
            // @ts-ignore
      country: d.country_name,
            // @ts-ignore
      country_code: d.country_code
        };
    } catch (e: any) {
        return null;
    }
}

async function runAutoUnshun() {
    const args = process.argv.slice(2);
    let rangeSeconds = "240"; // 4 minutes default in seconds
    let limitCount = "100";
    
    const rangeIndex = args.indexOf("--range");
    if (rangeIndex !== -1 && args[rangeIndex + 1]) {
        const mins = parseInt(args[rangeIndex + 1], 10);
        if (!isNaN(mins)) {
            rangeSeconds = String(mins * 60);
        }
    }
    
    const limitIndex = args.indexOf("--limit");
    if (limitIndex !== -1 && args[limitIndex + 1]) {
        const lim = parseInt(args[limitIndex + 1], 10);
        if (!isNaN(lim)) {
            limitCount = String(lim);
        }
    }
    
    const isRecoveryMode = rangeSeconds !== "240";

    const watchListSet = new Set<string>();
    try {
        const dbWatch = await prisma.guardianWatchIp.findMany({ select: { ip: true } });
        if (dbWatch && dbWatch.length > 0) {
            dbWatch.forEach(w => {
                if (w.ip?.trim()) watchListSet.add(w.ip.trim());
            });
        }
    } catch (e: any) {
        console.error("[GUARDIAN] Failed to load monitored IPs from database:", e.message);
    }

    const envWatchList = (process.env.WATCH_IP_LIST || "").split(",").map(ip => ip.trim()).filter(Boolean);
    envWatchList.forEach(ip => watchListSet.add(ip));

    const watchList = Array.from(watchListSet);
    
    const configStr = process.env.FIREWALL_CONFIG! || "[]";
    let firewalls = [];
    
    try {
        firewalls = JSON.parse(configStr);
    } catch (e: any) {
        console.error("[GUARDIAN] Failed to parse FIREWALL_CONFIG:", e.message);
        return;
    }

    // Get or Create Guardian User for the log
    let guardianUser = await prisma.user.findUnique({ where: { username: "Guardian" } });
    if (!guardianUser) {
        guardianUser = await prisma.user.create({
            data: {
                username: "Guardian",
                role: "SYSTEM",
                isExternal: false
            }
        });
    }

    console.log(`[GUARDIAN] Starting scan...`);

    // Prune entries older than 30 days to maintain rolling window
    try {
        const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
        const pruned = await prisma.guardianEvent.deleteMany({
            where: { createdAt: { lt: thirtyDaysAgo } }
        });
        if (pruned.count > 0) {
            console.log(`[GUARDIAN] Pruned ${pruned.count} expired Guardian log entries older than 30 days.`);
        }
    } catch (pruneErr: any) {
        console.error("[GUARDIAN] Log pruning error:", pruneErr.message);
    }

    let guardianStatus = "SUCCESS";

    if (watchList.length > 0) {
        console.log(`[GUARDIAN] Monitoring Watch List: ${watchList.join(', ')}`);
        for (const fw of firewalls) {
            const ssh = new NodeSSH();
            try {
                await ssh.connect({
                    host: fw.ip,
                    username: fw.user,
                    password: fw.pass,
                    readyTimeout: 15000
                });

                console.log(`[GUARDIAN] Connected to ${fw.name}. Scanning watchlist...`);

            await new Promise((resolve: any, reject: any) => {
                ssh.requestShell().then((stream: any) => {
                    let buffer = "";
                    stream.on('data', (d: any) => {
                        buffer += d.toString();
                    });
                    
                    stream.on('close', () => resolve(true));
                    stream.on('error', (err: any) => reject(err));

                    const waitForPrompt = (timeoutMs = 15000) => {
                        return new Promise((resolve: any) => {
                            const start = Date.now();
                            const check = () => {
                                const trimmed = buffer.trim();
                                if (trimmed.endsWith('>') || trimmed.endsWith('#')) {
                                    resolve(true);
                                } else if (Date.now() - start > timeoutMs) {
                                    resolve(false);
                                } else {
                                    setTimeout(check, 100);
                                }
                            };
                            check();
                        });
                    };

                    const processQueue = async () => {
                        // Wait for login banner and prompt to settle
                        await waitForPrompt(15000);

                        for (const ip of watchList) {
                            buffer = ""; // Clear buffer for this check
                            stream.write(`show shun ${ip}\n`);
                            
                            // Wait for output and next prompt to return
                            await waitForPrompt(5000);
                            
                            console.log(`[GUARDIAN] Raw response for ${ip} on ${fw.name}: "${buffer.replace(/\r/g, '\\r').replace(/\n/g, '\\n')}"`);

                            const lines = buffer.split('\n').map(l => l.trim().toLowerCase());
                            const match = lines.find(line => 
                                line.includes('shun') && 
                                line.includes(ip.toLowerCase()) && 
                                !line.includes('show') && 
                                !line.includes('not found')
                            );

                            if (match) {
                                console.log(`[!!!] TRUE MATCH: Found active shun for ${ip} on ${fw.name}. Removing...`);
                                
                                buffer = ""; // Clear buffer before unshun
                                stream.write(`no shun ${ip}\n`);
                                
                                // Wait for unshun and next prompt
                                await waitForPrompt(5000);
                                
                                const removeLines = buffer.split('\n').map(l => l.trim().toLowerCase());
                                const isError = removeLines.some(line => line.includes('error') || line.includes('invalid') || line.includes('incomplete'));
                                
                                if (isError) {
                                    console.error(`[GUARDIAN] FAILED to unshun ${ip} on ${fw.name}. Firewall response: ${buffer.trim().replace(/\n/g, ' ')}`);
                                    guardianStatus = "WARNING";
                                    await prisma.auditLog.create({
                                        data: {
                                            action: "AUTO_UNSHUN_FAILURE",
                                            details: `Guardian automated safety engine FAILED to clear unauthorized shun for IP: ${ip} on firewall ${fw.name}. Response: ${buffer.trim().replace(/\n/g, ' ')}`,
                                            userId: guardianUser.id,
                                            ipAddress: "internal-subagent"
                                        }
                                    });
                                    await prisma.guardianEvent.create({
                                        data: {
                                            ip,
                                            firewall: fw.name,
                                            action: "FAILED",
                                            reason: "WATCHLIST",
                                            details: `Guardian FAILED to clear watchlist asset shun for IP: ${ip} on firewall ${fw.name}. Response: ${buffer.trim().replace(/\n/g, ' ')}`
                                        }
                                    }).catch(() => {});
                                    continue; // Skip logging success to DB
                                }
                                
                                console.log(`[GUARDIAN] Firewall confirmed unshun for ${ip} on ${fw.name}.`);
                                
                                // Enrichment & Logging
                                const ipInfo = await getIpInfo(ip);
                                await prisma.firewallQueryHistory.create({
                                    data: {
                                        userId: guardianUser.id,
                                        command: "Auto-Unshun (Guardian)",
                                        targetIp: ip,
                                        targetName: fw.name,
                                        ipAsn: ipInfo?.asn || "INTERNAL",
                                        ipAsName: ipInfo?.as_name || "Protected Asset",
                                        ipAsDomain: ipInfo?.as_domain || "guardian.local",
                                        ipCountry: ipInfo?.country || "Internal",
                                        ipCountryCode: ipInfo?.country_code || "IN"
                                    }
                                });

                                // Write to master System Audit trail
                                await prisma.auditLog.create({
                                    data: {
                                        action: "AUTO_UNSHUN_TRIGGER",
                                        details: `Guardian automated safety engine successfully cleared unauthorized shun for critical watched asset IP: ${ip} on firewall ${fw.name}`,
                                        userId: guardianUser.id,
                                        ipAddress: "internal-subagent"
                                    }
                                });

                                await prisma.guardianEvent.create({
                                    data: {
                                        ip,
                                        firewall: fw.name,
                                        action: "AUTO_UNSHUNNED",
                                        reason: "WATCHLIST",
                                        companyName: ipInfo?.as_name || "Protected Asset",
                                        companyType: "business",
                                        cidr: ipInfo?.as_domain || "watchlist",
                                        // @ts-ignore
      asn: ipInfo?.asn || "watchlist",
                                        details: `Guardian automated safety engine successfully cleared watchlist asset shun for IP: ${ip} on firewall ${fw.name}`
                                    }
                                }).catch(() => {});

                                console.log(`[GUARDIAN] Successfully unshunned and logged ${ip}.`);
                            }
                        }
                        stream.write("exit\n");
                        await new Promise(r => setTimeout(r, 500));
                        resolve(true);
                    };

                    processQueue();
                }).catch(reject);
            });
            
            ssh.dispose();
        } catch (err: any) {
            console.error(`[GUARDIAN] Error on ${fw.name}: ${err.message}`);
            guardianStatus = "WARNING";
            ssh.dispose();
        }
    }
    }
    
    // Graylog-driven Shun Monitoring & Auto-Unshun Action
    console.log("[GUARDIAN] Querying Graylog SIEM for %FTD-4-401002 (Shun added) logs...");
    const rawUrl = process.env.GRAYLOG_URL!;
    const rawToken = process.env.GRAYLOG_API_TOKEN!;
    const rawStreams = process.env.GRAYLOG_STREAM_ID!;

    if (rawUrl && rawToken) {
        const url = rawUrl.replace(/^"|"$/g, '').endsWith('/') ? rawUrl.replace(/^"|"$/g, '').slice(0, -1) : rawUrl.replace(/^"|"$/g, '');
        const token = rawToken.replace(/^"|"$/g, '');
        const streamIds = rawStreams 
            ? rawStreams.replace(/^"|"$/g, '').split(",").map(id => id.trim()).filter(Boolean)
            : [];

        const searchUrl = `${url}/api/search/universal/relative`;
        const authHeader = token.includes(":") 
            ? `Basic ${Buffer.from(token).toString("base64")}`
            : `Basic ${Buffer.from(`${token}:token`).toString("base64")}`;
        
        const agent = new https.Agent({ rejectUnauthorized: false });
        const streamsToQuery = streamIds.length > 0 ? streamIds : [null];

        let shunnedIps = new Set<string>();
        let ipFirewalls = {};

        for (const streamId of streamsToQuery) {
            const params = new URLSearchParams();
            params.append("query", "401002");
            const adaptiveShun = await getAdaptiveSearchWindow("NEW_GRAYLOG", parseInt(rangeSeconds, 10) || 240);
            params.append("range", String(adaptiveShun.effectiveRangeSeconds)); // backlog-compensated query window
            params.append("limit", limitCount);
            params.append("decorate", "false");
            if (streamId) {
                params.append("filter", `streams:${streamId}`);
            }

            try {
                const response = await axios.get(searchUrl, {
                    params,
                    headers: {
                        "Authorization": authHeader,
                        "Accept": "application/json",
                        "X-Requested-By": "cli"
                    },
                    httpsAgent: agent,
                    timeout: 20000
                });

                const messages = response.data?.messages || [];
                for (const msgObj of messages) {
                    const rawLog = msgObj.message?.message || "";
                    const match = rawLog.match(/Shun\s+added:\s+([^\s]+)/i);
                    if (match) {
                        const ip = match[1];
                        shunnedIps.add(ip);
                        let sourceFw = msgObj.message?.source || "unknown";
                        if (!ipFirewalls[ip]) ipFirewalls[ip] = new Set();
                        ipFirewalls[ip].add(sourceFw);
                    }
                }
            } catch (e: any) {
                console.error(`[GUARDIAN] Failed to retrieve shun logs from stream ${streamId}:`, e.message);
                guardianStatus = "WARNING";
            }
        }

        console.log(`[GUARDIAN] Found ${shunnedIps.size} unique shunned IPs in Graylog in the last ${Math.round(parseInt(rangeSeconds, 10) / 60)} minutes.`);

        for (const ip of shunnedIps) {
            try {
                const alreadyChecked = await prisma.guardianEvent.findFirst({
                    where: {
                        ip,
                        createdAt: { gte: new Date(Date.now() - 300 * 1000) } // 5 mins window to match 2-minute cron frequency
                    }
                });

                if (!isRecoveryMode && alreadyChecked) {
                    console.log(`[GUARDIAN] IP ${ip} was already evaluated in this check interval. Skipping.`);
                    continue;
                }

                console.log(`[GUARDIAN] Evaluating shunned IP: ${ip}...`);

                const blacklistEntry = await prisma.guardianBlacklist.findUnique({
                    where: { ip }
                });

                if (blacklistEntry) {
                    console.log(`[GUARDIAN] IP ${ip} is on the do-not-unshun blacklist (reason: ${blacklistEntry.reason}). Skipping auto-unshun.`);
                    continue;
                }

                let cacheEntry = await prisma.ipLookupCache.findUnique({ where: { ip } });
                let ipData;
                if (cacheEntry) {
                    try {
                        ipData = JSON.parse(cacheEntry.rawJson);
                        if (cacheEntry.countryCode === "UNRESOLVED" || ipData?.unresolved) {
                            console.log(`[GUARDIAN] IP ${ip} has unresolved geo/ASN metadata in cache. Skipping auto-unshun.`);
                            continue;
                        }
                    } catch {
                        ipData = null;
                    }
                }
                
                if (!ipData) {
                    const apiKey = process.env.IPLOCATE_API_KEY!;
                    try {
                        const res = await axios.get(`https://www.iplocate.io/api/lookup/${ip}`, {
                            headers: apiKey ? { "X-API-KEY": apiKey } : {},
                            timeout: 5000
                        });
                        updateCreditInfoFromHeaders(res.headers).catch(() => {});
                        ipData = res.data;

                        if (ipData && (ipData.country_code || ipData.country)) {
                            await prisma.ipLookupCache.upsert({
                                where: { ip },
                                create: {
                                    ip,
                                    latitude: ipData.latitude || null,
                                    longitude: ipData.longitude || null,
                                    countryCode: ipData.country_code || null,
                                    city: ipData.city || null,
                                    subdivision: ipData.subdivision || null,
                                    rawJson: JSON.stringify(ipData)
                                },
                                update: {
                                    latitude: ipData.latitude || null,
                                    longitude: ipData.longitude || null,
                                    countryCode: ipData.country_code || null,
                                    city: ipData.city || null,
                                    subdivision: ipData.subdivision || null,
                                    rawJson: JSON.stringify(ipData)
                                }
                            });
                        } else {
                            // Missing country - cache as UNRESOLVED
                            const unresolvedData = { ip, country: "Unknown", country_code: "UNRESOLVED", city: "N/A", unresolved: true, timestamp: Date.now() };
                            await prisma.ipLookupCache.upsert({
                                where: { ip },
                                create: { ip, countryCode: "UNRESOLVED", city: "N/A", rawJson: JSON.stringify(unresolvedData) },
                                update: { countryCode: "UNRESOLVED", city: "N/A", rawJson: JSON.stringify(unresolvedData) }
                            }).catch(() => {});
                            continue;
                        }
                    } catch (e: any) {
                        if (e.response?.status !== 429) {
                            const unresolvedData = { ip, country: "Unknown", country_code: "UNRESOLVED", city: "N/A", status: e.response?.status || "error", unresolved: true, timestamp: Date.now() };
                            await prisma.ipLookupCache.upsert({
                                where: { ip },
                                create: { ip, countryCode: "UNRESOLVED", city: "N/A", rawJson: JSON.stringify(unresolvedData) },
                                update: { countryCode: "UNRESOLVED", city: "N/A", rawJson: JSON.stringify(unresolvedData) }
                            }).catch(() => {});
                        }
                        continue;
                    }
                }

                const companyName = ipData.company?.name || ipData.asn?.name || ipData.org || "Unknown";
                const companyType = ipData.company?.type || ipData.asn?.type || "unknown";
                const cidr = ipData.asn?.route || ipData.network?.route || "unknown";
                const asn = typeof ipData.asn === 'object' ? (ipData.asn?.asn || "unknown") : (ipData.asn || "unknown");

                // Check if the IP's ASN is in the Guardian ASN Blacklist
                if (asn && asn !== "unknown") {
                    const rawAsnNum = String(asn).toUpperCase().replace(/^AS/, "");
                    const asnBlacklistEntry = await prisma.guardianAsnBlacklist.findFirst({
                        where: {
                            OR: [
                                { asn: `AS${rawAsnNum}` },
                                { asn: rawAsnNum }
                            ]
                        }
                    });

                    if (asnBlacklistEntry) {
                        console.log(`[GUARDIAN] IP ${ip} belongs to blacklisted ASN ${asnBlacklistEntry.asn} (${asnBlacklistEntry.asnName || 'Blacklisted ASN'}). Reason: ${asnBlacklistEntry.reason}. Skipping auto-unshun.`);

                        await prisma.guardianEvent.create({
                            data: {
                                ip,
                                firewall: "ALL",
                                action: "SKIPPED",
                                reason: "BLACK_LISTED_ASN",
                                companyName,
                                companyType,
                                cidr,
                                asn: String(asn),
                                details: `Retained shun because ASN ${asnBlacklistEntry.asn} is blacklisted (${asnBlacklistEntry.reason})`
                            }
                        });
                        await crossReplicateShun(ip, `Blacklisted ASN ${asnBlacklistEntry.asn}`);
                        continue;
                    }
                }

                const successfulVpnCount = await prisma.vpnEvent.count({
                    where: { sourceIp: ip, status: "SUCCESS" }
                });
                const hasVpnHistory = successfulVpnCount > 0;
                
                const cleanComp = companyName.toLowerCase();
                const isIsp = companyType.toLowerCase() === "isp" || 
                              isResidential(companyName) ||
                              cleanComp.includes("telecom") || 
                              cleanComp.includes("communication") ||
                              cleanComp.includes("cable") ||
                              cleanComp.includes("broadband") ||
                              cleanComp.includes("isp") ||
                              cleanComp.includes("internet service");

                console.log(`[GUARDIAN] IP: ${ip} | Company: ${companyName} (${companyType}) | CIDR: ${cidr} | Has VPN Success: ${hasVpnHistory} | Is ISP: ${isIsp}`);

                let matchesUnshunCriteria = false;
                let matchReason = "";
                let shouldBlacklist = false;
                let blacklistReason = "";

                const { hasCitrixSuccess } = await checkCitrixSuccessHistory(ip);

                if (hasVpnHistory || hasCitrixSuccess) {
                    matchesUnshunCriteria = true;
                    matchReason = hasVpnHistory ? "VPN_HISTORY" : "CITRIX_HISTORY";
                } else if (isIsp) {
                    const failedVpnEvents = await prisma.vpnEvent.findMany({
                        where: {
                            sourceIp: ip,
                            status: "FAILURE"
                        }
                    });

                    if (failedVpnEvents.length > 0) {
                        const nameNameRegex = /^[a-zA-Z0-9]+-[a-zA-Z0-9]+(?:-[a-zA-Z0-9]+)?$/;
                        const corporateFailures = failedVpnEvents.filter(evt => {
                            const cleanUname = evt.username.toLowerCase().endsWith("@cooperhealth.edu")
                                ? evt.username.slice(0, -17)
                                : evt.username;
                            return nameNameRegex.test(cleanUname);
                        });

                        if (corporateFailures.length === 0) {
                            shouldBlacklist = true;
                            blacklistReason = `Blocked: IP is an ISP with ${failedVpnEvents.length} failed login attempts, but none match the corporate username format (name-name or name-name-name).`;
                        } else {
                            // Pillar 1: Single User Integrity Check (Did this IP attempt multiple different corporate accounts?)
                            const distinctUsernames = new Set(corporateFailures.map(f => {
                                return f.username.toLowerCase().endsWith("@cooperhealth.edu")
                                    ? f.username.slice(0, -17).toLowerCase()
                                    : f.username.toLowerCase();
                            }));

                            if (distinctUsernames.size > 1) {
                                shouldBlacklist = true;
                                blacklistReason = `Blocked: Residential IP attempted ${distinctUsernames.size} different corporate accounts (${Array.from(distinctUsernames).slice(0, 3).join(", ")}). Classified as credential stuffing spray.`;
                            } else {
                                const targetFailure = corporateFailures[0];
                                const targetUsername = targetFailure.username;
                                const cleanU = (distinctUsernames.values().next().value || "") as string;
                                if (!cleanU) continue;

                                console.log(`[GUARDIAN] Verifying corporate account ${cleanU} against Active Directory for ISP IP ${ip}...`);
                                const isValid = await isAdUserValid(targetUsername);

                                if (!isValid) {
                                    shouldBlacklist = true;
                                    blacklistReason = `Blocked: Corporate-formatted username (${targetUsername}) does not exist in Active Directory.`;
                                } else {
                                    // Pillar 2: Active Multi-IP Spray Collision Detector
                                    const isUnderActiveSpray = await isAccountUnderMultiIpSpray(cleanU, 60);

                                    if (isUnderActiveSpray) {
                                        // SUPPRESS AUTO-UNSHUN: Account is actively under multi-proxy spray
                                        matchesUnshunCriteria = false;
                                        shouldBlacklist = false; // Don't permanently blacklist the home IP, but RETAIN shun
                                        console.log(`[GUARDIAN] AUTO-UNSHUN SUPPRESSED: Corporate account ${cleanU} is actively under multi-IP spray. Retaining shun on ${ip}.`);
                                    } else {
                                        // Pillar 3: Cross-Platform User/IP Correlation
                                        const vpnExactSuccess = await prisma.vpnEvent.count({
                                            where: {
                                                sourceIp: ip,
                                                username: { contains: cleanU, mode: "insensitive" },
                                                status: "SUCCESS"
                                            }
                                        });

                                        const { exactUserMatch: citrixExactMatch } = await checkCitrixSuccessHistory(ip, targetUsername);

                                        if (vpnExactSuccess > 0 || citrixExactMatch) {
                                            matchesUnshunCriteria = true;
                                            matchReason = vpnExactSuccess > 0 ? "KNOWN_VPN_USER_IP_PAIR" : "KNOWN_CITRIX_USER_IP_PAIR";
                                            console.log(`[GUARDIAN] Exact user/IP pairing verified on ${matchReason} for ${cleanU} at ${ip}. Auto-unshun approved.`);
                                        } else if (corporateFailures.length <= 2) {
                                            // Pillar 4: Grace Period for Single-User Mistype (0 spray, valid AD user, max 2 failures)
                                            matchesUnshunCriteria = true;
                                            matchReason = "NEW_RESIDENTIAL_IP_SINGLE_USER_GRACE";
                                            console.log(`[GUARDIAN] Single-user residential grace period approved for valid account ${cleanU} at ${ip}.`);
                                        } else {
                                            shouldBlacklist = true;
                                            blacklistReason = `Blocked: Residential IP logged ${corporateFailures.length} failures for ${cleanU} with zero prior VPN or Citrix success history.`;
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                // Check for repeated auto-unshuns in the last 2 hours
                if (matchesUnshunCriteria) {
                    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
                    const recentUnshuns = await prisma.guardianEvent.count({
                        where: {
                            ip,
                            action: "AUTO_UNSHUNNED",
                            createdAt: { gte: twoHoursAgo }
                        }
                    });

                    if (recentUnshuns >= 2) {
                        matchesUnshunCriteria = false;
                        shouldBlacklist = true;
                        blacklistReason = `Blocked: Repeated auto-unshuns detected (${recentUnshuns} times in the last 2 hours).`;
                    }
                }

                if (shouldBlacklist) {
                    console.log(`[GUARDIAN] ${blacklistReason} Adding IP to blacklist and retaining shun.`);
                    try {
                        await prisma.guardianBlacklist.upsert({
                            where: { ip },
                            update: { reason: blacklistReason },
                            create: { ip, reason: blacklistReason }
                        });

                        await prisma.auditLog.create({
                            data: {
                                action: "GUARDIAN_BLACKLIST_ADD",
                                details: `Guardian safety engine blacklisted IP: ${ip}. Reason: ${blacklistReason}`,
                                userId: guardianUser.id,
                                ipAddress: ip
                            }
                        });
                    } catch (dbErr: any) {
                        console.error("[GUARDIAN] Failed to upsert blacklist entry or log audit:", dbErr.message);
                    }

                    await prisma.guardianEvent.create({
                        data: {
                            ip,
                            action: "SKIPPED",
                            reason: "DO_NOT_UNSHUN",
                            companyName,
                            companyType,
                            cidr,
                            asn,
                            details: blacklistReason
                        }
                    }).catch(() => {});
                    await crossReplicateShun(ip, blacklistReason);
                } else if (matchesUnshunCriteria) {
                    const reason = matchReason;
                    console.log(`[GUARDIAN] AUTO-UNSHUN MATCH: IP ${ip} matches due to ${reason}. Clearing shuns...`);

                     for (const fw of firewalls) {
                        const ssh = new NodeSSH();
                        try {
                            await ssh.connect({
                                host: fw.ip,
                                username: fw.user,
                                password: fw.pass,
                                readyTimeout: 10000
                            });

                            const shellStream = await ssh.requestShell();
                            let shellBuffer = "";
                            
                            await new Promise((resolveShell: any, rejectShell: any) => {
                                shellStream.on('data', d => { shellBuffer += d.toString(); });
                                shellStream.on('close', () => resolveShell(true));
                                shellStream.on('error', err => rejectShell(err));

                                const executeCommand = (command, timeoutMs = 15000) => {
                                    shellBuffer = ""; // Reset buffer
                                    if (command !== null && command !== undefined) {
                                        shellStream.write(command + "\n");
                                    }
                                    return new Promise((resolve: any) => {
                                        const start = Date.now();
                                        const check = () => {
                                            const trimmed = shellBuffer.trim();
                                            if (trimmed.endsWith('>') || trimmed.endsWith('#')) {
                                                resolve(shellBuffer);
                                            } else if (Date.now() - start > timeoutMs) {
                                                resolve(shellBuffer);
                                            } else {
                                                setTimeout(check, 100);
                                            }
                                        };
                                        check();
                                    });
                                };

                                const runTasks = async () => {
                                    try {
                                        // 1. Wait for initial login prompt
                                        await executeCommand("");

                                        // 2. Run show shun and wait dynamically for prompt to settle
                                        const showOutput = await executeCommand(`show shun ${ip}`);
                                        const lines = showOutput.split('\n').map(l => l.trim().toLowerCase());
                                        const match = lines.find(line => 
                                            line.includes('shun') && 
                                            line.includes(ip.toLowerCase()) && 
                                            !line.includes('show') && 
                                            !line.includes('not found')
                                        );

                                        if (match) {
                                            console.log(`[GUARDIAN] Found active shun for ${ip} on ${fw.name}. Clearing...`);
                                            
                                            // 3. Clear shun and wait dynamically for completion prompt
                                            await executeCommand(`no shun ${ip}`);

                                            // 4. Log results
                                            await prisma.guardianEvent.create({
                                                data: {
                                                    ip,
                                                    firewall: fw.name,
                                                    action: "AUTO_UNSHUNNED",
                                                    reason,
                                                    companyName,
                                                    companyType,
                                                    cidr,
                                                    asn,
                                                    details: `Automatically cleared shun for IP: ${ip} on firewall ${fw.name} due to ${reason}. Company: ${companyName} (${companyType}), CIDR: ${cidr}.`
                                                }
                                            }).catch(() => {});

                                            await prisma.firewallQueryHistory.create({
                                                data: {
                                                    userId: guardianUser.id,
                                                    command: "Auto-Unshun (Guardian)",
                                                    targetIp: ip,
                                                    targetName: fw.name,
                                                    ipAsn: asn,
                                                    ipAsName: companyName,
                                                    ipAsDomain: ipData.company?.domain || "iplocate.io",
                                                    ipCountry: ipData.country || "US",
                                                    ipCountryCode: ipData.country_code || "US"
                                                }
                                            });
                                        } else {
                                            console.log(`[GUARDIAN] Shun not present for ${ip} on ${fw.name}. Skipping clear/log.`);
                                        }

                                        // 5. Exit cleanly
                                        shellStream.write("exit\n");
                                        await new Promise(r => setTimeout(r, 500));
                                        resolveShell(true);
                                    } catch (err: any) {
                                        rejectShell(err);
                                    }
                                };

                                runTasks();
                            });
                            ssh.dispose();
                        } catch (err: any) {
                            console.error(`[GUARDIAN] Failed to clear shun for ${ip} on firewall ${fw.name}:`, err.message);
                            ssh.dispose();
                            
                            await prisma.guardianEvent.create({
                                data: {
                                    ip,
                                    firewall: fw.name,
                                    action: "FAILED",
                                    reason,
                                    companyName,
                                    companyType,
                                    cidr,
                                    asn,
                                    details: `Failed to clear shun on firewall ${fw.name}. Error: ${err.message}`
                                }
                            });
                        }
                    }

                    await prisma.auditLog.create({
                        data: {
                            action: "GUARDIAN_AUTO_UNSHUN",
                            details: `Guardian automated safety engine successfully cleared shun for IP: ${ip} due to ${reason}. Company: ${companyName}.`,
                            userId: guardianUser.id,
                            ipAddress: "internal-subagent"
                        }
                    });
                } else {
                    console.log(`[GUARDIAN] Retaining shun for IP: ${ip}. Does not qualify for auto-unshun.`);
                    await prisma.guardianEvent.create({
                        data: {
                            ip,
                            action: "SKIPPED",
                            reason: "NONE",
                            companyName,
                            companyType,
                            cidr,
                            asn,
                            details: `Retained shun for IP: ${ip}. No successful VPN history and no valid Active Directory username attempts from ISP.`
                        }
                    });
                    await crossReplicateShun(ip, "Retained threat shun (no legitimate VPN/AD activity)");
                }
            } catch (err: any) {
                console.error(`[GUARDIAN] Error evaluating IP ${ip}:`, err.message);
            }
        }
    } else {
        console.log("[GUARDIAN] Graylog configuration not fully set. Skipping shun scan.");
    }

    console.log("[GUARDIAN] Scan complete.");

    // 4b. Citrix NetScaler Login & Abuse Auto-Guardian Cycle
    try {
        const citrixCycle = await runCitrixLoginAutoShunCycle();
        if (citrixCycle.executed) {
            console.log(`[GUARDIAN][CITRIX-AUTO-SHUN] ${citrixCycle.summary}`);
        } else {
            console.log("[GUARDIAN][CITRIX-AUTO-SHUN] Paused via UI configuration.");
        }
    } catch (citrixErr: any) {
        console.error("[GUARDIAN][CITRIX-AUTO-SHUN] Cycle error:", citrixErr.message);
    }

    // 4c. Autonomous Subnet Condensation Cycle (Runs once daily during nightly maintenance window)
    try {
        const lastCondenseSetting = await prisma.netscalerCveSetting.findUnique({
            where: { key: "LAST_SUBNET_CONDENSATION_RUN" }
        }).catch(() => null);

        const lastCondenseTime = lastCondenseSetting?.value ? new Date(lastCondenseSetting.value).getTime() : 0;
        const hoursSinceLast = (Date.now() - lastCondenseTime) / (1000 * 60 * 60);

        if (hoursSinceLast >= 20) {
            console.log(`[GUARDIAN][SUBNET-CONDENSE] Running scheduled daily condensation cycle (last run: ${hoursSinceLast.toFixed(1)}h ago)...`);
            const condensationResult = await runSubnetCondensation({ dryRun: false });
            if (condensationResult.condensedSubnetsCount > 0) {
                console.log(`[GUARDIAN][SUBNET-CONDENSE] Consolidated ${condensationResult.redundantIpsSubsumed} attack IPs into ${condensationResult.condensedSubnetsCount} BGP CIDRs.`);
            }
            await prisma.netscalerCveSetting.upsert({
                where: { key: "LAST_SUBNET_CONDENSATION_RUN" },
                update: { value: new Date().toISOString() },
                create: { key: "LAST_SUBNET_CONDENSATION_RUN", value: new Date().toISOString() }
            });
        }
    } catch (condenseErr: any) {
        console.error("[GUARDIAN][SUBNET-CONDENSE] Cycle error:", condenseErr.message);
    }
    
    // 5. Update Heartbeat for Dashboard
    try {
        await prisma.backgroundJob.upsert({
            where: { name: "Firewall Guardian" },
            update: { lastRun: new Date(), status: guardianStatus },
            create: { name: "Firewall Guardian", status: guardianStatus }
        });
    } catch (e: any) {
        console.error("[GUARDIAN] Failed to update heartbeat:", e.message);
    }
}

const LOCK_FILE = path.resolve(os.tmpdir(), "guardian-auto-unshun.lock");

function acquireLock(): boolean {
    try {
        if (fs.existsSync(LOCK_FILE)) {
            const pidStr = fs.readFileSync(LOCK_FILE, "utf8");
            const pid = parseInt(pidStr.trim(), 10);
            if (!isNaN(pid) && pid > 0) {
                try {
                    process.kill(pid, 0);
                    // Process with this PID is still active
                    return false;
                } catch {
                    // Process is not running; lock is stale
                }
            }
        }
        fs.writeFileSync(LOCK_FILE, String(process.pid), { flag: "w" });
        return true;
    } catch {
        return true;
    }
}

function releaseLock() {
    try {
        if (fs.existsSync(LOCK_FILE)) {
            const pidStr = fs.readFileSync(LOCK_FILE, "utf8");
            if (parseInt(pidStr.trim(), 10) === process.pid) {
                fs.unlinkSync(LOCK_FILE);
            }
        }
    } catch {}
}

if (!acquireLock()) {
    console.log("[GUARDIAN] Another auto-unshun cycle is currently active. Skipping overlapping run to prevent firewall SSH contention.");
    process.exit(0);
}

// Execute once and exit
runAutoUnshun()
    .then(async () => {
        releaseLock();
        await prisma.$disconnect();
        process.exit(0);
    })
    .catch(async (e: any) => {
        releaseLock();
        console.error(e);
        await prisma.$disconnect();
        process.exit(1);
    });
