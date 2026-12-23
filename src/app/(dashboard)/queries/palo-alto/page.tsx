"use client";

import React, { useState, useEffect, useCallback, useMemo } from "react";
import {
    Flame, RefreshCw, Download, Search, ShieldAlert, Server, Activity,
    ArrowUpRight, ArrowDownLeft, Network, Filter, X, AlertTriangle, CheckCircle2, Ban, Lock, Play
} from "lucide-react";
import { PaginationControls } from "@/components/common/PaginationControls";
import {
    EntityEnrichmentDrawer,
    EntityHoverTrigger,
    type EntityDrawerTarget
} from "@/components/enrichment/EntityEnrichmentDrawer";
import {
    PaloLiveHealthBanner,
    PaloIpsecTunnelsTab,
    PaloPolicyTesterTab
} from "@/components/palo-alto/PaloLivePanels";

type TabKey = "traffic" | "ipsec" | "policy" | "threats" | "system";
type WindowKey = "15m" | "1h" | "24h";

interface InterfaceMetric {
    name: string;
    zones: string[];
    ingressBytes: number;
    egressBytes: number;
    totalBytes: number;
    packets: number;
    sessions: number;
    denies: number;
    estMbps: number;
    estIngressMbps: number;
    estEgressMbps: number;
    utilPct: number;
    linkCapacityMbps: number;
}

interface TopTalker {
    ip: string;
    zone: string;
    bytesSent: number;
    bytesReceived: number;
    totalBytes: number;
    sessions: number;
    denies: number;
    site: string | null;
    macAddress: string | null;
}

interface TopRule {
    rule: string;
    allow: number;
    deny: number;
    totalBytes: number;
}

interface TrafficRow {
    id: string;
    timestamp: string;
    firewall: string;
    action: string;
    rule: string;
    app: string;
    protocol: string;
    srcIp: string;
    srcPort: number | string | null;
    srcZone: string;
    natSrcIp: string | null;
    dstIp: string;
    dstPort: number | string | null;
    dstZone: string;
    ingressIntf: string;
    egressIntf: string;
    bytesSent: number;
    bytesReceived: number;
    totalBytes: number;
    packets: number;
}

interface ThreatRow {
    id: string;
    timestamp: string;
    firewall: string;
    threat: string;
    threatType: string;
    severity: string;
    action: string;
    direction: string;
    app: string;
    rule: string;
    srcIp: string;
    srcPort: number | string | null;
    srcZone: string;
    dstIp: string;
    dstPort: number | string | null;
    dstZone: string;
    ingressIntf: string;
    egressIntf: string;
}

interface SystemAlertRow {
    key: string;
    firewall: string;
    subtype: string;
    eventId: string;
    severity: string;
    description: string;
    count: number;
    firstSeen: string;
    lastSeen: string;
}

function formatBytes(bytes: number): string {
    if (!bytes || bytes <= 0) return "0 B";
    const units = ["B", "KB", "MB", "GB", "TB"];
    let val = bytes;
    let idx = 0;
    while (val >= 1024 && idx < units.length - 1) {
        val /= 1024;
        idx++;
    }
    return `${val >= 100 ? val.toFixed(0) : val >= 10 ? val.toFixed(1) : val.toFixed(2)} ${units[idx]}`;
}

function formatTs(ts: string): string {
    if (!ts) return "—";
    const d = new Date(ts);
    if (isNaN(d.getTime())) return ts;
    return d.toLocaleString("en-US", {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit"
    });
}

function formatSpan(sec: number): string {
    if (!sec || sec < 60) return `${Math.max(1, Math.round(sec || 0))}s`;
    if (sec < 3600) return `${(sec / 60).toFixed(1)}m`;
    return `${(sec / 3600).toFixed(1)}h`;
}

function csvSafe(val: unknown): string {
    const raw = val === null || val === undefined ? "" : String(val);
    const neutralized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
    return `"${neutralized.replace(/"/g, '""')}"`;
}

function severityBadgeClass(sev?: string | null): string {
    switch (String(sev || "informational").toLowerCase()) {
        case "critical":
            return "bg-rose-500/20 text-rose-300 border-rose-500/40";
        case "high":
            return "bg-orange-500/20 text-orange-300 border-orange-500/40";
        case "medium":
            return "bg-amber-500/20 text-amber-300 border-amber-500/40";
        case "low":
            return "bg-sky-500/20 text-sky-300 border-sky-500/40";
        default:
            return "bg-slate-500/20 text-slate-300 border-slate-500/30";
    }
}

