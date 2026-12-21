import https from 'https';
import axios from 'axios';
import { parseStringPromise } from 'xml2js';
import dns from 'dns';
import { promisify } from 'util';
import { getComputerDetails } from './ldap';

const reverseDnsAsync = promisify(dns.reverse);
const dnsCache = new Map<string, { hostname: string | null; timestamp: number }>();
function setDnsCache(ip: string, hostname: string | null) {
    if (dnsCache.size > 500) {
        const oldest = dnsCache.keys().next().value;
        if (oldest) dnsCache.delete(oldest);
    }
    setDnsCache(ip, hostname);
}
const DNS_CACHE_TTL = 30 * 60 * 1000; // 30 mins

export async function resolveIpHostname(ip: string): Promise<string | null> {
    if (!ip || !/^(?:[0-9]{1,3}\.){3}[0-9]{1,3}$/.test(ip)) return null;
    const cached = dnsCache.get(ip);
    if (cached && Date.now() - cached.timestamp < DNS_CACHE_TTL) {
        return cached.hostname;
    }
    try {
        const timeoutPromise = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 1500));
        const hostnames = await Promise.race([reverseDnsAsync(ip), timeoutPromise]);
        const hostname = hostnames && hostnames.length > 0 ? hostnames[0] : null;
        setDnsCache(ip, hostname);
        return hostname;
    } catch {
        dnsCache.set(ip, { hostname: null, timestamp: Date.now() });
        return null;
    }
}

export function normalizeTlsVersion(raw?: string | null): string | null {
    if (!raw) return null;
    const cleaned = String(raw).trim();
    if (!cleaned || cleaned === "N/A" || cleaned === "Unknown" || cleaned === "None") return null;
    return cleaned;
}

export function isLegacyTlsVersion(raw?: string | null): boolean {
    const ver = normalizeTlsVersion(raw);
    if (!ver) return false;
    const lower = ver.toLowerCase().replace(/\s+/g, "");
    if (lower.includes("1.2") || lower.includes("1.3") || lower.includes("tlsv12") || lower.includes("tlsv13")) {
        return false;
    }
    return (
        lower.includes("ssl") ||
        lower.includes("1.0") ||
        lower.includes("1.1") ||
        lower === "tlsv1" ||
        lower === "tls1" ||
        lower === "tlsv10" ||
        lower === "tlsv11"
    );
}

export function parseCalledStationId(calledStationId: string, fallbackApName: string = "N/A") {
    let ssid = "N/A";
    let apName = fallbackApName;
    let siteCode = "N/A";

    if (calledStationId && calledStationId.includes(':')) {
        const parts = calledStationId.split(':');
        
        // Heuristic: If it has 6+ parts and they look like hex, it's probably a MAC or MAC:SSID
        // In that case, we only want to extract SSID if it's definitely there.
        // But the user specifically said they reconfigured WLCs to send AP NAME:SSID.
        // AP Names usually don't look like MAC octets.
        const looksLikeMac = parts.length >= 6 && parts.slice(0, 6).every(p => /^[0-9A-Fa-f]{2}$/.test(p));

        if (!looksLikeMac) {
            ssid = parts.pop() || "N/A";
            const remaining = parts.join(':');
            if (remaining) {
                apName = remaining;
            }
        }
    }

    if (apName !== "N/A" && apName.length >= 3) {
        // Only extract site code if it doesn't look like a MAC prefix
        if (!/^[0-9A-Fa-f]{2}[:.-]/.test(apName)) {
            siteCode = apName.substring(0, 3).toUpperCase();
        }
    }

    return { ssid, apName, siteCode };
}

/**
 * Universal MAC Address Normalizer:
 * Handles any 12-char hex MAC regardless of casing or formatting:
 * - "abcdef123456" -> "AB:CD:EF:12:34:56"
 * - "ab:cd:ef:12:34:56" -> "AB:CD:EF:12:34:56"
 * - "ab-cd-ef-12-34-56" -> "AB:CD:EF:12:34:56"
 * - "abcd.ef12.3456" (Cisco dot format) -> "AB:CD:EF:12:34:56"
 * Returns null if the string is not a 12-char hex MAC.
 */
