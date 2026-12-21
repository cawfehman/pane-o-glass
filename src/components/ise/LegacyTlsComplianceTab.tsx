"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
    AlertTriangle,
    ArrowUpDown,
    ArrowUp,
    ArrowDown,
    Download,
    RefreshCw,
    Search,
    ShieldAlert,
    ShieldCheck,
    Wifi,
    Server,
    ExternalLink,
    X
} from "lucide-react";
import {
    EntityEnrichmentDrawer,
    EntityHoverTrigger,
    type EntityDrawerTarget
} from "@/components/enrichment/EntityEnrichmentDrawer";

interface LegacyTlsEndpoint {
    macAddress: string | null;
    ipAddress: string | null;
    userName: string | null;
    tlsVersion: string;
    tlsBucket: "tls10" | "tls11" | "ssl3" | "other";
    tlsCipher: string | null;
    eapTunnel: string | null;
    endpointProfile: string;
    connectionType: "WIRELESS" | "WIRED";
    ssid: string | null;
    apName: string | null;
    nasName: string | null;
    switchHostname: string | null;
    switchPort: string | null;
    site: string | null;
    idf: string | null;
    subnetCidr: string | null;
    vlanId: string | null;
    authCount: number;
    firstSeen: string;
    lastSeen: string;
}

interface LegacyTlsResponse {
    configured: boolean;
    window: string;
    generatedAt: string;
    truncated?: boolean;
    warning?: string;
    summary: {
        totalEndpoints: number;
        totalEvents: number;
        tls10Count: number;
        tls11Count: number;
        ssl3Count: number;
        otherLegacyCount: number;
        topProfiles: Array<{ profile: string; count: number }>;
        topSites: Array<{ site: string; count: number }>;
    };
    endpoints: LegacyTlsEndpoint[];
}

type SortKey = "tlsVersion" | "macAddress" | "userName" | "endpointProfile" | "site" | "authCount" | "lastSeen";

function csvSafeCell(val: unknown): string {
    let s = String(val ?? "");
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return `"${s.replace(/"/g, '""')}"`;
}

function formatShortTime(iso?: string | null) {
    if (!iso) return "—";
    try {
        return new Date(iso).toLocaleString("en-US", {
            month: "short",
            day: "numeric",
            hour: "2-digit",
            minute: "2-digit"
        });
    } catch {
        return iso;
    }
}

function tlsBadgeStyle(bucket: string) {
    if (bucket === "ssl3") return "bg-rose-500/20 text-rose-200 border-rose-500/50";
    if (bucket === "tls10") return "bg-red-500/20 text-red-200 border-red-500/45";
    return "bg-amber-500/20 text-amber-200 border-amber-500/45";
}

