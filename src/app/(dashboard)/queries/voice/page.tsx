"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
    PhoneCall,
    Voicemail,
    Search,
    RefreshCw,
    Download,
    AlertTriangle,
    CheckCircle2,
    ChevronDown,
    ChevronRight,
    Loader2
} from "lucide-react";
import { PaginationControls } from "@/components/common/PaginationControls";

type VoiceTab = "cdr" | "unity";
type WindowKey = "1h" | "24h" | "7d";

function csvSafeCell(val: unknown): string {
    let s = String(val ?? "");
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return `"${s.replace(/"/g, '""')}"`;
}

function formatTime(iso?: string | null) {
    if (!iso) return "—";
    try {
        return new Date(iso).toLocaleString("en-US", {
            month: "short",
            day: "numeric",
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit"
        });
    } catch {
        return iso;
    }
}

export default function CiscoVoiceTriagePage() {
    const [tab, setTab] = useState<VoiceTab>("cdr");
    const [windowKey, setWindowKey] = useState<WindowKey>("24h");
    const [searchInput, setSearchInput] = useState("");
    const [submittedQuery, setSubmittedQuery] = useState("");
    const [gatewayFilter, setGatewayFilter] = useState("");
    const [failuresOnly, setFailuresOnly] = useState(false);

    const [data, setData] = useState<any>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [expandedId, setExpandedId] = useState<string | null>(null);
    const [page, setPage] = useState(1);
    const [limit, setLimit] = useState(50);

    const fetchVoice = async (qOverride?: string) => {
        setLoading(true);
        setError(null);
        try {
            const params = new URLSearchParams({
                tab,
                window: windowKey,
                failuresOnly: failuresOnly ? "1" : "0"
            });
            const qVal = qOverride !== undefined ? qOverride : submittedQuery;
            if (qVal.trim()) params.set("q", qVal.trim());
            if (tab === "cdr" && gatewayFilter) params.set("gateway", gatewayFilter);

            const res = await fetch(`/api/voice/triage?${params.toString()}`, { cache: "no-store" });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || "Failed to query Cisco Voice logs");
            setData(json);
            setPage(1);
            setExpandedId(null);
        } catch (err: any) {
            setError(err.message || "Failed to load voice telemetry");
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        fetchVoice();
    }, [tab, windowKey, gatewayFilter, failuresOnly]);

    const rows = Array.isArray(data?.rows) ? data.rows : [];
    const paginatedRows = useMemo(() => {
        const start = (page - 1) * limit;
        return rows.slice(start, start + limit);
    }, [rows, page, limit]);

    const handleSearchSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        setSubmittedQuery(searchInput);
        fetchVoice(searchInput);
    };

    const handleExportCsv = () => {
        if (!rows.length) return;
        const params = new URLSearchParams({ tab, window: windowKey, export: "1" });
        if (submittedQuery) params.set("q", submittedQuery);
        fetch(`/api/voice/triage?${params.toString()}`).catch(() => {});

        let headers: string[] = [];
        let csvRows: any[][] = [];
        if (tab === "cdr") {
            headers = ["Timestamp", "Gateway", "Calling Number", "Called Number", "Disconnect Cause", "Abnormal", "Legs", "Correlation ID"];
            csvRows = rows.map((r: any) => [r.timestamp, r.gateway, r.callingNumber || "", r.calledNumber || "", r.causeLabel, r.isAbnormal ? "YES" : "NO", r.legCount, r.correlationId]);
        } else {
            headers = ["Timestamp", "UserID", "Event Type", "Resource", "Status", "Client Address", "Severity"];
            csvRows = rows.map((r: any) => [r.timestamp, r.userId, r.eventType, r.resource, r.status, r.clientAddress, r.severity]);
        }
        const csv = [headers.map(csvSafeCell).join(","), ...csvRows.map(r => r.map(csvSafeCell).join(","))].join("\r\n");
        const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `cisco-voice-${tab}-${windowKey}-${new Date().toISOString().slice(0, 10)}.csv`;
        a.click();
        URL.revokeObjectURL(url);
    };

    return (
        <div className="p-4 lg:p-6 space-y-5 max-w-[1680px] mx-auto">
            {/* Header */}
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 bg-slate-900/70 border border-slate-800 rounded-2xl p-4 shadow-xl">
                <div className="flex items-center gap-3">
                    <div className="p-3 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 shrink-0">
                        <PhoneCall className="w-6 h-6" />
                    </div>
                    <div>
                        <h1 className="text-lg font-bold text-white tracking-tight flex items-center gap-2 flex-wrap">
                            Cisco Voice &amp; Unity Triage
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/35">
                                CUBE / VGW / Unity
                            </span>
                        </h1>
                        <p className="text-xs text-slate-400">
                            Correlate voice gateway call legs (CDR), decode Q.850 disconnect causes, and troubleshoot Cisco Unity VMREST audit failures.
                        </p>
                    </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                    <div className="flex items-center bg-slate-950 p-0.5 rounded-xl border border-slate-800 text-xs">
                        {(["1h", "24h", "7d"] as const).map(w => (
                            <button
                                key={w}
                                type="button"
                                onClick={() => setWindowKey(w)}
                                className={`px-2.5 py-1 rounded-lg font-semibold transition cursor-pointer ${
                                    windowKey === w ? "bg-emerald-600 text-white" : "text-slate-400 hover:text-white"
                                }`}
                            >
                                {w.toUpperCase()}
                            </button>
                        ))}
                    </div>

                    <button
                        type="button"
                        onClick={handleExportCsv}
                        disabled={rows.length === 0}
                        className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 text-xs font-semibold border border-slate-700 flex items-center gap-1.5 cursor-pointer"
                    >
                        <Download className="w-3.5 h-3.5 text-emerald-400" />
                        <span>Export CSV</span>
                    </button>

                    <button
                        type="button"
                        onClick={() => fetchVoice()}
                        disabled={loading}
                        className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 cursor-pointer"
                        title="Refresh"
                    >
                        <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin text-emerald-400" : ""}`} />
                    </button>
                </div>
            </div>

            {/* Tabs + Search Bar */}
            <div className="rounded-2xl bg-slate-900/70 border border-slate-800 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            onClick={() => { setTab("cdr"); setSearchInput(""); setSubmittedQuery(""); setFailuresOnly(false); }}
                            className={`px-3.5 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 transition cursor-pointer ${
                                tab === "cdr"
                                    ? "bg-emerald-600 text-white"
                                    : "bg-slate-950 text-slate-400 border border-slate-800 hover:text-white"
                            }`}
                        >
                            <PhoneCall className="w-3.5 h-3.5" />
                            <span>Call History (CUBE / VGW)</span>
                        </button>
                        <button
                            type="button"
                            onClick={() => { setTab("unity"); setSearchInput(""); setSubmittedQuery(""); setFailuresOnly(true); }}
                            className={`px-3.5 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 transition cursor-pointer ${
                                tab === "unity"
                                    ? "bg-sky-600 text-white"
                                    : "bg-slate-950 text-slate-400 border border-slate-800 hover:text-white"
                            }`}
                        >
                            <Voicemail className="w-3.5 h-3.5" />
                            <span>Cisco Unity Audit &amp; Failures</span>
                        </button>
                    </div>

                    {data && (
                        <div className="text-xs font-mono text-slate-400">
                            <strong className="text-white">{rows.length.toLocaleString()}</strong> {tab === "cdr" ? "correlated calls" : "audit events"}
                            <span className="text-slate-600 mx-1.5">•</span>
                            {(data.totalEvents ?? 0).toLocaleString()} total ({windowKey.toUpperCase()})
                        </div>
                    )}
                </div>

                <form onSubmit={handleSearchSubmit} className="flex flex-wrap items-center gap-2.5">
                    <div className="relative flex-1 min-w-[260px]">
                        <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                            type="text"
                            value={searchInput}
                            onChange={(e) => setSearchInput(e.target.value)}
                            placeholder={tab === "cdr" ? "Search phone number / extension (e.g. 8563422000) or Correlation ID..." : "Search Unity UserID, EventType, or Resource..."}
                            className="w-full pl-9 pr-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white placeholder:text-slate-600 focus:outline-none focus:border-emerald-500"
                        />
                    </div>

                    {tab === "cdr" && Array.isArray(data?.gateways) && data.gateways.length > 0 && (
                        <select
                            value={gatewayFilter}
                            onChange={(e) => setGatewayFilter(e.target.value)}
                            className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-slate-200 font-mono"
                        >
                            <option value="">All Voice Gateways</option>
                            {data.gateways.map((gw: string) => (
                                <option key={gw} value={gw}>{gw}</option>
                            ))}
                        </select>
                    )}

                    <label className="flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer px-2">
                        <input
                            type="checkbox"
                            checked={failuresOnly}
                            onChange={(e) => setFailuresOnly(e.target.checked)}
                            className="accent-rose-500 cursor-pointer"
                        />
                        <span>{tab === "cdr" ? "Abnormal Disconnects Only" : "Failures Only"}</span>
                    </label>

                    <button
                        type="submit"
                        disabled={loading}
                        className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold cursor-pointer"
                    >
                        Search
                    </button>
                </form>
            </div>

            {error && (
                <div className="p-3.5 rounded-xl bg-rose-950/60 border border-rose-800 text-xs text-rose-200 flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
                    <span>{error}</span>
                </div>
            )}

            {/* Results Table */}
            <div className="rounded-2xl bg-slate-900/70 border border-slate-800 overflow-hidden flex flex-col">
                {rows.length > 0 && (
                    <div className="px-4 py-2 bg-slate-950/60 border-b border-slate-800">
                        <PaginationControls
                            totalRecords={rows.length}
                            page={page}
                            limit={limit}
                            limitOptions={[25, 50, 100, 250]}
                            onPageChange={setPage}
                            onLimitChange={(l) => { setLimit(l); setPage(1); }}
                            showLimitSelector={true}
                        />
                    </div>
                )}

                <div className="overflow-auto max-h-[65vh] custom-scrollbar">
                    {loading ? (
                        <div className="py-16 flex flex-col items-center gap-2 text-xs text-slate-400">
                            <Loader2 className="w-6 h-6 animate-spin text-emerald-400" />
                            <span>Querying Cisco {tab === "cdr" ? "Voice Gateway CDRs" : "Unity Audit Logs"}...</span>
                        </div>
                    ) : rows.length === 0 ? (
                        <div className="py-16 text-center text-xs text-slate-400">
                            No {tab === "cdr" ? "voice calls" : "Unity events"} found for the current filters.
                        </div>
                    ) : tab === "cdr" ? (
                        <table className="w-full text-left border-collapse text-xs">
                            <thead className="sticky top-0 z-10 bg-slate-950 text-[10px] uppercase tracking-wider text-slate-400 border-b border-slate-800">
                                <tr>
                                    <th className="py-2.5 px-3 w-8"></th>
                                    <th className="py-2.5 px-3">Timestamp</th>
                                    <th className="py-2.5 px-3">Voice Gateway</th>
                                    <th className="py-2.5 px-3">Calling Number</th>
                                    <th className="py-2.5 px-3">Called Number</th>
                                    <th className="py-2.5 px-3">Disconnect Cause</th>
                                    <th className="py-2.5 px-3 text-right">Legs</th>
                                    <th className="py-2.5 px-4 text-right">Correlation ID</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-800/70 font-mono">
                                {paginatedRows.map((call: any) => {
                                    const isOpen = expandedId === call.correlationId;
                                    return (
                                        <React.Fragment key={call.correlationId}>
                                            <tr
                                                onClick={() => setExpandedId(isOpen ? null : call.correlationId)}
                                                className="hover:bg-slate-800/40 transition-colors cursor-pointer"
                                            >
                                                <td className="py-2.5 px-3 text-slate-500">
                                                    {isOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                                                </td>
                                                <td className="py-2.5 px-3 text-slate-300 whitespace-nowrap">{formatTime(call.timestamp)}</td>
                                                <td className="py-2.5 px-3 text-cyan-300 font-semibold">{call.gateway}</td>
                                                <td className="py-2.5 px-3 text-white font-bold">{call.callingNumber || "—"}</td>
                                                <td className="py-2.5 px-3 text-sky-300 font-bold">{call.calledNumber || "—"}</td>
                                                <td className="py-2.5 px-3">
                                                    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-sans font-bold border ${
                                                        call.isAbnormal
                                                            ? "bg-rose-500/20 text-rose-200 border-rose-500/45"
                                                            : "bg-emerald-500/15 text-emerald-300 border-emerald-500/35"
                                                    }`}>
                                                        {call.isAbnormal ? <AlertTriangle className="w-3 h-3" /> : <CheckCircle2 className="w-3 h-3" />}
                                                        {call.causeLabel}
                                                    </span>
                                                </td>
                                                <td className="py-2.5 px-3 text-right text-slate-300">{call.legCount}</td>
                                                <td className="py-2.5 px-4 text-right text-[10px] text-slate-500 truncate max-w-[180px]" title={call.correlationId}>
                                                    {call.correlationId}
                                                </td>
                                            </tr>
                                            {isOpen && (
                                                <tr className="bg-slate-950/90">
                                                    <td colSpan={8} className="p-4">
                                                        <div className="space-y-2">
                                                            <div className="text-[10px] font-sans uppercase tracking-wider text-slate-400 font-bold">
                                                                Correlated Call Legs &amp; Feature Events ({call.legs.length})
                                                            </div>
                                                            {call.legs.map((leg: any, idx: number) => (
                                                                <div key={idx} className="p-2.5 rounded-xl bg-slate-900/90 border border-slate-800 space-y-1 text-[11px]">
                                                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                                                        <div className="flex items-center gap-2">
                                                                            <span className="px-1.5 py-0.5 rounded bg-slate-800 text-sky-300 text-[10px] font-bold">{leg.eventType}</span>
                                                                            {leg.legType && <span className="text-emerald-300">{leg.legType}</span>}
                                                                            {leg.featureName && <span className="text-purple-300">Feature: {leg.featureName}</span>}
                                                                            {leg.causeLabel && <span className="text-amber-300">{leg.causeLabel}</span>}
                                                                        </div>
                                                                        <span className="text-[10px] text-slate-500">{formatTime(leg.timestamp)} • {leg.gateway}</span>
                                                                    </div>
                                                                    <div className="text-[10px] text-slate-400 break-all">{leg.raw}</div>
                                                                </div>
                                                            ))}
                                                        </div>
                                                    </td>
                                                </tr>
                                            )}
                                        </React.Fragment>
                                    );
                                })}
                            </tbody>
                        </table>
                    ) : (
                        <table className="w-full text-left border-collapse text-xs">
                            <thead className="sticky top-0 z-10 bg-slate-950 text-[10px] uppercase tracking-wider text-slate-400 border-b border-slate-800">
                                <tr>
                                    <th className="py-2.5 px-4">Timestamp</th>
                                    <th className="py-2.5 px-3">UserID</th>
                                    <th className="py-2.5 px-3">Event Type</th>
                                    <th className="py-2.5 px-3">Resource</th>
                                    <th className="py-2.5 px-3">Status</th>
                                    <th className="py-2.5 px-4">Details</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-800/70 font-mono">
                                {paginatedRows.map((ev: any) => (
                                    <tr key={ev.id} className="hover:bg-slate-800/40 transition-colors">
                                        <td className="py-2.5 px-4 text-slate-300 whitespace-nowrap">{formatTime(ev.timestamp)}</td>
                                        <td className="py-2.5 px-3 text-white font-bold">{ev.userId}</td>
                                        <td className="py-2.5 px-3 text-sky-300">{ev.eventType}</td>
                                        <td className="py-2.5 px-3 text-slate-300">{ev.resource}</td>
                                        <td className="py-2.5 px-3">
                                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-sans font-bold border ${
                                                ev.isFailure
                                                    ? "bg-rose-500/20 text-rose-200 border-rose-500/45"
                                                    : "bg-emerald-500/15 text-emerald-300 border-emerald-500/35"
                                            }`}>
                                                {ev.status}
                                            </span>
                                        </td>
                                        <td className="py-2.5 px-4 text-[10px] text-slate-400 max-w-[360px] truncate" title={ev.rawMessage}>
                                            {ev.rawMessage}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    )}
                </div>

                {rows.length > 0 && (
                    <div className="px-4 py-2 bg-slate-950/60 border-t border-slate-800">
                        <PaginationControls
                            totalRecords={rows.length}
                            page={page}
                            limit={limit}
                            limitOptions={[25, 50, 100, 250]}
                            onPageChange={setPage}
                            onLimitChange={(l) => { setLimit(l); setPage(1); }}
                            showLimitSelector={true}
                        />
                    </div>
                )}
            </div>
        </div>
    );
}
