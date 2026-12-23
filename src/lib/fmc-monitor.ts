import https from "https";
import axios from "axios";
import { FmcClient } from "@/lib/fmc-client";

const httpsAgent = new https.Agent({ rejectUnauthorized: false });

const GRAYLOG_STREAMS = {
    audit: process.env.GRAYLOG_FMC_AUDIT_STREAM_ID || "6a3c37426c3df4862be22440",
    kel3140: process.env.GRAYLOG_FTD_KEL3140_STREAM_ID || "69248813fdd3a42c0c71c19e",
    wdc4110: process.env.GRAYLOG_FTD_WDC4110_STREAM_ID || "692f2262ae54205382c89a5b"
};

function getFmcBaseUrl(): string {
    const raw = (process.env.FMC_URL || "").trim().replace(/^"|"$/g, "").replace(/\/$/, "");
    if (!raw) return "";
    return /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
}

function getPrimaryGraylogConfig() {
    const baseUrl = (process.env.GRAYLOG_URL || "").replace(/^"|"$/g, "").replace(/\/$/, "");
    const rawToken = (process.env.GRAYLOG_API_TOKEN || "").replace(/^"|"$/g, "");
    if (!baseUrl || !rawToken) return null;
    const authHeader = "Basic " + Buffer.from(rawToken.includes(":") ? rawToken : `${rawToken}:token`).toString("base64");
    return { baseUrl, authHeader };
}

export interface FtdDeviceSummary {
    id: string;
    name: string;
    hostName: string;
    model: string;
    swVersion: string;
    healthStatus: string; // green | yellow | red | unknown
    deploymentStatus: string; // DEPLOYED | OUT_OF_SYNC | etc.
    serial: string | null;
    snortVersion: string | null;
    vdbVersion: string | null;
    lspVersion: string | null;
    haPairName: string | null;
    haRole: string | null;
    haState: string | null;
}

export interface FtdHaPairSummary {
    id: string;
    name: string;
    primaryId: string | null;
    primaryName: string;
    primaryStatus: string;
    secondaryId: string | null;
    secondaryName: string;
    secondaryStatus: string;
    encryptionEnabled: boolean;
    failoverLinkIp: string | null;
}

export interface FmcHealthAlertItem {
    id: string;
    deviceUUID: string;
    deviceName: string;
    moduleID: string;
    status: string; // GREEN | YELLOW | RED | CRITICAL | RECOVERED
    details: string;
    timestamp: string;
    rawParams: string | null;
}

export interface FmcFleetOverview {
    configured: boolean;
    fetchedAt: string;
    fmcHost: string;
    summary: {
        totalDevices: number;
        healthyDevices: number;
        warningDevices: number;
        criticalDevices: number;
        pendingDeploy: number;
        haPairCount: number;
        activeNonGreenAlerts: number;
    };
    haPairs: FtdHaPairSummary[];
    devices: FtdDeviceSummary[];
    alerts: FmcHealthAlertItem[];
}

// 30s in-memory cache to protect FMC API rate limits under concurrent usage
let fleetCache: { ts: number; data: FmcFleetOverview } | null = null;
const FLEET_CACHE_TTL_MS = 30_000;