export function normalizeMacAddress(input: string): string | null {
    if (!input) return null;
    const clean = input.trim();
    // Strip common delimiters: colons, hyphens, dots, spaces
    const hexOnly = clean.replace(/[:.\-\s]/g, '');
    if (/^[0-9A-Fa-f]{12}$/.test(hexOnly)) {
        return hexOnly.match(/.{1,2}/g)!.join(':').toUpperCase();
    }
    return null;
}

export function getIseUrls() {
    const rawUrl = process.env.ISE_PAN_URL;
    const rawSec = process.env.ISE_SECONDARY_PAN_URL;
    const rawUser = process.env.ISE_API_USER;
    const rawPass = process.env.ISE_API_PASSWORD;

    if (!rawUrl || !rawUser || !rawPass) {
        throw new Error("ISE Credentials not configured in .env");
    }

    const clean = (s: string) => s.replace(/^"|"$/g, '').trim().replace(/\/+$/, '');
    const primary = clean(rawUrl);

    // Auto-derive secondary if not explicitly specified
    let secondary = rawSec ? clean(rawSec) : "";
    if (!secondary) {
        if (primary.includes('ise-adm02')) {
            secondary = primary.replace('ise-adm02', 'ise-adm01');
        } else if (primary.includes('ise-adm01')) {
            secondary = primary.replace('ise-adm01', 'ise-adm02');
        }
    }

    const user = rawUser.replace(/^"|"$/g, '');
    const pass = rawPass.replace(/^"|"$/g, '');
    const basicAuth = Buffer.from(`${user}:${pass}`).toString('base64');

    return { primary, secondary, user, pass, basicAuth };
}

let sgtCache: { map: Record<number, string>; timestamp: number } | null = null;
const SGT_CACHE_TTL = 24 * 60 * 60 * 1000; // 24 hours

export async function getTrustSecSgtMap(): Promise<Record<number, string>> {
    if (sgtCache && Date.now() - sgtCache.timestamp < SGT_CACHE_TTL) {
        return sgtCache.map;
    }

    const { primary, secondary, basicAuth } = getIseUrls();
    const agent = new https.Agent({ rejectUnauthorized: false });
    const targetUrls = [primary, secondary].filter(Boolean);

    for (const baseUrl of targetUrls) {
        try {
            const res = await axios.get(`${baseUrl}/api/v1/trustsec/security-group`, {
                headers: { "Authorization": `Basic ${basicAuth}`, "Accept": "application/json" },
                httpsAgent: agent,
                timeout: 5000
            });

            const groups = res.data?.response || [];
            const map: Record<number, string> = {};
            for (const g of groups) {
                if (typeof g.tag === 'number') {
                    map[g.tag] = g.name || `SGT-${g.tag}`;
                }
            }

            sgtCache = { map, timestamp: Date.now() };
            return map;
        } catch (e: any) {
            console.warn(`[ISE-TRUSTSEC] Failed to fetch SGT dictionary from ${baseUrl}:`, e.message);
        }
    }

    return sgtCache?.map || {};
}

let failureReasonsCache: { map: Record<string, { code: string; cause: string; resolution: string }>; timestamp: number } | null = null;
const FAILURE_CACHE_TTL = 24 * 60 * 60 * 1000; // 24 hours

export async function getIseFailureCatalog(): Promise<Record<string, { code: string; cause: string; resolution: string }>> {
    if (failureReasonsCache && Date.now() - failureReasonsCache.timestamp < FAILURE_CACHE_TTL) {
        return failureReasonsCache.map;
    }

    const { primary, secondary, basicAuth } = getIseUrls();
    const agent = new https.Agent({ rejectUnauthorized: false });
    const targetUrls = [primary, secondary].filter(Boolean);

    for (const baseUrl of targetUrls) {
        try {
            const res = await axios.get(`${baseUrl}/admin/API/mnt/FailureReasons`, {
                headers: { "Authorization": `Basic ${basicAuth}`, "Accept": "application/xml" },
                httpsAgent: agent,
                timeout: 8000
            });
            const data = await parseStringPromise(res.data, { explicitArray: false });
            const list = data.failureReasonList?.failureReason || [];
            const listArr = Array.isArray(list) ? list : [list];
            const map: Record<string, { code: string; cause: string; resolution: string }> = {};

            listArr.forEach((r: any) => {
                const id = r['$']?.id || r.id;
                if (id) {
                    map[id] = {
                        code: r.code || `Error ${id}`,
                        cause: r.cause || 'No specific cause documented by ISE',
                        resolution: r.resolution || 'Review network device and authentication logs'
                    };
                }
            });

            failureReasonsCache = { map, timestamp: Date.now() };
            return map;
        } catch (e: any) {
            console.warn(`[ISE-FAILURE-CATALOG] Failed to fetch FailureReasons from ${baseUrl}:`, e.message);
        }
    }

    return failureReasonsCache?.map || {};
}

