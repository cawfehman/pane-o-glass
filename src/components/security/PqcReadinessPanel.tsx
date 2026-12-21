"use client";

import React, { useMemo, useState } from "react";
import {
    Cpu, ShieldCheck, ShieldAlert, AlertTriangle, Lock, Search, Download, X, CheckCircle2, FileKey
} from "lucide-react";
import { PaginationControls } from "@/components/common/PaginationControls";
import { EntityHoverTrigger, type EntityDrawerTarget } from "@/components/enrichment/EntityEnrichmentDrawer";

interface PqcReadinessPanelProps {
    data: any;
    loading: boolean;
    windowKey: string;
    onOpenDrawer: (target: EntityDrawerTarget) => void;
    onJumpToCategory: (cat: "tls" | "ssh") => void;
}

const TIER_META: Record<string, { label: string; cls: string; rank: number }> = {
    PQC_HYBRID: { label: "PQC Hybrid (ML-KEM)", cls: "bg-emerald-500/20 text-emerald-300 border-emerald-500/40", rank: 5 },
    SSH_PQC: { label: "SSH PQC (ML-KEM/sntrup)", cls: "bg-emerald-500/20 text-emerald-300 border-emerald-500/40", rank: 5 },
    TLS_1_3: { label: "TLS 1.3 (PQC-Ready)", cls: "bg-sky-500/20 text-sky-300 border-sky-500/40", rank: 4 },
    SSH_MODERN: { label: "SSH Modern", cls: "bg-sky-500/20 text-sky-300 border-sky-500/40", rank: 4 },
    TLS_1_2_ECDHE: { label: "TLS 1.2 ECDHE", cls: "bg-indigo-500/20 text-indigo-300 border-indigo-500/40", rank: 3 },
    TLS_1_2_STATIC_RSA: { label: "TLS 1.2 Static RSA (No PFS)", cls: "bg-amber-500/20 text-amber-300 border-amber-500/45", rank: 2 },
    LEGACY: { label: "Legacy (< TLS 1.2)", cls: "bg-rose-500/20 text-rose-300 border-rose-500/45", rank: 1 },
    SSH_WEAK: { label: "Weak SSH", cls: "bg-rose-500/20 text-rose-300 border-rose-500/45", rank: 1 }
};

function csvSafeCell(val: unknown): string {
    let s = String(val ?? "");
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return `"${s.replace(/"/g, '""')}"`;
}

function formatTime(iso?: string | null) {
    if (!iso) return "—";
    try {
        return new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
    } catch {
        return iso;
    }
}

