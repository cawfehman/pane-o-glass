"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
    ShieldCheck, RefreshCw, Download, Search, AlertTriangle, CheckCircle2,
    Terminal, Play, Activity, Server, FileText, Ban, Network, ShieldAlert
} from "lucide-react";
import { PaginationControls } from "@/components/common/PaginationControls";
import {
    EntityEnrichmentDrawer,
    EntityHoverTrigger,
    type EntityDrawerTarget
} from "@/components/enrichment/EntityEnrichmentDrawer";

type TabKey = "fleet" | "ips" | "inspector" | "alerts" | "logs";

function csvSafe(val: unknown): string {
    const raw = val === null || val === undefined ? "" : String(val);
    const neutralized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
    return `"${neutralized.replace(/"/g, '""')}"`;
}

function formatTs(iso?: string | null): string {
    if (!iso) return "—";
    try {
        return new Date(iso).toLocaleString("en-US", {
            month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit"
        });
    } catch {
        return iso;
    }
}

function healthBadgeClass(status?: string | null): string {
    switch (String(status || "").toLowerCase()) {
        case "green":
        case "normal":
        case "recovered":
            return "bg-emerald-500/15 text-emerald-300 border-emerald-500/35";
        case "yellow":
        case "warning":
            return "bg-amber-500/20 text-amber-300 border-amber-500/45";
        case "red":
        case "critical":
            return "bg-rose-500/20 text-rose-300 border-rose-500/45";
        default:
            return "bg-slate-800 text-slate-300 border-slate-700";
    }
}

