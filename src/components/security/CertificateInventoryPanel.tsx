"use client";

import React, { useMemo, useState } from "react";
import {
    FileKey, AlertTriangle, Clock, ShieldAlert, ShieldCheck, Search, Download, X
} from "lucide-react";
import { PaginationControls } from "@/components/common/PaginationControls";
import { EntityHoverTrigger, type EntityDrawerTarget } from "@/components/enrichment/EntityEnrichmentDrawer";
import { remediationBadgeMeta } from "./RemediationModal";

interface CertificateInventoryPanelProps {
    data: any;
    loading: boolean;
    windowKey: string;
    onOpenDrawer: (target: EntityDrawerTarget) => void;
    onEditCert: (cert: any) => void;
}

const STATE_META: Record<string, { label: string; cls: string }> = {
    EXPIRED: { label: "Expired", cls: "bg-rose-600/25 text-rose-200 border-rose-500/60" },
    EXPIRING_7D: { label: "Expiring ≤ 7d", cls: "bg-orange-500/25 text-orange-200 border-orange-500/50" },
    EXPIRING_30D: { label: "Expiring ≤ 30d", cls: "bg-amber-500/20 text-amber-200 border-amber-500/45" },
    EXPIRING_90D: { label: "Expiring ≤ 90d", cls: "bg-yellow-500/15 text-yellow-200 border-yellow-500/40" },
    VALID: { label: "Valid (> 90d)", cls: "bg-emerald-500/15 text-emerald-300 border-emerald-500/35" },
    UNKNOWN: { label: "Unknown", cls: "bg-slate-800 text-slate-300 border-slate-700" }
};

function csvSafeCell(val: unknown): string {
    let s = String(val ?? "");
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return `"${s.replace(/"/g, '""')}"`;
}

function formatDate(iso?: string | null) {
    if (!iso) return "—";
    try {
        return new Date(iso).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
    } catch {
        return iso;
    }
}

