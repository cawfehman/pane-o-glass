import https from "https";
import axios from "axios";
import { parseStringPromise } from "xml2js";
import { decryptEnvValue } from "@/lib/env-cipher";

const httpsAgent = new https.Agent({ rejectUnauthorized: false });

function normalizeBaseUrl(raw?: string | null): string | null {
    if (!raw) return null;
    const stripped = raw.trim().replace(/^"|"$/g, "").replace(/\/$/, "");
    if (!stripped) return null;
    return /^https?:\/\//i.test(stripped) ? stripped : `https://${stripped}`;
}

export function getPaloXmlConfig() {
    const primaryUrl = normalizeBaseUrl(process.env.PALO_PRIMARY_URL);
    const secondaryUrl = normalizeBaseUrl(process.env.PALO_SECONDARY_URL);
    const rawKey = (process.env.PALO_API_KEY || "").trim().replace(/^"|"$/g, "");
    const apiKey = rawKey ? decryptEnvValue(rawKey) : "";
    if (!primaryUrl || !apiKey) return null;
    return { primaryUrl, secondaryUrl, apiKey };
}

function asArray<T>(val: T | T[] | undefined | null): T[] {
    if (val === undefined || val === null) return [];
    return Array.isArray(val) ? val : [val];
}

function xmlEscape(val: string): string {
    return val
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&apos;");
}

async function runOpXml(baseUrl: string, apiKey: string, cmd: string, timeout = 10000): Promise<any> {
    const res = await axios.get(`${baseUrl}/api/`, {
        httpsAgent,
        params: { type: "op", cmd, key: apiKey },
        timeout,
        responseType: "text"
    });
    const parsed = await parseStringPromise(String(res.data || ""), {
        explicitArray: false,
        trim: true,
        mergeAttrs: true
    });
    const resp = parsed?.response;
    if (!resp || resp.status !== "success") {
        const msg = resp?.msg?.line || resp?.msg || "PAN-OS XML API returned error";
        throw new Error(typeof msg === "string" ? msg : JSON.stringify(msg));
    }
    return resp.result;
}

// 15s in-memory cache so concurrent users don't hammer the PA-3020 management plane
let overviewCache: { ts: number; data: PaloLiveOverview } | null = null;
let ipsecCache: { ts: number; data: PaloIpsecOverview } | null = null;
const CACHE_TTL_MS = 15_000;

export interface PaloHardwareInterface {
    name: string;
    state: string; // "up" | "down" | "unknown"
    speed: string;
    duplex: string;
    mac: string;
    zone: string | null;
    ip: string | null;
    vr: string | null;
    ibytes: number;
    obytes: number;
    ipackets: number;
    opackets: number;
    ierrors: number;
    idrops: number;
}

export interface PaloLiveOverview {
    configured: boolean;
    fetchedAt: string;
    system: {
        hostname: string;
        model: string;
        serial: string;
        swVersion: string;
        uptime: string;
        ipAddress: string;
        appVersion: string;
        avVersion: string;
        threatVersion: string;
    };
    ha: {
        enabled: boolean;
        mode: string;
        localState: string;
        peerState: string;
        runningSync: string;
        peerIp: string | null;
        ha1State: string | null;
        ha2State: string | null;
    };
    session: {
        active: number;
        max: number;
        utilPct: number;
        pps: number;
        kbps: number;
        mbps: number;
        cps: number;
    };
    interfaces: PaloHardwareInterface[];
}

