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
    Loader2
} from "lucide-react";
import { PaginationControls } from "@/components/common/PaginationControls";
import {
    EntityEnrichmentDrawer,
    EntityHoverTrigger,
    type EntityDrawerTarget
} from "@/components/enrichment/EntityEnrichmentDrawer";

type Category = "tls" | "ldap" | "ssh" | "ntlm";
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
    const [category, setCategory] = useState<Category>("tls");
    const [windowKey, setWindowKey] = useState<WindowKey>("30d");
    const [localOnly, setLocalOnly] = useState(true);
    const [showQuiet, setShowQuiet] = useState(true);

    const [data, setData] = useState<any>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const [search, setSearch] = useState("");
    const [page, setPage] = useState(1);
    const [limit, setLimit] = useState(50);
    const [drawerTarget, setDrawerTarget] = useState<EntityDrawerTarget | null>(null);

    const fetchReport = async (live = false) => {
        setLoading(true);
        setError(null);
        try {
            const params = new URLSearchParams({
                category,
                window: windowKey,
                localOnly: localOnly ? "1" : "0"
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
    }, [category, windowKey, localOnly]);

    const filteredRows = useMemo(() => {
        const list = (Array.isArray(data?.rows) ? data.rows : []).filter((r: any) => showQuiet || !r.isQuiet7d);
        const q = search.trim().toLowerCase();
        if (!q) return list;
        return list.filter((r: any) => JSON.stringify(r).toLowerCase().includes(q));
    }, [data, search, showQuiet]);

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
                            Protocol Hygiene &amp; Legacy Crypto Center
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-sky-500/15 text-sky-300 border border-sky-500/35">
                                Vectra Stream
                            </span>
                        </h1>
                        <p className="text-xs text-slate-400">
                            90-day deduplicated deprecation tracker across TLS, LDAP, SSH, and NTLM — served instantly from PostgreSQL with IPAM &amp; ISE enrichment.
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
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                {tabs.map(t => {
                    const active = category === t.id;
                    return (
                        <button
                            key={t.id}
                            type="button"
                            onClick={() => { setCategory(t.id); setSearch(""); setPage(1); }}
                            className={`text-left p-3.5 rounded-2xl border transition cursor-pointer ${
                                active
                                    ? "bg-slate-900 border-sky-500/60 shadow-lg"
                                    : "bg-slate-950/70 border-slate-800 hover:border-slate-700"
                            }`}
                        >
                            <div className="flex items-center justify-between gap-2 text-xs font-bold text-white">
                                <span className="flex items-center gap-2">{t.icon}<span>{t.label}</span></span>
                                {data?.categoryCounts && (
                                    <span className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-200">
                                        {(data.categoryCounts[t.id] ?? 0).toLocaleString()}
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

            <EntityEnrichmentDrawer target={drawerTarget} onClose={() => setDrawerTarget(null)} />
        </div>
    );
}