export function PqcReadinessPanel({
    data,
    loading,
    windowKey,
    onOpenDrawer,
    onJumpToCategory
}: PqcReadinessPanelProps) {
    const [tierFilter, setTierFilter] = useState<string>("ALL");
    const [protoFilter, setProtoFilter] = useState<"all" | "tls" | "ssh">("all");
    const [selfSignedOnly, setSelfSignedOnly] = useState(false);
    const [siteFilter, setSiteFilter] = useState<string | null>(null);
    const [search, setSearch] = useState("");
    const [page, setPage] = useState(1);
    const [limit, setLimit] = useState(50);

    const sc = data?.scorecard;
    const rows: any[] = useMemo(() => (Array.isArray(data?.rows) ? data.rows : []), [data]);
    const trend: any[] = useMemo(() => (Array.isArray(data?.trend) ? data.trend : []), [data]);
    const topIssuers: Array<{ issuer: string; count: number }> = useMemo(
        () => (Array.isArray(data?.topIssuers) ? data.topIssuers : []),
        [data]
    );

    const topSites = useMemo(() => {
        const counts = new Map<string, number>();
        for (const r of rows) {
            if (r.site) counts.set(r.site, (counts.get(r.site) || 0) + 1);
        }
        return Array.from(counts.entries())
            .map(([site, count]) => ({ site, count }))
            .sort((a, b) => b.count - a.count)
            .slice(0, 8);
    }, [rows]);

    const filteredRows = useMemo(() => {
        let list = rows;
        if (protoFilter !== "all") list = list.filter(r => r.protocol === protoFilter);
        if (tierFilter !== "ALL") list = list.filter(r => r.tier === tierFilter);
        if (selfSignedOnly) list = list.filter(r => r.isSelfSigned);
        if (siteFilter) list = list.filter(r => r.site === siteFilter);
        const q = search.trim().toLowerCase();
        if (q) list = list.filter(r => JSON.stringify(r).toLowerCase().includes(q));
        return list;
    }, [rows, protoFilter, tierFilter, selfSignedOnly, siteFilter, search]);

    const paginatedRows = useMemo(() => {
        const start = (page - 1) * limit;
        return filteredRows.slice(start, start + limit);
    }, [filteredRows, page, limit]);

    const handleExportCbom = () => {
        if (!filteredRows.length) return;
        fetch(`/api/security/protocol-hygiene?category=pqc&window=${windowKey}&export=1`).catch(() => {});
        const headers = [
            "Protocol", "Dest IP", "Dest Hostname", "Port", "SNI / Banner", "PQC Tier",
            "Version", "Cipher Suite", "Key Exchange", "PFS", "PQC Ready",
            "Self-Signed", "Cert Issuer", "Cert Subject", "Site", "IDF",
            "Unique Clients", "PQC-Capable Clients", "Events", "Last Seen"
        ];
        const lines = filteredRows.map(r => [
            r.protocol?.toUpperCase(), r.destIp, r.destHostname || "", r.destPort, r.sni || "",
            TIER_META[r.tier]?.label || r.tier, r.negotiatedVersion || "", r.cipherSuite || "",
            r.keyExchange || "", r.hasPfs ? "Yes" : "No", r.supportsPqc ? "Yes" : "No",
            r.isSelfSigned ? "Yes" : "No", r.certIssuer || "", r.certSubject || "",
            r.site || "", r.idf || "", r.uniqueClients, r.pqcCapableClients, r.eventCount, r.lastSeen
        ]);
        const csv = [headers.map(csvSafeCell).join(","), ...lines.map(l => l.map(csvSafeCell).join(","))].join("\r\n");
        const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `enterprise-cbom-pqc-${windowKey}-${new Date().toISOString().slice(0, 10)}.csv`;
        a.click();
        URL.revokeObjectURL(url);
    };

    const tlsTotal = sc?.tlsTotal || 0;
    const pct = (n: number) => (tlsTotal > 0 ? Math.round((n / tlsTotal) * 100) : 0);

    return (
        <div className="space-y-4">
            {/* Executive PQC Readiness Scorecard */}
            <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
                <div className="p-4 rounded-2xl bg-slate-900/75 border border-emerald-500/30">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-emerald-300 flex items-center gap-1.5">
                        <Cpu className="w-3.5 h-3.5" /> Client PQC Capable
                    </div>
                    <div className="text-2xl font-bold text-white mt-1">{sc?.clientPqcPct ?? 0}%</div>
                    <div className="text-[11px] text-slate-400 mt-1">
                        {sc?.pqcCapableClientFlows ?? 0}/{sc?.sampledTlsFlows ?? 0} flows offering ML-KEM
                    </div>
                </div>

                <div className="p-4 rounded-2xl bg-slate-900/75 border border-sky-500/30">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-sky-300 flex items-center gap-1.5">
                        <ShieldCheck className="w-3.5 h-3.5" /> Internal TLS 1.3+
                    </div>
                    <div className="text-2xl font-bold text-white mt-1">{sc?.tls13PlusPct ?? 0}%</div>
                    <div className="text-[11px] text-slate-400 mt-1">
                        {(sc?.pqcHybrid || 0) + (sc?.tls13 || 0)} of {tlsTotal} TLS servers ({sc?.pqcHybrid || 0} PQC)
                    </div>
                </div>

                <button
                    type="button"
                    onClick={() => { setTierFilter(tierFilter === "TLS_1_2_STATIC_RSA" ? "ALL" : "TLS_1_2_STATIC_RSA"); setPage(1); }}
                    className={`text-left p-4 rounded-2xl bg-slate-900/75 border transition cursor-pointer ${
                        tierFilter === "TLS_1_2_STATIC_RSA" ? "border-amber-400 ring-1 ring-amber-400/40" : "border-amber-500/30 hover:border-amber-400/60"
                    }`}
                >
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-amber-300 flex items-center gap-1.5">
                        <AlertTriangle className="w-3.5 h-3.5" /> Static RSA (No PFS)
                    </div>
                    <div className="text-2xl font-bold text-amber-200 mt-1">{sc?.tls12StaticRsa ?? 0}</div>
                    <div className="text-[11px] text-slate-400 mt-1">
                        {sc?.staticRsaPct ?? 0}% HNDL decrypt risk — click to filter
                    </div>
                </button>

                <button
                    type="button"
                    onClick={() => onJumpToCategory("tls")}
                    className="text-left p-4 rounded-2xl bg-slate-900/75 border border-rose-500/30 hover:border-rose-400/60 transition cursor-pointer"
                >
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-rose-300 flex items-center gap-1.5">
                        <ShieldAlert className="w-3.5 h-3.5" /> Legacy (&lt; TLS 1.2)
                    </div>
                    <div className="text-2xl font-bold text-rose-200 mt-1">{sc?.legacyTls ?? 0}</div>
                    <div className="text-[11px] text-slate-400 mt-1">
                        Immediate remediation tier →
                    </div>
                </button>

                <button
                    type="button"
                    onClick={() => { setSelfSignedOnly(!selfSignedOnly); setPage(1); }}
                    className={`text-left p-4 rounded-2xl bg-slate-900/75 border transition cursor-pointer ${
                        selfSignedOnly ? "border-violet-400 ring-1 ring-violet-400/40" : "border-violet-500/30 hover:border-violet-400/60"
                    }`}
                >
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-violet-300 flex items-center gap-1.5">
                        <FileKey className="w-3.5 h-3.5" /> Self-Signed Certs
                    </div>
                    <div className="text-2xl font-bold text-violet-200 mt-1">{sc?.selfSigned ?? 0}</div>
                    <div className="text-[11px] text-slate-400 mt-1">
                        Unenrolled / appliance PKI — click to filter
                    </div>
                </button>

                <div className="p-4 rounded-2xl bg-slate-900/75 border border-slate-700/80">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-300 flex items-center gap-1.5">
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" /> Remediation Progress
                    </div>
                    <div className="text-2xl font-bold text-white mt-1">
                        {sc?.remediation?.VERIFIED_REMEDIATED ?? 0}
                        <span className="text-xs font-normal text-slate-400 ml-1.5">verified</span>
                    </div>
                    <div className="text-[11px] text-slate-400 mt-1">
                        {sc?.remediation?.IN_PROGRESS ?? 0} in progress ·{" "}
                        <span className={(sc?.remediation?.REGRESSED || 0) > 0 ? "text-rose-400 font-semibold" : ""}>
                            {sc?.remediation?.REGRESSED ?? 0} regressed
                        </span>
                    </div>
                </div>
            </div>

            {/* TLS Posture Distribution Bar + Top Certificate Issuers */}
            {tlsTotal > 0 && (
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                    <div className="lg:col-span-2 p-4 rounded-2xl bg-slate-900/70 border border-slate-800 space-y-3">
                        <div className="flex items-center justify-between gap-2">
                            <div className="text-xs font-bold uppercase tracking-wider text-slate-300 flex items-center gap-2">
                                <Lock className="w-3.5 h-3.5 text-sky-400" />
                                Internal TLS Server Cryptographic Posture ({tlsTotal.toLocaleString()} Endpoints)
                            </div>
                            <div className="text-[11px] text-slate-400">
                                SSH CBOM: <span className="text-slate-200 font-semibold">{sc?.sshTotal ?? 0}</span> ({sc?.sshPqc ?? 0} PQC · {sc?.sshWeak ?? 0} Weak)
                            </div>
                        </div>

                        {/* Stacked Bar */}
                        <div className="h-4 w-full rounded-full bg-slate-950 border border-slate-800 overflow-hidden flex">
                            {sc.pqcHybrid > 0 && (
                                <div className="bg-emerald-500 h-full" style={{ width: `${pct(sc.pqcHybrid)}%` }} title={`PQC Hybrid: ${sc.pqcHybrid}`} />
                            )}
                            {sc.tls13 > 0 && (
                                <div className="bg-sky-500 h-full" style={{ width: `${pct(sc.tls13)}%` }} title={`TLS 1.3: ${sc.tls13}`} />
                            )}
                            {sc.tls12Ecdhe > 0 && (
                                <div className="bg-indigo-500 h-full" style={{ width: `${pct(sc.tls12Ecdhe)}%` }} title={`TLS 1.2 ECDHE: ${sc.tls12Ecdhe}`} />
                            )}
                            {sc.tls12StaticRsa > 0 && (
                                <div className="bg-amber-500 h-full" style={{ width: `${pct(sc.tls12StaticRsa)}%` }} title={`TLS 1.2 Static RSA: ${sc.tls12StaticRsa}`} />
                            )}
                            {sc.legacyTls > 0 && (
                                <div className="bg-rose-500 h-full" style={{ width: `${pct(sc.legacyTls)}%` }} title={`Legacy < 1.2: ${sc.legacyTls}`} />
                            )}
                        </div>

                        <div className="flex flex-wrap gap-3 text-[11px] text-slate-300">
                            <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-sm bg-emerald-500" /> PQC Hybrid ({sc.pqcHybrid})</span>
                            <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-sm bg-sky-500" /> TLS 1.3 ({sc.tls13})</span>
                            <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-sm bg-indigo-500" /> TLS 1.2 ECDHE ({sc.tls12Ecdhe})</span>
                            <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-sm bg-amber-500" /> Static RSA / No-PFS ({sc.tls12StaticRsa})</span>
                            <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-sm bg-rose-500" /> Legacy &lt;1.2 ({sc.legacyTls})</span>
                        </div>

                        {trend.length > 1 && (
                            <div className="pt-2 border-t border-slate-800/80 flex items-center justify-between text-[11px] text-slate-400">
                                <span>Historical Snapshots Recorded: <strong className="text-slate-200">{trend.length}</strong></span>
                                <span>
                                    Trend ({formatTime(trend[0].timestamp)} → {formatTime(trend[trend.length - 1].timestamp)}):
                                    TLS 1.3+ <strong className="text-sky-300">{trend[0].tls13PlusPct}% → {trend[trend.length - 1].tls13PlusPct}%</strong> ·
                                    Client PQC <strong className="text-emerald-300">{trend[0].pqcClientPct}% → {trend[trend.length - 1].pqcClientPct}%</strong>
                                </span>
                            </div>
                        )}
                    </div>

                    {/* Top Certificate Issuers */}
                    <div className="p-4 rounded-2xl bg-slate-900/70 border border-slate-800">
                        <div className="text-xs font-bold uppercase tracking-wider text-slate-300 mb-2.5">
                            Certificate Provenance (Top Issuers)
                        </div>
                        <div className="space-y-1.5">
                            {topIssuers.slice(0, 6).map(item => (
                                <button
                                    key={item.issuer}
                                    type="button"
                                    onClick={() => {
                                        if (item.issuer === "Self-Signed Certificate") {
                                            setSelfSignedOnly(true);
                                        } else {
                                            setSearch(item.issuer);
                                        }
                                        setPage(1);
                                    }}
                                    className="w-full flex items-center justify-between gap-2 text-left px-2 py-1 rounded-lg bg-slate-950/70 hover:bg-slate-800/70 border border-slate-800/70 text-[11px] cursor-pointer"
                                >
                                    <span className="text-slate-300 truncate" title={item.issuer}>{item.issuer}</span>
                                    <span className="font-mono font-bold text-sky-300 shrink-0">{item.count}</span>
                                </button>
                            ))}
                        </div>
                    </div>
                </div>
            )}

            {/* Passive CBOM Table */}
            <div className="rounded-2xl bg-slate-900/70 border border-slate-800 overflow-hidden">
                <div className="p-3.5 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2.5">
                        <div className="relative min-w-[240px]">
                            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                            <input
                                type="text"
                                value={search}
                                onChange={e => { setSearch(e.target.value); setPage(1); }}
                                placeholder="Search CBOM IP, SNI, cipher, issuer, site..."
                                className="w-full pl-9 pr-3 py-1.5 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white placeholder:text-slate-600 focus:outline-none focus:border-sky-500"
                            />
                        </div>

                        <select
                            value={protoFilter}
                            onChange={e => { setProtoFilter(e.target.value as any); setPage(1); }}
                            className="bg-slate-950 border border-slate-800 rounded-xl px-2.5 py-1.5 text-xs text-slate-200 font-semibold"
                        >
                            <option value="all">TLS &amp; SSH</option>
                            <option value="tls">TLS Only</option>
                            <option value="ssh">SSH Only</option>
                        </select>

                        <select
                            value={tierFilter}
                            onChange={e => { setTierFilter(e.target.value); setPage(1); }}
                            className="bg-slate-950 border border-slate-800 rounded-xl px-2.5 py-1.5 text-xs text-slate-200 font-semibold"
                        >
                            <option value="ALL">All Crypto Tiers</option>
                            <option value="PQC_HYBRID">PQC Hybrid (ML-KEM)</option>
                            <option value="TLS_1_3">TLS 1.3</option>
                            <option value="TLS_1_2_ECDHE">TLS 1.2 ECDHE</option>
                            <option value="TLS_1_2_STATIC_RSA">TLS 1.2 Static RSA (No PFS)</option>
                            <option value="LEGACY">Legacy (&lt; TLS 1.2)</option>
                            <option value="SSH_PQC">SSH PQC</option>
                            <option value="SSH_MODERN">SSH Modern</option>
                            <option value="SSH_WEAK">Weak SSH</option>
                        </select>

                        <label className="flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer">
                            <input
                                type="checkbox"
                                checked={selfSignedOnly}
                                onChange={e => { setSelfSignedOnly(e.target.checked); setPage(1); }}
                                className="accent-violet-500 cursor-pointer"
                            />
                            <span>Self-Signed Only</span>
                        </label>

                        {(siteFilter || tierFilter !== "ALL" || selfSignedOnly || search || protoFilter !== "all") && (
                            <button
                                type="button"
                                onClick={() => { setSiteFilter(null); setTierFilter("ALL"); setSelfSignedOnly(false); setSearch(""); setProtoFilter("all"); setPage(1); }}
                                className="px-2 py-1 rounded-lg bg-rose-500/15 text-rose-300 border border-rose-500/30 text-[11px] flex items-center gap-1 cursor-pointer"
                            >
                                <X className="w-3 h-3" /> Reset
                            </button>
                        )}
                    </div>

                    <button
                        type="button"
                        onClick={handleExportCbom}
                        disabled={filteredRows.length === 0}
                        className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 text-xs font-semibold flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
                    >
                        <Download className="w-3.5 h-3.5" /> Export CBOM CSV ({filteredRows.length.toLocaleString()})
                    </button>
                </div>

                {topSites.length > 0 && (
                    <div className="px-3.5 py-2 border-b border-slate-800/80 bg-slate-950/40 flex flex-wrap items-center gap-1.5 text-[11px]">
                        <span className="text-slate-500 font-semibold uppercase tracking-wider mr-1">Sites:</span>
                        {topSites.map(s => (
                            <button
                                key={s.site}
                                type="button"
                                onClick={() => { setSiteFilter(siteFilter === s.site ? null : s.site); setPage(1); }}
                                className={`px-2 py-0.5 rounded-full font-mono border cursor-pointer transition ${
                                    siteFilter === s.site
                                        ? "bg-cyan-500/25 text-cyan-200 border-cyan-400"
                                        : "bg-slate-900 text-slate-300 border-slate-700 hover:border-slate-500"
                                }`}
                            >
                                {s.site} ({s.count})
                            </button>
                        ))}
                    </div>
                )}

                {filteredRows.length > 0 && (
                    <div className="px-4 py-2 bg-slate-950/60 border-b border-slate-800">
                        <PaginationControls
                            totalRecords={filteredRows.length}
                            page={page}
                            limit={limit}
                            limitOptions={[25, 50, 100, 250]}
                            onPageChange={setPage}
                            onLimitChange={l => { setLimit(l); setPage(1); }}
                            showLimitSelector={true}
                        />
                    </div>
                )}

                <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                        <thead>
                            <tr className="border-b border-slate-800 bg-slate-950/70 text-[11px] uppercase tracking-wider text-slate-400">
                                <th className="py-2.5 px-4">Posture Tier</th>
                                <th className="py-2.5 px-3">Internal Endpoint</th>
                                <th className="py-2.5 px-3">SNI / Banner &amp; Cert Issuer</th>
                                <th className="py-2.5 px-3">Cipher &amp; Key Exchange</th>
                                <th className="py-2.5 px-3">Site</th>
                                <th className="py-2.5 px-3 text-right">Clients (PQC)</th>
                                <th className="py-2.5 px-4 text-right">Last Seen</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/70 font-mono">
                            {loading ? (
                                <tr>
                                    <td colSpan={7} className="py-12 text-center text-slate-400 font-sans">
                                        Loading Passive CBOM &amp; PQC Readiness inventory...
                                    </td>
                                </tr>
                            ) : paginatedRows.length === 0 ? (
                                <tr>
                                    <td colSpan={7} className="py-12 text-center text-slate-400 font-sans">
                                        No CBOM assets recorded yet. Run <code className="text-sky-300">sync-protocol-hygiene.js</code> to populate internal TLS/SSH inventory.
                                    </td>
                                </tr>
                            ) : (
                                paginatedRows.map((r: any) => {
                                    const meta = TIER_META[r.tier] || { label: r.tier, cls: "bg-slate-800 text-slate-300 border-slate-700" };
                                    return (
                                        <tr key={r.key} className="hover:bg-slate-800/40 transition-colors">
                                            <td className="py-2.5 px-4 align-top whitespace-nowrap">
                                                <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold border ${meta.cls}`}>
                                                    {meta.label}
                                                </span>
                                                {r.isSelfSigned && (
                                                    <div className="mt-1">
                                                        <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-violet-500/20 text-violet-300 border border-violet-500/40">
                                                            SELF-SIGNED
                                                        </span>
                                                    </div>
                                                )}
                                            </td>
                                            <td className="py-2.5 px-3 align-top">
                                                <EntityHoverTrigger ip={r.destIp} mac={r.macAddress} onOpenDrawer={onOpenDrawer}>
                                                    <div className="text-sky-300 font-bold hover:underline">{r.destIp}:{r.destPort}</div>
                                                    {r.destHostname && <div className="text-[10px] text-slate-400">{r.destHostname}</div>}
                                                </EntityHoverTrigger>
                                            </td>
                                            <td className="py-2.5 px-3 align-top max-w-[260px]">
                                                <div className="text-white truncate" title={r.sni || ""}>{r.sni || "—"}</div>
                                                {r.certIssuer && (
                                                    <div className="text-[10px] text-slate-400 truncate mt-0.5" title={r.certIssuer}>
                                                        CA: {r.certIssuer}
                                                    </div>
                                                )}
                                            </td>
                                            <td className="py-2.5 px-3 align-top max-w-[240px]">
                                                <div className="text-[11px] text-slate-200 truncate" title={r.cipherSuite || ""}>{r.cipherSuite || "—"}</div>
                                                <div className="text-[10px] text-slate-400 truncate mt-0.5">
                                                    KEX: {r.keyExchange || "—"}
                                                </div>
                                            </td>
                                            <td className="py-2.5 px-3 align-top text-cyan-300 whitespace-nowrap">
                                                {r.site ? `${r.site}${r.idf ? `/${r.idf}` : ""}` : "—"}
                                            </td>
                                            <td className="py-2.5 px-3 align-top text-right whitespace-nowrap">
                                                <div className="text-slate-200">{r.uniqueClients}</div>
                                                {r.protocol === "tls" && r.pqcCapableClients > 0 && (
                                                    <div className="text-[10px] text-emerald-400">{r.pqcCapableClients} PQC</div>
                                                )}
                                            </td>
                                            <td className="py-2.5 px-4 align-top text-right text-slate-400 whitespace-nowrap">
                                                {formatTime(r.lastSeen)}
                                            </td>
                                        </tr>
                                    );
                                })
                            )}
                        </tbody>
                    </table>
                </div>

                {filteredRows.length > 0 && (
                    <div className="px-4 py-2 bg-slate-950/60 border-t border-slate-800">
                        <PaginationControls
                            totalRecords={filteredRows.length}
                            page={page}
                            limit={limit}
                            limitOptions={[25, 50, 100, 250]}
                            onPageChange={setPage}
                            onLimitChange={l => { setLimit(l); setPage(1); }}
                            showLimitSelector={true}
                        />
                    </div>
                )}
            </div>
        </div>
    );
}