export async function getPaloLiveOverview(forceRefresh = false): Promise<PaloLiveOverview | null> {
    const cfg = getPaloXmlConfig();
    if (!cfg) return null;

    if (!forceRefresh && overviewCache && Date.now() - overviewCache.ts < CACHE_TTL_MS) {
        return overviewCache.data;
    }

    const [sysRes, haRes, sessRes, intfRes, ctrRes] = await Promise.all([
        runOpXml(cfg.primaryUrl, cfg.apiKey, "<show><system><info/></system></show>"),
        runOpXml(cfg.primaryUrl, cfg.apiKey, "<show><high-availability><state/></high-availability></show>").catch(() => null),
        runOpXml(cfg.primaryUrl, cfg.apiKey, "<show><session><info/></session></show>").catch(() => null),
        runOpXml(cfg.primaryUrl, cfg.apiKey, "<show><interface>all</interface></show>").catch(() => null),
        runOpXml(cfg.primaryUrl, cfg.apiKey, "<show><counter><interface>all</interface></counter></show>").catch(() => null)
    ]);

    const sys = sysRes?.system || {};
    const group = haRes?.group || {};
    const localInfo = group?.["local-info"] || {};
    const peerInfo = group?.["peer-info"] || {};

    const active = Number(sessRes?.["num-active"] || 0);
    const max = Number(sessRes?.["num-max"] || 0);
    const kbps = Number(sessRes?.kbps || 0);

    // Build counter map from <show><counter><interface>all</interface></counter></show>
    const counterMap = new Map<string, { ibytes: number; obytes: number; ipackets: number; opackets: number; ierrors: number; idrops: number }>();
    const ifnetCtrs = asArray(ctrRes?.ifnet?.ifnet?.entry || ctrRes?.ifnet?.entry);
    for (const c of ifnetCtrs) {
        const name = String(c?.name || "").trim();
        if (!name) continue;
        counterMap.set(name, {
            ibytes: Number(c?.ibytes || 0),
            obytes: Number(c?.obytes || 0),
            ipackets: Number(c?.ipackets || 0),
            opackets: Number(c?.opackets || 0),
            ierrors: Number(c?.ierrors || 0),
            idrops: Number(c?.idrops || 0)
        });
    }

    // Build logical ifnet map (zone, IP, VR)
    const logicalMap = new Map<string, { zone: string | null; ip: string | null; vr: string | null }>();
    const ifnetEntries = asArray(intfRes?.ifnet?.entry);
    for (const e of ifnetEntries) {
        const name = String(e?.name || "").trim();
        if (!name) continue;
        logicalMap.set(name, {
            zone: e?.zone ? String(e.zone) : null,
            ip: e?.ip && e.ip !== "N/A" ? String(e.ip) : null,
            vr: e?.fwd ? String(e.fwd) : null
        });
    }

    // Merge with hardware interfaces (<hw><entry>)
    const hwEntries = asArray(intfRes?.hw?.entry);
    const seen = new Set<string>();
    const interfaces: PaloHardwareInterface[] = [];

    for (const h of hwEntries) {
        const name = String(h?.name || "").trim();
        if (!name) continue;
        seen.add(name);
        const log = logicalMap.get(name);
        const ctr = counterMap.get(name);
        interfaces.push({
            name,
            state: String(h?.state || "unknown").toLowerCase(),
            speed: String(h?.speed || "—"),
            duplex: String(h?.duplex || "—"),
            mac: String(h?.mac || ""),
            zone: log?.zone || null,
            ip: log?.ip || null,
            vr: log?.vr || null,
            ibytes: ctr?.ibytes || 0,
            obytes: ctr?.obytes || 0,
            ipackets: ctr?.ipackets || 0,
            opackets: ctr?.opackets || 0,
            ierrors: ctr?.ierrors || 0,
            idrops: ctr?.idrops || 0
        });
    }

    // Include active logical/tunnel interfaces that aren't in <hw> (like tunnel.1016, loopback, ae1)
    for (const [name, log] of logicalMap.entries()) {
        if (seen.has(name)) continue;
        if (!log.zone && !log.ip) continue;
        const ctr = counterMap.get(name);
        interfaces.push({
            name,
            state: "up",
            speed: "logical",
            duplex: "—",
            mac: "",
            zone: log.zone,
            ip: log.ip,
            vr: log.vr,
            ibytes: ctr?.ibytes || 0,
            obytes: ctr?.obytes || 0,
            ipackets: ctr?.ipackets || 0,
            opackets: ctr?.opackets || 0,
            ierrors: ctr?.ierrors || 0,
            idrops: ctr?.idrops || 0
        });
    }

    const data: PaloLiveOverview = {
        configured: true,
        fetchedAt: new Date().toISOString(),
        system: {
            hostname: String(sys.hostname || "PA-3020-Primary"),
            model: String(sys.model || "PA-3020"),
            serial: String(sys.serial || ""),
            swVersion: String(sys["sw-version"] || localInfo["build-rel"] || ""),
            uptime: String(sys.uptime || ""),
            ipAddress: String(sys["ip-address"] || ""),
            appVersion: String(sys["app-version"] || localInfo["app-version"] || ""),
            avVersion: String(sys["av-version"] || localInfo["av-version"] || ""),
            threatVersion: String(sys["threat-version"] || "")
        },
        ha: {
            enabled: String(haRes?.enabled || "").toLowerCase() === "yes",
            mode: String(group.mode || "Standalone"),
            localState: String(localInfo.state || "unknown"),
            peerState: String(peerInfo.state || "unknown"),
            runningSync: String(group["running-sync"] || "unknown"),
            peerIp: peerInfo["mgmt-ip"] ? String(peerInfo["mgmt-ip"]) : null,
            ha1State: localInfo["ha1-link-state"] ? String(localInfo["ha1-link-state"]) : null,
            ha2State: localInfo["ha2-link-state"] ? String(localInfo["ha2-link-state"]) : null
        },
        session: {
            active,
            max,
            utilPct: max > 0 ? Number(((active / max) * 100).toFixed(1)) : 0,
            pps: Number(sessRes?.pps || 0),
            kbps,
            mbps: Number((kbps / 1000).toFixed(2)),
            cps: Number(sessRes?.cps || 0)
        },
        interfaces
    };

    overviewCache = { ts: Date.now(), data };
    return data;
}