export async function executeWithPanFailover<T>(requestFn: (baseUrl: string) => Promise<T>): Promise<{ data: T; activeUrl: string }> {
    const { primary, secondary } = getIseUrls();
    try {
        const data = await requestFn(primary);
        return { data, activeUrl: primary };
    } catch (primaryErr: any) {
        if (!secondary || secondary === primary) {
            throw primaryErr;
        }
        console.warn(`[ISE-FAILOVER] Primary PAN (${primary}) query failed: ${primaryErr.message}. Retrying on secondary PAN (${secondary})...`);
        try {
            const data = await requestFn(secondary);
            return { data, activeUrl: secondary };
        } catch (secondaryErr: any) {
            console.error(`[ISE-FAILOVER] Both primary and secondary PANs failed.`);
            throw primaryErr;
        }
    }
}

export async function fetchIseSession(query: string) {
    const { basicAuth } = getIseUrls();
    const agent = new https.Agent({ rejectUnauthorized: false });

    // Determine query type
    let searchType = "user_name";
    let formattedQuery = query;

    const normalizedMac = normalizeMacAddress(query);

    if (/^(?:[0-9]{1,3}\.){3}[0-9]{1,3}$/.test(query)) {
        searchType = "framed_ip_address";
    } else if (normalizedMac) {
        searchType = "calling_station_id"; // MAC Address (Colon, hyphen, Cisco dot, or raw 12-char hex)
        formattedQuery = normalizedMac;
    } else if (/^[0-9a-fA-F]{20,}$/.test(query) || query.includes('/')) {
        searchType = "session_id";
    }

    try {
        const { data: sessionsArray, activeUrl } = await executeWithPanFailover(async (targetUrl) => {
            let foundSessions: any[] = [];

            if (searchType === "calling_station_id") {
                const endpoint = `${targetUrl}/admin/API/mnt/Session/MACAddress/${formattedQuery}`;
                console.log(`[ISE-LIB] Fetching Surgical Session: ${endpoint}`);
                const res = await axios.get(endpoint, {
                    headers: { "Authorization": `Basic ${basicAuth}`, "Accept": "application/xml", "X-ERS-Internal-User": "true" },
                    httpsAgent: agent,
                    timeout: 10000
                });
                const data = await parseStringPromise(res.data, { explicitArray: false });
                const node = data.sessionParameters || data.activeSession;
                if (node) foundSessions = [node];
            } else if (searchType === "session_id") {
                const endpoint = `${targetUrl}/admin/API/mnt/Session/SessionID/${formattedQuery}`;
                console.log(`[ISE-LIB] Fetching Surgical Audit: ${endpoint}`);
                const res = await axios.get(endpoint, {
                    headers: { "Authorization": `Basic ${basicAuth}`, "Accept": "application/xml", "X-ERS-Internal-User": "true" },
                    httpsAgent: agent,
                    timeout: 10000
                });
                const data = await parseStringPromise(res.data, { explicitArray: false });
                const node = data.sessionParameters || data.activeSession;
                if (node) foundSessions = [node];
            } else if (searchType === "framed_ip_address") {
                try {
                    const endpoint = `${targetUrl}/admin/API/mnt/Session/IPAddress/${formattedQuery}`;
                    const res = await axios.get(endpoint, {
                        headers: { "Authorization": `Basic ${basicAuth}`, "Accept": "application/xml", "X-ERS-Internal-User": "true" },
                        httpsAgent: agent,
                        timeout: 10000
                    });
                    const data = await parseStringPromise(res.data, { explicitArray: false });
                    const node = data.sessionParameters || data.activeSession;
                    if (node) foundSessions = [node];
                } catch (ipErr: any) {
                    console.warn(`[ISE-LIB] MnT IPAddress query failed: ${ipErr.message}. Fallback to scanning ActiveList.`);
                }

                // If MnT Session/IPAddress failed (standard behavior for PassiveID sessions), scan ActiveList!
                if (foundSessions.length === 0) {
                    try {
                        const res = await axios.get(`${targetUrl}/admin/API/mnt/Session/ActiveList`, {
                            headers: { "Authorization": `Basic ${basicAuth}`, "Accept": "application/xml" },
                            httpsAgent: agent,
                            timeout: 12000
                        });
                        const re = new RegExp('<activeSession>(?:(?!<\\/activeSession>)[\\s\\S])*?>' + formattedQuery + '<\\/(?:calling_station_id|framed_ip_address)[\\s\\S]*?<\\/activeSession>', 'i');
                        const match = res.data.match(re);
                        if (match) {
                            const parsed = await parseStringPromise(match[0], { explicitArray: false });
                            const activeNode = parsed.activeSession;
                            if (activeNode) {
                                if (activeNode.user_name) {
                                    try {
                                        const userRes = await axios.get(`${targetUrl}/admin/API/mnt/Session/UserName/${encodeURIComponent(activeNode.user_name)}`, {
                                            headers: { "Authorization": `Basic ${basicAuth}`, "Accept": "application/xml" },
                                            httpsAgent: agent,
                                            timeout: 5000
                                        });
                                        const userData = await parseStringPromise(userRes.data, { explicitArray: false });
                                        const uNode = userData.sessionParameters || userData.activeSession;
                                        if (uNode) {
                                            const arr = Array.isArray(uNode) ? uNode : [uNode];
                                            const matchedSess = arr.find((s: any) => 
                                                (s.calling_station_id === formattedQuery || s.framed_ip_address === formattedQuery)
                                            );
                                            if (matchedSess) foundSessions = [matchedSess];
                                            else foundSessions = [arr[0]];
                                        }
                                    } catch (e) {}
                                }
                                if (foundSessions.length === 0) {
                                    foundSessions = [activeNode];
                                }
                            }
                        }
                    } catch (alErr: any) {
                        console.warn(`[ISE-LIB] ActiveList fallback for IP search failed: ${alErr.message}`);
                    }
                }
            } else {
                // Username - Query direct endpoint AND ActiveList to aggregate all concurrent sessions
                const sessionMap = new Map<string, any>();

                // Strip domain prefix (e.g. chsmail\) and UPN suffix (e.g. @cooperhealth.edu)
                const cleanName = formattedQuery.trim()
                    .replace(/^(?:chsmail|cooperhealth)\\/i, "")
                    .replace(/@(?:chsmail\.root\.)?cooperhealth\.edu$/i, "");

                // Generate TitleCase variant for hyphenated compound names (e.g. "hammons-shanada" -> "Hammons-Shanada")
                const titleCased = cleanName
                    .split(/([-_])/)
                    .map(part => (part === '-' || part === '_') ? part : part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
                    .join("");

                const candidateUsers = Array.from(new Set([
                    cleanName,
                    titleCased,
                    cleanName.toLowerCase(),
                    cleanName.toUpperCase(),
                    formattedQuery
                ].filter(Boolean)));

                // Try candidates on the direct UserName endpoint (ISE MnT is case-sensitive!)
                for (const cand of candidateUsers) {
                    try {
                        const endpoint = `${targetUrl}/admin/API/mnt/Session/UserName/${encodeURIComponent(cand)}`;
                        const res = await axios.get(endpoint, {
                            headers: { "Authorization": `Basic ${basicAuth}`, "Accept": "application/xml", "X-ERS-Internal-User": "true" },
                            httpsAgent: agent,
                            timeout: 5000
                        });
                        const data = await parseStringPromise(res.data, { explicitArray: false });
                        const node = data.sessionParameters || data.activeSession;
                        if (node) {
                            const arr = Array.isArray(node) ? node : [node];
                            arr.forEach((s: any) => {
                                const key = s.calling_station_id?._ || s.calling_station_id || s.framed_ip_address?._ || s.framed_ip_address;
                                if (key) sessionMap.set(key.toUpperCase(), s);
                            });
                            if (sessionMap.size > 0) {
                                break; // Successfully matched session(s)
                            }
                        }
                    } catch (userErr: any) {
                        // Continue to next candidate variant
                    }
                }

                // Query ActiveList to find all other concurrently active devices authenticated with this username
                try {
                    const alRes = await axios.get(`${targetUrl}/admin/API/mnt/Session/ActiveList`, {
                        headers: { "Authorization": `Basic ${basicAuth}`, "Accept": "application/xml" },
                        httpsAgent: agent,
                        timeout: 8000
                    });
                    const activeXml = alRes.data;
                    const escapedPatterns = candidateUsers.map(u => u.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
                    const sessionRegex = new RegExp('<activeSession>[\\s\\S]*?<user_name>(?:' + escapedPatterns + ')<\\/user_name>[\\s\\S]*?<\\/activeSession>', 'gi');
                    const matches = activeXml.match(sessionRegex) || [];
                    for (const m of matches) {
                        try {
                            const parsed = await parseStringPromise(m, { explicitArray: false });
                            const sNode = parsed.activeSession;
                            if (sNode) {
                                const key = sNode.calling_station_id?._ || sNode.calling_station_id || sNode.framed_ip_address?._ || sNode.framed_ip_address;
                                if (key && !sessionMap.has(key.toUpperCase())) {
                                    sessionMap.set(key.toUpperCase(), sNode);
                                }
                            }
                        } catch (pErr) {}
                    }
                } catch (alErr: any) {
                    console.warn(`[ISE-LIB] ActiveList scan for user failed: ${alErr.message}`);
                }

                foundSessions = Array.from(sessionMap.values());
            }

            return foundSessions;
        });

        if (sessionsArray.length === 0) {
            return { found: false, message: "No active session found for query." };
        }

        const sgtMap = await getTrustSecSgtMap();

        const mappedSessions = await Promise.all(sessionsArray.map(async (sessionNode: any) => {
            let timestamp = "Unknown";
            let timestampLabel = "EVENT TIME";

            if (sessionNode.auth_acs_timestamp?._ || sessionNode.auth_acs_timestamp) {
                timestamp = sessionNode.auth_acs_timestamp?._ || sessionNode.auth_acs_timestamp;
                timestampLabel = "AUTH TIME";
            } else if (sessionNode.acct_acs_timestamp?._ || sessionNode.acct_acs_timestamp) {
                timestamp = sessionNode.acct_acs_timestamp?._ || sessionNode.acct_acs_timestamp;
                timestampLabel = "ACCT TIME";
            } else if (sessionNode.event_timestamp?._ || sessionNode.event_timestamp) {
                timestamp = sessionNode.event_timestamp?._ || sessionNode.event_timestamp;
                timestampLabel = "EVENT TIME";
            } else if (sessionNode.acs_timestamp?._ || sessionNode.acs_timestamp || sessionNode.acsTimestamp) {
                timestamp = sessionNode.acs_timestamp?._ || sessionNode.acs_timestamp || sessionNode.acsTimestamp;
                timestampLabel = "SESSION TIME";
            }

            // Deep parse other_attr_string for hidden fields like SSID
            const otherAttrs: Record<string, string> = {};
            const rawAttrs = sessionNode.other_attr_string?._ || sessionNode.other_attr_string || "";
            if (rawAttrs) {
                rawAttrs.split(':!:').forEach((pair: string) => {
                    const [key, ...valParts] = pair.split('=');
                    if (key && valParts.length > 0) {
                        otherAttrs[key.trim()] = valParts.join('=').trim();
                    }
                });
            }

            const rawCallingStationId = otherAttrs['Called-Station-ID'] || sessionNode.calling_station_id?._ || sessionNode.calling_station_id || "";
            const isPassiveId = /^(?:[0-9]{1,3}\.){3}[0-9]{1,3}$/.test(rawCallingStationId) || 
                                (!sessionNode.nas_ip_address && !sessionNode.audit_session_id && rawCallingStationId.includes('.'));

            let extractedSsid = "N/A";
            let extractedApIdentity = sessionNode.network_device_name?._ || sessionNode.network_device_name || otherAttrs['NAS-Identifier'] || "N/A";

            const { ssid: parseSsid, apName: parseApName, siteCode: parseSiteCode } = parseCalledStationId(rawCallingStationId, extractedApIdentity);
            extractedSsid = parseSsid;
            extractedApIdentity = parseApName;

            const rawSgt = sessionNode.cisco_cts_sgt?._ || sessionNode.cisco_cts_sgt || sessionNode.ciscoCtsSgt || otherAttrs['CTS-Security-Group-Tag'] || "Unknown";
            let sgtName = "Unknown";
            let formattedSgt = rawSgt;

            if (rawSgt !== "Unknown") {
                const numSgt = parseInt(String(rawSgt).trim(), 10);
                if (!isNaN(numSgt) && sgtMap[numSgt]) {
                    sgtName = sgtMap[numSgt];
                    formattedSgt = `${sgtMap[numSgt]} (${numSgt})`;
                }
            }

            // Passive Identity Hostname & Active Directory Computer Object Resolution
            let resolvedHostname = "";
            let shortMachineName = "";
            let passiveEndpointProfile = otherAttrs['EndPointProfilerProfile'] || otherAttrs['EndPointProfile'] || sessionNode.endpoint_profile?._ || sessionNode.endpoint_profile || sessionNode.endpointProfile || "Unknown";
            let passiveOsVersion = "";
            let passiveSiteCode = parseSiteCode;

            if (isPassiveId) {
                const ip = rawCallingStationId;
                const dnsName = await resolveIpHostname(ip);
                if (dnsName) {
                    resolvedHostname = dnsName;
                    shortMachineName = dnsName.split('.')[0].toUpperCase();
                    const compDetails = await getComputerDetails(shortMachineName);
                    if (compDetails && compDetails.exists) {
                        passiveEndpointProfile = compDetails.operatingSystem ? `${compDetails.operatingSystem} (Domain Computer)` : "Domain Workstation";
                        passiveOsVersion = compDetails.operatingSystemVersion || compDetails.operatingSystem || "Windows";
                        if (compDetails.ou) passiveSiteCode = compDetails.ou;
                    } else {
                        passiveEndpointProfile = "Windows Workstation (Domain-Joined)";
                    }
                } else {
                    passiveEndpointProfile = "Domain Computer (PassiveID)";
                }
            }

            const rawTlsVersion = normalizeTlsVersion(otherAttrs['TLSVersion'] || otherAttrs['TLS-Version'] || sessionNode.tls_version?._ || sessionNode.tls_version || sessionNode.tlsVersion || null);
            const rawTlsCipher = normalizeTlsVersion(otherAttrs['TLSCipher'] || otherAttrs['TLS-Cipher'] || sessionNode.tls_cipher?._ || sessionNode.tls_cipher || sessionNode.tlsCipher || null);
            const rawEapTunnel = normalizeTlsVersion(otherAttrs['EapTunnel'] || otherAttrs['EAP-Tunnel'] || sessionNode.eap_tunnel?._ || sessionNode.eap_tunnel || null);
            const isLegacyTls = isPassiveId ? false : isLegacyTlsVersion(rawTlsVersion);

            return {
                user_name: sessionNode.user_name?._ || sessionNode.user_name || sessionNode.userName,
                calling_station_id: rawCallingStationId,
                framed_ip_address: sessionNode.framed_ip_address?._ || sessionNode.framed_ip_address || sessionNode.framedIPAddress || (isPassiveId ? rawCallingStationId : ""),
                workstation_ip: isPassiveId ? rawCallingStationId : "",
                hostname: resolvedHostname,
                machine_name: shortMachineName,
                is_passive_identity: isPassiveId,
                session_type: isPassiveId ? "PASSIVE_ID" : "ACTIVE_8021X",
                nas_ip_address: sessionNode.nas_ip_address?._ || sessionNode.nas_ip_address || sessionNode.nasIpAddress,
                nas_port_id: sessionNode.nas_port_id?._ || sessionNode.nas_port_id || sessionNode.nasPortId,
                nas_identifier: isPassiveId 
                    ? `AD Domain Controller (via ${sessionNode.acs_server?._ || sessionNode.acs_server || "ISE PSN"})` 
                    : (sessionNode.nas_identifier?._ || sessionNode.nas_identifier || sessionNode.nasIdentifier || sessionNode.network_device_name?._ || sessionNode.network_device_name || otherAttrs['NAS-Identifier'] || "Unknown"),
                endpoint_profile: isPassiveId ? passiveEndpointProfile : (otherAttrs['EndPointProfilerProfile'] || otherAttrs['EndPointProfile'] || sessionNode.endpoint_profile?._ || sessionNode.endpoint_profile || sessionNode.endpointProfile || "Unknown"),
                identity_group: sessionNode.identity_group?._ || sessionNode.identity_group || sessionNode.identityGroup || (isPassiveId ? "Domain Users" : "Unknown"),
                posture_status: sessionNode.posture_status?._ || sessionNode.posture_status || sessionNode.postureStatus || "Unknown",
                timestamp: timestamp,
                timestamp_label: isPassiveId ? "LOGON TIME" : timestampLabel,
                authorization_rule: sessionNode.authorization_rule?._ || sessionNode.authorization_rule || sessionNode.authorizationRule || (isPassiveId ? "PassiveID_Domain_Logon" : "Unknown"),
                authentication_method: isPassiveId ? "Passive Identity (AD DC Event 4624)" : (sessionNode.authentication_method?._ || sessionNode.authentication_method || sessionNode.authenticationMethod || "Unknown"),
                authentication_protocol: isPassiveId ? "Kerberos / Active Directory Logon" : (sessionNode.authentication_protocol?._ || sessionNode.authentication_protocol || sessionNode.authenticationProtocol || "Unknown"),
                tls_version: isPassiveId ? null : rawTlsVersion,
                tls_cipher: isPassiveId ? null : rawTlsCipher,
                eap_tunnel: isPassiveId ? null : rawEapTunnel,
                is_legacy_tls: isLegacyTls,
                vlan: sessionNode.vlan?._ || sessionNode.vlan || "Unknown",
                security_group: formattedSgt,
                sgt_name: sgtName,
                mdm_server_name: sessionNode.mdm_server_name?._ || sessionNode.mdm_server_name || sessionNode.mdmServerName || "N/A",
                mdm_reachable: sessionNode.mdm_reachable?._ || sessionNode.mdm_reachable || sessionNode.mdmReachable || "Unknown",
                mdm_compliant: sessionNode.mdm_compliant?._ || sessionNode.mdm_compliant || sessionNode.mdmCompliant || "Unknown",
                audit_session_id: isPassiveId ? "PassiveID Mapping (No RADIUS Audit ID)" : (sessionNode.audit_session_id?._ || sessionNode.audit_session_id || sessionNode.auditSessionId || "Unknown"),
                acs_server: sessionNode.acs_server?._ || sessionNode.acs_server || sessionNode.acsServer || "Unknown",
                endpoint_policy: sessionNode.endpoint_policy?._ || sessionNode.endpoint_policy || sessionNode.endpointPolicy || sessionNode.endpoint_profile?._ || sessionNode.endpoint_profile || "Unknown",
                wlan_ssid: isPassiveId ? "N/A (Passive Identity)" : (sessionNode.wlan_ssid?._ || sessionNode.wlan_ssid || sessionNode.wlanSsid || extractedSsid),
                access_point_name: isPassiveId ? "N/A (Domain Workstation)" : extractedApIdentity,
                site_code: isPassiveId ? passiveSiteCode : parseSiteCode,
                rssi: otherAttrs['Airespace-RSSI'] || otherAttrs['RSSI'] || otherAttrs['Signal-Strength'] || "N/A",
                user_agent: otherAttrs['User-Agent'] || otherAttrs['UserAgent'] || otherAttrs['device-sensor-user-agent'] || "N/A",
                hardware_manufacturer: isPassiveId ? "Microsoft Active Directory" : "",
                hardware_model: isPassiveId ? (shortMachineName || "Domain Computer") : "",
                os_version: isPassiveId ? passiveOsVersion : "",
                device_type: isPassiveId ? "Domain Workstation" : ""
            };
        }));

        // Parallel Surgical ERS Profiling over API Gateway Port 443 (Skip for PassiveID sessions)
        const enrichedSessions = await Promise.all(mappedSessions.map(async (session: any) => {
            if (session.is_passive_identity) {
                return session;
            }

            try {
                const ersEndpoint = `${activeUrl}/ers/config/endpoint/name/${session.calling_station_id}`;
                const ersRes = await axios.get(ersEndpoint, {
                    headers: { "Authorization": `Basic ${basicAuth}`, "Accept": "application/json" },
                    httpsAgent: agent,
                    timeout: 3000
                });

                const ep = ersRes.data?.ERSEndPoint;
                if (ep && ep.mfcAttributes) {
                    const mfc = ep.mfcAttributes;
                    const getStr = (val: any) => Array.isArray(val) ? val.join('') : (val || "");
                    const manufacturer = getStr(mfc.mfcHardwareManufacturer);
                    const model = getStr(mfc.mfcHardwareModel);
                    const os = getStr(mfc.mfcOperatingSystem);
                    const devType = getStr(mfc.mfcDeviceType);

                    if (manufacturer) session.hardware_manufacturer = manufacturer;
                    if (model) session.hardware_model = model;
                    if (os) session.os_version = os;
                    if (devType) session.device_type = devType;

                    const parts = [manufacturer, model].filter(Boolean).join(' ');
                    if (parts) {
                        session.endpoint_profile = parts;
                    } else if (manufacturer || os) {
                        session.endpoint_profile = `${manufacturer || ""} ${os || ""}`.trim();
                    }
                }
            } catch (e) {
                // Ignore ERS errors, fallback to MnT data
            }
            return session;
        }));

        return {
            found: true,
            sessions: enrichedSessions
        };

    } catch (e: any) {
        console.error("ISE fetch error:", e);
        throw new Error(e.message || "Failed to communicate with Cisco ISE MnT API");
    }
}

export const ISE_FAILURE_MAP: Record<string, { cause: string; suggestion: string }> = {
    "11001": { cause: "User not found in Active Directory", suggestion: "Verify the username spelling or check if the account exists in the target AD domain." },
    "11006": { cause: "AD Connectivity Error", suggestion: "ISE is having trouble talking to the Domain Controller. Check AD Join status." },
    "11507": { cause: "Password Expired", suggestion: "The user's password has expired in AD. They must reset it before they can connect." },
    "12313": { cause: "No Client Certificate Found", suggestion: "The device did not present an 802.1X certificate. Verify that the machine or user certificate is enrolled in the local certificate store." },
    "12511": { cause: "Untrusted Certificate Chain", suggestion: "The certificate presented by the client is not trusted by ISE. Check the intermediate and Root CA certificates in ISE Trusted Certificates." },
    "12933": { cause: "EAP-TLS Handshake Failure", suggestion: "TLS handshake failed between the client supplicant and ISE. Check client certificate validity, revocation status, or cipher suite compatibility." },
    "12935": { cause: "Client Certificate Revoked (CRL / OCSP)", suggestion: "The client certificate presented during EAP-TLS was reported as revoked by the CRL or OCSP responder." },
    "22040": { cause: "Wrong Password (AD)", suggestion: "User entered an incorrect Active Directory password." },
    "22056": { cause: "Account Disabled in AD", suggestion: "The user account has been disabled by an administrator in Active Directory." },
    "22058": { cause: "Account Locked Out (AD)", suggestion: "The user account is locked in Active Directory due to repeated failed logon attempts." },
    "22061": { cause: "Account Expired in AD", suggestion: "The user account has passed its expiration date in Active Directory." },
    "24204": { cause: "EAP-MSCHAPv2 Authentication Failed", suggestion: "Inner MSCHAPv2 handshake failed. Check user credentials or whether credential caching is transmitting stale NTLM hashes." },
    "24408": { cause: "Stale / Bad Credentials (Lockout Trigger)", suggestion: "Client device is transmitting an invalid or expired password, repeatedly hammering Active Directory. This device is the likely culprit of user account lockouts." },
    "24429": { cause: "PEAP Inner Authentication Rejected", suggestion: "The outer TLS tunnel succeeded, but the inner EAP payload was rejected by AD. Check username or password." },
    "24444": { cause: "Certificate Validation Error During PEAP", suggestion: "Client supplicant did not trust ISE's server certificate or ISE could not validate client identity." },
    "5400": { cause: "RADIUS Request Timeout / RF Drop", suggestion: "The client stopped responding to RADIUS/EAP challenges. Commonly caused by poor wireless signal (-75dBm or worse), client sleep, or AP roaming drop." },
    "5440": { cause: "Endpoint Supplicant Abandoned Exchange", suggestion: "The client's wireless supplicant sent an EAP-Fail or terminated the handshake before authentication could conclude." }
};

export function getFailureInsight(id: string) {
    return ISE_FAILURE_MAP[id] || { cause: "RADIUS / 802.1X Policy Failure", suggestion: "Review the technical execution steps and policy rules for more details." };
}

