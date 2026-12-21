"use client";

import React, { useEffect, useMemo, useState } from "react";
import Link from "next/link";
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

function formatDuration(sec?: number | null) {
    if (sec === null || sec === undefined) return "—";
    if (sec < 60) return `${sec}s`;
    const m = Math.floor(sec / 60);
    const s = Math.round(sec % 60);
    return `${m}m ${s}s`;
}

export default function CiscoVoiceTriagePage() {
    const [tab, setTab] = useState<VoiceTab>("cdr");
    const [windowKey, setWindowKey] = useState<WindowKey>("24h");
    const [searchInput, setSearchInput] = useState("");
    const [submittedQuery, setSubmittedQuery] = useState("");
    const [gatewayFilter, setGatewayFilter] = useState("");
    const [failuresOnly, setFailuresOnly] = useState(false);
    const [issueFilter, setIssueFilter] = useState<"all" | "abnormal" | "oneway" | "noaudio" | "short" | "failures" | "config">("all");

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
                failuresOnly: failuresOnly ? "1" : "0",
                issue: issueFilter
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
    }, [tab, windowKey, gatewayFilter, failuresOnly, issueFilter]);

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
            headers = ["Timestamp", "Gateway", "Calling Number", "Called Number", "Duration (s)", "Ring (s)", "Tx Packets", "Rx Packets", "Audio Health", "Disconnect Cause", "Abnormal", "Legs", "Correlation ID"];
            csvRows = rows.map((r: any) => [r.timestamp, r.gateway, r.callingNumber || "", r.calledNumber || "", r.durationSec ?? "", r.ringSec ?? "", r.txPackets ?? "", r.rxPackets ?? "", r.audioHealth || "", r.causeLabel, r.isAbnormal ? "YES" : "NO", r.legCount, r.correlationId]);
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
                            onClick={() => { setTab("cdr"); setSearchInput(""); setSubmittedQuery(""); setFailuresOnly(false); setIssueFilter("all"); }}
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
                            onClick={() => { setTab("unity"); setSearchInput(""); setSubmittedQuery(""); setFailuresOnly(false); setIssueFilter("all"); }}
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

                    {tab === "unity" && (
                        <label className="flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer px-2">
                            <input
                                type="checkbox"
                                checked={failuresOnly}
                                onChange={(e) => setFailuresOnly(e.target.checked)}
                                className="accent-rose-500 cursor-pointer"
                            />
                            <span>Failures Only</span>
                        </label>
                    )}

                    <button
                        type="submit"
                        disabled={loading}
                        className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold cursor-pointer"
                    >
                        Search
                    </button>
                </form>

                {/* CDR Diagnostic KPI / Quick-Filter Strip */}
                {tab === "cdr" && data?.summary && (
                    <div className="grid grid-cols-2 md:grid-cols-5 gap-2.5 pt-2 border-t border-slate-800/80">
                        <button
                            type="button"
                            onClick={() => setIssueFilter("all")}
                            className={`text-left p-2.5 rounded-xl border transition cursor-pointer ${issueFilter === "all" ? "bg-slate-800/80 border-emerald-500/60" : "bg-slate-950/70 border-slate-800 hover:border-slate-700"}`}
                        >
                            <div className="text-[10px] uppercase text-slate-400 font-semibold">Correlated Calls</div>
                            <div className="text-lg font-bold font-mono text-white">{data.summary.totalCalls}</div>
                            <div className="text-[10px] text-slate-500 font-mono">Avg Talk: {formatDuration(data.summary.avgDurationSec)}</div>
                        </button>
                        <button
                            type="button"
                            onClick={() => setIssueFilter(f => f === "abnormal" ? "all" : "abnormal")}
                            className={`text-left p-2.5 rounded-xl border transition cursor-pointer ${issueFilter === "abnormal" ? "bg-rose-950/50 border-rose-500/60" : "bg-slate-950/70 border-slate-800 hover:border-rose-500/40"}`}
                        >
                            <div className="text-[10px] uppercase text-rose-300 font-semibold">Abnormal Disconnects</div>
                            <div className="text-lg font-bold font-mono text-rose-300">{data.summary.abnormalCount}</div>
                            <div className="text-[10px] text-slate-500">Non-16 Q.850 causes</div>
                        </button>
                        <button
                            type="button"
                            onClick={() => setIssueFilter(f => f === "oneway" ? "all" : "oneway")}
                            className={`text-left p-2.5 rounded-xl border transition cursor-pointer ${issueFilter === "oneway" ? "bg-red-950/50 border-red-500/60" : "bg-slate-950/70 border-slate-800 hover:border-red-500/40"}`}
                        >
                            <div className="text-[10px] uppercase text-red-300 font-semibold">One-Way Audio</div>
                            <div className="text-lg font-bold font-mono text-red-300">{data.summary.oneWayAudioCount}</div>
                            <div className="text-[10px] text-slate-500">Tx &gt; 0 &amp; Rx = 0 (or vice versa)</div>
                        </button>
                        <button
                            type="button"
                            onClick={() => setIssueFilter(f => f === "noaudio" ? "all" : "noaudio")}
                            className={`text-left p-2.5 rounded-xl border transition cursor-pointer ${issueFilter === "noaudio" ? "bg-amber-950/50 border-amber-500/60" : "bg-slate-950/70 border-slate-800 hover:border-amber-500/40"}`}
                        >
                            <div className="text-[10px] uppercase text-amber-300 font-semibold">Zero Audio</div>
                            <div className="text-lg font-bold font-mono text-amber-300">{data.summary.zeroAudioCount}</div>
                            <div className="text-[10px] text-slate-500">0 Tx / 0 Rx RTP packets</div>
                        </button>
                        <button
                            type="button"
                            onClick={() => setIssueFilter(f => f === "short" ? "all" : "short")}
                            className={`text-left p-2.5 rounded-xl border transition cursor-pointer ${issueFilter === "short" ? "bg-sky-950/50 border-sky-500/60" : "bg-slate-950/70 border-slate-800 hover:border-sky-500/40"}`}
                        >
                            <div className="text-[10px] uppercase text-sky-300 font-semibold">Instant Drops (&lt;3s)</div>
                            <div className="text-lg font-bold font-mono text-sky-300">{data.summary.shortDropCount}</div>
                            <div className="text-[10px] text-slate-500">Connected then dropped</div>
                        </button>
                    </div>
                )}

                {tab === "cdr" && Array.isArray(data?.summary?.byGateway) && data.summary.byGateway.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
                        <span className="text-slate-500 font-sans text-[10px] uppercase font-bold">Gateways:</span>
                        {data.summary.byGateway.map((g: any) => (
                            <button
                                key={g.gateway}
                                type="button"
                                onClick={() => setGatewayFilter(curr => curr === g.gateway ? "" : g.gateway)}
                                className={`px-2 py-0.5 rounded-lg border transition cursor-pointer ${
                                    gatewayFilter === g.gateway
                                        ? "bg-cyan-500/20 text-cyan-200 border-cyan-500/50 font-bold"
                                        : "bg-slate-950 text-slate-300 border-slate-800 hover:border-slate-600"
                                }`}
                            >
                                {g.gateway}: <span className="text-white font-bold">{g.calls}</span>
                                {g.abnormal > 0 && <span className="text-rose-400 ml-1">({g.abnormal} abn)</span>}
                            </button>
                        ))}
                    </div>
                )}

                {/* Unity Diagnostic KPI Strip & Top Failing Users */}
                {tab === "unity" && data?.unitySummary && (
                    <div className="space-y-2.5 pt-2 border-t border-slate-800/80">
                        <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5">
                            <button
                                type="button"
                                onClick={() => { setFailuresOnly(false); setIssueFilter("all"); }}
                                className={`text-left p-2.5 rounded-xl border transition cursor-pointer ${issueFilter === "all" && !failuresOnly ? "bg-slate-800/80 border-sky-500/60" : "bg-slate-950/70 border-slate-800 hover:border-slate-700"}`}
                            >
                                <div className="text-[10px] uppercase text-slate-400 font-semibold">Audit Events ({windowKey.toUpperCase()})</div>
                                <div className="text-lg font-bold font-mono text-white">{(data.totalEvents ?? 0).toLocaleString()}</div>
                                <div className="text-[10px] text-slate-500">Latest {data.unitySummary.sampledEvents} inspected</div>
                            </button>
                            <button
                                type="button"
                                onClick={() => setIssueFilter(f => f === "failures" ? "all" : "failures")}
                                className={`text-left p-2.5 rounded-xl border transition cursor-pointer ${issueFilter === "failures" ? "bg-rose-950/50 border-rose-500/60" : "bg-slate-950/70 border-slate-800 hover:border-rose-500/40"}`}
                            >
                                <div className="text-[10px] uppercase text-rose-300 font-semibold">Auth / VMREST Failures</div>
                                <div className="text-lg font-bold font-mono text-rose-300">{data.unitySummary.failureCount}</div>
                                <div className="text-[10px] text-slate-500">Click to filter failures</div>
                            </button>
                            <div className="p-2.5 rounded-xl border bg-slate-950/70 border-slate-800">
                                <div className="text-[10px] uppercase text-amber-300 font-semibold">Unique Failing Users</div>
                                <div className="text-lg font-bold font-mono text-amber-300">{data.unitySummary.uniqueFailingUsers}</div>
                                <div className="text-[10px] text-slate-500">Distinct UserIDs failing</div>
                            </div>
                            <button
                                type="button"
                                onClick={() => setIssueFilter(f => f === "config" ? "all" : "config")}
                                className={`text-left p-2.5 rounded-xl border transition cursor-pointer ${issueFilter === "config" ? "bg-indigo-950/50 border-indigo-500/60" : "bg-slate-950/70 border-slate-800 hover:border-indigo-500/40"}`}
                            >
                                <div className="text-[10px] uppercase text-indigo-300 font-semibold">Admin / Config Changes</div>
                                <div className="text-lg font-bold font-mono text-indigo-300">{data.unitySummary.configChangeCount}</div>
                                <div className="text-[10px] text-slate-500">Updates, creates &amp; deletes</div>
                            </button>
                        </div>

                        {Array.isArray(data.unitySummary.topFailingUsers) && data.unitySummary.topFailingUsers.length > 0 && (
                            <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono">
                                <span className="text-slate-500 font-sans text-[10px] uppercase font-bold">Top Failing Users:</span>
                                {data.unitySummary.topFailingUsers.map((u: any) => (
                                    <button
                                        key={u.userId}
                                        type="button"
                                        onClick={() => { setSearchInput(u.userId); setSubmittedQuery(u.userId); fetchVoice(u.userId); }}
                                        className="px-2 py-0.5 rounded-lg bg-rose-950/40 hover:bg-rose-900/50 text-rose-200 border border-rose-800/50 cursor-pointer transition"
                                        title={`Filter Unity events for ${u.userId}`}
                                    >
                                        {u.userId} <span className="text-rose-400 font-bold">({u.count})</span>
                                    </button>
                                ))}
                            </div>
                        )}
                    </div>
                )}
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
                                    <th className="py-2.5 px-3 text-right">Duration / Ring</th>
                                    <th className="py-2.5 px-3">RTP Audio (Tx / Rx)</th>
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
                                                <td className="py-2.5 px-3 text-right whitespace-nowrap">
                                                    <div className={call.isShortDrop ? "text-amber-300 font-bold" : "text-slate-200 font-semibold"}>
                                                        {formatDuration(call.durationSec)}
                                                    </div>
                                                    {call.ringSec !== null && call.ringSec !== undefined && (
                                                        <div className="text-[10px] text-slate-500">Ring {call.ringSec}s</div>
                                                    )}
                                                </td>
                                                <td className="py-2.5 px-3 whitespace-nowrap">
                                                    {call.hasMediaStats ? (
                                                        <div className="flex flex-col gap-0.5">
                                                            <span className={`inline-flex w-fit items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-sans font-bold border ${
                                                                call.audioHealth === "ONE_WAY"
                                                                    ? "bg-red-500/20 text-red-200 border-red-500/50"
                                                                    : call.audioHealth === "NO_AUDIO"
                                                                    ? "bg-amber-500/20 text-amber-200 border-amber-500/45"
                                                                    : "bg-emerald-500/15 text-emerald-300 border-emerald-500/35"
                                                            }`}>
                                                                {call.audioHealth === "ONE_WAY" ? "ONE-WAY AUDIO" : call.audioHealth === "NO_AUDIO" ? "ZERO AUDIO" : "2-Way RTP"}
                                                            </span>
                                                            <span className="text-[10px] text-slate-400">
                                                                {call.txPackets?.toLocaleString() ?? 0} / {call.rxPackets?.toLocaleString() ?? 0} pkts
                                                            </span>
                                                        </div>
                                                    ) : (
                                                        <span className="text-slate-600">—</span>
                                                    )}
                                                </td>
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
                                                    <td colSpan={10} className="p-4">
                                                        <div className="space-y-2">
                                                            <div className="text-[10px] font-sans uppercase tracking-wider text-slate-400 font-bold">
                                                                Correlated Call Legs &amp; Feature Events ({call.legs.length})
                                                            </div>
                                                            {call.legs.map((leg: any, idx: number) => (
                                                                <div key={idx} className="p-2.5 rounded-xl bg-slate-900/90 border border-slate-800 space-y-1 text-[11px]">
                                                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                                                        <div className="flex items-center gap-2 flex-wrap">
                                                                            <span className="px-1.5 py-0.5 rounded bg-slate-800 text-sky-300 text-[10px] font-bold">{leg.eventType}</span>
                                                                            {leg.direction && (
                                                                                <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${leg.direction === "Inbound" ? "bg-cyan-950 text-cyan-300" : "bg-indigo-950 text-indigo-300"}`}>
                                                                                    {leg.direction}{leg.peerAddress ? `: ${leg.peerAddress}` : ""}
                                                                                </span>
                                                                            )}
                                                                            {leg.legType && <span className="text-emerald-300">{leg.legType}</span>}
                                                                            {leg.durationSec !== null && leg.durationSec !== undefined && (
                                                                                <span className="text-slate-300">Talk: {formatDuration(leg.durationSec)}</span>
                                                                            )}
                                                                            {leg.txPackets !== null && leg.rxPackets !== null && (
                                                                                <span className="text-amber-300">RTP Tx/Rx: {leg.txPackets}/{leg.rxPackets} pkts</span>
                                                                            )}
                                                                            {leg.featureName && <span className="text-purple-300">Feature: {leg.featureName}</span>}
                                                                            {leg.causeLabel && <span className="text-rose-300">{leg.causeLabel}</span>}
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
                                        <td className="py-2.5 px-3 text-white font-bold">
                                            <div className="flex items-center gap-1.5">
                                                <span>{ev.userId}</span>
                                                {ev.isFailure && ev.userId !== "—" && (
                                                    <Link
                                                        href={`/queries/account-lockout?user=${encodeURIComponent(ev.userId)}`}
                                                        className="text-[9px] font-sans px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/35 hover:bg-amber-500/25"
                                                        title="Check AD Account Lockout Investigator for this user"
                                                    >
                                                        Lockout?
                                                    </Link>
                                                )}
                                            </div>
                                        </td>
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
                                        <td className="py-2.5 px-4 text-[10px] text-slate-300 max-w-[380px]" title={ev.rawMessage}>
                                            {ev.auditDetails ? (
                                                <div className="truncate">{ev.auditDetails}</div>
                                            ) : (
                                                <div className="truncate text-slate-400">{ev.rawMessage}</div>
                                            )}
                                            {ev.auditCategory && (
                                                <div className="text-[9px] text-slate-500">{ev.auditCategory}</div>
                                            )}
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