export interface PaloIpsecSa {
    name: string;
    gateway: string;
    remoteIp: string;
    remoteRaw: string;
    proto: string;
    enc: string;
    hash: string;
    lifeSec: number;
    kb: number;
    tid: string;
    isWeakCrypto: boolean;
    weakReasons: string[];
}

export interface PaloIpsecOverview {
    configured: boolean;
    fetchedAt: string;
    totalTunnels: number;
    uniqueGateways: number;
    weakCryptoCount: number;
    gateways: Array<{ gateway: string; remoteIp: string; count: number; weakCount: number }>;
    tunnels: PaloIpsecSa[];
}

export async function getPaloIpsecTunnels(forceRefresh = false): Promise<PaloIpsecOverview | null> {
    const cfg = getPaloXmlConfig();
    if (!cfg) return null;

    if (!forceRefresh && ipsecCache && Date.now() - ipsecCache.ts < CACHE_TTL_MS) {
        return ipsecCache.data;
    }

    const res = await runOpXml(cfg.primaryUrl, cfg.apiKey, "<show><vpn><ipsec-sa/></vpn></show>");
    const rawEntries = asArray(res?.entries?.entry);

    const gwMap = new Map<string, { gateway: string; remoteIp: string; count: number; weakCount: number }>();
    const tunnels: PaloIpsecSa[] = [];

    for (const e of rawEntries) {
        const name = String(e?.name || "").trim();
        if (!name) continue;
        const gateway = String(e?.gateway || "Unknown").trim();
        const remoteRaw = String(e?.remote || "").trim();
        const remoteIp = remoteRaw.split(":")[0].trim();
        const enc = String(e?.enc || "").trim();
        const hash = String(e?.hash || "").trim();

        const weakReasons: string[] = [];
        if (/^(sha1|md5)$/i.test(hash)) weakReasons.push(`Weak Hash (${hash})`);
        if (/^(3des|des|null|a128)$/i.test(enc)) weakReasons.push(`Legacy Cipher (${enc})`);
        const isWeakCrypto = weakReasons.length > 0;

        tunnels.push({
            name,
            gateway,
            remoteIp,
            remoteRaw,
            proto: String(e?.proto || "ESP").trim(),
            enc,
            hash,
            lifeSec: Number(e?.life || 0),
            kb: Number(e?.kb || 0),
            tid: String(e?.tid || ""),
            isWeakCrypto,
            weakReasons
        });

        const gw = gwMap.get(gateway) || { gateway, remoteIp, count: 0, weakCount: 0 };
        gw.count += 1;
        if (isWeakCrypto) gw.weakCount += 1;
        gwMap.set(gateway, gw);
    }

    tunnels.sort((a, b) => Number(b.isWeakCrypto) - Number(a.isWeakCrypto) || a.gateway.localeCompare(b.gateway) || a.name.localeCompare(b.name));

    const data: PaloIpsecOverview = {
        configured: true,
        fetchedAt: new Date().toISOString(),
        totalTunnels: Number(res?.ntun ?? tunnels.length),
        uniqueGateways: gwMap.size,
        weakCryptoCount: tunnels.filter(t => t.isWeakCrypto).length,
        gateways: Array.from(gwMap.values()).sort((a, b) => b.count - a.count),
        tunnels
    };

    ipsecCache = { ts: Date.now(), data };
    return data;
}