export default function CapePaloAltoPage() {
    const [tab, setTab] = useState<TabKey>("traffic");
    const [windowKey, setWindowKey] = useState<WindowKey>("1h");
    const [searchInput, setSearchInput] = useState("");
    const [activeSearch, setActiveSearch] = useState("");
    const [selectedIntf, setSelectedIntf] = useState("");
    const [selectedZone, setSelectedZone] = useState("");
    const [selectedAction, setSelectedAction] = useState("");

    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [data, setData] = useState<any>(null);
    const [liveOverview, setLiveOverview] = useState<any>(null);
    const [liveLoading, setLiveLoading] = useState(false);

    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(50);
    const [drawerTarget, setDrawerTarget] = useState<EntityDrawerTarget | null>(null);

    const fetchLiveOverview = useCallback(async (force = false) => {
        setLiveLoading(true);
        try {
            const res = await fetch(`/api/palo-alto?tab=live${force ? "&refresh=1" : ""}`, { cache: "no-store" });
            if (res.ok) {
                const json = await res.json();
                if (json?.configured) setLiveOverview(json);
            }
        } catch {
            // Non-fatal: Graylog tabs still work without XML API
        } finally {
            setLiveLoading(false);
        }
    }, []);

    useEffect(() => {
        fetchLiveOverview(false);
    }, [fetchLiveOverview]);

    const fetchData = useCallback(async (opts?: { isExport?: boolean; force?: boolean }) => {
        if (tab === "policy") {
            setLoading(false);
            return null;
        }
        setLoading(true);
        setError(null);
        try {
            const params = new URLSearchParams({
                tab,
                window: windowKey
            });
            if (activeSearch && tab !== "ipsec") params.set("q", activeSearch);
            if (selectedIntf && tab !== "ipsec") params.set("interface", selectedIntf);
            if (selectedZone && tab !== "ipsec") params.set("zone", selectedZone);
            if (selectedAction && tab === "traffic") params.set("action", selectedAction);
            if (opts?.isExport) params.set("export", "1");
            if (opts?.force) params.set("refresh", "1");

            const res = await fetch(`/api/palo-alto?${params.toString()}`, { cache: "no-store" });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`);
            setData(json);
            setPage(1);
            return json;
        } catch (err: any) {
            setError(err.message || "Failed to load Cape Palo Alto telemetry");
            return null;
        } finally {
            setLoading(false);
        }
    }, [tab, windowKey, activeSearch, selectedIntf, selectedZone, selectedAction]);

    useEffect(() => {
        fetchData();
    }, [fetchData]);

    const handleTabChange = (nextTab: TabKey) => {
        if (nextTab === tab) return;
        setLoading(true);
        setData(null);
        setError(null);
        setPage(1);
        setTab(nextTab);
    };

    const handleSearchSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        setActiveSearch(searchInput.trim());
    };

    const handleClearFilters = () => {
        setSearchInput("");
        setActiveSearch("");
        setSelectedIntf("");
        setSelectedZone("");
        setSelectedAction("");
    };

    const activeData = data?.tab === tab ? data : null;
    const isTabLoading = loading || (!activeData && !error);
    const rows: any[] = useMemo(() => (Array.isArray(activeData?.rows) ? activeData.rows : []), [activeData]);
    const paginatedRows = useMemo(() => {
        const start = (page - 1) * pageSize;
        return rows.slice(start, start + pageSize);
    }, [rows, page, pageSize]);

    const handleExportCsv = async () => {
        if (!rows.length) return;
        let headers: string[] = [];
        let lines: string[][] = [];

        if (tab === "traffic") {
            headers = [
                "Timestamp", "Firewall", "Action", "Rule", "App", "Protocol",
                "Source IP", "Source Port", "Source Zone", "NAT Source IP",
                "Dest IP", "Dest Port", "Dest Zone", "Ingress Interface", "Egress Interface",
                "Bytes Sent", "Bytes Received", "Total Bytes", "Packets"
            ];
            lines = (rows as TrafficRow[]).map(r => [
                r.timestamp, r.firewall, r.action, r.rule, r.app, r.protocol,
                r.srcIp, String(r.srcPort ?? ""), r.srcZone, r.natSrcIp || "",
                r.dstIp, String(r.dstPort ?? ""), r.dstZone, r.ingressIntf, r.egressIntf,
                String(r.bytesSent), String(r.bytesReceived), String(r.totalBytes), String(r.packets)
            ]);
        } else if (tab === "threats") {
            headers = [
                "Timestamp", "Firewall", "Severity", "Threat", "Type", "Action",
                "Rule", "App", "Source IP", "Source Zone", "Dest IP", "Dest Port", "Dest Zone",
                "Ingress Interface", "Egress Interface"
            ];
            lines = (rows as ThreatRow[]).map(r => [
                r.timestamp, r.firewall, r.severity, r.threat, r.threatType, r.action,
                r.rule, r.app, r.srcIp, r.srcZone, r.dstIp, String(r.dstPort ?? ""), r.dstZone,
                r.ingressIntf, r.egressIntf
            ]);
        } else {
            headers = ["Firewall", "Subtype", "Event ID", "Severity", "Count", "First Seen", "Last Seen", "Description"];
            lines = (rows as SystemAlertRow[]).map(r => [
                r.firewall, r.subtype, r.eventId, r.severity, String(r.count),
                r.firstSeen, r.lastSeen, r.description
            ]);
        }

        const csvContent = [headers.map(csvSafe).join(","), ...lines.map(l => l.map(csvSafe).join(","))].join("\r\n");
        const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `cape-palo-alto-${tab}-${windowKey}-${new Date().toISOString().slice(0, 10)}.csv`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);

        // Record export audit event
        fetch(`/api/palo-alto?tab=${tab}&window=${windowKey}&export=1${activeSearch ? `&q=${encodeURIComponent(activeSearch)}` : ""}`).catch(() => {});
    };

    const hwIntfMap = useMemo(() => {
        const mp = new Map<string, any>();
        for (const i of (liveOverview?.interfaces || [])) {
            if (i?.name) mp.set(i.name, i);
        }
        return mp;
    }, [liveOverview]);

    const interfaces: InterfaceMetric[] = activeData?.interfaces || [];
    const topTalkers: TopTalker[] = activeData?.topTalkers || [];
    const topRules: TopRule[] = activeData?.topRules || [];
    const zones: string[] = activeData?.zones || [];
    const hasActiveFilter = Boolean(activeSearch || selectedIntf || selectedZone || selectedAction);

    return (
        <div className="space-y-5 pb-12">
            {/* Header */}
            <div className="glass-panel p-5 rounded-xl border border-slate-800/80 flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-3.5">
                    <div className="w-11 h-11 rounded-xl bg-orange-500/15 border border-orange-500/30 flex items-center justify-center text-orange-400">
                        <Flame size={22} />
                    </div>
                    <div>
                        <div className="flex items-center gap-2.5">
                            <h1 className="text-xl font-bold text-slate-100 tracking-tight">Cape Palo Alto Firewalls</h1>
                            <span className="px-2 py-0.5 text-[11px] font-semibold rounded-full bg-orange-500/15 text-orange-300 border border-orange-500/30">
                                PA-3020 HA Pair
                            </span>
                        </div>
                        <p className="text-xs text-slate-400 mt-0.5">
                            Live interface utilization estimates, traffic sessions, IPS threats, and HA system alerts from Primary Graylog.
                        </p>
                    </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                    <div className="flex items-center rounded-lg bg-slate-900/90 border border-slate-700/80 p-0.5">
                        {(["15m", "1h", "24h"] as WindowKey[]).map(w => (
                            <button
                                key={w}
                                onClick={() => setWindowKey(w)}
                                className={`px-3 py-1.5 text-xs font-semibold rounded-md transition ${
                                    windowKey === w
                                        ? "bg-orange-500/20 text-orange-300 border border-orange-500/40"
                                        : "text-slate-400 hover:text-slate-200"
                                }`}
                            >
                                {w.toUpperCase()}
                            </button>
                        ))}
                    </div>

                    <button
                        onClick={handleExportCsv}
                        disabled={loading || rows.length === 0}
                        className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 flex items-center gap-1.5 disabled:opacity-40 transition"
                    >
                        <Download size={14} />
                        Export CSV
                    </button>

                    <button
                        onClick={() => { fetchData({ force: true }); fetchLiveOverview(true); }}
                        disabled={loading}
                        className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-orange-600 hover:bg-orange-500 text-white flex items-center gap-1.5 disabled:opacity-50 transition"
                    >
                        <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
                        Refresh
                    </button>
                </div>
            </div>

            {/* Live PA-3020 XML API HA & Dataplane Health Strip */}
            <PaloLiveHealthBanner
                live={liveOverview}
                loading={liveLoading}
                onRefresh={() => fetchLiveOverview(true)}
            />

            {/* Tabs & Search Bar */}
            <div className="glass-panel p-4 rounded-xl border border-slate-800/80 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2">
                        <button
                            onClick={() => handleTabChange("traffic")}
                            className={`px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-2 border transition cursor-pointer ${
                                tab === "traffic"
                                    ? "bg-orange-500/15 text-orange-300 border-orange-500/40"
                                    : "bg-slate-900/60 text-slate-400 border-slate-800 hover:text-slate-200"
                            }`}
                        >
                            <Activity size={15} />
                            Traffic &amp; Interfaces
                        </button>
                        <button
                            onClick={() => handleTabChange("ipsec")}
                            className={`px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-2 border transition cursor-pointer ${
                                tab === "ipsec"
                                    ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/40"
                                    : "bg-slate-900/60 text-slate-400 border-slate-800 hover:text-slate-200"
                            }`}
                        >
                            <Lock size={15} />
                            IPsec S2S Tunnels
                        </button>
                        <button
                            onClick={() => handleTabChange("policy")}
                            className={`px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-2 border transition cursor-pointer ${
                                tab === "policy"
                                    ? "bg-sky-500/15 text-sky-300 border-sky-500/40"
                                    : "bg-slate-900/60 text-slate-400 border-slate-800 hover:text-slate-200"
                            }`}
                        >
                            <Play size={15} />
                            Policy Match Tester
                        </button>
                        <button
                            onClick={() => handleTabChange("threats")}
                            className={`px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-2 border transition cursor-pointer ${
                                tab === "threats"
                                    ? "bg-rose-500/15 text-rose-300 border-rose-500/40"
                                    : "bg-slate-900/60 text-slate-400 border-slate-800 hover:text-slate-200"
                            }`}
                        >
                            <ShieldAlert size={15} />
                            Threats &amp; IPS
                        </button>
                        <button
                            onClick={() => handleTabChange("system")}
                            className={`px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-2 border transition cursor-pointer ${
                                tab === "system"
                                    ? "bg-amber-500/15 text-amber-300 border-amber-500/40"
                                    : "bg-slate-900/60 text-slate-400 border-slate-800 hover:text-slate-200"
                            }`}
                        >
                            <Server size={15} />
                            System &amp; HA Alerts
                        </button>
                    </div>

                    {activeData?.totalEvents !== undefined && (
                        <div className="text-xs text-slate-400">
                            <span className="text-slate-200 font-semibold">{Number(activeData.totalEvents).toLocaleString()}</span> total events in {windowKey.toUpperCase()}
                            {tab === "traffic" && activeData.sampledSessions ? (
                                <span>
                                    {" "}· sampled <span className="text-slate-200 font-semibold">{Number(activeData.sampledSessions).toLocaleString()}</span> sessions
                                    {activeData.observedSpanSec ? ` (span ${formatSpan(activeData.observedSpanSec)})` : ""}
                                </span>
                            ) : null}
                        </div>
                    )}
                </div>

                {/* Search & Dropdown Filters (Graylog tabs only) */}
                {tab !== "ipsec" && tab !== "policy" && (
                <form onSubmit={handleSearchSubmit} className="flex flex-wrap items-center gap-2.5">
                    <div className="relative flex-1 min-w-[240px]">
                        <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                        <input
                            type="text"
                            value={searchInput}
                            onChange={e => setSearchInput(e.target.value)}
                            placeholder={
                                tab === "traffic"
                                    ? "Search IP, NAT IP, security rule, app, or port (press Enter)..."
                                    : tab === "threats"
                                        ? "Search IP, threat signature, rule, or app..."
                                        : "Search firewall, event ID, subtype, or alert text..."
                            }
                            className="w-full pl-9 pr-3 py-2 text-xs rounded-lg bg-slate-950/90 border border-slate-700/80 text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-orange-500/60"
                        />
                    </div>

                    {tab === "traffic" && (
                        <>
                            <select
                                value={selectedZone}
                                onChange={e => setSelectedZone(e.target.value)}
                                className="px-3 py-2 text-xs rounded-lg bg-slate-950/90 border border-slate-700/80 text-slate-200 focus:outline-none focus:border-orange-500/60"
                            >
                                <option value="">All Zones</option>
                                {zones.map(z => (
                                    <option key={z} value={z}>{z}</option>
                                ))}
                            </select>

                            <select
                                value={selectedAction}
                                onChange={e => setSelectedAction(e.target.value)}
                                className="px-3 py-2 text-xs rounded-lg bg-slate-950/90 border border-slate-700/80 text-slate-200 focus:outline-none focus:border-orange-500/60"
                            >
                                <option value="">Allow &amp; Deny</option>
                                <option value="allow">Allow Only</option>
                                <option value="deny">Deny Only</option>
                            </select>
                        </>
                    )}

                    <button
                        type="submit"
                        className="px-3.5 py-2 rounded-lg text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 transition"
                    >
                        Query
                    </button>

                    {hasActiveFilter && (
                        <button
                            type="button"
                            onClick={handleClearFilters}
                            className="px-3 py-2 rounded-lg text-xs font-semibold bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/30 flex items-center gap-1 transition"
                        >
                            <X size={13} />
                            Clear
                        </button>
                    )}
                </form>
                )}

                {selectedIntf && (
                    <div className="flex items-center gap-2 text-xs">
                        <span className="text-slate-400 flex items-center gap-1"><Filter size={12} /> Filtered to interface:</span>
                        <span className="px-2.5 py-0.5 rounded-full bg-orange-500/20 text-orange-300 border border-orange-500/40 font-mono font-semibold flex items-center gap-1.5">
                            {selectedIntf}
                            <button onClick={() => setSelectedIntf("")} className="hover:text-white"><X size={12} /></button>
                        </span>
                    </div>
                )}
            </div>

            {error && (
                <div className="p-4 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs flex items-center gap-2">
                    <AlertTriangle size={16} className="shrink-0" />
                    <span>{error}</span>
                </div>
            )}

            {/* ================= TRAFFIC & INTERFACES TAB ================= */}
            {tab === "traffic" && (
                <>
                    {/* Summary KPI Row */}
                    {activeData?.summary && (
                        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                            <div className="glass-panel p-4 rounded-xl border border-slate-800/80">
                                <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Est. Aggregate Throughput</div>
                                <div className="text-2xl font-bold text-orange-300 mt-1">{activeData.summary.estTotalMbps} <span className="text-sm font-normal text-slate-400">Mbps</span></div>
                                <div className="text-[11px] text-slate-500 mt-1">
                                    Volume: {formatBytes(activeData.summary.totalBytes)} over {formatSpan(activeData.observedSpanSec)}
                                </div>
                            </div>

                            <div className="glass-panel p-4 rounded-xl border border-slate-800/80">
                                <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Active Interfaces</div>
                                <div className="text-2xl font-bold text-slate-100 mt-1">{interfaces.length}</div>
                                <div className="text-[11px] text-slate-500 mt-1">
                                    Click any interface card below to filter
                                </div>
                            </div>

                            <div className="glass-panel p-4 rounded-xl border border-slate-800/80">
                                <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Allowed Sessions</div>
                                <div className="text-2xl font-bold text-emerald-400 mt-1">{Number(activeData.summary.allowCount || 0).toLocaleString()}</div>
                                <div className="text-[11px] text-slate-500 mt-1">
                                    {activeData.sampledSessions ? `${Math.round((activeData.summary.allowCount / activeData.sampledSessions) * 100)}% of sampled traffic` : "—"}
                                </div>
                            </div>

                            <div className="glass-panel p-4 rounded-xl border border-slate-800/80">
                                <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Denied / Dropped</div>
                                <div className="text-2xl font-bold text-rose-400 mt-1">{Number(activeData.summary.denyCount || 0).toLocaleString()}</div>
                                <div className="text-[11px] text-slate-500 mt-1">
                                    {activeData.sampledSessions ? `${Math.round((activeData.summary.denyCount / activeData.sampledSessions) * 100)}% of sampled traffic` : "—"}
                                </div>
                            </div>
                        </div>
                    )}

                    {/* Interface Utilization Grid */}
                    {interfaces.length > 0 && (
                        <div className="glass-panel p-4 rounded-xl border border-slate-800/80 space-y-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-2">
                                    <Network size={16} className="text-orange-400" />
                                    <h2 className="text-sm font-semibold text-slate-100">Interface Throughput &amp; Utilization (1 Gbps Capacity)</h2>
                                </div>
                                <span className="text-[11px] text-slate-400">
                                    Estimated from PAN-OS session byte counters across observed span ({formatSpan(data?.observedSpanSec || 0)})
                                </span>
                            </div>

                            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
                                {interfaces.map(intf => {
                                    const isSelected = selectedIntf === intf.name;
                                    const barColor =
                                        intf.utilPct >= 75 ? "bg-rose-500" :
                                        intf.utilPct >= 40 ? "bg-amber-400" :
                                        "bg-emerald-400";
                                    return (
                                        <button
                                            key={intf.name}
                                            type="button"
                                            onClick={() => setSelectedIntf(isSelected ? "" : intf.name)}
                                            className={`text-left p-3.5 rounded-xl border transition ${
                                                isSelected
                                                    ? "bg-orange-500/15 border-orange-500/60 ring-1 ring-orange-500/40"
                                                    : "bg-slate-900/70 border-slate-800 hover:border-slate-600"
                                            }`}
                                        >
                                            <div className="flex items-start justify-between gap-2">
                                                <div>
                                                    <div className="flex items-center gap-2">
                                                        <span className="font-mono text-sm font-bold text-slate-100">{intf.name}</span>
                                                        {hwIntfMap.get(intf.name) && (
                                                            <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold uppercase border ${
                                                                hwIntfMap.get(intf.name).state === "up"
                                                                    ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/35"
                                                                    : "bg-rose-500/15 text-rose-300 border-rose-500/35"
                                                            }`}>
                                                                {hwIntfMap.get(intf.name).state}
                                                                {hwIntfMap.get(intf.name).speed && hwIntfMap.get(intf.name).speed !== "logical" ? ` ${hwIntfMap.get(intf.name).speed}M` : ""}
                                                            </span>
                                                        )}
                                                    </div>
                                                    {hwIntfMap.get(intf.name)?.ip && (
                                                        <div className="text-[10px] font-mono text-slate-400 mt-0.5">{hwIntfMap.get(intf.name).ip}</div>
                                                    )}
                                                    <div className="flex flex-wrap gap-1 mt-1">
                                                        {intf.zones.map(z => (
                                                            <span key={z} className="px-1.5 py-0.5 text-[10px] font-medium rounded bg-slate-800 text-slate-300 border border-slate-700/80">
                                                                {z}
                                                            </span>
                                                        ))}
                                                    </div>
                                                </div>
                                                <div className="text-right">
                                                    <div className="text-base font-bold text-orange-300 font-mono">{intf.estMbps} <span className="text-[11px] text-slate-400 font-sans">Mbps</span></div>
                                                    <div className="text-[11px] text-slate-400">{intf.utilPct}% of 1G</div>
                                                </div>
                                            </div>

                                            {/* Utilization Progress Bar */}
                                            <div className="mt-2.5 h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
                                                <div
                                                    className={`h-full rounded-full ${barColor} transition-all`}
                                                    style={{ width: `${Math.max(2, Math.min(100, intf.utilPct))}%` }}
                                                />
                                            </div>

                                            {/* In/Out + Session Stats */}
                                            <div className="mt-2.5 flex items-center justify-between text-[11px] text-slate-400">
                                                <div className="flex items-center gap-2.5">
                                                    <span className="flex items-center gap-0.5 text-cyan-300">
                                                        <ArrowDownLeft size={12} /> {intf.estIngressMbps}M
                                                    </span>
                                                    <span className="flex items-center gap-0.5 text-violet-300">
                                                        <ArrowUpRight size={12} /> {intf.estEgressMbps}M
                                                    </span>
                                                </div>
                                                <div className="flex items-center gap-2">
                                                    <span>{formatBytes(intf.totalBytes)}</span>
                                                    <span>·</span>
                                                    <span>{intf.sessions.toLocaleString()} sess</span>
                                                    {intf.denies > 0 && (
                                                        <span className="text-rose-400 font-semibold">{intf.denies} deny</span>
                                                    )}
                                                </div>
                                            </div>
                                        </button>
                                    );
                                })}
                            </div>
                        </div>
                    )}

                    {/* Top Talkers & Top Rules 2-Column Strip */}
                    {(topTalkers.length > 0 || topRules.length > 0) && (
                        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                            {/* Top Talkers */}
                            <div className="glass-panel p-4 rounded-xl border border-slate-800/80">
                                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-3">
                                    Top Source Talkers (by Volume)
                                </h3>
                                <div className="space-y-1.5">
                                    {topTalkers.slice(0, 8).map(t => (
                                        <div key={t.ip} className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-slate-900/60 border border-slate-800/70 text-xs">
                                            <div className="flex items-center gap-2 min-w-0">
                                                <EntityHoverTrigger ip={t.ip} mac={t.macAddress || undefined} onOpenDrawer={setDrawerTarget}>
                                                    <span className="font-mono text-sky-300 hover:underline">{t.ip}</span>
                                                </EntityHoverTrigger>
                                                <span className="px-1.5 py-0.5 text-[10px] rounded bg-slate-800 text-slate-400">{t.zone}</span>
                                                {t.site && (
                                                    <span className="px-1.5 py-0.5 text-[10px] rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/30 font-semibold">
                                                        {t.site}
                                                    </span>
                                                )}
                                            </div>
                                            <div className="flex items-center gap-3 shrink-0 font-mono text-[11px]">
                                                <span className="text-slate-200 font-semibold">{formatBytes(t.totalBytes)}</span>
                                                <span className="text-slate-500">{t.sessions} sess</span>
                                                <button
                                                    type="button"
                                                    onClick={() => { setSearchInput(t.ip); setActiveSearch(t.ip); }}
                                                    className="text-[10px] font-sans px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300"
                                                >
                                                    Filter
                                                </button>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            </div>

                            {/* Top Security Rules */}
                            <div className="glass-panel p-4 rounded-xl border border-slate-800/80">
                                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-3">
                                    Top Security Rules Hit
                                </h3>
                                <div className="space-y-1.5">
                                    {topRules.slice(0, 8).map(r => (
                                        <button
                                            key={r.rule}
                                            type="button"
                                            onClick={() => { setSearchInput(r.rule); setActiveSearch(r.rule); }}
                                            className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-slate-900/60 hover:bg-slate-800/80 border border-slate-800/70 text-xs transition"
                                        >
                                            <span className="font-mono text-slate-200 truncate">{r.rule}</span>
                                            <div className="flex items-center gap-2.5 shrink-0 font-mono text-[11px]">
                                                {r.allow > 0 && <span className="text-emerald-400">{r.allow} allow</span>}
                                                {r.deny > 0 && <span className="text-rose-400">{r.deny} deny</span>}
                                                <span className="text-slate-400">{formatBytes(r.totalBytes)}</span>
                                            </div>
                                        </button>
                                    ))}
                                </div>
                            </div>
                        </div>
                    )}

                    {/* Traffic Sessions Table */}
                    <div className="glass-panel rounded-xl border border-slate-800/80 overflow-hidden">
                        <div className="p-3 border-b border-slate-800/80">
                            <PaginationControls
                                totalRecords={rows.length}
                                page={page}
                                limit={pageSize}
                                limitOptions={[25, 50, 100, 250]}
                                onPageChange={setPage}
                                onLimitChange={(n: number) => { setPageSize(n); setPage(1); }}
                                showLimitSelector={true}
                            />
                        </div>

                        <div className="overflow-x-auto">
                            <table className="w-full text-left border-collapse text-xs">
                                <thead>
                                    <tr className="border-b border-slate-800 bg-slate-900/70 text-[11px] uppercase tracking-wider text-slate-400">
                                        <th className="py-2.5 px-3">Timestamp</th>
                                        <th className="py-2.5 px-3">Action</th>
                                        <th className="py-2.5 px-3">Rule / App</th>
                                        <th className="py-2.5 px-3">Source</th>
                                        <th className="py-2.5 px-3">Destination</th>
                                        <th className="py-2.5 px-3">Interfaces</th>
                                        <th className="py-2.5 px-3 text-right">Volume</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-800/60">
                                    {isTabLoading ? (
                                        <tr>
                                            <td colSpan={7} className="py-12 text-center text-slate-400">
                                                <RefreshCw size={18} className="animate-spin inline mr-2 text-orange-400" />
                                                Querying Cape Palo Alto traffic logs...
                                            </td>
                                        </tr>
                                    ) : paginatedRows.length === 0 ? (
                                        <tr>
                                            <td colSpan={7} className="py-10 text-center text-slate-400">
                                                No matching traffic sessions found for the current filter window.
                                            </td>
                                        </tr>
                                    ) : (
                                        (paginatedRows as TrafficRow[]).map(r => {
                                            const act = String(r.action || "allow").toLowerCase();
                                            const isDeny = act.includes("deny") || act.includes("drop") || act.includes("reset");
                                            return (
                                                <tr key={r.id} className="hover:bg-slate-800/35 transition-colors">
                                                    <td className="py-2.5 px-3 font-mono text-[11px] text-slate-300 whitespace-nowrap">
                                                        <div>{formatTs(r.timestamp)}</div>
                                                        <div className="text-[10px] text-slate-500">{r.firewall}</div>
                                                    </td>
                                                    <td className="py-2.5 px-3 whitespace-nowrap">
                                                        <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                                                            isDeny
                                                                ? "bg-rose-500/15 text-rose-300 border-rose-500/30"
                                                                : "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                                                        }`}>
                                                            {isDeny ? <Ban size={10} /> : <CheckCircle2 size={10} />}
                                                            {r.action}
                                                        </span>
                                                    </td>
                                                    <td className="py-2.5 px-3">
                                                        <div className="font-mono text-slate-200 max-w-[200px] truncate" title={r.rule}>{r.rule}</div>
                                                        <div className="text-[11px] text-slate-400">{r.app} <span className="text-slate-600">({r.protocol})</span></div>
                                                    </td>
                                                    <td className="py-2.5 px-3 whitespace-nowrap">
                                                        <div className="flex items-center gap-1">
                                                            <EntityHoverTrigger ip={r.srcIp} onOpenDrawer={setDrawerTarget}>
                                                                <span className="font-mono text-sky-300 hover:underline">{r.srcIp}</span>
                                                            </EntityHoverTrigger>
                                                            {r.srcPort ? <span className="text-slate-500 font-mono">:{r.srcPort}</span> : null}
                                                        </div>
                                                        <div className="text-[10px] text-slate-400">
                                                            {r.srcZone}
                                                            {r.natSrcIp && r.natSrcIp !== r.srcIp ? <span className="text-slate-500"> · NAT {r.natSrcIp}</span> : null}
                                                        </div>
                                                    </td>
                                                    <td className="py-2.5 px-3 whitespace-nowrap">
                                                        <div className="flex items-center gap-1">
                                                            <EntityHoverTrigger ip={r.dstIp} onOpenDrawer={setDrawerTarget}>
                                                                <span className="font-mono text-amber-300 hover:underline">{r.dstIp}</span>
                                                            </EntityHoverTrigger>
                                                            {r.dstPort ? <span className="text-slate-400 font-mono">:{r.dstPort}</span> : null}
                                                        </div>
                                                        <div className="text-[10px] text-slate-400">{r.dstZone}</div>
                                                    </td>
                                                    <td className="py-2.5 px-3 font-mono text-[11px] text-slate-300 whitespace-nowrap">
                                                        <span>{r.ingressIntf || "—"}</span>
                                                        <span className="text-slate-500 mx-1">→</span>
                                                        <span>{r.egressIntf || "—"}</span>
                                                    </td>
                                                    <td className="py-2.5 px-3 text-right font-mono whitespace-nowrap">
                                                        <div className="text-slate-200 font-semibold">{formatBytes(r.totalBytes)}</div>
                                                        <div className="text-[10px] text-slate-500">{Number(r.packets ?? 0).toLocaleString()} pkts</div>
                                                    </td>
                                                </tr>
                                            );
                                        })
                                    )}
                                </tbody>
                            </table>
                        </div>

                        <div className="p-3 border-t border-slate-800/80">
                            <PaginationControls
                                totalRecords={rows.length}
                                page={page}
                                limit={pageSize}
                                limitOptions={[25, 50, 100, 250]}
                                onPageChange={setPage}
                                onLimitChange={(n: number) => { setPageSize(n); setPage(1); }}
                                showLimitSelector={true}
                            />
                        </div>
                    </div>
                </>
            )}

            {/* ================= IPSEC S2S TUNNELS TAB ================= */}
            {tab === "ipsec" && (
                <PaloIpsecTunnelsTab
                    data={activeData}
                    loading={isTabLoading}
                    onOpenDrawer={setDrawerTarget}
                />
            )}

            {/* ================= POLICY MATCH TESTER TAB ================= */}
            {tab === "policy" && (
                <PaloPolicyTesterTab
                    zones={Array.from(new Set([...zones, ...(liveOverview?.interfaces || []).map((i: any) => i.zone).filter(Boolean)])).sort()}
                />
            )}

            {/* ================= THREATS & IPS TAB ================= */}
            {tab === "threats" && (
                <>
                    {activeData?.severityCounts && (
                        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                            {(["critical", "high", "medium", "low", "informational"] as const).map(sev => (
                                <div key={sev} className="glass-panel p-3.5 rounded-xl border border-slate-800/80">
                                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">{sev}</div>
                                    <div className="text-2xl font-bold text-slate-100 mt-1">
                                        {Number(activeData.severityCounts[sev] || 0).toLocaleString()}
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}

                    {Array.isArray(activeData?.topSignatures) && activeData.topSignatures.length > 0 && (
                        <div className="glass-panel p-4 rounded-xl border border-slate-800/80">
                            <div className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2.5">Top Threat Signatures</div>
                            <div className="flex flex-wrap gap-2">
                                {activeData.topSignatures.map((s: { signature: string; count: number }) => (
                                    <button
                                        key={s.signature}
                                        type="button"
                                        onClick={() => { setSearchInput(s.signature); setActiveSearch(s.signature); }}
                                        className="px-2.5 py-1 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/30 text-xs text-rose-200 flex items-center gap-2 transition"
                                    >
                                        <span className="truncate max-w-[280px]">{s.signature}</span>
                                        <span className="px-1.5 py-0.5 rounded bg-rose-500/25 text-rose-300 font-mono text-[10px] font-bold">{s.count}</span>
                                    </button>
                                ))}
                            </div>
                        </div>
                    )}

                    <div className="glass-panel rounded-xl border border-slate-800/80 overflow-hidden">
                        <div className="p-3 border-b border-slate-800/80">
                            <PaginationControls
                                totalRecords={rows.length}
                                page={page}
                                limit={pageSize}
                                limitOptions={[25, 50, 100, 250]}
                                onPageChange={setPage}
                                onLimitChange={(n: number) => { setPageSize(n); setPage(1); }}
                                showLimitSelector={true}
                            />
                        </div>
                        <div className="overflow-x-auto">
                            <table className="w-full text-left border-collapse text-xs">
                                <thead>
                                    <tr className="border-b border-slate-800 bg-slate-900/70 text-[11px] uppercase tracking-wider text-slate-400">
                                        <th className="py-2.5 px-3">Timestamp</th>
                                        <th className="py-2.5 px-3">Severity</th>
                                        <th className="py-2.5 px-3">Threat Signature</th>
                                        <th className="py-2.5 px-3">Action</th>
                                        <th className="py-2.5 px-3">Source</th>
                                        <th className="py-2.5 px-3">Destination</th>
                                        <th className="py-2.5 px-3">Rule / App</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-800/60">
                                    {isTabLoading ? (
                                        <tr>
                                            <td colSpan={7} className="py-12 text-center text-slate-400">
                                                <RefreshCw size={18} className="animate-spin inline mr-2 text-rose-400" />
                                                Querying Cape Palo Alto threat logs...
                                            </td>
                                        </tr>
                                    ) : paginatedRows.length === 0 ? (
                                        <tr>
                                            <td colSpan={7} className="py-10 text-center text-slate-400">
                                                No threat events found in this time window.
                                            </td>
                                        </tr>
                                    ) : (
                                        (paginatedRows as ThreatRow[]).map(r => (
                                            <tr key={r.id} className="hover:bg-slate-800/35 transition-colors">
                                                <td className="py-2.5 px-3 font-mono text-[11px] text-slate-300 whitespace-nowrap">
                                                    <div>{formatTs(r.timestamp)}</div>
                                                    <div className="text-[10px] text-slate-500">{r.firewall}</div>
                                                </td>
                                                <td className="py-2.5 px-3 whitespace-nowrap">
                                                    <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase border ${severityBadgeClass(r.severity)}`}>
                                                        {r.severity}
                                                    </span>
                                                </td>
                                                <td className="py-2.5 px-3">
                                                    <div className="text-slate-100 font-medium max-w-[260px] truncate" title={r.threat}>{r.threat}</div>
                                                    <div className="text-[10px] text-slate-400">{r.threatType}{r.direction ? ` · ${r.direction}` : ""}</div>
                                                </td>
                                                <td className="py-2.5 px-3 font-mono text-[11px] text-slate-300 whitespace-nowrap">{r.action}</td>
                                                <td className="py-2.5 px-3 whitespace-nowrap">
                                                    <EntityHoverTrigger ip={r.srcIp} onOpenDrawer={setDrawerTarget}>
                                                                <span className="font-mono text-sky-300 hover:underline">{r.srcIp}</span>
                                                            </EntityHoverTrigger>
                                                    <div className="text-[10px] text-slate-400">{r.srcZone} ({r.ingressIntf})</div>
                                                </td>
                                                <td className="py-2.5 px-3 whitespace-nowrap">
                                                    <div className="flex items-center gap-1">
                                                        <EntityHoverTrigger ip={r.dstIp} onOpenDrawer={setDrawerTarget}>
                                                                <span className="font-mono text-amber-300 hover:underline">{r.dstIp}</span>
                                                            </EntityHoverTrigger>
                                                        {r.dstPort ? <span className="text-slate-400 font-mono">:{r.dstPort}</span> : null}
                                                    </div>
                                                    <div className="text-[10px] text-slate-400">{r.dstZone} ({r.egressIntf})</div>
                                                </td>
                                                <td className="py-2.5 px-3">
                                                    <div className="font-mono text-slate-200 max-w-[180px] truncate" title={r.rule}>{r.rule}</div>
                                                    <div className="text-[10px] text-slate-400">{r.app}</div>
                                                </td>
                                            </tr>
                                        ))
                                    )}
                                </tbody>
                            </table>
                        </div>
                        <div className="p-3 border-t border-slate-800/80">
                            <PaginationControls
                                totalRecords={rows.length}
                                page={page}
                                limit={pageSize}
                                limitOptions={[25, 50, 100, 250]}
                                onPageChange={setPage}
                                onLimitChange={(n: number) => { setPageSize(n); setPage(1); }}
                                showLimitSelector={true}
                            />
                        </div>
                    </div>
                </>
            )}

            {/* ================= SYSTEM & HA ALERTS TAB ================= */}
            {tab === "system" && (
                <div className="glass-panel rounded-xl border border-slate-800/80 overflow-hidden">
                    <div className="overflow-x-auto">
                        <table className="w-full text-left border-collapse text-xs">
                            <thead>
                                <tr className="border-b border-slate-800 bg-slate-900/70 text-[11px] uppercase tracking-wider text-slate-400">
                                    <th className="py-2.5 px-3">Firewall Node</th>
                                    <th className="py-2.5 px-3">Severity</th>
                                    <th className="py-2.5 px-3">Subtype / Event ID</th>
                                    <th className="py-2.5 px-3">Description</th>
                                    <th className="py-2.5 px-3 text-right">Count</th>
                                    <th className="py-2.5 px-3">Last Seen</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-800/60">
                                {isTabLoading ? (
                                    <tr>
                                        <td colSpan={6} className="py-12 text-center text-slate-400">
                                            <RefreshCw size={18} className="animate-spin inline mr-2 text-amber-400" />
                                            Querying Cape Palo Alto system logs...
                                        </td>
                                    </tr>
                                ) : rows.length === 0 ? (
                                    <tr>
                                        <td colSpan={6} className="py-10 text-center text-slate-400">
                                            No system or HA alerts found in this window.
                                        </td>
                                    </tr>
                                ) : (
                                    (rows as SystemAlertRow[]).map(r => (
                                        <tr key={r.key} className="hover:bg-slate-800/35 transition-colors">
                                            <td className="py-2.5 px-3 font-mono font-semibold text-slate-200 whitespace-nowrap">{r.firewall}</td>
                                            <td className="py-2.5 px-3 whitespace-nowrap">
                                                <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase border ${severityBadgeClass(r.severity)}`}>
                                                    {r.severity}
                                                </span>
                                            </td>
                                            <td className="py-2.5 px-3 whitespace-nowrap">
                                                <div className="font-mono text-amber-300">{r.eventId}</div>
                                                <div className="text-[10px] text-slate-400">{r.subtype}</div>
                                            </td>
                                            <td className="py-2.5 px-3 text-slate-300 max-w-[460px]">{r.description}</td>
                                            <td className="py-2.5 px-3 text-right font-mono font-bold text-slate-100">{Number(r.count ?? 0).toLocaleString()}</td>
                                            <td className="py-2.5 px-3 font-mono text-[11px] text-slate-400 whitespace-nowrap">
                                                <div>{formatTs(r.lastSeen)}</div>
                                                {r.count > 1 && <div className="text-[10px] text-slate-500">First: {formatTs(r.firstSeen)}</div>}
                                            </td>
                                        </tr>
                                    ))
                                )}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}
            <EntityEnrichmentDrawer target={drawerTarget} onClose={() => setDrawerTarget(null)} />
        </div>
    );
}