export default function CiscoFtdMonitorPage() {
    const [tab, setTab] = useState<TabKey>("fleet");
    const [fleet, setFleet] = useState<any>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [drawerTarget, setDrawerTarget] = useState<EntityDrawerTarget | null>(null);

    // Fleet filters
    const [fleetSearch, setFleetSearch] = useState("");
    const [healthFilter, setHealthFilter] = useState<string>("ALL");

    // Alerts filters
    const [includeGreenAlerts, setIncludeGreenAlerts] = useState(false);
    const [alertSearch, setAlertSearch] = useState("");

    // Inspector & Packet Tracer state
    const [selectedDeviceId, setSelectedDeviceId] = useState("");
    const [opRunning, setOpRunning] = useState(false);
    const [opOutput, setOpOutput] = useState<{ command: string; output: string } | null>(null);
    const [opError, setOpError] = useState<string | null>(null);

    const [ptInterface, setPtInterface] = useState("inside");
    const [ptProto, setPtProto] = useState<"tcp" | "udp" | "icmp">("tcp");
    const [ptSrcIp, setPtSrcIp] = useState("");
    const [ptSrcPort, setPtSrcPort] = useState("54321");
    const [ptDstIp, setPtDstIp] = useState("");
    const [ptDstPort, setPtDstPort] = useState("443");
    const [ptRunning, setPtRunning] = useState(false);
    const [ptResult, setPtResult] = useState<any>(null);
    const [ptError, setPtError] = useState<string | null>(null);

    // Graylog Audit & FTD Logs state
    const [logStream, setLogStream] = useState<"audit" | "kel3140" | "wdc4110">("audit");
    const [logWindow, setLogWindow] = useState<"15m" | "1h" | "24h">("24h");
    const [logSearchInput, setLogSearchInput] = useState("");
    const [logQuery, setLogQuery] = useState("");
    const [logData, setLogData] = useState<any>(null);
    const [logLoading, setLogLoading] = useState(false);
    const [logPage, setLogPage] = useState(1);
    const [logPageSize, setLogPageSize] = useState(50);

    // IPS / Intrusion Events state
    const [ipsWindow, setIpsWindow] = useState<"15m" | "1h" | "24h">("24h");
    const [ipsSearchInput, setIpsSearchInput] = useState("");
    const [ipsQuery, setIpsQuery] = useState("");
    const [ipsData, setIpsData] = useState<any>(null);
    const [ipsLoading, setIpsLoading] = useState(false);
    const [ipsPage, setIpsPage] = useState(1);
    const [ipsPageSize, setIpsPageSize] = useState(50);

    const fetchFleet = useCallback(async (force = false) => {
        setLoading(true);
        setError(null);
        try {
            const res = await fetch(`/api/cisco-ftd?tab=fleet${force ? "&refresh=1" : ""}`, { cache: "no-store" });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`);
            setFleet(json);
            if (!selectedDeviceId && Array.isArray(json.devices) && json.devices.length > 0) {
                setSelectedDeviceId(json.devices[0].id);
            }
        } catch (err: any) {
            setError(err.message || "Failed to load FMC fleet overview");
        } finally {
            setLoading(false);
        }
    }, [selectedDeviceId]);

    useEffect(() => {
        fetchFleet(false);
    }, [fetchFleet]);

    const fetchLogs = useCallback(async () => {
        setLogLoading(true);
        try {
            const params = new URLSearchParams({ tab: "logs", stream: logStream, window: logWindow });
            if (logQuery) params.set("q", logQuery);
            const res = await fetch(`/api/cisco-ftd?${params.toString()}`, { cache: "no-store" });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || "Failed to query Graylog");
            setLogData(json);
            setLogPage(1);
        } catch (err: any) {
            setError(err.message || "Failed to query FTD/FMC logs");
        } finally {
            setLogLoading(false);
        }
    }, [logStream, logWindow, logQuery]);

    useEffect(() => {
        if (tab === "logs") fetchLogs();
    }, [tab, fetchLogs]);

    const fetchIps = useCallback(async () => {
        setIpsLoading(true);
        try {
            const params = new URLSearchParams({ tab: "ips", window: ipsWindow });
            if (ipsQuery) params.set("q", ipsQuery);
            const res = await fetch(`/api/cisco-ftd?${params.toString()}`, { cache: "no-store" });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || "Failed to query IPS events");
            setIpsData(json);
            setIpsPage(1);
        } catch (err: any) {
            setError(err.message || "Failed to query FTD IPS events");
        } finally {
            setIpsLoading(false);
        }
    }, [ipsWindow, ipsQuery]);

    useEffect(() => {
        if (tab === "ips") fetchIps();
    }, [tab, fetchIps]);

    const ipsRows: any[] = useMemo(() => (Array.isArray(ipsData?.rows) ? ipsData.rows : []), [ipsData]);
    const paginatedIps = useMemo(() => {
        const start = (ipsPage - 1) * ipsPageSize;
        return ipsRows.slice(start, start + ipsPageSize);
    }, [ipsRows, ipsPage, ipsPageSize]);

    const handleExportIpsCsv = () => {
        if (!ipsRows.length) return;
        fetch(`/api/cisco-ftd?tab=ips&window=${ipsWindow}&export=1`).catch(() => {});
        const headers = ["Timestamp", "Firewall", "Priority", "Impact", "Action", "SID", "Rule Message", "Classification", "Protocol", "Source IP", "Source Port", "Dest IP", "Dest Port"];
        const lines = ipsRows.map(r => [
            r.timestamp, r.firewall, r.priority, r.impact, r.action, r.sid,
            r.message, r.classification, r.protocol, r.srcIp, r.srcPort, r.dstIp, r.dstPort
        ]);
        const csv = [headers.map(csvSafe).join(","), ...lines.map(l => l.map(csvSafe).join(","))].join("\r\n");
        const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `cisco-ftd-ips-${ipsWindow}-${new Date().toISOString().slice(0, 10)}.csv`;
        a.click();
        URL.revokeObjectURL(url);
    };

    const devices: any[] = useMemo(() => (Array.isArray(fleet?.devices) ? fleet.devices : []), [fleet]);
    const haPairs: any[] = useMemo(() => (Array.isArray(fleet?.haPairs) ? fleet.haPairs : []), [fleet]);
    const alerts: any[] = useMemo(() => (Array.isArray(fleet?.alerts) ? fleet.alerts : []), [fleet]);
    const selectedDevice = useMemo(() => devices.find(d => d.id === selectedDeviceId) || null, [devices, selectedDeviceId]);

    const filteredDevices = useMemo(() => {
        let list = devices;
        if (healthFilter === "PENDING") list = list.filter(d => String(d.deploymentStatus).toUpperCase() !== "DEPLOYED");
        else if (healthFilter !== "ALL") list = list.filter(d => String(d.healthStatus).toLowerCase() === healthFilter);
        const q = fleetSearch.trim().toLowerCase();
        if (q) list = list.filter(d => JSON.stringify(d).toLowerCase().includes(q));
        return list;
    }, [devices, healthFilter, fleetSearch]);

    const filteredAlerts = useMemo(() => {
        let list = alerts;
        if (!includeGreenAlerts) list = list.filter(a => !["GREEN", "NORMAL", "RECOVERED"].includes(String(a.status).toUpperCase()));
        const q = alertSearch.trim().toLowerCase();
        if (q) list = list.filter(a => JSON.stringify(a).toLowerCase().includes(q));
        return list;
    }, [alerts, includeGreenAlerts, alertSearch]);

    const logRows: any[] = useMemo(() => (Array.isArray(logData?.rows) ? logData.rows : []), [logData]);
    const paginatedLogs = useMemo(() => {
        const start = (logPage - 1) * logPageSize;
        return logRows.slice(start, start + logPageSize);
    }, [logRows, logPage, logPageSize]);

    const runOpCmd = async (command: string, parameters: string, overrideDeviceId?: string) => {
        const targetId = overrideDeviceId || selectedDeviceId;
        if (!targetId) return;
        const dev = devices.find(d => d.id === targetId);
        setOpRunning(true);
        setOpError(null);
        try {
            const res = await fetch("/api/cisco-ftd", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    action: "opcmd",
                    deviceId: targetId,
                    deviceName: dev?.name,
                    command,
                    parameters
                })
            });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || "Command failed");
            setOpOutput({ command: json.command, output: json.output });
        } catch (err: any) {
            setOpError(err.message || "Operational command failed");
        } finally {
            setOpRunning(false);
        }
    };

    const handlePacketTracer = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!selectedDeviceId) return;
        setPtRunning(true);
        setPtError(null);
        setPtResult(null);
        try {
            const res = await fetch("/api/cisco-ftd", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    action: "packet-tracer",
                    deviceId: selectedDeviceId,
                    deviceName: selectedDevice?.name,
                    inputInterface: ptInterface.trim(),
                    protocol: ptProto,
                    srcIp: ptSrcIp.trim(),
                    srcPort: Number(ptSrcPort || 54321),
                    dstIp: ptDstIp.trim(),
                    dstPort: Number(ptDstPort || 443)
                })
            });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || "Packet Tracer failed");
            setPtResult(json);
        } catch (err: any) {
            setPtError(err.message || "Packet Tracer failed");
        } finally {
            setPtRunning(false);
        }
    };

    const handleExportFleetCsv = () => {
        if (!filteredDevices.length) return;
        const headers = ["Device Name", "Mgmt IP", "Model", "SW Version", "Health", "Deployment", "HA Pair", "HA Role", "HA State", "Serial", "Snort", "VDB"];
        const lines = filteredDevices.map(d => [
            d.name, d.hostName, d.model, d.swVersion, d.healthStatus, d.deploymentStatus,
            d.haPairName || "", d.haRole || "", d.haState || "", d.serial || "", d.snortVersion || "", d.vdbVersion || ""
        ]);
        const csv = [headers.map(csvSafe).join(","), ...lines.map(l => l.map(csvSafe).join(","))].join("\r\n");
        const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `cisco-ftd-fleet-${new Date().toISOString().slice(0, 10)}.csv`;
        a.click();
        URL.revokeObjectURL(url);
    };

    const sum = fleet?.summary;

    return (
        <div className="space-y-5 pb-12">
            {/* Header */}
            <div className="glass-panel p-5 rounded-xl border border-slate-800/80 flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-3.5">
                    <div className="w-11 h-11 rounded-xl bg-sky-500/15 border border-sky-500/30 flex items-center justify-center text-sky-400">
                        <ShieldCheck size={22} />
                    </div>
                    <div>
                        <div className="flex items-center gap-2.5 flex-wrap">
                            <h1 className="text-xl font-bold text-slate-100 tracking-tight">Cisco FTD Monitor</h1>
                            <span className="px-2 py-0.5 text-[11px] font-semibold rounded-full bg-sky-500/15 text-sky-300 border border-sky-500/30">
                                FMC REST API + Graylog
                            </span>
                            {fleet?.fmcHost && (
                                <span className="text-[11px] font-mono text-slate-400">{fleet.fmcHost}</span>
                            )}
                        </div>
                        <p className="text-xs text-slate-400 mt-0.5">
                            Live FTD fleet &amp; HA health, read-only operational inspector, interactive Packet Tracer, health alerts, and FMC audit logs.
                        </p>
                    </div>
                </div>

                <div className="flex items-center gap-2">
                    <button
                        type="button"
                        onClick={handleExportFleetCsv}
                        disabled={filteredDevices.length === 0}
                        className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
                    >
                        <Download size={14} />
                        Export Fleet CSV
                    </button>
                    <button
                        type="button"
                        onClick={() => { fetchFleet(true); if (tab === "logs") fetchLogs(); if (tab === "ips") fetchIps(); }}
                        disabled={loading}
                        className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-sky-600 hover:bg-sky-500 text-white flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                    >
                        <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
                        Refresh Live
                    </button>
                </div>
            </div>

            {/* Fleet KPI Strip */}
            {sum && (
                <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
                    <button
                        type="button"
                        onClick={() => { setTab("fleet"); setHealthFilter("ALL"); }}
                        className="text-left glass-panel p-3.5 rounded-xl border border-slate-800 hover:border-slate-600 cursor-pointer"
                    >
                        <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Managed FTDs</div>
                        <div className="text-2xl font-bold text-white mt-1">{sum.totalDevices}</div>
                        <div className="text-[11px] text-slate-500 mt-0.5">{sum.haPairCount} HA pairs</div>
                    </button>

                    <button
                        type="button"
                        onClick={() => { setTab("fleet"); setHealthFilter("green"); }}
                        className="text-left glass-panel p-3.5 rounded-xl border border-emerald-500/30 hover:border-emerald-400/60 cursor-pointer"
                    >
                        <div className="text-[11px] font-semibold uppercase tracking-wider text-emerald-300">Healthy</div>
                        <div className="text-2xl font-bold text-emerald-200 mt-1">{sum.healthyDevices}</div>
                        <div className="text-[11px] text-slate-500 mt-0.5">Status: GREEN</div>
                    </button>

                    <button
                        type="button"
                        onClick={() => { setTab("fleet"); setHealthFilter("yellow"); }}
                        className="text-left glass-panel p-3.5 rounded-xl border border-amber-500/30 hover:border-amber-400/60 cursor-pointer"
                    >
                        <div className="text-[11px] font-semibold uppercase tracking-wider text-amber-300">Warning</div>
                        <div className="text-2xl font-bold text-amber-200 mt-1">{sum.warningDevices}</div>
                        <div className="text-[11px] text-slate-500 mt-0.5">Status: YELLOW</div>
                    </button>

                    <button
                        type="button"
                        onClick={() => { setTab("fleet"); setHealthFilter("red"); }}
                        className="text-left glass-panel p-3.5 rounded-xl border border-rose-500/30 hover:border-rose-400/60 cursor-pointer"
                    >
                        <div className="text-[11px] font-semibold uppercase tracking-wider text-rose-300">Critical</div>
                        <div className="text-2xl font-bold text-rose-200 mt-1">{sum.criticalDevices}</div>
                        <div className="text-[11px] text-slate-500 mt-0.5">Status: RED</div>
                    </button>

                    <button
                        type="button"
                        onClick={() => { setTab("fleet"); setHealthFilter("PENDING"); }}
                        className="text-left glass-panel p-3.5 rounded-xl border border-violet-500/30 hover:border-violet-400/60 cursor-pointer"
                    >
                        <div className="text-[11px] font-semibold uppercase tracking-wider text-violet-300">Pending Deploy</div>
                        <div className="text-2xl font-bold text-violet-200 mt-1">{sum.pendingDeploy}</div>
                        <div className="text-[11px] text-slate-500 mt-0.5">Out-of-sync policy</div>
                    </button>

                    <button
                        type="button"
                        onClick={() => setTab("alerts")}
                        className="text-left glass-panel p-3.5 rounded-xl border border-orange-500/30 hover:border-orange-400/60 cursor-pointer"
                    >
                        <div className="text-[11px] font-semibold uppercase tracking-wider text-orange-300">Active Alerts</div>
                        <div className="text-2xl font-bold text-orange-200 mt-1">{sum.activeNonGreenAlerts}</div>
                        <div className="text-[11px] text-slate-500 mt-0.5">Non-green FMC alerts</div>
                    </button>
                </div>
            )}

            {/* Navigation Tabs */}
            <div className="glass-panel p-3 rounded-xl border border-slate-800/80 flex flex-wrap items-center gap-2">
                <button
                    type="button"
                    onClick={() => setTab("fleet")}
                    className={`px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-2 border transition cursor-pointer ${
                        tab === "fleet"
                            ? "bg-sky-500/15 text-sky-300 border-sky-500/40"
                            : "bg-slate-900/60 text-slate-400 border-slate-800 hover:text-slate-200"
                    }`}
                >
                    <Server size={15} />
                    Fleet &amp; HA Health ({devices.length})
                </button>
                <button
                    type="button"
                    onClick={() => setTab("ips")}
                    className={`px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-2 border transition cursor-pointer ${
                        tab === "ips"
                            ? "bg-rose-500/15 text-rose-300 border-rose-500/40"
                            : "bg-slate-900/60 text-slate-400 border-slate-800 hover:text-slate-200"
                    }`}
                >
                    <ShieldAlert size={15} />
                    IPS / Intrusion Events
                </button>
                <button
                    type="button"
                    onClick={() => setTab("inspector")}
                    className={`px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-2 border transition cursor-pointer ${
                        tab === "inspector"
                            ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/40"
                            : "bg-slate-900/60 text-slate-400 border-slate-800 hover:text-slate-200"
                    }`}
                >
                    <Terminal size={15} />
                    Live Inspector &amp; Packet Tracer
                </button>
                <button
                    type="button"
                    onClick={() => setTab("alerts")}
                    className={`px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-2 border transition cursor-pointer ${
                        tab === "alerts"
                            ? "bg-amber-500/15 text-amber-300 border-amber-500/40"
                            : "bg-slate-900/60 text-slate-400 border-slate-800 hover:text-slate-200"
                    }`}
                >
                    <AlertTriangle size={15} />
                    FMC Health Alerts
                </button>
                <button
                    type="button"
                    onClick={() => setTab("logs")}
                    className={`px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-2 border transition cursor-pointer ${
                        tab === "logs"
                            ? "bg-violet-500/15 text-violet-300 border-violet-500/40"
                            : "bg-slate-900/60 text-slate-400 border-slate-800 hover:text-slate-200"
                    }`}
                >
                    <FileText size={15} />
                    FMC Audit &amp; FTD Logs
                </button>
            </div>

            {error && (
                <div className="p-4 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs flex items-center gap-2">
                    <AlertTriangle size={16} className="shrink-0" />
                    <span>{error}</span>
                </div>
            )}

            {/* ================= TAB 1: FLEET & HA HEALTH ================= */}
            {tab === "fleet" && (
                <div className="space-y-4">
                    {/* HA Pairs Grid */}
                    {haPairs.length > 0 && (
                        <div className="glass-panel p-4 rounded-xl border border-slate-800/80 space-y-3">
                            <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-300">
                                <Network size={15} className="text-sky-400" />
                                Active-Standby HA Pairs ({haPairs.length})
                            </div>
                            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
                                {haPairs.map(p => (
                                    <div key={p.id} className="p-3.5 rounded-xl bg-slate-900/75 border border-slate-800 space-y-2">
                                        <div className="flex items-center justify-between gap-2">
                                            <span className="font-mono text-sm font-bold text-white">{p.name}</span>
                                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                                                p.encryptionEnabled
                                                    ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/35"
                                                    : "bg-slate-800 text-slate-400 border-slate-700"
                                            }`}>
                                                {p.encryptionEnabled ? "HA Encrypted" : "HA Unencrypted"}
                                            </span>
                                        </div>
                                        <div className="grid grid-cols-2 gap-2 text-[11px] font-mono">
                                            <div className="p-2 rounded-lg bg-slate-950/80 border border-slate-800">
                                                <div className="text-slate-400 text-[10px]">Primary</div>
                                                <div className="text-slate-100 font-semibold truncate">{p.primaryName}</div>
                                                <div className="text-emerald-400 text-[10px] uppercase">{p.primaryStatus}</div>
                                            </div>
                                            <div className="p-2 rounded-lg bg-slate-950/80 border border-slate-800">
                                                <div className="text-slate-400 text-[10px]">Secondary</div>
                                                <div className="text-slate-100 font-semibold truncate">{p.secondaryName}</div>
                                                <div className="text-sky-400 text-[10px] uppercase">{p.secondaryStatus}</div>
                                            </div>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    {/* Managed FTD Devices Table */}
                    <div className="glass-panel rounded-xl border border-slate-800/80 overflow-hidden">
                        <div className="p-3.5 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3">
                            <div className="relative flex-1 min-w-[240px] max-w-md">
                                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                                <input
                                    type="text"
                                    value={fleetSearch}
                                    onChange={e => setFleetSearch(e.target.value)}
                                    placeholder="Filter FTD name, IP, model, HA pair, serial..."
                                    className="w-full pl-9 pr-3 py-1.5 text-xs rounded-lg bg-slate-950 border border-slate-700 text-white placeholder:text-slate-500 focus:outline-none focus:border-sky-500"
                                />
                            </div>
                            <select
                                value={healthFilter}
                                onChange={e => setHealthFilter(e.target.value)}
                                className="px-3 py-1.5 text-xs rounded-lg bg-slate-950 border border-slate-700 text-slate-200"
                            >
                                <option value="ALL">All Health States</option>
                                <option value="green">Healthy (GREEN)</option>
                                <option value="yellow">Warning (YELLOW)</option>
                                <option value="red">Critical (RED)</option>
                                <option value="PENDING">Pending Deploy</option>
                            </select>
                        </div>

                        <div className="overflow-x-auto">
                            <table className="w-full text-left border-collapse text-xs">
                                <thead>
                                    <tr className="border-b border-slate-800 bg-slate-900/70 text-[11px] uppercase tracking-wider text-slate-400">
                                        <th className="py-2.5 px-3">FTD Device</th>
                                        <th className="py-2.5 px-3">Health / Deploy</th>
                                        <th className="py-2.5 px-3">HA Pair</th>
                                        <th className="py-2.5 px-3">Model / Software</th>
                                        <th className="py-2.5 px-3">Snort / VDB</th>
                                        <th className="py-2.5 px-3 text-right">Actions</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-800/60 font-mono">
                                    {loading ? (
                                        <tr>
                                            <td colSpan={6} className="py-12 text-center text-slate-400 font-sans">
                                                <RefreshCw size={18} className="animate-spin inline mr-2 text-sky-400" />
                                                Querying Cisco FMC fleet status...
                                            </td>
                                        </tr>
                                    ) : filteredDevices.length === 0 ? (
                                        <tr>
                                            <td colSpan={6} className="py-10 text-center text-slate-400 font-sans">
                                                No managed FTD devices matched.
                                            </td>
                                        </tr>
                                    ) : (
                                        filteredDevices.map(d => (
                                            <tr key={d.id} className="hover:bg-slate-800/35">
                                                <td className="py-2.5 px-3">
                                                    <div className="text-white font-bold">{d.name}</div>
                                                    <div className="text-[11px]">
                                                        <EntityHoverTrigger ip={d.hostName} onOpenDrawer={setDrawerTarget}>
                                                            <span className="text-sky-300 hover:underline">{d.hostName}</span>
                                                        </EntityHoverTrigger>
                                                        {d.serial && <span className="text-slate-500 ml-2">S/N {d.serial}</span>}
                                                    </div>
                                                </td>
                                                <td className="py-2.5 px-3 whitespace-nowrap">
                                                    <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase border ${healthBadgeClass(d.healthStatus)}`}>
                                                        {d.healthStatus}
                                                    </span>
                                                    <div className={`text-[10px] mt-1 ${String(d.deploymentStatus).toUpperCase() === "DEPLOYED" ? "text-slate-500" : "text-violet-300 font-semibold"}`}>
                                                        {d.deploymentStatus}
                                                    </div>
                                                </td>
                                                <td className="py-2.5 px-3 whitespace-nowrap">
                                                    {d.haPairName ? (
                                                        <div>
                                                            <div className="text-slate-200">{d.haPairName}</div>
                                                            <div className="text-[10px] text-slate-400">{d.haRole} · {d.haState}</div>
                                                        </div>
                                                    ) : (
                                                        <span className="text-slate-500">Standalone</span>
                                                    )}
                                                </td>
                                                <td className="py-2.5 px-3">
                                                    <div className="text-slate-200">{d.model.replace("Cisco Firepower ", "FP ")}</div>
                                                    <div className="text-[10px] text-sky-300">FTD {d.swVersion}</div>
                                                </td>
                                                <td className="py-2.5 px-3 text-[11px] text-slate-400 whitespace-nowrap">
                                                    <div>Snort: {d.snortVersion || "—"}</div>
                                                    <div>VDB: {d.vdbVersion || "—"}</div>
                                                </td>
                                                <td className="py-2.5 px-3 text-right whitespace-nowrap">
                                                    <button
                                                        type="button"
                                                        onClick={() => {
                                                            setSelectedDeviceId(d.id);
                                                            setTab("inspector");
                                                            runOpCmd("show interface", "ip brief", d.id);
                                                        }}
                                                        className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-sky-300 border border-slate-700 text-[11px] font-sans font-semibold cursor-pointer"
                                                    >
                                                        Inspect / Trace
                                                    </button>
                                                </td>
                                            </tr>
                                        ))
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </div>
                </div>
            )}

            {/* ================= TAB 1B: IPS / INTRUSION EVENTS ================= */}
            {tab === "ips" && (
                <div className="space-y-4">
                    {ipsData?.summary && (
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                            <div className="glass-panel p-4 rounded-xl border border-slate-800/80">
                                <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Intrusion Events</div>
                                <div className="text-2xl font-bold text-white mt-1">{Number(ipsData.summary.total || 0).toLocaleString()}</div>
                                <div className="text-[11px] text-slate-500 mt-0.5">Parsed in {ipsWindow.toUpperCase()}</div>
                            </div>
                            <div className="glass-panel p-4 rounded-xl border border-rose-500/35">
                                <div className="text-[11px] font-semibold uppercase tracking-wider text-rose-300">Priority 1 / High</div>
                                <div className="text-2xl font-bold text-rose-200 mt-1">{Number(ipsData.summary.priority1 || 0).toLocaleString()}</div>
                                <div className="text-[11px] text-slate-500 mt-0.5">Highest severity Snort alerts</div>
                            </div>
                            <div className="glass-panel p-4 rounded-xl border border-emerald-500/30">
                                <div className="text-[11px] font-semibold uppercase tracking-wider text-emerald-300">Dropped / Blocked</div>
                                <div className="text-2xl font-bold text-emerald-200 mt-1">{Number(ipsData.summary.dropped || 0).toLocaleString()}</div>
                                <div className="text-[11px] text-slate-500 mt-0.5">{Number(ipsData.summary.alerted || 0).toLocaleString()} alerted</div>
                            </div>
                            <div className="glass-panel p-4 rounded-xl border border-amber-500/30">
                                <div className="text-[11px] font-semibold uppercase tracking-wider text-amber-300">Unique Source IPs</div>
                                <div className="text-2xl font-bold text-amber-200 mt-1">{Number(ipsData.summary.uniqueAttackers || 0).toLocaleString()}</div>
                                <div className="text-[11px] text-slate-500 mt-0.5">Click any IP to inspect/shun</div>
                            </div>
                        </div>
                    )}

                    {Array.isArray(ipsData?.topSignatures) && ipsData.topSignatures.length > 0 && (
                        <div className="glass-panel p-4 rounded-xl border border-slate-800/80">
                            <div className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2.5">Top Snort Signatures</div>
                            <div className="flex flex-wrap gap-2">
                                {ipsData.topSignatures.map((s: any) => (
                                    <button
                                        key={`${s.sid}-${s.message}`}
                                        type="button"
                                        onClick={() => { setIpsSearchInput(s.sid); setIpsQuery(s.sid); }}
                                        className="px-2.5 py-1 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/30 text-xs text-rose-200 flex items-center gap-2 cursor-pointer"
                                    >
                                        <span className="font-mono text-[10px] text-rose-300">[{s.sid}]</span>
                                        <span className="truncate max-w-[260px]">{s.message}</span>
                                        <span className="px-1.5 py-0.5 rounded bg-rose-500/25 text-rose-200 font-mono text-[10px] font-bold">{s.count}</span>
                                    </button>
                                ))}
                            </div>
                        </div>
                    )}

                    <div className="glass-panel rounded-xl border border-slate-800/80 overflow-hidden">
                        <div className="p-3.5 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2.5">
                            <div className="flex flex-wrap items-center gap-2">
                                <div className="flex items-center rounded-lg bg-slate-950 border border-slate-800 p-0.5">
                                    {(["15m", "1h", "24h"] as const).map(w => (
                                        <button
                                            key={w}
                                            type="button"
                                            onClick={() => setIpsWindow(w)}
                                            className={`px-2.5 py-1 text-[11px] font-semibold rounded cursor-pointer ${
                                                ipsWindow === w ? "bg-rose-600 text-white" : "text-slate-400 hover:text-white"
                                            }`}
                                        >
                                            {w.toUpperCase()}
                                        </button>
                                    ))}
                                </div>
                                <form
                                    onSubmit={e => { e.preventDefault(); setIpsQuery(ipsSearchInput.trim()); }}
                                    className="flex items-center gap-2"
                                >
                                    <input
                                        type="text"
                                        value={ipsSearchInput}
                                        onChange={e => setIpsSearchInput(e.target.value)}
                                        placeholder="Search SID, IP, rule, or classification..."
                                        className="px-3 py-1.5 text-xs rounded-lg bg-slate-950 border border-slate-700 text-white w-64"
                                    />
                                    <button type="submit" className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-white border border-slate-700 cursor-pointer">
                                        Search
                                    </button>
                                </form>
                            </div>

                            <button
                                type="button"
                                onClick={handleExportIpsCsv}
                                disabled={ipsRows.length === 0}
                                className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
                            >
                                <Download size={14} /> Export IPS CSV
                            </button>
                        </div>

                        {ipsRows.length > 0 && (
                            <div className="px-3 py-2 border-b border-slate-800/80">
                                <PaginationControls
                                    totalRecords={ipsRows.length}
                                    page={ipsPage}
                                    limit={ipsPageSize}
                                    limitOptions={[25, 50, 100, 250]}
                                    onPageChange={setIpsPage}
                                    onLimitChange={l => { setIpsPageSize(l); setIpsPage(1); }}
                                    showLimitSelector={true}
                                />
                            </div>
                        )}

                        <div className="overflow-x-auto">
                            <table className="w-full text-left border-collapse text-xs">
                                <thead>
                                    <tr className="border-b border-slate-800 bg-slate-900/70 text-[11px] uppercase tracking-wider text-slate-400">
                                        <th className="py-2.5 px-3">Timestamp</th>
                                        <th className="py-2.5 px-3">Priority / Impact</th>
                                        <th className="py-2.5 px-3">Snort Signature</th>
                                        <th className="py-2.5 px-3">Action</th>
                                        <th className="py-2.5 px-3">Source</th>
                                        <th className="py-2.5 px-3">Destination</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-800/60">
                                    {ipsLoading ? (
                                        <tr>
                                            <td colSpan={6} className="py-12 text-center text-slate-400">
                                                <RefreshCw size={18} className="animate-spin inline mr-2 text-rose-400" />
                                                Querying FTD / FMC Intrusion Events...
                                            </td>
                                        </tr>
                                    ) : paginatedIps.length === 0 ? (
                                        <tr>
                                            <td colSpan={6} className="py-10 text-center text-slate-400">
                                                No Snort Intrusion Events (%FTD-1-430001 or FMC Syslog Alerts) observed in this window yet.
                                            </td>
                                        </tr>
                                    ) : (
                                        paginatedIps.map(r => {
                                            const isP1 = r.priority === "1" || /high|critical/i.test(r.priority);
                                            const isDrop = /drop|block/i.test(r.action);
                                            return (
                                                <tr key={r.id} className="hover:bg-slate-800/35">
                                                    <td className="py-2.5 px-3 font-mono text-[11px] text-slate-300 whitespace-nowrap">
                                                        <div>{formatTs(r.timestamp)}</div>
                                                        <div className="text-[10px] text-slate-500">{r.firewall}</div>
                                                    </td>
                                                    <td className="py-2.5 px-3 whitespace-nowrap">
                                                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase border ${
                                                            isP1
                                                                ? "bg-rose-500/20 text-rose-300 border-rose-500/45"
                                                                : "bg-amber-500/20 text-amber-300 border-amber-500/45"
                                                        }`}>
                                                            P{r.priority}
                                                        </span>
                                                        {r.impact && r.impact !== "—" && (
                                                            <div className="text-[10px] text-slate-400 mt-0.5">{r.impact}</div>
                                                        )}
                                                    </td>
                                                    <td className="py-2.5 px-3">
                                                        <div className="text-slate-100 font-medium max-w-[340px]" title={r.message}>
                                                            <span className="font-mono text-[11px] text-rose-300 mr-1.5">[{r.sid}]</span>
                                                            {r.message}
                                                        </div>
                                                        <div className="text-[10px] text-slate-400">{r.classification}</div>
                                                    </td>
                                                    <td className="py-2.5 px-3 whitespace-nowrap">
                                                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                                                            isDrop
                                                                ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/35"
                                                                : "bg-amber-500/15 text-amber-300 border-amber-500/35"
                                                        }`}>
                                                            {r.action}
                                                        </span>
                                                    </td>
                                                    <td className="py-2.5 px-3 whitespace-nowrap font-mono">
                                                        {r.srcIp ? (
                                                            <div className="flex items-center gap-1">
                                                                <EntityHoverTrigger ip={r.srcIp} onOpenDrawer={setDrawerTarget}>
                                                                    <span className="text-sky-300 hover:underline">{r.srcIp}</span>
                                                                </EntityHoverTrigger>
                                                                {r.srcPort ? <span className="text-slate-500">:{r.srcPort}</span> : null}
                                                            </div>
                                                        ) : "—"}
                                                    </td>
                                                    <td className="py-2.5 px-3 whitespace-nowrap font-mono">
                                                        {r.dstIp ? (
                                                            <div className="flex items-center gap-1">
                                                                <EntityHoverTrigger ip={r.dstIp} onOpenDrawer={setDrawerTarget}>
                                                                    <span className="text-amber-300 hover:underline">{r.dstIp}</span>
                                                                </EntityHoverTrigger>
                                                                {r.dstPort ? <span className="text-slate-400">:{r.dstPort}</span> : null}
                                                            </div>
                                                        ) : "—"}
                                                        <div className="text-[10px] text-slate-500">{r.protocol}</div>
                                                    </td>
                                                </tr>
                                            );
                                        })
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </div>
                </div>
            )}

            {/* ================= TAB 2: LIVE INSPECTOR & PACKET TRACER ================= */}
            {tab === "inspector" && (
                <div className="space-y-4">
                    {/* Device Selector + Quick Read-Only Operational Commands */}
                    <div className="glass-panel p-4 rounded-xl border border-slate-800/80 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                            <div className="flex items-center gap-2.5 flex-wrap">
                                <label className="text-xs font-semibold text-slate-300">Target FTD:</label>
                                <select
                                    value={selectedDeviceId}
                                    onChange={e => setSelectedDeviceId(e.target.value)}
                                    className="px-3 py-1.5 text-xs font-mono rounded-lg bg-slate-950 border border-slate-700 text-white min-w-[260px]"
                                >
                                    {devices.map(d => (
                                        <option key={d.id} value={d.id}>
                                            {d.name} ({d.hostName}) — {d.swVersion}
                                        </option>
                                    ))}
                                </select>
                            </div>

                            <div className="flex flex-wrap items-center gap-2">
                                {[
                                    { label: "Interfaces (IP Brief)", cmd: "show interface", params: "ip brief" },
                                    { label: "Failover State", cmd: "show failover", params: "state" },
                                    { label: "ASP Drops", cmd: "show asp drop", params: "" },
                                    { label: "Routing Table", cmd: "show route", params: "" },
                                    { label: "Version", cmd: "show version", params: "" }
                                ].map(btn => (
                                    <button
                                        key={btn.label}
                                        type="button"
                                        disabled={opRunning || !selectedDeviceId}
                                        onClick={() => runOpCmd(btn.cmd, btn.params)}
                                        className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-sky-300 border border-slate-700 disabled:opacity-40 cursor-pointer"
                                    >
                                        {btn.label}
                                    </button>
                                ))}
                            </div>
                        </div>

                        {opError && (
                            <div className="p-3 rounded-lg bg-rose-500/15 border border-rose-500/35 text-rose-300 text-xs">{opError}</div>
                        )}

                        {opRunning && (
                            <div className="p-4 text-xs text-slate-400 flex items-center gap-2">
                                <RefreshCw size={14} className="animate-spin text-sky-400" />
                                Running read-only operational command via FMC...
                            </div>
                        )}

                        {opOutput && !opRunning && (
                            <div className="space-y-1.5">
                                <div className="text-[11px] font-mono text-emerald-300">$ {opOutput.command}</div>
                                <pre className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 text-[11px] font-mono text-slate-200 overflow-x-auto max-h-[360px] whitespace-pre">
                                    {opOutput.output}
                                </pre>
                            </div>
                        )}
                    </div>

                    {/* Interactive Packet Tracer */}
                    <div className="glass-panel p-5 rounded-xl border border-slate-800/80 space-y-4">
                        <div>
                            <h2 className="text-sm font-bold text-white flex items-center gap-2">
                                <Activity size={16} className="text-emerald-400" />
                                Interactive FTD Packet Tracer
                            </h2>
                            <p className="text-xs text-slate-400 mt-0.5">
                                Runs read-only <code className="text-emerald-300">packet-tracer</code> on the selected FTD via FMC to trace routing, NAT, ACL, and Access Control policy decisions.
                            </p>
                        </div>

                        <form onSubmit={handlePacketTracer} className="grid grid-cols-2 md:grid-cols-6 gap-3">
                            <div>
                                <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1">Input Intf *</label>
                                <input
                                    type="text"
                                    required
                                    value={ptInterface}
                                    onChange={e => setPtInterface(e.target.value)}
                                    placeholder="inside / outside"
                                    className="w-full px-3 py-2 text-xs font-mono rounded-lg bg-slate-950 border border-slate-700 text-white"
                                />
                            </div>
                            <div>
                                <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1">Protocol</label>
                                <select
                                    value={ptProto}
                                    onChange={e => setPtProto(e.target.value as any)}
                                    className="w-full px-3 py-2 text-xs rounded-lg bg-slate-950 border border-slate-700 text-white"
                                >
                                    <option value="tcp">TCP</option>
                                    <option value="udp">UDP</option>
                                    <option value="icmp">ICMP</option>
                                </select>
                            </div>
                            <div>
                                <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1">Source IP *</label>
                                <input
                                    type="text"
                                    required
                                    value={ptSrcIp}
                                    onChange={e => setPtSrcIp(e.target.value)}
                                    placeholder="10.x.x.x"
                                    className="w-full px-3 py-2 text-xs font-mono rounded-lg bg-slate-950 border border-slate-700 text-white"
                                />
                            </div>
                            <div>
                                <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1">Dest IP *</label>
                                <input
                                    type="text"
                                    required
                                    value={ptDstIp}
                                    onChange={e => setPtDstIp(e.target.value)}
                                    placeholder="8.8.8.8"
                                    className="w-full px-3 py-2 text-xs font-mono rounded-lg bg-slate-950 border border-slate-700 text-white"
                                />
                            </div>
                            <div>
                                <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1">Dest Port</label>
                                <input
                                    type="number"
                                    disabled={ptProto === "icmp"}
                                    value={ptDstPort}
                                    onChange={e => setPtDstPort(e.target.value)}
                                    className="w-full px-3 py-2 text-xs font-mono rounded-lg bg-slate-950 border border-slate-700 text-white disabled:opacity-40"
                                />
                            </div>
                            <div className="flex items-end">
                                <button
                                    type="submit"
                                    disabled={ptRunning || !selectedDeviceId}
                                    className="w-full px-4 py-2 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer"
                                >
                                    <Play size={14} />
                                    {ptRunning ? "Tracing..." : "Run Trace"}
                                </button>
                            </div>
                        </form>

                        {ptError && (
                            <div className="p-3 rounded-lg bg-rose-500/15 border border-rose-500/35 text-rose-300 text-xs">{ptError}</div>
                        )}

                        {ptResult && (
                            <div className="space-y-3 pt-2">
                                <div className={`p-4 rounded-xl border flex flex-wrap items-center justify-between gap-2 ${
                                    ptResult.action === "ALLOW"
                                        ? "bg-emerald-500/10 border-emerald-500/40"
                                        : "bg-rose-500/10 border-rose-500/40"
                                }`}>
                                    <div className="flex items-center gap-2.5">
                                        <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold uppercase border ${
                                            ptResult.action === "ALLOW"
                                                ? "bg-emerald-500/20 text-emerald-300 border-emerald-500/45"
                                                : "bg-rose-500/20 text-rose-300 border-rose-500/45"
                                        }`}>
                                            {ptResult.action === "ALLOW" ? <CheckCircle2 size={13} /> : <Ban size={13} />}
                                            {ptResult.action}
                                        </span>
                                        <span className="font-mono text-xs text-slate-200">{ptResult.command}</span>
                                    </div>
                                    {ptResult.dropReason && (
                                        <span className="text-xs font-mono text-rose-300">Drop: {ptResult.dropReason}</span>
                                    )}
                                </div>

                                <pre className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 text-[11px] font-mono text-slate-200 overflow-x-auto max-h-[420px] whitespace-pre">
                                    {ptResult.rawOutput}
                                </pre>
                            </div>
                        )}
                    </div>
                </div>
            )}

            {/* ================= TAB 3: FMC HEALTH ALERTS ================= */}
            {tab === "alerts" && (
                <div className="glass-panel rounded-xl border border-slate-800/80 overflow-hidden">
                    <div className="p-3.5 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3">
                        <div className="relative flex-1 min-w-[240px] max-w-md">
                            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                            <input
                                type="text"
                                value={alertSearch}
                                onChange={e => setAlertSearch(e.target.value)}
                                placeholder="Search device, module, or alert details..."
                                className="w-full pl-9 pr-3 py-1.5 text-xs rounded-lg bg-slate-950 border border-slate-700 text-white placeholder:text-slate-500"
                            />
                        </div>
                        <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                            <input
                                type="checkbox"
                                checked={includeGreenAlerts}
                                onChange={e => setIncludeGreenAlerts(e.target.checked)}
                                className="accent-sky-500 cursor-pointer"
                            />
                            <span>Include Healthy / GREEN Alerts</span>
                        </label>
                    </div>

                    <div className="overflow-x-auto">
                        <table className="w-full text-left border-collapse text-xs">
                            <thead>
                                <tr className="border-b border-slate-800 bg-slate-900/70 text-[11px] uppercase tracking-wider text-slate-400">
                                    <th className="py-2.5 px-3">Timestamp</th>
                                    <th className="py-2.5 px-3">Status</th>
                                    <th className="py-2.5 px-3">Device</th>
                                    <th className="py-2.5 px-3">Module</th>
                                    <th className="py-2.5 px-3">Details</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-800/60">
                                {filteredAlerts.length === 0 ? (
                                    <tr>
                                        <td colSpan={5} className="py-10 text-center text-slate-400">
                                            No active non-green FMC health alerts.
                                        </td>
                                    </tr>
                                ) : (
                                    filteredAlerts.map(a => (
                                        <tr key={a.id} className="hover:bg-slate-800/35">
                                            <td className="py-2.5 px-3 font-mono text-[11px] text-slate-400 whitespace-nowrap">{formatTs(a.timestamp)}</td>
                                            <td className="py-2.5 px-3 whitespace-nowrap">
                                                <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase border ${healthBadgeClass(a.status)}`}>
                                                    {a.status}
                                                </span>
                                            </td>
                                            <td className="py-2.5 px-3 font-mono text-sky-300 whitespace-nowrap">{a.deviceName}</td>
                                            <td className="py-2.5 px-3 font-mono text-slate-300 whitespace-nowrap">{a.moduleID}</td>
                                            <td className="py-2.5 px-3 text-slate-200">{a.details}</td>
                                        </tr>
                                    ))
                                )}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}

            {/* ================= TAB 4: FMC AUDIT & FTD GRAYLOG LOGS ================= */}
            {tab === "logs" && (
                <div className="glass-panel rounded-xl border border-slate-800/80 overflow-hidden">
                    <div className="p-3.5 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2.5">
                        <div className="flex flex-wrap items-center gap-2">
                            {([
                                { id: "audit", label: "FMC Audit" },
                                { id: "kel3140", label: "FTD-Kel3140" },
                                { id: "wdc4110", label: "FTD-WDC4110" }
                            ] as const).map(s => (
                                <button
                                    key={s.id}
                                    type="button"
                                    onClick={() => setLogStream(s.id)}
                                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer ${
                                        logStream === s.id
                                            ? "bg-violet-500/20 text-violet-200 border-violet-500/45"
                                            : "bg-slate-900 text-slate-400 border-slate-800 hover:text-white"
                                    }`}
                                >
                                    {s.label}
                                </button>
                            ))}

                            <div className="flex items-center rounded-lg bg-slate-950 border border-slate-800 p-0.5 ml-1">
                                {(["15m", "1h", "24h"] as const).map(w => (
                                    <button
                                        key={w}
                                        type="button"
                                        onClick={() => setLogWindow(w)}
                                        className={`px-2.5 py-1 text-[11px] font-semibold rounded cursor-pointer ${
                                            logWindow === w ? "bg-sky-600 text-white" : "text-slate-400 hover:text-white"
                                        }`}
                                    >
                                        {w.toUpperCase()}
                                    </button>
                                ))}
                            </div>
                        </div>

                        <form
                            onSubmit={e => { e.preventDefault(); setLogQuery(logSearchInput.trim()); }}
                            className="flex items-center gap-2"
                        >
                            <input
                                type="text"
                                value={logSearchInput}
                                onChange={e => setLogSearchInput(e.target.value)}
                                placeholder="Search user, IP, rule, deploy..."
                                className="px-3 py-1.5 text-xs rounded-lg bg-slate-950 border border-slate-700 text-white w-56"
                            />
                            <button type="submit" className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-white border border-slate-700 cursor-pointer">
                                Search
                            </button>
                        </form>
                    </div>

                    {logRows.length > 0 && (
                        <div className="px-3 py-2 border-b border-slate-800/80">
                            <PaginationControls
                                totalRecords={logRows.length}
                                page={logPage}
                                limit={logPageSize}
                                limitOptions={[25, 50, 100, 250]}
                                onPageChange={setLogPage}
                                onLimitChange={l => { setLogPageSize(l); setLogPage(1); }}
                                showLimitSelector={true}
                            />
                        </div>
                    )}

                    <div className="overflow-x-auto">
                        <table className="w-full text-left border-collapse text-xs">
                            <thead>
                                <tr className="border-b border-slate-800 bg-slate-900/70 text-[11px] uppercase tracking-wider text-slate-400">
                                    <th className="py-2.5 px-3">Timestamp</th>
                                    <th className="py-2.5 px-3">Source</th>
                                    <th className="py-2.5 px-3">Message</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-800/60 font-mono">
                                {logLoading ? (
                                    <tr>
                                        <td colSpan={3} className="py-12 text-center text-slate-400 font-sans">
                                            <RefreshCw size={18} className="animate-spin inline mr-2 text-violet-400" />
                                            Querying Primary Graylog...
                                        </td>
                                    </tr>
                                ) : paginatedLogs.length === 0 ? (
                                    <tr>
                                        <td colSpan={3} className="py-10 text-center text-slate-400 font-sans">
                                            No log events found in this window.
                                        </td>
                                    </tr>
                                ) : (
                                    paginatedLogs.map(r => (
                                        <tr key={r.id} className="hover:bg-slate-800/35">
                                            <td className="py-2 px-3 text-[11px] text-slate-400 whitespace-nowrap">{formatTs(r.timestamp)}</td>
                                            <td className="py-2 px-3 text-[11px] text-sky-300 whitespace-nowrap">{r.source}</td>
                                            <td className="py-2 px-3 text-[11px] text-slate-200 break-all">{r.message}</td>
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