export interface PolicyMatchInput {
    sourceIp: string;
    destinationIp: string;
    destinationPort: number;
    protocol: number; // 6=TCP, 17=UDP, 1=ICMP
    fromZone?: string;
    toZone?: string;
    application?: string;
}

export async function testPaloSecurityPolicy(input: PolicyMatchInput) {
    const cfg = getPaloXmlConfig();
    if (!cfg) throw new Error("Cape Palo Alto XML API is not configured.");

    const ipv4Re = /^(?:\d{1,3}\.){3}\d{1,3}$/;
    if (!ipv4Re.test(input.sourceIp.trim())) throw new Error("Valid IPv4 Source IP is required.");
    if (!ipv4Re.test(input.destinationIp.trim())) throw new Error("Valid IPv4 Destination IP is required.");
    const port = Number(input.destinationPort);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Destination port must be 1-65535.");
    const proto = Number(input.protocol);
    if (!Number.isInteger(proto) || proto < 0 || proto > 255) throw new Error("Protocol must be 0-255 (6=TCP, 17=UDP, 1=ICMP).");

    const parts: string[] = [
        `<source>${xmlEscape(input.sourceIp.trim())}</source>`,
        `<destination>${xmlEscape(input.destinationIp.trim())}</destination>`,
        `<protocol>${proto}</protocol>`,
        `<destination-port>${port}</destination-port>`
    ];
    if (input.fromZone?.trim()) parts.push(`<from>${xmlEscape(input.fromZone.trim())}</from>`);
    if (input.toZone?.trim()) parts.push(`<to>${xmlEscape(input.toZone.trim())}</to>`);
    if (input.application?.trim()) parts.push(`<application>${xmlEscape(input.application.trim())}</application>`);

    const cmd = `<test><security-policy-match>${parts.join("")}</security-policy-match></test>`;
    const res = await runOpXml(cfg.primaryUrl, cfg.apiKey, cmd, 12000);
    const entries = asArray(res?.rules?.entry);

    return {
        matched: entries.length > 0,
        rules: entries.map((e: any) => ({
            name: String(e?.name || "Unnamed Rule"),
            action: String(e?.action || "unknown"),
            index: e?.index ? Number(e.index) : null,
            from: asArray(e?.from?.member).map(String),
            to: asArray(e?.to?.member).map(String),
            source: asArray(e?.source?.member).map(String),
            destination: asArray(e?.destination?.member).map(String),
            application: asArray(e?.application?.member).map(String),
            service: asArray(e?.service?.member).map(String)
        }))
    };
}