export async function getFmcFleetOverview(forceRefresh = false): Promise<FmcFleetOverview | null> {
    const fmc = new FmcClient();
    if (!fmc.isReady()) return null;

    if (!forceRefresh && fleetCache && Date.now() - fleetCache.ts < FLEET_CACHE_TTL_MS) {
        return fleetCache.data;
    }

    const { token, domainUuid } = await fmc.authenticate();
    const base = getFmcBaseUrl();
    const headers = { "X-auth-access-token": token, Accept: "application/json" };

    const [devRes, haRes, alertRes] = await Promise.all([
        axios.get(`${base}/api/fmc_config/v1/domain/${domainUuid}/devices/devicerecords?expanded=true&limit=100`, {
            httpsAgent, headers, timeout: 15000
        }),
        axios.get(`${base}/api/fmc_config/v1/domain/${domainUuid}/devicehapairs/ftddevicehapairs?expanded=true&limit=50`, {
            httpsAgent, headers, timeout: 15000
        }).catch(() => ({ data: { items: [] } })),
        axios.get(`${base}/api/fmc_config/v1/domain/${domainUuid}/health/alerts?limit=100`, {
            httpsAgent, headers, timeout: 15000
        }).catch(() => ({ data: { items: [] } }))
    ]);

    const rawDevices: any[] = devRes.data?.items || [];
    const rawHaPairs: any[] = haRes.data?.items || [];
    const rawAlerts: any[] = alertRes.data?.items || [];

    // Index HA membership by device ID
    const haByDevice = new Map<string, { pairName: string; role: string; state: string }>();
    const haPairs: FtdHaPairSummary[] = rawHaPairs.map((p: any) => {
        const meta = p.metadata || {};
        const primaryId = p.primary?.id || null;
        const secondaryId = p.secondary?.id || null;
        const primaryStatus = String(meta.primaryStatus || "ACTIVE");
        const secondaryStatus = String(meta.secondaryStatus || "STANDBY");
        if (primaryId) haByDevice.set(primaryId, { pairName: p.name, role: "Primary", state: primaryStatus });
        if (secondaryId) haByDevice.set(secondaryId, { pairName: p.name, role: "Secondary", state: secondaryStatus });
        return {
            id: String(p.id),
            name: String(p.name || "HA Pair"),
            primaryId,
            primaryName: String(p.primary?.name || "Primary"),
            primaryStatus,
            secondaryId,
            secondaryName: String(p.secondary?.name || "Secondary"),
            secondaryStatus,
            encryptionEnabled: Boolean(p.ftdHABootstrap?.isEncryptionEnabled),
            failoverLinkIp: p.ftdHABootstrap?.lanFailover?.activeIP || null
        };
    });

    const devNameById = new Map<string, string>();
    const devices: FtdDeviceSummary[] = rawDevices.map((d: any) => {
        const meta = d.metadata || {};
        const haInfo = haByDevice.get(d.id);
        const name = String(d.name || d.hostName || d.id);
        devNameById.set(String(d.id), name);
        return {
            id: String(d.id),
            name,
            hostName: String(d.hostName || ""),
            model: String(d.model || "Cisco FTD"),
            swVersion: String(d.sw_version || "—"),
            healthStatus: String(d.healthStatus || "unknown").toLowerCase(),
            deploymentStatus: String(d.deploymentStatus || "UNKNOWN"),
            serial: meta.deviceSerialNumber ? String(meta.deviceSerialNumber) : null,
            snortVersion: meta.snortVersion ? String(meta.snortVersion) : null,
            vdbVersion: meta.vdbVersion ? String(meta.vdbVersion) : null,
            lspVersion: meta.lspVersion ? String(meta.lspVersion) : null,
            haPairName: haInfo?.pairName || null,
            haRole: haInfo?.role || null,
            haState: haInfo?.state || null
        };
    }).sort((a, b) => a.name.localeCompare(b.name));

    const alerts: FmcHealthAlertItem[] = rawAlerts.map((a: any, idx: number) => {
        const uuid = String(a.deviceUUID || "0");
        const tsNum = Number(a.timestamp || 0);
        const iso = tsNum > 0 ? new Date(tsNum > 1e11 ? tsNum : tsNum * 1000).toISOString() : new Date().toISOString();
        return {
            id: `${uuid}-${a.moduleUUID || idx}-${tsNum}`,
            deviceUUID: uuid,
            deviceName: uuid === "0" ? "FMC Manager" : (devNameById.get(uuid) || uuid),
            moduleID: String(a.moduleID || "HEALTH"),
            status: String(a.status || "UNKNOWN").toUpperCase(),
            details: String(a.details || "—"),
            timestamp: iso,
            rawParams: a.params ? String(a.params) : null
        };
    }).sort((a, b) => b.timestamp.localeCompare(a.timestamp));

    const healthyDevices = devices.filter(d => d.healthStatus === "green").length;
    const warningDevices = devices.filter(d => d.healthStatus === "yellow").length;
    const criticalDevices = devices.filter(d => d.healthStatus === "red" || d.healthStatus === "critical").length;
    const pendingDeploy = devices.filter(d => d.deploymentStatus.toUpperCase() !== "DEPLOYED").length;
    const activeNonGreenAlerts = alerts.filter(a => a.status !== "GREEN" && a.status !== "RECOVERED" && a.status !== "NORMAL").length;

    const data: FmcFleetOverview = {
        configured: true,
        fetchedAt: new Date().toISOString(),
        fmcHost: base.replace(/^https?:\/\//i, ""),
        summary: {
            totalDevices: devices.length,
            healthyDevices,
            warningDevices,
            criticalDevices,
            pendingDeploy,
            haPairCount: haPairs.length,
            activeNonGreenAlerts
        },
        haPairs,
        devices,
        alerts
    };

    fleetCache = { ts: Date.now(), data };
    return data;
}

const ALLOWED_OP_COMMANDS = new Set([
    "show interface",
    "show failover",
    "show route",
    "show arp",
    "show version",
    "show asp drop",
    "packet-tracer"
]);

export async function runFtdOperationalCommand(deviceId: string, command: string, parameters = ""): Promise<string> {
    if (!/^[0-9a-f-]{20,64}$/i.test(deviceId)) {
        throw new Error("Invalid FTD device UUID.");
    }
    const cleanCmd = command.trim().toLowerCase();
    if (!ALLOWED_OP_COMMANDS.has(cleanCmd)) {
        throw new Error(`Command "${command}" is not in the read-only operational allowlist.`);
    }
    // Strip any shell/pipe metacharacters
    const cleanParams = parameters.replace(/[;|&`$<>]/g, "").trim();

    const fmc = new FmcClient();
    const { token, domainUuid } = await fmc.authenticate();
    const base = getFmcBaseUrl();
    const res = await axios.get(
        `${base}/api/fmc_config/v1/domain/${domainUuid}/devices/devicerecords/${deviceId}/operational/commands`,
        {
            httpsAgent,
            headers: { "X-auth-access-token": token, Accept: "application/json" },
            params: cleanParams ? { command: cleanCmd, parameters: cleanParams } : { command: cleanCmd },
            timeout: 20000
        }
    );

    const items = res.data?.items;
    if (Array.isArray(items) && items.length > 0 && items[0]?.commandOutput !== undefined) {
        return String(items[0].commandOutput);
    }
    if (res.data?.commandOutput !== undefined) {
        return String(res.data.commandOutput);
    }
    return JSON.stringify(res.data, null, 2);
}

export interface FtdPacketTracerInput {
    deviceId: string;
    inputInterface: string;
    protocol: "tcp" | "udp" | "icmp";
    srcIp: string;
    srcPort?: number;
    dstIp: string;
    dstPort?: number;
}

export async function runFtdPacketTracer(input: FtdPacketTracerInput) {
    const ipv4Re = /^(?:\d{1,3}\.){3}\d{1,3}$/;
    if (!ipv4Re.test(input.srcIp.trim())) throw new Error("Valid IPv4 Source IP is required.");
    if (!ipv4Re.test(input.dstIp.trim())) throw new Error("Valid IPv4 Destination IP is required.");
    const intf = input.inputInterface.trim().replace(/[^a-zA-Z0-9._-]/g, "");
    if (!intf) throw new Error("Input interface name is required (e.g. inside, outside).");

    const proto = input.protocol === "udp" ? "udp" : input.protocol === "icmp" ? "icmp" : "tcp";
    let params = "";
    if (proto === "icmp") {
        params = `input ${intf} icmp ${input.srcIp.trim()} 8 0 ${input.dstIp.trim()}`;
    } else {
        const sp = Number(input.srcPort || 54321);
        const dp = Number(input.dstPort || 443);
        if (!Number.isInteger(sp) || sp < 1 || sp > 65535) throw new Error("Source port must be 1-65535.");
        if (!Number.isInteger(dp) || dp < 1 || dp > 65535) throw new Error("Destination port must be 1-65535.");
        params = `input ${intf} ${proto} ${input.srcIp.trim()} ${sp} ${input.dstIp.trim()} ${dp}`;
    }

    const rawOutput = await runFtdOperationalCommand(input.deviceId, "packet-tracer", params);
    const actionMatch = rawOutput.match(/Action:\s*(allow|drop)/i);
    const dropReasonMatch = rawOutput.match(/Drop-reason:\s*(.+)/i);
    const phaseMatches = Array.from(rawOutput.matchAll(/Phase:\s*(\d+)\s*\nType:\s*([^\n]+)\s*\nSubtype:\s*([^\n]*)\s*\nResult:\s*([^\n]+)/gi));

    return {
        command: `packet-tracer ${params}`,
        action: actionMatch ? actionMatch[1].toUpperCase() : "UNKNOWN",
        dropReason: dropReasonMatch ? dropReasonMatch[1].trim() : null,
        phases: phaseMatches.map(m => ({
            phase: Number(m[1]),
            type: m[2].trim(),
            subtype: m[3].trim(),
            result: m[4].trim()
        })),
        rawOutput
    };
}

export async function queryFmcGraylogStream(
    streamKey: "audit" | "kel3140" | "wdc4110",
    rangeSeconds: number,
    q = "",
    limit = 400
) {
    const cfg = getPrimaryGraylogConfig();
    if (!cfg) return { configured: false, totalResults: 0, rows: [] as any[] };
    const streamId = GRAYLOG_STREAMS[streamKey];
    const query = q.trim() ? `"${q.trim().replace(/"/g, '\\"')}"` : "*";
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
        timeout: 15000
    });
    const msgs = Array.isArray(res.data?.messages) ? res.data.messages.map((m: any) => m.message || {}) : [];
    return {
        configured: true,
        totalResults: Number(res.data?.total_results ?? msgs.length),
        rows: msgs.map((m: any, idx: number) => ({
            id: `${m.timestamp || idx}-${idx}`,
            timestamp: String(m.timestamp || ""),
            source: String(m.source || streamKey),
            level: m.level ?? null,
            message: String(m.message || "")
        }))
    };
}
