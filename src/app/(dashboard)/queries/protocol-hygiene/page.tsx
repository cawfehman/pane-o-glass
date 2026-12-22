"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
    Lock,
    ShieldAlert,
    Terminal,
    KeyRound,
    Database,
    RefreshCw,
    Download,
    Search,
    AlertTriangle,
    ShieldCheck,
    Loader2,
    Flame,
    X,
    Cpu,
    FileKey
} from "lucide-react";
import { PaginationControls } from "@/components/common/PaginationControls";
import {
    EntityEnrichmentDrawer,
    EntityHoverTrigger,
    type EntityDrawerTarget
} from "@/components/enrichment/EntityEnrichmentDrawer";
import { PqcReadinessPanel } from "@/components/security/PqcReadinessPanel";
import { CertificateInventoryPanel } from "@/components/security/CertificateInventoryPanel";
import { RemediationModal, remediationBadgeMeta } from "@/components/security/RemediationModal";

type Category = "pqc" | "certs" | "tls" | "ldap" | "ssh" | "ntlm";
type WindowKey = "24h" | "7d" | "30d" | "90d";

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
            minute: "2-digit"
        });
    } catch {
        return iso;
    }
}

export default function ProtocolHygienePage() {
    const [category, setCategory] = useState<Category>("pqc");
    const [windowKey, setWindowKey] = useState<WindowKey>("30d");
    const [localOnly, setLocalOnly] = useState(true);
    const [includeAnonymous, setIncludeAnonymous] = useState(false);
    const [showQuiet, setShowQuiet] = useState(true);
    const [statusFilter, setStatusFilter] = useState<string>("ALL");

    const [data, setData] = useState<any>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const [search, setSearch] = useState("");
    const [siteFilter, setSiteFilter] = useState<string | null>(null);
    const [sortMode, setSortMode] = useState<"worst" | "clients" | "recent" | "oldest">("worst");
    const [page, setPage] = useState(1);
    const [limit, setLimit] = useState(50);
    const [drawerTarget, setDrawerTarget] = useState<EntityDrawerTarget | null>(null);
    const [editingFinding, setEditingFinding] = useState<any | null>(null);

    const fetchReport = async (live = false) => {
        setLoading(true);
        setError(null);
        try {
            const params = new URLSearchParams({
                category,
                window: windowKey,
                localOnly: localOnly ? "1" : "0",
                includeAnonymous: includeAnonymous ? "1" : "0"
            });
            if (live) params.set("live", "1");
            const res = await fetch(`/api/security/protocol-hygiene?${params.toString()}`, { cache: "no-store" });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || "Failed to query protocol hygiene telemetry");
            setData(json);
            setPage(1);
        } catch (err: any) {
            setError(err.message || "Failed to load protocol hygiene report");
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        fetchReport(false);
    }, [category, windowKey, localOnly, includeAnonymous]);

    const activeData = data?.category === category ? data : null;

    const baseRows = useMemo(() => {
        if (category === "pqc" || category === "certs") return [];
        return (Array.isArray(activeData?.rows) ? activeData.rows : []).filter((r: any) => showQuiet || !r.isQuiet7d);
    }, [activeData, showQuiet, category]);

    const scoreRow = (r: any) => {
        if (category === "ntlm") return (r.failureCount || 0) * 10 + (r.eventCount || 0);
        if (category === "ssh") return (r.eventCount || 0) * Math.max(1, (r.weaknesses || []).length);
        if (category === "tls") {
            const v = String(r.sslVersion || "").toLowerCase();
            const mult = v.includes("ssl") ? 4 : v.includes("1.0") ? 2 : 1;
            return (r.eventCount || 0) * mult + (r.uniqueClients || 0) * 5;
        }
        return (r.eventCount || 0) + ((r.bindErrors || 0) + (r.logonFailures || 0)) * 5;
    };

    const worstOffenders = useMemo(() => {
        const activeOnly = baseRows.filter((r: any) => !r.isQuiet7d);
        const pool = activeOnly.length > 0 ? activeOnly : baseRows;
        return [...pool].sort((a, b) => scoreRow(b) - scoreRow(a)).slice(0, 5);
    }, [baseRows, category]);

    const topSites = useMemo(() => {
        const counts = new Map<string, number>();
        for (const r of baseRows) {
            if (r.site) counts.set(r.site, (counts.get(r.site) || 0) + 1);
        }
        return Array.from(counts.entries())
            .map(([site, count]) => ({ site, count }))
            .sort((a, b) => b.count - a.count)
            .slice(0, 8);
    }, [baseRows]);

    const filteredRows = useMemo(() => {
        let list = baseRows;
        if (siteFilter) list = list.filter((r: any) => r.site === siteFilter);
        if (statusFilter === "ACTIONABLE") {
            list = list.filter((r: any) => ["OPEN", "IN_PROGRESS", "REGRESSED"].includes(r.remediationStatus || "OPEN"));
        } else if (statusFilter !== "ALL") {
            list = list.filter((r: any) => (r.remediationStatus || "OPEN") === statusFilter);
        }
        const q = search.trim().toLowerCase();
        if (q) list = list.filter((r: any) => JSON.stringify(r).toLowerCase().includes(q));
        const copy = [...list];
        copy.sort((a: any, b: any) => {
            if (sortMode === "worst") return scoreRow(b) - scoreRow(a);
            if (sortMode === "clients") return (b.uniqueClients || 0) - (a.uniqueClients || 0) || (b.eventCount || 0) - (a.eventCount || 0);
            if (sortMode === "oldest") return String(a.firstSeen || a.lastSeen || "").localeCompare(String(b.firstSeen || b.lastSeen || ""));
            return String(b.lastSeen || "").localeCompare(String(a.lastSeen || ""));
        });
        return copy;
    }, [baseRows, siteFilter, statusFilter, search, sortMode, category]);

    const paginatedRows = useMemo(() => {
        const start = (page - 1) * limit;
        return filteredRows.slice(start, start + limit);
    }, [filteredRows, page, limit]);

    const handleExportCsv = () => {
        if (!filteredRows.length) return;
        const params = new URLSearchParams({ category, window: windowKey, export: "1" });
        fetch(`/api/security/protocol-hygiene?${params.toString()}`).catch(() => {});

        let headers: string[] = [];
        let rows: any[][] = [];
        if (category === "tls") {
            headers = ["Dest IP", "Dest Hostname", "Port", "SNI", "TLS Version", "Cipher", "Cert Subject", "Site", "Unique Clients", "Events", "Last Seen"];
            rows = filteredRows.map((r: any) => [r.destIp, r.destHostname || "", r.destPort, r.sni || "", r.sslVersion, r.sslCipher || "", r.sslSubject || "", r.site || "", r.uniqueClients, r.eventCount, r.lastSeen]);
        } else if (category === "ldap") {
            headers = ["Source IP", "Source Host", "Dest DC IP", "Dest Host", "Port", "Site", "Sample Query", "Bind Errors", "Logon Failures", "Events", "Last Seen"];
            rows = filteredRows.map((r: any) => [r.srcIp, r.srcHostname || "", r.destIp, r.destHostname || "", r.destPort, r.site || "", r.sampleQuery || "", r.bindErrors, r.logonFailures, r.eventCount, r.lastSeen]);
        } else if (category === "ssh") {
            headers = ["Dest IP", "Dest Hostname", "Port", "SSH Server", "SSH Version", "Weak Algorithms", "Site", "Unique Clients", "Events", "Last Seen"];
            rows = filteredRows.map((r: any) => [r.destIp, r.destHostname || "", r.destPort, r.sshServer || "", r.sshVersion, (r.weaknesses || []).join("; "), r.site || "", r.uniqueClients, r.eventCount, r.lastSeen]);
        } else {
            headers = ["Source IP", "Source Host", "Dest IP", "Dest Host", "Port", "Domain", "Username", "Site", "Failures", "Successes", "Total Events", "Last Seen"];
            rows = filteredRows.map((r: any) => [r.srcIp, r.srcHostname || "", r.destIp, r.destHostname || "", r.destPort, r.domain || "", r.username, r.site || "", r.failureCount, r.successCount, r.eventCount, r.lastSeen]);
        }
        const csv = [headers.map(csvSafeCell).join(","), ...rows.map(r => r.map(csvSafeCell).join(","))].join("\r\n");
        const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `protocol-hygiene-${category}-${windowKey}-${new Date().toISOString().slice(0, 10)}.csv`;
        a.click();
        URL.revokeObjectURL(url);
    };

    const tabs: Array<{ id: Category; label: string; desc: string; icon: React.ReactNode }> = [
        { id: "pqc", label: "PQC & CBOM", desc: "Passive TLS/SSH inventory & ML-KEM readiness", icon: <Cpu className="w-3.5 h-3.5 text-emerald-400" /> },
        { id: "certs", label: "Certificates & PKI", desc: "X.509 expiry, weak keys & self-signed certs", icon: <FileKey className="w-3.5 h-3.5 text-sky-400" /> },
        { id: "tls", label: "Legacy TLS (< 1.2)", desc: "SSLv3 / TLS 1.0 / TLS 1.1 services", icon: <Lock className="w-3.5 h-3.5 text-rose-400" /> },
        { id: "ldap", label: "Cleartext LDAP", desc: "Unsigned port 389 / 3268 binds", icon: <Database className="w-3.5 h-3.5 text-amber-400" /> },
        { id: "ssh", label: "Weak / Legacy SSH", desc: "SSHv1, SHA-1 KEX/MAC, CBC, ssh-rsa", icon: <Terminal className="w-3.5 h-3.5 text-orange-400" /> },
        { id: "ntlm", label: "NTLM Hotspots", desc: "NTLM auth & failure tracking", icon: <KeyRound className="w-3.5 h-3.5 text-purple-400" /> }
    ];

    return (
        <div className="p-4 lg:p-6 space-y-5 max-w-[1680px] mx-auto">
            {/* Header */}
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 bg-slate-900/70 border border-slate-800 rounded-2xl p-4 shadow-xl">
                <div className="flex items-center gap-3">
                    <div className="p-3 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-400 shrink-0">
                        <ShieldAlert className="w-6 h-6" />
                    </div>
                    <div>
                        <h1 className="text-lg font-bold text-white tracking-tight flex items-center gap-2 flex-wrap">
                            Protocol Hygiene &amp; PQC Readiness Center
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/35">
                                CBOM + ML-KEM
                            </span>
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-sky-500/15 text-sky-300 border border-sky-500/35">
                                Vectra Stream
                            </span>
                        </h1>
                        <p className="text-xs text-slate-400">
                            90-day remediation tracker &amp; passive Cryptographic Bill of Materials across TLS, SSH, LDAP, and NTLM — served from PostgreSQL with IPAM enrichment.
                            {data?.syncJob?.lastRun && (
                                <span className="ml-2 text-emerald-400 font-mono">• Last Rollup: {formatTime(data.syncJob.lastRun)}</span>
                            )}
                            {data?.source === "live" && (
                                <span className="ml-2 text-amber-400 font-mono">• Live Graylog Mode</span>
                            )}
                        </p>
                    </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                    <div className="flex items-center bg-slate-950 p-0.5 rounded-xl border border-slate-800 text-xs">
                        {(["24h", "7d", "30d", "90d"] as const).map(w => (
                            <button
                                key={w}
                                type="button"
                                onClick={() => setWindowKey(w)}
                                className={`px-2.5 py-1 rounded-lg font-semibold transition cursor-pointer ${
                                    windowKey === w ? "bg-sky-600 text-white" : "text-slate-400 hover:text-white"
                                }`}
                            >
                                {w.toUpperCase()}
                            </button>
                        ))}
                    </div>

                    {category !== "pqc" && category !== "certs" && (
                        <>
                            <button
                                type="button"
                                onClick={() => fetchReport(true)}
                                disabled={loading}
                                className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-sky-300 text-xs font-semibold border border-slate-700 cursor-pointer"
                                title="Run an on-demand live Graylog query instead of reading the PostgreSQL rollup"
                            >
                                Live Scan
                            </button>

                            <button
                                type="button"
                                onClick={handleExportCsv}
                                disabled={filteredRows.length === 0}
                                className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 text-xs font-semibold border border-slate-700 flex items-center gap-1.5 cursor-pointer"
                            >
                                <Download className="w-3.5 h-3.5 text-emerald-400" />
                                <span>Export CSV</span>
                            </button>
                        </>
                    )}

                    <button
                        type="button"
                        onClick={() => fetchReport(false)}
                        disabled={loading}
                        className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 cursor-pointer"
                        title="Refresh"
                    >
                        <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin text-sky-400" : ""}`} />
                    </button>
                </div>
            </div>

            {/* Category Tabs */}
            <div className="grid grid-cols-2 lg:grid-cols-6 gap-2.5">
                {tabs.map(t => {
                    const active = category === t.id;
                    const badgeVal =
                        t.id === "pqc"
                            ? (activeData?.scorecard?.tlsTotal ?? null)
                            : t.id === "certs"
                            ? (activeData?.certSummary?.total ?? data?.categoryCounts?.certs ?? null)
                            : (data?.categoryCounts?.[t.id] ?? null);
                    return (
                        <button
                            key={t.id}
                            type="button"
                            onClick={() => { setCategory(t.id); setSearch(""); setSiteFilter(null); setStatusFilter("ALL"); setPage(1); }}
                            className={`text-left p-3.5 rounded-2xl border transition cursor-pointer ${
                                active
                                    ? "bg-slate-900 border-sky-500/60 shadow-lg"
                                    : "bg-slate-950/70 border-slate-800 hover:border-slate-700"
                            }`}
                        >
                            <div className="flex items-center justify-between gap-2 text-xs font-bold text-white">
                                <span className="flex items-center gap-2">{t.icon}<span>{t.label}</span></span>
                                {badgeVal !== null && (
                                    <span className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-200">
                                        {Number(badgeVal).toLocaleString()}
                                    </span>
                                )}
                            </div>
                            <div className="text-[11px] text-slate-400 mt-1">{t.desc}</div>
                        </button>
                    );
                })}
            </div>

            {error && (
                <div className="p-3.5 rounded-xl bg-rose-950/60 border border-rose-800 text-xs text-rose-200 flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
                    <span>{error}</span>
                </div>
            )}

            {category === "pqc" ? (
                <PqcReadinessPanel
                    data={activeData}
                    loading={loading || !activeData}
                    windowKey={windowKey}
                    onOpenDrawer={setDrawerTarget}
                    onJumpToCategory={cat => { setCategory(cat); setPage(1); }}
                />
            ) : category === "certs" ? (
                <CertificateInventoryPanel
                    data={activeData}
                    loading={loading || !activeData}
                    windowKey={windowKey}
                    onOpenDrawer={setDrawerTarget}
                    onEditCert={cert => setEditingFinding(cert)}
                />
            ) : (
            <>

            {/* Top 5 Worst Offenders Spotlight & Site Breakdown */}
            {!loading && worstOffenders.length > 0 && (
                <div className="rounded-2xl bg-slate-900/70 border border-rose-500/30 p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                            <Flame className="w-4 h-4 text-rose-400" />
                            <h2 className="text-xs font-bold uppercase tracking-wider text-rose-200">
                                Top 5 Worst Offenders ({tabs.find(t => t.id === category)?.label})
                            </h2>
                            <span className="text-[10px] text-slate-400">Ranked by severity &amp; volume — click any card to inspect endpoint</span>
                        </div>
                        {topSites.length > 0 && (
                            <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono">
                                <span className="text-[10px] font-sans uppercase text-slate-500 font-bold">Sites:</span>
                                {topSites.map(s => (
                                    <button
                                        key={s.site}
                                        type="button"
                                        onClick={() => { setSiteFilter(curr => curr === s.site ? null : s.site); setPage(1); }}
                                        className={`px-2 py-0.5 rounded-lg border transition cursor-pointer ${
                                            siteFilter === s.site
                                                ? "bg-cyan-500/25 text-cyan-200 border-cyan-400/60 font-bold"
                                                : "bg-slate-950 text-slate-300 border-slate-800 hover:border-slate-600"
                                        }`}
                                    >
                                        {s.site} <span className="text-cyan-300">({s.count})</span>
                                    </button>
                                ))}
                            </div>
                        )}
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-5 gap-2.5">
                        {worstOffenders.map((off: any, idx: number) => {
                            const maxMetric = Math.max(1, ...worstOffenders.map((x: any) => category === "ntlm" ? ((x.failureCount || 0) || (x.eventCount || 1)) : (x.eventCount || 1)));
                            const ntlmHasFails = (off.failureCount || 0) > 0;
                            const metricVal = category === "ntlm" ? (ntlmHasFails ? off.failureCount : (off.eventCount || 0)) : (off.eventCount || 0);
                            const metricLabel = category === "ntlm" ? (ntlmHasFails ? "fails" : "auths") : "events";
                            const pct = Math.max(12, Math.round((metricVal / maxMetric) * 100));
                            const primaryIp = (category === "ldap" || category === "ntlm") ? off.srcIp : off.destIp;
                            const title = category === "ntlm"
                                ? (off.username || off.srcIp)
                                : category === "tls"
                                ? (off.sni || off.destHostname || `${off.destIp}:${off.destPort}`)
                                : category === "ldap"
                                ? (off.srcHostname || off.srcIp)
                                : (off.destHostname || `${off.destIp}:${off.destPort}`);
                            const sub = category === "ntlm"
                                ? `${off.srcIp} → ${off.destIp}`
                                : category === "tls"
                                ? `${off.destIp}:${off.destPort} • ${off.sslVersion}`
                                : category === "ldap"
                                ? `→ ${off.destIp}:${off.destPort}`
                                : `${off.destIp}:${off.destPort} • ${(off.weaknesses || [])[0] || "Weak SSH"}`;

                            return (
                                <button
                                    key={off.key}
                                    type="button"
                                    onClick={() => setDrawerTarget({ ip: primaryIp, mac: off.macAddress })}
                                    className="text-left p-3 rounded-xl bg-slate-950/85 hover:bg-slate-900 border border-slate-800 hover:border-rose-500/50 transition cursor-pointer flex flex-col justify-between gap-2"
                                >
                                    <div className="flex items-start justify-between gap-2">
                                        <span className="px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300 border border-rose-500/40 font-mono text-[10px] font-bold">
                                            #{idx + 1}
                                        </span>
                                        {off.site && (
                                            <span className="font-mono text-[10px] text-cyan-300">{off.site}</span>
                                        )}
                                    </div>
                                    <div className="min-w-0">
                                        <div className="text-xs font-mono font-bold text-white truncate" title={title}>{title}</div>
                                        <div className="text-[10px] font-mono text-slate-400 truncate mt-0.5" title={sub}>{sub}</div>
                                    </div>
                                    <div className="space-y-1">
                                        <div className="flex items-center justify-between text-[10px] font-mono">
                                            <span className="text-rose-300 font-bold">
                                                {metricVal.toLocaleString()} {metricLabel}
                                            </span>
                                            {off.uniqueClients > 1 && (
                                                <span className="text-slate-400">{off.uniqueClients} clients</span>
                                            )}
                                        </div>
                                        <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
                                            <div className="h-full bg-gradient-to-r from-amber-500 to-rose-500 rounded-full" style={{ width: `${pct}%` }} />
                                        </div>
                                    </div>
                                </button>
                            );
                        })}
                    </div>
                </div>
            )}

            {/* Table Container */}
            <div className="rounded-2xl bg-slate-900/70 border border-slate-800 overflow-hidden flex flex-col">
                <div className="p-3.5 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3 flex-wrap">
                        <div className="relative min-w-[260px]">
                            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                            <input
                                type="text"
                                value={search}
                                onChange={(e) => { setSearch(e.target.value); setPage(1); }}
                                placeholder="Search IP, hostname, SNI, cipher, username, site..."
                                className="w-full pl-9 pr-3 py-1.5 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white placeholder:text-slate-600 focus:outline-none focus:border-sky-500"
                            />
                        </div>

                        <select
                            value={sortMode}
                            onChange={(e) => { setSortMode(e.target.value as any); setPage(1); }}
                            className="bg-slate-950 border border-slate-800 rounded-xl px-2.5 py-1.5 text-xs text-slate-200 font-semibold"
                            title="Sort findings"
                        >
                            <option value="worst">Sort: Worst Offenders</option>
                            <option value="clients">Sort: Most Affected Clients</option>
                            <option value="recent">Sort: Most Recent</option>
                            <option value="oldest">Sort: Longest Running</option>
                        </select>

                        <select
                            value={statusFilter}
                            onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}
                            className="bg-slate-950 border border-slate-800 rounded-xl px-2.5 py-1.5 text-xs text-slate-200 font-semibold"
                            title="Filter by remediation workflow status"
                        >
                            <option value="ALL">All Statuses</option>
                            <option value="ACTIONABLE">Actionable (Open / In Progress / Regressed)</option>
                            <option value="OPEN">Open Only</option>
                            <option value="IN_PROGRESS">In Progress</option>
                            <option value="REGRESSED">Regressed</option>
                            <option value="ACCEPTED_RISK">Accepted Risk</option>
                            <option value="VERIFIED_REMEDIATED">Verified Remediated</option>
                        </select>

                        {siteFilter && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-cyan-500/20 text-cyan-200 border border-cyan-500/40 font-mono">
                                Site: {siteFilter}
                                <button type="button" onClick={() => setSiteFilter(null)} className="cursor-pointer"><X className="w-3 h-3" /></button>
                            </span>
                        )}

                        {category === "tls" && (
                            <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                                <input
                                    type="checkbox"
                                    checked={localOnly}
                                    onChange={(e) => setLocalOnly(e.target.checked)}
                                    className="accent-sky-500 cursor-pointer"
                                />
                                <span>Internal Destinations Only</span>
                            </label>
                        )}

                        {category === "ntlm" && (
                            <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                                <input
                                    type="checkbox"
                                    checked={includeAnonymous}
                                    onChange={(e) => setIncludeAnonymous(e.target.checked)}
                                    className="accent-amber-500 cursor-pointer"
                                />
                                <span>Include (anonymous) / Null Sessions</span>
                            </label>
                        )}

                        <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                            <input
                                type="checkbox"
                                checked={showQuiet}
                                onChange={(e) => setShowQuiet(e.target.checked)}
                                className="accent-emerald-500 cursor-pointer"
                            />
                            <span>Include Quiet / Likely Remediated (7d+)</span>
                        </label>
                    </div>

                    {data && (
                        <div className="text-xs font-mono text-slate-400">
                            <strong className="text-white">{filteredRows.length.toLocaleString()}</strong> unique findings
                            <span className="text-slate-600 mx-1.5">•</span>
                            {(data.totalEvents ?? 0).toLocaleString()} matching events ({windowKey.toUpperCase()})
                        </div>
                    )}
                </div>

                {filteredRows.length > 0 && (
                    <div className="px-4 py-2 bg-slate-950/60 border-b border-slate-800">
                        <PaginationControls
                            totalRecords={filteredRows.length}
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
                            <Loader2 className="w-6 h-6 animate-spin text-sky-400" />
                            <span>Scanning Vectra Stream metadata in Primary Graylog...</span>
                        </div>
                    ) : filteredRows.length === 0 ? (
                        <div className="py-16 flex flex-col items-center gap-2 text-center px-4">
                            <ShieldCheck className="w-8 h-8 text-emerald-400" />
                            <div className="text-sm font-bold text-white">No findings in this window</div>
                            <p className="text-xs text-slate-400">Try expanding the time window or adjusting filters.</p>
                        </div>
                    ) : (
                        <table className="w-full text-left border-collapse text-xs">
                            <thead className="sticky top-0 z-10 bg-slate-950 text-[10px] uppercase tracking-wider text-slate-400 border-b border-slate-800">
                                {category === "tls" && (
                                    <tr>
                                        <th className="py-2.5 px-4">Protocol</th>
                                        <th className="py-2.5 px-3">Destination Server</th>
                                        <th className="py-2.5 px-3">SNI / Cert Subject</th>
                                        <th className="py-2.5 px-3">Cipher</th>
                                        <th className="py-2.5 px-3">Site</th>
                                        <th className="py-2.5 px-3 text-right">Clients / Events</th>
                                        <th className="py-2.5 px-3">Remediation</th>
                                        <th className="py-2.5 px-4 text-right">Last Seen</th>
                                    </tr>
                                )}
                                {category === "ldap" && (
                                    <tr>
                                        <th className="py-2.5 px-4">Source Host / IP</th>
                                        <th className="py-2.5 px-3">Target DC : Port</th>
                                        <th className="py-2.5 px-3">Site</th>
                                        <th className="py-2.5 px-3">Sample Query</th>
                                        <th className="py-2.5 px-3 text-right">Errors</th>
                                        <th className="py-2.5 px-3 text-right">Events</th>
                                        <th className="py-2.5 px-3">Remediation</th>
                                        <th className="py-2.5 px-4 text-right">Last Seen</th>
                                    </tr>
                                )}
                                {category === "ssh" && (
                                    <tr>
                                        <th className="py-2.5 px-4">SSH Server / IP</th>
                                        <th className="py-2.5 px-3">Banner</th>
                                        <th className="py-2.5 px-3">Weak Crypto Detected</th>
                                        <th className="py-2.5 px-3">Site</th>
                                        <th className="py-2.5 px-3 text-right">Clients / Events</th>
                                        <th className="py-2.5 px-3">Remediation</th>
                                        <th className="py-2.5 px-4 text-right">Last Seen</th>
                                    </tr>
                                )}
                                {category === "ntlm" && (
                                    <tr>
                                        <th className="py-2.5 px-4">Account (Domain\User)</th>
                                        <th className="py-2.5 px-3">Source Host / IP</th>
                                        <th className="py-2.5 px-3">Destination : Port</th>
                                        <th className="py-2.5 px-3">Site</th>
                                        <th className="py-2.5 px-3 text-right">Fail / Pass</th>
                                        <th className="py-2.5 px-3">Remediation</th>
                                        <th className="py-2.5 px-4 text-right">Last Seen</th>
                                    </tr>
                                )}
                            </thead>
                            <tbody className="divide-y divide-slate-800/70 font-mono">
                                {paginatedRows.map((r: any) => (
                                    <tr key={r.key} className="hover:bg-slate-800/40 transition-colors">
                                        {category === "tls" && (
                                            <>
                                                <td className="py-2.5 px-4 align-top">
                                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-500/20 text-rose-200 border border-rose-500/45">
                                                        <AlertTriangle className="w-3 h-3 text-rose-400" />
                                                        {r.sslVersion}
                                                    </span>
                                                </td>
                                                <td className="py-2.5 px-3 align-top">
                                                    <EntityHoverTrigger ip={r.destIp} mac={r.macAddress} onOpenDrawer={setDrawerTarget}>
                                                        <div className="text-sky-300 font-bold hover:underline">{r.destIp}:{r.destPort}</div>
                                                        {r.destHostname && <div className="text-[10px] text-slate-400">{r.destHostname}</div>}
                                                    </EntityHoverTrigger>
                                                </td>
                                                <td className="py-2.5 px-3 align-top max-w-[260px]">
                                                    <div className="text-white truncate" title={r.sni || ""}>{r.sni || "—"}</div>
                                                    {r.sslSubject && <div className="text-[10px] text-slate-500 truncate" title={r.sslSubject}>{r.sslSubject}</div>}
                                                </td>
                                                <td className="py-2.5 px-3 align-top text-[11px] text-slate-300 max-w-[200px] truncate" title={r.sslCipher || ""}>
                                                    {r.sslCipher || "—"}
                                                </td>
                                                <td className="py-2.5 px-3 align-top text-cyan-300">{r.site ? `${r.site}${r.idf ? `/${r.idf}` : ""}` : "—"}</td>
                                                <td className="py-2.5 px-3 align-top text-right text-slate-200">{r.uniqueClients} / {r.eventCount}</td>
                                                <td className="py-2.5 px-3 align-top">
                                                    <button
                                                        type="button"
                                                        onClick={() => setEditingFinding(r)}
                                                        className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold border cursor-pointer hover:brightness-125 transition ${remediationBadgeMeta(r.remediationStatus).cls}`}
                                                        title={r.remediationNotes || "Click to update remediation status, owner, or ticket"}
                                                    >
                                                        {remediationBadgeMeta(r.remediationStatus).label}
                                                    </button>
                                                    {(r.owner || r.ticketRef) && (
                                                        <div className="text-[10px] text-slate-400 truncate max-w-[140px] mt-0.5 font-sans">
                                                            {[r.owner, r.ticketRef].filter(Boolean).join(" · ")}
                                                        </div>
                                                    )}
                                                </td>
                                                <td className="py-2.5 px-4 align-top text-right text-slate-400 whitespace-nowrap">{formatTime(r.lastSeen)}</td>
                                            </>
                                        )}

                                        {category === "ldap" && (
                                            <>
                                                <td className="py-2.5 px-4 align-top">
                                                    <EntityHoverTrigger ip={r.srcIp} mac={r.macAddress} onOpenDrawer={setDrawerTarget}>
                                                        <div className="text-sky-300 font-bold hover:underline">{r.srcIp}</div>
                                                        {r.srcHostname && <div className="text-[10px] text-slate-400">{r.srcHostname}</div>}
                                                    </EntityHoverTrigger>
                                                </td>
                                                <td className="py-2.5 px-3 align-top text-slate-200">
                                                    <div>{r.destIp}:{r.destPort}</div>
                                                    {r.destHostname && <div className="text-[10px] text-slate-500">{r.destHostname}</div>}
                                                </td>
                                                <td className="py-2.5 px-3 align-top text-cyan-300">{r.site ? `${r.site}${r.idf ? `/${r.idf}` : ""}` : "—"}</td>
                                                <td className="py-2.5 px-3 align-top text-[11px] text-slate-400 max-w-[280px] truncate" title={r.sampleQuery || ""}>
                                                    {r.sampleQuery || "—"}
                                                </td>
                                                <td className="py-2.5 px-3 align-top text-right text-rose-300">{r.bindErrors + r.logonFailures}</td>
                                                <td className="py-2.5 px-3 align-top text-right text-amber-300 font-bold">{r.eventCount}</td>
                                                <td className="py-2.5 px-3 align-top">
                                                    <button
                                                        type="button"
                                                        onClick={() => setEditingFinding(r)}
                                                        className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold border cursor-pointer hover:brightness-125 transition ${remediationBadgeMeta(r.remediationStatus).cls}`}
                                                        title={r.remediationNotes || "Click to update remediation status, owner, or ticket"}
                                                    >
                                                        {remediationBadgeMeta(r.remediationStatus).label}
                                                    </button>
                                                    {(r.owner || r.ticketRef) && (
                                                        <div className="text-[10px] text-slate-400 truncate max-w-[140px] mt-0.5 font-sans">
                                                            {[r.owner, r.ticketRef].filter(Boolean).join(" · ")}
                                                        </div>
                                                    )}
                                                </td>
                                                <td className="py-2.5 px-4 align-top text-right text-slate-400 whitespace-nowrap">{formatTime(r.lastSeen)}</td>
                                            </>
                                        )}

                                        {category === "ssh" && (
                                            <>
                                                <td className="py-2.5 px-4 align-top">
                                                    <EntityHoverTrigger ip={r.destIp} mac={r.macAddress} onOpenDrawer={setDrawerTarget}>
                                                        <div className="text-sky-300 font-bold hover:underline">{r.destIp}:{r.destPort}</div>
                                                        {r.destHostname && <div className="text-[10px] text-slate-400">{r.destHostname}</div>}
                                                    </EntityHoverTrigger>
                                                </td>
                                                <td className="py-2.5 px-3 align-top text-slate-300 max-w-[220px] truncate" title={r.sshServer || ""}>
                                                    {r.sshServer || "—"}
                                                </td>
                                                <td className="py-2.5 px-3 align-top">
                                                    <div className="flex flex-wrap gap-1">
                                                        {(r.weaknesses || []).map((w: string) => (
                                                            <span key={w} className="px-1.5 py-0.5 rounded text-[10px] bg-orange-950/70 text-orange-200 border border-orange-700/60">
                                                                {w}
                                                            </span>
                                                        ))}
                                                    </div>
                                                </td>
                                                <td className="py-2.5 px-3 align-top text-cyan-300">{r.site ? `${r.site}${r.idf ? `/${r.idf}` : ""}` : "—"}</td>
                                                <td className="py-2.5 px-3 align-top text-right text-slate-200">{r.uniqueClients} / {r.eventCount}</td>
                                                <td className="py-2.5 px-3 align-top">
                                                    <button
                                                        type="button"
                                                        onClick={() => setEditingFinding(r)}
                                                        className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold border cursor-pointer hover:brightness-125 transition ${remediationBadgeMeta(r.remediationStatus).cls}`}
                                                        title={r.remediationNotes || "Click to update remediation status, owner, or ticket"}
                                                    >
                                                        {remediationBadgeMeta(r.remediationStatus).label}
                                                    </button>
                                                    {(r.owner || r.ticketRef) && (
                                                        <div className="text-[10px] text-slate-400 truncate max-w-[140px] mt-0.5 font-sans">
                                                            {[r.owner, r.ticketRef].filter(Boolean).join(" · ")}
                                                        </div>
                                                    )}
                                                </td>
                                                <td className="py-2.5 px-4 align-top text-right text-slate-400 whitespace-nowrap">{formatTime(r.lastSeen)}</td>
                                            </>
                                        )}

                                        {category === "ntlm" && (
                                            <>
                                                <td className="py-2.5 px-4 align-top">
                                                    <div className="text-white font-bold">{r.domain ? `${r.domain}\\${r.username}` : r.username}</div>
                                                </td>
                                                <td className="py-2.5 px-3 align-top">
                                                    <EntityHoverTrigger ip={r.srcIp} mac={r.macAddress} onOpenDrawer={setDrawerTarget}>
                                                        <div className="text-sky-300 font-bold hover:underline">{r.srcIp}</div>
                                                        {r.srcHostname && <div className="text-[10px] text-slate-400">{r.srcHostname}</div>}
                                                    </EntityHoverTrigger>
                                                </td>
                                                <td className="py-2.5 px-3 align-top text-slate-200">
                                                    <div>{r.destIp}:{r.destPort}</div>
                                                    {r.destHostname && <div className="text-[10px] text-slate-500">{r.destHostname}</div>}
                                                </td>
                                                <td className="py-2.5 px-3 align-top text-cyan-300">{r.site ? `${r.site}${r.idf ? `/${r.idf}` : ""}` : "—"}</td>
                                                <td className="py-2.5 px-3 align-top text-right whitespace-nowrap">
                                                    <span className="text-rose-400 font-bold">{r.failureCount}</span>
                                                    <span className="text-slate-600 mx-1">/</span>
                                                    <span className="text-emerald-400">{r.successCount}</span>
                                                </td>
                                                <td className="py-2.5 px-3 align-top">
                                                    <button
                                                        type="button"
                                                        onClick={() => setEditingFinding(r)}
                                                        className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold border cursor-pointer hover:brightness-125 transition ${remediationBadgeMeta(r.remediationStatus).cls}`}
                                                        title={r.remediationNotes || "Click to update remediation status, owner, or ticket"}
                                                    >
                                                        {remediationBadgeMeta(r.remediationStatus).label}
                                                    </button>
                                                    {(r.owner || r.ticketRef) && (
                                                        <div className="text-[10px] text-slate-400 truncate max-w-[140px] mt-0.5 font-sans">
                                                            {[r.owner, r.ticketRef].filter(Boolean).join(" · ")}
                                                        </div>
                                                    )}
                                                </td>
                                                <td className="py-2.5 px-4 align-top text-right text-slate-400 whitespace-nowrap">{formatTime(r.lastSeen)}</td>
                                            </>
                                        )}
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    )}
                </div>

                {filteredRows.length > 0 && (
                    <div className="px-4 py-2 bg-slate-950/60 border-t border-slate-800">
                        <PaginationControls
                            totalRecords={filteredRows.length}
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
            </>
            )}

            {editingFinding && (
                <RemediationModal
                    finding={editingFinding}
                    entityType={category === "certs" ? "cert" : "finding"}
                    onClose={() => setEditingFinding(null)}
                    onSaved={updated => {
                        setData((prev: any) => {
                            if (!prev || !Array.isArray(prev.rows)) return prev;
                            return {
                                ...prev,
                                rows: prev.rows.map((row: any) =>
                                    row.key === updated.findingKey
                                        ? {
                                            ...row,
                                            remediationStatus: updated.remediationStatus,
                                            owner: updated.owner,
                                            ticketRef: updated.ticketRef,
                                            remediationNotes: updated.remediationNotes,
                                            statusUpdatedBy: updated.statusUpdatedBy,
                                            statusUpdatedAt: updated.statusUpdatedAt
                                        }
                                        : row
                                )
                            };
                        });
                    }}
                />
            )}

            <EntityEnrichmentDrawer target={drawerTarget} onClose={() => setDrawerTarget(null)} />
        </div>
    );
}