export default function LegacyTlsComplianceTab({
    onTriageEndpoint
}: {
    onTriageEndpoint?: (identifier: string) => void;
}) {
    const [windowKey, setWindowKey] = useState<"24h" | "7d" | "30d">("7d");
    const [data, setData] = useState<LegacyTlsResponse | null>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const [search, setSearch] = useState("");
    const [bucketFilter, setBucketFilter] = useState<"all" | "tls10" | "tls11" | "ssl3">("all");
    const [profileFilter, setProfileFilter] = useState<string | null>(null);
    const [siteFilter, setSiteFilter] = useState<string | null>(null);

    const [sortKey, setSortKey] = useState<SortKey>("lastSeen");
    const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(50);

    const [drawerTarget, setDrawerTarget] = useState<EntityDrawerTarget | null>(null);

    const fetchData = async (win = windowKey) => {
        setLoading(true);
        setError(null);
        try {
            const res = await fetch(`/api/ise/legacy-tls?window=${encodeURIComponent(win)}`, { cache: "no-store" });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || "Failed to query legacy TLS endpoints");
            setData(json);
            setPage(1);
        } catch (err: any) {
            setError(err.message || "Failed to load legacy TLS compliance report");
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        fetchData(windowKey);
    }, [windowKey]);

    const toggleSort = (key: SortKey) => {
        if (sortKey === key) {
            setSortDir(d => (d === "asc" ? "desc" : "asc"));
        } else {
            setSortKey(key);
            setSortDir(key === "authCount" || key === "lastSeen" ? "desc" : "asc");
        }
        setPage(1);
    };

    const filtered = useMemo(() => {
        const list = data?.endpoints || [];
        const q = search.trim().toLowerCase();
        return list.filter(ep => {
            if (bucketFilter !== "all" && ep.tlsBucket !== bucketFilter) return false;
            if (profileFilter && ep.endpointProfile !== profileFilter) return false;
            if (siteFilter && ep.site !== siteFilter) return false;
            if (q) {
                const hay = [
                    ep.macAddress,
                    ep.ipAddress,
                    ep.userName,
                    ep.tlsVersion,
                    ep.tlsCipher,
                    ep.endpointProfile,
                    ep.site,
                    ep.idf,
                    ep.ssid,
                    ep.apName,
                    ep.switchHostname,
                    ep.switchPort,
                    ep.nasName
                ]
                    .filter(Boolean)
                    .join(" ")
                    .toLowerCase();
                if (!hay.includes(q)) return false;
            }
            return true;
        });
    }, [data, search, bucketFilter, profileFilter, siteFilter]);

    const sorted = useMemo(() => {
        const copy = [...filtered];
        copy.sort((a, b) => {
            let cmp = 0;
            if (sortKey === "authCount") {
                cmp = a.authCount - b.authCount;
            } else {
                const av = String((a as any)[sortKey] || "").toLowerCase();
                const bv = String((b as any)[sortKey] || "").toLowerCase();
                cmp = av.localeCompare(bv);
            }
            return sortDir === "asc" ? cmp : -cmp;
        });
        return copy;
    }, [filtered, sortKey, sortDir]);

    const totalPages = Math.max(1, Math.ceil(sorted.length / pageSize));
    const safePage = Math.min(page, totalPages);
    const paged = useMemo(() => {
        const start = (safePage - 1) * pageSize;
        return sorted.slice(start, start + pageSize);
    }, [sorted, safePage, pageSize]);

    const handleExportCsv = () => {
        if (!sorted.length) return;
        // Fire-and-forget audit log ping
        fetch(`/api/ise/legacy-tls?window=${encodeURIComponent(windowKey)}&export=1`).catch(() => {});
        const headers = [
            "TLS Version",
            "TLS Cipher",
            "EAP Tunnel",
            "MAC Address",
            "IP Address",
            "Username / Identity",
            "Endpoint Profile",
            "Connection",
            "Site",
            "IDF",
            "AP / Switch",
            "Switch Port",
            "SSID",
            "Auth Count",
            "Last Seen"
        ];
        const rows = sorted.map(ep => [
            ep.tlsVersion,
            ep.tlsCipher || "",
            ep.eapTunnel || "",
            ep.macAddress || "",
            ep.ipAddress || "",
            ep.userName || "",
            ep.endpointProfile,
            ep.connectionType,
            ep.site || "",
            ep.idf || "",
            ep.apName || ep.switchHostname || ep.nasName || "",
            ep.switchPort || "",
            ep.ssid || "",
            ep.authCount,
            ep.lastSeen
        ]);
        const csv = [headers.map(csvSafeCell).join(","), ...rows.map(r => r.map(csvSafeCell).join(","))].join("\r\n");
        const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `ise-legacy-tls-${windowKey}-${new Date().toISOString().slice(0, 10)}.csv`;
        a.click();
        URL.revokeObjectURL(url);
    };

    const renderSortIcon = (key: SortKey) => {
        if (sortKey !== key) return <ArrowUpDown className="w-3 h-3 opacity-40" />;
        return sortDir === "asc" ? <ArrowUp className="w-3 h-3 text-sky-400" /> : <ArrowDown className="w-3 h-3 text-sky-400" />;
    };

    const renderPaginationBar = () => (
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 bg-slate-950/70 border-y border-slate-800/80 text-xs text-slate-400">
            <div className="flex items-center gap-3">
                <span>
                    Showing <strong className="text-white">{sorted.length === 0 ? 0 : (safePage - 1) * pageSize + 1}</strong>–
                    <strong className="text-white">{Math.min(safePage * pageSize, sorted.length)}</strong> of{" "}
                    <strong className="text-white">{sorted.length.toLocaleString()}</strong> endpoints
                </span>
                <label className="flex items-center gap-1.5">
                    <span>Rows:</span>
                    <select
                        value={pageSize}
                        onChange={(e) => {
                            setPageSize(Number(e.target.value));
                            setPage(1);
                        }}
                        className="bg-slate-900 border border-slate-700 rounded px-2 py-0.5 text-slate-200 text-xs"
                    >
                        {[25, 50, 100, 250].map(n => (
                            <option key={n} value={n}>{n}</option>
                        ))}
                    </select>
                </label>
            </div>
            <div className="flex items-center gap-2">
                <button
                    type="button"
                    disabled={safePage <= 1}
                    onClick={() => setPage(p => Math.max(1, p - 1))}
                    className="px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-700 text-slate-200 disabled:opacity-40 hover:bg-slate-800 cursor-pointer"
                >
                    &lt; Prev
                </button>
                <span className="font-mono text-slate-300">
                    Page {safePage} of {totalPages}
                </span>
                <button
                    type="button"
                    disabled={safePage >= totalPages}
                    onClick={() => setPage(p => Math.min(totalPages, p + 1))}
                    className="px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-700 text-slate-200 disabled:opacity-40 hover:bg-slate-800 cursor-pointer"
                >
                    Next &gt;
                </button>
            </div>
        </div>
    );

    const summary = data?.summary;

    return (
        <div className="flex flex-col gap-4">
            {/* Header & Controls */}
            <div className="glass-card p-4 flex flex-wrap items-center justify-between gap-3">
                <div>
                    <div className="flex items-center gap-2">
                        <ShieldAlert className="w-5 h-5 text-rose-400" />
                        <h3 className="text-base font-bold text-white m-0">
                            Legacy EAP TLS (&lt; 1.2) Compliance Report
                        </h3>
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-rose-500/15 text-rose-300 border border-rose-500/35">
                            Exception-Only
                        </span>
                    </div>
                    <p className="text-xs text-slate-400 mt-1 mb-0">
                        Endpoints authenticating via Cisco ISE using deprecated SSLv3, TLSv1.0, or TLSv1.1 — deduplicated by MAC and enriched with IPAM site &amp; switchport location.
                    </p>
                </div>

                <div className="flex items-center gap-2 flex-wrap">
                    <div className="flex items-center bg-slate-950/80 border border-slate-800 rounded-xl p-1">
                        {(["24h", "7d", "30d"] as const).map(win => (
                            <button
                                key={win}
                                type="button"
                                onClick={() => setWindowKey(win)}
                                className={`px-3 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                                    windowKey === win
                                        ? "bg-sky-500/20 text-sky-300 border border-sky-500/40"
                                        : "text-slate-400 hover:text-white border border-transparent"
                                }`}
                            >
                                {win.toUpperCase()}
                            </button>
                        ))}
                    </div>

                    <button
                        type="button"
                        onClick={handleExportCsv}
                        disabled={sorted.length === 0}
                        className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-slate-900 border border-slate-700 text-slate-200 hover:bg-slate-800 disabled:opacity-40 flex items-center gap-1.5 cursor-pointer"
                    >
                        <Download className="w-3.5 h-3.5" />
                        Export CSV
                    </button>

                    <button
                        type="button"
                        onClick={() => fetchData(windowKey)}
                        disabled={loading}
                        className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-sky-500/15 border border-sky-500/40 text-sky-300 hover:bg-sky-500/25 flex items-center gap-1.5 cursor-pointer"
                    >
                        <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
                        Refresh
                    </button>
                </div>
            </div>

            {error && (
                <div className="p-3.5 rounded-xl bg-rose-950/60 border border-rose-700/60 text-xs text-rose-200 flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
                    <span>{error}</span>
                </div>
            )}

            {data?.warning && (
                <div className="p-3.5 rounded-xl bg-amber-950/50 border border-amber-700/60 text-xs text-amber-200 flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                    <span>{data.warning}</span>
                </div>
            )}

            {/* KPI Cards */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <button
                    type="button"
                    onClick={() => { setBucketFilter("all"); setPage(1); }}
                    className={`text-left p-4 rounded-2xl border transition-all cursor-pointer ${
                        bucketFilter === "all"
                            ? "bg-slate-900/90 border-sky-500/50"
                            : "bg-slate-950/70 border-slate-800 hover:border-slate-700"
                    }`}
                >
                    <div className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold">Unique Legacy Endpoints</div>
                    <div className="text-2xl font-bold text-white font-mono mt-1">
                        {loading && !data ? "…" : (summary?.totalEndpoints ?? 0).toLocaleString()}
                    </div>
                    <div className="text-[11px] text-slate-500 mt-1">
                        {(summary?.totalEvents ?? 0).toLocaleString()} auth events ({windowKey.toUpperCase()})
                    </div>
                </button>

                <button
                    type="button"
                    onClick={() => { setBucketFilter(b => (b === "tls10" ? "all" : "tls10")); setPage(1); }}
                    className={`text-left p-4 rounded-2xl border transition-all cursor-pointer ${
                        bucketFilter === "tls10"
                            ? "bg-red-950/40 border-red-500/60"
                            : "bg-slate-950/70 border-slate-800 hover:border-red-500/40"
                    }`}
                >
                    <div className="text-[11px] uppercase tracking-wider text-red-300 font-semibold">TLSv1.0</div>
                    <div className="text-2xl font-bold text-red-300 font-mono mt-1">
                        {loading && !data ? "…" : (summary?.tls10Count ?? 0).toLocaleString()}
                    </div>
                    <div className="text-[11px] text-slate-500 mt-1">High-priority remediation</div>
                </button>

                <button
                    type="button"
                    onClick={() => { setBucketFilter(b => (b === "tls11" ? "all" : "tls11")); setPage(1); }}
                    className={`text-left p-4 rounded-2xl border transition-all cursor-pointer ${
                        bucketFilter === "tls11"
                            ? "bg-amber-950/40 border-amber-500/60"
                            : "bg-slate-950/70 border-slate-800 hover:border-amber-500/40"
                    }`}
                >
                    <div className="text-[11px] uppercase tracking-wider text-amber-300 font-semibold">TLSv1.1</div>
                    <div className="text-2xl font-bold text-amber-300 font-mono mt-1">
                        {loading && !data ? "…" : (summary?.tls11Count ?? 0).toLocaleString()}
                    </div>
                    <div className="text-[11px] text-slate-500 mt-1">Deprecated protocol</div>
                </button>

                <button
                    type="button"
                    onClick={() => { setBucketFilter(b => (b === "ssl3" ? "all" : "ssl3")); setPage(1); }}
                    className={`text-left p-4 rounded-2xl border transition-all cursor-pointer ${
                        bucketFilter === "ssl3"
                            ? "bg-rose-950/40 border-rose-500/60"
                            : "bg-slate-950/70 border-slate-800 hover:border-rose-500/40"
                    }`}
                >
                    <div className="text-[11px] uppercase tracking-wider text-rose-300 font-semibold">SSLv3 / Legacy SSL</div>
                    <div className="text-2xl font-bold text-rose-300 font-mono mt-1">
                        {loading && !data ? "…" : (summary?.ssl3Count ?? 0).toLocaleString()}
                    </div>
                    <div className="text-[11px] text-slate-500 mt-1">Critical legacy protocol</div>
                </button>
            </div>

            {/* Top Profiles & Top Sites Quick-Filter Pills */}
            {summary && (summary.topProfiles.length > 0 || summary.topSites.length > 0) && (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                    <div className="p-3.5 rounded-2xl bg-slate-950/70 border border-slate-800">
                        <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-2">
                            Top Endpoint Profiles (Click to Filter)
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                            {summary.topProfiles.map(p => (
                                <button
                                    key={p.profile}
                                    type="button"
                                    onClick={() => {
                                        setProfileFilter(curr => (curr === p.profile ? null : p.profile));
                                        setPage(1);
                                    }}
                                    className={`px-2.5 py-1 rounded-lg text-xs border transition-all cursor-pointer flex items-center gap-1.5 ${
                                        profileFilter === p.profile
                                            ? "bg-indigo-500/25 text-indigo-200 border-indigo-400/60 font-bold"
                                            : "bg-slate-900 text-slate-300 border-slate-800 hover:border-slate-600"
                                    }`}
                                >
                                    <span className="truncate max-w-[180px]">{p.profile}</span>
                                    <span className="font-mono text-[11px] text-indigo-300">{p.count}</span>
                                </button>
                            ))}
                        </div>
                    </div>

                    <div className="p-3.5 rounded-2xl bg-slate-950/70 border border-slate-800">
                        <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-2">
                            Top Affected Sites (Click to Filter)
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                            {summary.topSites.length > 0 ? summary.topSites.map(s => (
                                <button
                                    key={s.site}
                                    type="button"
                                    onClick={() => {
                                        setSiteFilter(curr => (curr === s.site ? null : s.site));
                                        setPage(1);
                                    }}
                                    className={`px-2.5 py-1 rounded-lg text-xs border transition-all cursor-pointer flex items-center gap-1.5 ${
                                        siteFilter === s.site
                                            ? "bg-cyan-500/25 text-cyan-200 border-cyan-400/60 font-bold"
                                            : "bg-slate-900 text-slate-300 border-slate-800 hover:border-slate-600"
                                    }`}
                                >
                                    <span className="font-mono">{s.site}</span>
                                    <span className="font-mono text-[11px] text-cyan-300">{s.count}</span>
                                </button>
                            )) : (
                                <span className="text-xs text-slate-500">No IPAM site correlation yet for matched MACs.</span>
                            )}
                        </div>
                    </div>
                </div>
            )}

            {/* Table Card */}
            <div className="rounded-2xl bg-slate-950/80 border border-slate-800 overflow-hidden flex flex-col">
                {/* Search & Active Filters */}
                <div className="p-3.5 flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/80">
                    <div className="relative flex-1 min-w-[240px] max-w-md">
                        <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                            type="text"
                            value={search}
                            onChange={(e) => {
                                setSearch(e.target.value);
                                setPage(1);
                            }}
                            placeholder="Filter MAC, IP, username, profile, cipher, site, AP, switch..."
                            className="w-full pl-9 pr-3 py-1.5 rounded-xl bg-slate-900 border border-slate-700/80 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-sky-500"
                        />
                    </div>

                    <div className="flex items-center gap-2 flex-wrap">
                        {profileFilter && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-indigo-500/20 text-indigo-200 border border-indigo-500/40">
                                Profile: {profileFilter}
                                <button type="button" onClick={() => setProfileFilter(null)} className="cursor-pointer"><X className="w-3 h-3" /></button>
                            </span>
                        )}
                        {siteFilter && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-cyan-500/20 text-cyan-200 border border-cyan-500/40">
                                Site: {siteFilter}
                                <button type="button" onClick={() => setSiteFilter(null)} className="cursor-pointer"><X className="w-3 h-3" /></button>
                            </span>
                        )}
                        {bucketFilter !== "all" && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-rose-500/20 text-rose-200 border border-rose-500/40">
                                Protocol: {bucketFilter.toUpperCase()}
                                <button type="button" onClick={() => setBucketFilter("all")} className="cursor-pointer"><X className="w-3 h-3" /></button>
                            </span>
                        )}
                    </div>
                </div>

                {/* Top Pagination */}
                {renderPaginationBar()}

                {/* Scrollable Table with Sticky Header */}
                <div className="overflow-x-auto max-h-[60vh] overflow-y-auto custom-scrollbar">
                    {loading && !data ? (
                        <div className="py-16 text-center text-xs text-slate-400">
                            Scanning Cisco ISE passed authentications for legacy TLS (&lt; 1.2)...
                        </div>
                    ) : sorted.length === 0 ? (
                        <div className="py-16 flex flex-col items-center gap-2 text-center px-4">
                            <ShieldCheck className="w-8 h-8 text-emerald-400" />
                            <div className="text-sm font-bold text-white">
                                {data?.endpoints?.length === 0
                                    ? `No Legacy EAP TLS (< 1.2) Endpoints Observed in Last ${windowKey.toUpperCase()}`
                                    : "No endpoints match your current filters"}
                            </div>
                            <p className="text-xs text-slate-400 max-w-md">
                                {data?.endpoints?.length === 0
                                    ? "All inspected EAP-TLS / PEAP authentications in this window negotiated TLS 1.2 or higher."
                                    : "Clear one or more active filters to view all detected legacy TLS endpoints."}
                            </p>
                        </div>
                    ) : (
                        <table className="w-full text-left border-collapse text-xs">
                            <thead className="sticky top-0 z-10 bg-slate-900/95 backdrop-blur border-b border-slate-800 text-[10px] uppercase tracking-wider text-slate-400">
                                <tr>
                                    <th className="py-2.5 px-3 cursor-pointer hover:text-white" onClick={() => toggleSort("tlsVersion")}>
                                        <span className="inline-flex items-center gap-1">TLS / Cipher {renderSortIcon("tlsVersion")}</span>
                                    </th>
                                    <th className="py-2.5 px-3 cursor-pointer hover:text-white" onClick={() => toggleSort("macAddress")}>
                                        <span className="inline-flex items-center gap-1">Endpoint (MAC / IP) {renderSortIcon("macAddress")}</span>
                                    </th>
                                    <th className="py-2.5 px-3 cursor-pointer hover:text-white" onClick={() => toggleSort("userName")}>
                                        <span className="inline-flex items-center gap-1">Identity {renderSortIcon("userName")}</span>
                                    </th>
                                    <th className="py-2.5 px-3 cursor-pointer hover:text-white" onClick={() => toggleSort("endpointProfile")}>
                                        <span className="inline-flex items-center gap-1">Endpoint Profile {renderSortIcon("endpointProfile")}</span>
                                    </th>
                                    <th className="py-2.5 px-3 cursor-pointer hover:text-white" onClick={() => toggleSort("site")}>
                                        <span className="inline-flex items-center gap-1">Location / Attachment {renderSortIcon("site")}</span>
                                    </th>
                                    <th className="py-2.5 px-3 text-right cursor-pointer hover:text-white" onClick={() => toggleSort("authCount")}>
                                        <span className="inline-flex items-center gap-1 justify-end">Auths {renderSortIcon("authCount")}</span>
                                    </th>
                                    <th className="py-2.5 px-3 text-right cursor-pointer hover:text-white" onClick={() => toggleSort("lastSeen")}>
                                        <span className="inline-flex items-center gap-1 justify-end">Last Seen {renderSortIcon("lastSeen")}</span>
                                    </th>
                                    <th className="py-2.5 px-3 text-right">Action</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-800/70">
                                {paged.map((ep, idx) => (
                                    <tr key={`${ep.macAddress || ep.userName || idx}`} className="hover:bg-slate-900/60 transition-colors">
                                        <td className="py-2.5 px-3 align-top">
                                            <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border ${tlsBadgeStyle(ep.tlsBucket)}`}>
                                                <AlertTriangle className="w-3 h-3 shrink-0" />
                                                {ep.tlsVersion}
                                            </span>
                                            {ep.tlsCipher && (
                                                <div className="text-[10px] font-mono text-slate-500 mt-1 truncate max-w-[170px]" title={ep.tlsCipher}>
                                                    {ep.tlsCipher}
                                                </div>
                                            )}
                                        </td>
                                        <td className="py-2.5 px-3 align-top font-mono">
                                            <EntityHoverTrigger
                                                ip={ep.ipAddress}
                                                mac={ep.macAddress}
                                                ap={ep.apName}
                                                onOpenDrawer={setDrawerTarget}
                                            >
                                                <div className="text-sky-300 font-bold hover:underline">
                                                    {ep.macAddress || "—"}
                                                </div>
                                                <div className="text-[11px] text-slate-400">
                                                    {ep.ipAddress || "No IP logged"}
                                                </div>
                                            </EntityHoverTrigger>
                                        </td>
                                        <td className="py-2.5 px-3 align-top">
                                            <div className="text-slate-200 font-medium truncate max-w-[160px]" title={ep.userName || ""}>
                                                {ep.userName || "—"}
                                            </div>
                                            {ep.eapTunnel && (
                                                <div className="text-[10px] text-slate-500">{ep.eapTunnel}</div>
                                            )}
                                        </td>
                                        <td className="py-2.5 px-3 align-top">
                                            <span className="text-indigo-300 font-medium">{ep.endpointProfile}</span>
                                        </td>
                                        <td className="py-2.5 px-3 align-top">
                                            <div className="flex items-center gap-1.5 text-slate-200">
                                                {ep.connectionType === "WIRELESS" ? (
                                                    <Wifi className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                                                ) : (
                                                    <Server className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                                                )}
                                                <span className="font-mono text-[11px] truncate max-w-[190px]">
                                                    {ep.apName || ep.switchHostname || ep.nasName || "—"}
                                                </span>
                                            </div>
                                            <div className="text-[10px] text-slate-400 mt-0.5 flex items-center gap-1.5 flex-wrap">
                                                {ep.site && <span className="font-mono text-cyan-300">{ep.site}{ep.idf ? `/${ep.idf}` : ""}</span>}
                                                {ep.switchPort && <span className="font-mono text-slate-500">{ep.switchPort}</span>}
                                                {ep.ssid && <span className="text-sky-400/90">SSID: {ep.ssid}</span>}
                                            </div>
                                        </td>
                                        <td className="py-2.5 px-3 align-top text-right font-mono text-slate-300">
                                            {ep.authCount}
                                        </td>
                                        <td className="py-2.5 px-3 align-top text-right text-slate-400 whitespace-nowrap">
                                            {formatShortTime(ep.lastSeen)}
                                        </td>
                                        <td className="py-2.5 px-3 align-top text-right whitespace-nowrap">
                                            {onTriageEndpoint && (ep.macAddress || ep.ipAddress || ep.userName) && (
                                                <button
                                                    type="button"
                                                    onClick={() => onTriageEndpoint(ep.macAddress || ep.ipAddress || ep.userName!)}
                                                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold bg-sky-500/15 text-sky-300 border border-sky-500/35 hover:bg-sky-500/25 cursor-pointer"
                                                    title="Open in ISE Endpoint Triage & Connection Path Visualizer"
                                                >
                                                    Triage <ExternalLink className="w-3 h-3" />
                                                </button>
                                            )}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    )}
                </div>

                {/* Bottom Pagination */}
                {renderPaginationBar()}
            </div>

            <EntityEnrichmentDrawer target={drawerTarget} onClose={() => setDrawerTarget(null)} />
        </div>
    );
}