export function CertificateInventoryPanel({
    data,
    loading,
    windowKey,
    onOpenDrawer,
    onEditCert
}: CertificateInventoryPanelProps) {
    const [stateFilter, setStateFilter] = useState<string>("ALL");
    const [weakOnly, setWeakOnly] = useState(false);
    const [selfSignedOnly, setSelfSignedOnly] = useState(false);
    const [longLivedOnly, setLongLivedOnly] = useState(false);
    const [siteFilter, setSiteFilter] = useState<string | null>(null);
    const [search, setSearch] = useState("");
    const [page, setPage] = useState(1);
    const [limit, setLimit] = useState(50);

    const summary = data?.certSummary;
    const rows: any[] = useMemo(() => (Array.isArray(data?.rows) ? data.rows : []), [data]);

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
        if (stateFilter === "EXPIRING_SOON") {
            list = list.filter(r => ["EXPIRED", "EXPIRING_7D", "EXPIRING_30D"].includes(r.certState));
        } else if (stateFilter !== "ALL") {
            list = list.filter(r => r.certState === stateFilter);
        }
        if (weakOnly) list = list.filter(r => r.isWeakKey || r.isWeakSig);
        if (selfSignedOnly) list = list.filter(r => r.isSelfSigned);
        if (longLivedOnly) list = list.filter(r => r.validityDays && r.validityDays > 398);
        if (siteFilter) list = list.filter(r => r.site === siteFilter);
        const q = search.trim().toLowerCase();
        if (q) list = list.filter(r => JSON.stringify(r).toLowerCase().includes(q));
        return list;
    }, [rows, stateFilter, weakOnly, selfSignedOnly, longLivedOnly, siteFilter, search]);

    const paginatedRows = useMemo(() => {
        const start = (page - 1) * limit;
        return filteredRows.slice(start, start + limit);
    }, [filteredRows, page, limit]);

    const handleExportCsv = () => {
        if (!filteredRows.length) return;
        fetch(`/api/security/protocol-hygiene?category=certs&window=${windowKey}&export=1`).catch(() => {});
        const headers = [
            "State", "Days Remaining", "Expires", "Dest IP", "Dest Hostname", "Port",
            "Common Name", "SAN DNS", "Issuer", "Key Type", "Key Length", "Signature Alg",
            "Self-Signed", "Weak Crypto", "Validity Days", "Site", "IDF",
            "Remediation Status", "Owner", "Ticket", "Serial", "Last Seen"
        ];
        const lines = filteredRows.map(r => [
            STATE_META[r.certState]?.label || r.certState,
            r.daysRemaining ?? "",
            r.notAfter || "",
            r.destIp, r.destHostname || "", r.destPort,
            r.commonName || "", r.sanDns || "", r.issuer || "",
            r.keyType || "", r.keyLength ?? "", r.sigAlg || "",
            r.isSelfSigned ? "Yes" : "No",
            (r.isWeakKey || r.isWeakSig) ? "Yes" : "No",
            r.validityDays ?? "",
            r.site || "", r.idf || "",
            r.remediationStatus || "OPEN", r.owner || "", r.ticketRef || "",
            r.serial || "", r.lastSeen || ""
        ]);
        const csv = [headers.map(csvSafeCell).join(","), ...lines.map(l => l.map(csvSafeCell).join(","))].join("\r\n");
        const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `x509-certificates-${windowKey}-${new Date().toISOString().slice(0, 10)}.csv`;
        a.click();
        URL.revokeObjectURL(url);
    };

    const hasFilters = stateFilter !== "ALL" || weakOnly || selfSignedOnly || longLivedOnly || Boolean(siteFilter) || Boolean(search);

    return (
        <div className="space-y-4">
            {/* Certificate Lifecycle KPI Cards */}
            <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
                <button
                    type="button"
                    onClick={() => { setStateFilter(stateFilter === "EXPIRED" ? "ALL" : "EXPIRED"); setPage(1); }}
                    className={`text-left p-4 rounded-2xl bg-slate-900/75 border transition cursor-pointer ${
                        stateFilter === "EXPIRED" ? "border-rose-400 ring-1 ring-rose-400/40" : "border-rose-500/35 hover:border-rose-400/60"
                    }`}
                >
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-rose-300 flex items-center gap-1.5">
                        <ShieldAlert className="w-3.5 h-3.5" /> Expired
                    </div>
                    <div className="text-2xl font-bold text-rose-200 mt-1">{summary?.expired ?? 0}</div>
                    <div className="text-[11px] text-slate-400 mt-1">Past NotAfter date</div>
                </button>

                <button
                    type="button"
                    onClick={() => { setStateFilter(stateFilter === "EXPIRING_7D" ? "ALL" : "EXPIRING_7D"); setPage(1); }}
                    className={`text-left p-4 rounded-2xl bg-slate-900/75 border transition cursor-pointer ${
                        stateFilter === "EXPIRING_7D" ? "border-orange-400 ring-1 ring-orange-400/40" : "border-orange-500/35 hover:border-orange-400/60"
                    }`}
                >
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-orange-300 flex items-center gap-1.5">
                        <Clock className="w-3.5 h-3.5" /> Expiring ≤ 7d
                    </div>
                    <div className="text-2xl font-bold text-orange-200 mt-1">{summary?.expiring7d ?? 0}</div>
                    <div className="text-[11px] text-slate-400 mt-1">Urgent renewal window</div>
                </button>

                <button
                    type="button"
                    onClick={() => { setStateFilter(stateFilter === "EXPIRING_30D" ? "ALL" : "EXPIRING_30D"); setPage(1); }}
                    className={`text-left p-4 rounded-2xl bg-slate-900/75 border transition cursor-pointer ${
                        stateFilter === "EXPIRING_30D" ? "border-amber-400 ring-1 ring-amber-400/40" : "border-amber-500/35 hover:border-amber-400/60"
                    }`}
                >
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-amber-300 flex items-center gap-1.5">
                        <Clock className="w-3.5 h-3.5" /> Expiring ≤ 30d
                    </div>
                    <div className="text-2xl font-bold text-amber-200 mt-1">{summary?.expiring30d ?? 0}</div>
                    <div className="text-[11px] text-slate-400 mt-1">Plan change ticket</div>
                </button>

                <button
                    type="button"
                    onClick={() => { setStateFilter(stateFilter === "EXPIRING_90D" ? "ALL" : "EXPIRING_90D"); setPage(1); }}
                    className={`text-left p-4 rounded-2xl bg-slate-900/75 border transition cursor-pointer ${
                        stateFilter === "EXPIRING_90D" ? "border-yellow-400 ring-1 ring-yellow-400/40" : "border-yellow-500/30 hover:border-yellow-400/60"
                    }`}
                >
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-yellow-300 flex items-center gap-1.5">
                        <Clock className="w-3.5 h-3.5" /> Expiring ≤ 90d
                    </div>
                    <div className="text-2xl font-bold text-yellow-200 mt-1">{summary?.expiring90d ?? 0}</div>
                    <div className="text-[11px] text-slate-400 mt-1">Upcoming quarter</div>
                </button>

                <button
                    type="button"
                    onClick={() => { setWeakOnly(!weakOnly); setPage(1); }}
                    className={`text-left p-4 rounded-2xl bg-slate-900/75 border transition cursor-pointer ${
                        weakOnly ? "border-rose-400 ring-1 ring-rose-400/40" : "border-slate-700/80 hover:border-slate-500"
                    }`}
                >
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-300 flex items-center gap-1.5">
                        <AlertTriangle className="w-3.5 h-3.5 text-rose-400" /> Weak Key / SHA-1
                    </div>
                    <div className="text-2xl font-bold text-white mt-1">{summary?.weakCrypto ?? 0}</div>
                    <div className="text-[11px] text-slate-400 mt-1">RSA &lt;2048 or SHA-1/MD5</div>
                </button>

                <button
                    type="button"
                    onClick={() => { setSelfSignedOnly(!selfSignedOnly); setPage(1); }}
                    className={`text-left p-4 rounded-2xl bg-slate-900/75 border transition cursor-pointer ${
                        selfSignedOnly ? "border-violet-400 ring-1 ring-violet-400/40" : "border-violet-500/30 hover:border-violet-400/60"
                    }`}
                >
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-violet-300 flex items-center gap-1.5">
                        <FileKey className="w-3.5 h-3.5" /> Self-Signed
                    </div>
                    <div className="text-2xl font-bold text-violet-200 mt-1">{summary?.selfSigned ?? 0}</div>
                    <div className="text-[11px] text-slate-400 mt-1">
                        {summary?.longLived ?? 0} long-lived (&gt;398d)
                    </div>
                </button>
            </div>

            {/* Table Card */}
            <div className="rounded-2xl bg-slate-900/70 border border-slate-800 overflow-hidden">
                <div className="p-3.5 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2.5">
                        <div className="relative min-w-[240px]">
                            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                            <input
                                type="text"
                                value={search}
                                onChange={e => { setSearch(e.target.value); setPage(1); }}
                                placeholder="Search CN, SAN, IP, issuer, serial, site..."
                                className="w-full pl-9 pr-3 py-1.5 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white placeholder:text-slate-600 focus:outline-none focus:border-sky-500"
                            />
                        </div>

                        <select
                            value={stateFilter}
                            onChange={e => { setStateFilter(e.target.value); setPage(1); }}
                            className="bg-slate-950 border border-slate-800 rounded-xl px-2.5 py-1.5 text-xs text-slate-200 font-semibold"
                        >
                            <option value="ALL">All Cert States</option>
                            <option value="EXPIRING_SOON">Action Needed (Expired / ≤ 30d)</option>
                            <option value="EXPIRED">Expired Only</option>
                            <option value="EXPIRING_7D">Expiring ≤ 7d</option>
                            <option value="EXPIRING_30D">Expiring ≤ 30d</option>
                            <option value="EXPIRING_90D">Expiring ≤ 90d</option>
                            <option value="VALID">Valid (&gt; 90d)</option>
                        </select>

                        <label className="flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer">
                            <input
                                type="checkbox"
                                checked={longLivedOnly}
                                onChange={e => { setLongLivedOnly(e.target.checked); setPage(1); }}
                                className="accent-amber-500 cursor-pointer"
                            />
                            <span>Long-Lived (&gt;398d)</span>
                        </label>

                        {hasFilters && (
                            <button
                                type="button"
                                onClick={() => {
                                    setStateFilter("ALL");
                                    setWeakOnly(false);
                                    setSelfSignedOnly(false);
                                    setLongLivedOnly(false);
                                    setSiteFilter(null);
                                    setSearch("");
                                    setPage(1);
                                }}
                                className="px-2 py-1 rounded-lg bg-rose-500/15 text-rose-300 border border-rose-500/30 text-[11px] flex items-center gap-1 cursor-pointer"
                            >
                                <X className="w-3 h-3" /> Reset
                            </button>
                        )}
                    </div>

                    <button
                        type="button"
                        onClick={handleExportCsv}
                        disabled={filteredRows.length === 0}
                        className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 text-xs font-semibold flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
                    >
                        <Download className="w-3.5 h-3.5 text-emerald-400" /> Export Certs CSV ({filteredRows.length.toLocaleString()})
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
                                <th className="py-2.5 px-4">Cert State / Expiry</th>
                                <th className="py-2.5 px-3">Internal Endpoint</th>
                                <th className="py-2.5 px-3">Common Name / Issuer</th>
                                <th className="py-2.5 px-3">Key &amp; Signature</th>
                                <th className="py-2.5 px-3">Site</th>
                                <th className="py-2.5 px-3">Remediation</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/70 font-mono">
                            {loading ? (
                                <tr>
                                    <td colSpan={6} className="py-12 text-center text-slate-400 font-sans">
                                        Loading X.509 Certificate Inventory...
                                    </td>
                                </tr>
                            ) : paginatedRows.length === 0 ? (
                                <tr>
                                    <td colSpan={6} className="py-12 text-center text-slate-400 font-sans">
                                        No certificates matched. Once <code className="text-sky-300">sync-protocol-hygiene.js</code> runs against Primary Graylog&apos;s Vectra Stream X509, internal leaf certs will appear here.
                                    </td>
                                </tr>
                            ) : (
                                paginatedRows.map((r: any) => {
                                    const st = STATE_META[r.certState] || STATE_META.UNKNOWN;
                                    const rem = remediationBadgeMeta(r.remediationStatus);
                                    return (
                                        <tr key={r.key} className="hover:bg-slate-800/40 transition-colors">
                                            <td className="py-2.5 px-4 align-top whitespace-nowrap">
                                                <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold border ${st.cls}`}>
                                                    {st.label}
                                                </span>
                                                <div className="text-[11px] text-slate-300 mt-1">
                                                    {formatDate(r.notAfter)}
                                                    {r.daysRemaining !== null && (
                                                        <span className={`ml-1.5 text-[10px] ${r.daysRemaining < 0 ? "text-rose-400 font-bold" : r.daysRemaining <= 30 ? "text-amber-300" : "text-slate-500"}`}>
                                                            ({r.daysRemaining < 0 ? `${Math.abs(r.daysRemaining)}d ago` : `${r.daysRemaining}d`})
                                                        </span>
                                                    )}
                                                </div>
                                            </td>
                                            <td className="py-2.5 px-3 align-top">
                                                <EntityHoverTrigger ip={r.destIp} mac={r.macAddress} onOpenDrawer={onOpenDrawer}>
                                                    <div className="text-sky-300 font-bold hover:underline">{r.destIp}:{r.destPort}</div>
                                                    {r.destHostname && <div className="text-[10px] text-slate-400">{r.destHostname}</div>}
                                                </EntityHoverTrigger>
                                            </td>
                                            <td className="py-2.5 px-3 align-top max-w-[280px]">
                                                <div className="text-white truncate font-semibold" title={r.commonName || r.sanDns || ""}>
                                                    {r.commonName || r.sanDns || "—"}
                                                </div>
                                                {r.issuer && (
                                                    <div className="text-[10px] text-slate-400 truncate mt-0.5" title={r.issuer}>
                                                        CA: {r.issuer}
                                                    </div>
                                                )}
                                                <div className="flex flex-wrap gap-1 mt-1">
                                                    {r.isSelfSigned && (
                                                        <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-violet-500/20 text-violet-300 border border-violet-500/40">
                                                            SELF-SIGNED
                                                        </span>
                                                    )}
                                                    {r.validityDays && r.validityDays > 398 && (
                                                        <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-amber-500/15 text-amber-300 border border-amber-500/35">
                                                            {r.validityDays}d LIFE
                                                        </span>
                                                    )}
                                                </div>
                                            </td>
                                            <td className="py-2.5 px-3 align-top whitespace-nowrap">
                                                <div className={r.isWeakKey ? "text-rose-300 font-bold" : "text-slate-200"}>
                                                    {r.keyType || "Key"} {r.keyLength ? `${r.keyLength}-bit` : ""}
                                                    {r.curve ? ` (${r.curve})` : ""}
                                                </div>
                                                <div className={`text-[10px] mt-0.5 ${r.isWeakSig ? "text-rose-400 font-bold" : "text-slate-400"}`}>
                                                    {r.sigAlg || "—"}
                                                </div>
                                            </td>
                                            <td className="py-2.5 px-3 align-top text-cyan-300 whitespace-nowrap">
                                                {r.site ? `${r.site}${r.idf ? `/${r.idf}` : ""}` : "—"}
                                            </td>
                                            <td className="py-2.5 px-3 align-top">
                                                <button
                                                    type="button"
                                                    onClick={() => onEditCert(r)}
                                                    className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold border cursor-pointer hover:brightness-125 transition ${rem.cls}`}
                                                    title={r.remediationNotes || "Click to update renewal status, owner, or ticket"}
                                                >
                                                    {rem.label}
                                                </button>
                                                {(r.owner || r.ticketRef) && (
                                                    <div className="text-[10px] text-slate-400 truncate max-w-[140px] mt-0.5 font-sans">
                                                        {[r.owner, r.ticketRef].filter(Boolean).join(" · ")}
                                                    </div>
                                                )}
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
