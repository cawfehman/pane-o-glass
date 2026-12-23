"use client";

import React, { useMemo, useState } from "react";
import {
    Activity, ShieldCheck, AlertTriangle, Lock, Search, Download, X, Play,
    CheckCircle2, Ban, Network, Cpu, RefreshCw
} from "lucide-react";
import { PaginationControls } from "@/components/common/PaginationControls";
import { EntityHoverTrigger, type EntityDrawerTarget } from "@/components/enrichment/EntityEnrichmentDrawer";

function csvSafe(val: unknown): string {
    const raw = val === null || val === undefined ? "" : String(val);
    const neutralized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
    return `"${neutralized.replace(/"/g, '""')}"`;
}

function formatLife(sec: number): string {
    if (!sec || sec <= 0) return "—";
    if (sec < 60) return `${sec}s`;
    const mins = Math.floor(sec / 60);
    if (mins < 60) return `${mins}m`;
    const hrs = Math.floor(mins / 60);
    const remM = mins % 60;
    return `${hrs}h ${remM}m`;
}

export function PaloLiveHealthBanner({
    live,
    loading,
    onRefresh
}: {
    live: any;
    loading: boolean;
    onRefresh: () => void;
}) {
    if (!live?.configured) return null;

    const sys = live.system || {};
    const ha = live.ha || {};
    const sess = live.session || {};
    const hwIntfs = (Array.isArray(live.interfaces) ? live.interfaces : []).filter((i: any) =>
        String(i.name || "").startsWith("ethernet")
    );
    const upCount = hwIntfs.filter((i: any) => i.state === "up").length;
    const isSynced = String(ha.runningSync || "").toLowerCase() === "synchronized";
    const isActive = String(ha.localState || "").toLowerCase() === "active";

    return (
        <div className="glass-panel p-4 rounded-xl border border-emerald-500/25 bg-slate-900/80 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2.5">
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/35">
                        <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                        LIVE XML API
                    </span>
                    <span className="font-mono text-sm font-bold text-white">{sys.hostname || "PA-3020-Primary"}</span>
                    <span className="text-xs text-slate-400 font-mono">PAN-OS {sys.swVersion || "8.1"}</span>
                    {ha.enabled && (
                        <>
                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase border ${
                                isActive
                                    ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/35"
                                    : "bg-sky-500/15 text-sky-300 border-sky-500/35"
                            }`}>
                                HA: {ha.localState} / Peer {ha.peerState}
                            </span>
                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase border ${
                                isSynced
                                    ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/35"
                                    : "bg-rose-500/20 text-rose-300 border-rose-500/40"
                            }`}>
                                Config: {ha.runningSync}
                            </span>
                        </>
                    )}
                </div>

                <div className="flex items-center gap-3 text-[11px] text-slate-400">
                    {sys.uptime && <span>Uptime: <strong className="text-slate-200 font-mono">{sys.uptime}</strong></span>}
                    <button
                        type="button"
                        onClick={onRefresh}
                        disabled={loading}
                        className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 flex items-center gap-1 cursor-pointer"
                        title="Refresh live PAN-OS XML telemetry"
                    >
                        <RefreshCw size={12} className={loading ? "animate-spin" : ""} />
                        Poll Live
                    </button>
                </div>
            </div>

            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="p-3 rounded-xl bg-slate-950/75 border border-slate-800">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-1">
                        <Activity size={12} className="text-orange-400" /> Live Dataplane Throughput
                    </div>
                    <div className="text-lg font-bold font-mono text-orange-300 mt-0.5">
                        {sess.mbps ?? 0} <span className="text-xs font-sans text-slate-400">Mbps</span>
                    </div>
                    <div className="text-[11px] text-slate-400 font-mono mt-0.5">
                        {Number(sess.pps || 0).toLocaleString()} pps · {Number(sess.cps || 0).toLocaleString()} cps
                    </div>
                </div>

                <div className="p-3 rounded-xl bg-slate-950/75 border border-slate-800">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-1">
                        <Cpu size={12} className="text-sky-400" /> Active Session Table
                    </div>
                    <div className="text-lg font-bold font-mono text-white mt-0.5">
                        {Number(sess.active || 0).toLocaleString()}
                        <span className="text-xs font-normal text-slate-500"> / {Number(sess.max || 0).toLocaleString()}</span>
                    </div>
                    <div className="mt-1.5 h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
                        <div
                            className={`h-full rounded-full ${sess.utilPct >= 80 ? "bg-rose-500" : sess.utilPct >= 50 ? "bg-amber-400" : "bg-sky-400"}`}
                            style={{ width: `${Math.max(2, Math.min(100, sess.utilPct || 0))}%` }}
                        />
                    </div>
                </div>

                <div className="p-3 rounded-xl bg-slate-950/75 border border-slate-800">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-1">
                        <Network size={12} className="text-emerald-400" /> Physical Ports Up
                    </div>
                    <div className="text-lg font-bold font-mono text-emerald-300 mt-0.5">
                        {upCount} <span className="text-xs font-normal text-slate-500">/ {hwIntfs.length} ports</span>
                    </div>
                    <div className="text-[11px] text-slate-400 truncate mt-0.5">
                        {hwIntfs.filter((i: any) => i.state === "up").map((i: any) => i.name.replace("ethernet", "e")).join(", ") || "—"}
                    </div>
                </div>

                <div className="p-3 rounded-xl bg-slate-950/75 border border-slate-800">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-1">
                        <ShieldCheck size={12} className="text-violet-400" /> Signatures &amp; Content
                    </div>
                    <div className="text-xs font-mono text-slate-200 mt-1 space-y-0.5">
                        <div>App/Threat: <span className="text-sky-300">{sys.appVersion || "—"}</span></div>
                        <div>Antivirus: <span className="text-slate-300">{sys.avVersion || "—"}</span></div>
                    </div>
                </div>
            </div>
        </div>
    );
}

export function PaloIpsecTunnelsTab({
    data,
    loading,
    onOpenDrawer
}: {
    data: any;
    loading: boolean;
    onOpenDrawer: (target: EntityDrawerTarget) => void;
}) {
    const [search, setSearch] = useState("");
    const [gatewayFilter, setGatewayFilter] = useState("");
    const [weakOnly, setWeakOnly] = useState(false);
    const [page, setPage] = useState(1);
    const [limit, setLimit] = useState(50);

    const tunnels: any[] = useMemo(() => (Array.isArray(data?.tunnels) ? data.tunnels : []), [data]);
    const gateways: any[] = useMemo(() => (Array.isArray(data?.gateways) ? data.gateways : []), [data]);

    const filtered = useMemo(() => {
        let list = tunnels;
        if (gatewayFilter) list = list.filter(t => t.gateway === gatewayFilter);
        if (weakOnly) list = list.filter(t => t.isWeakCrypto);
        const q = search.trim().toLowerCase();
        if (q) list = list.filter(t => JSON.stringify(t).toLowerCase().includes(q));
        return list;
    }, [tunnels, gatewayFilter, weakOnly, search]);

    const paginated = useMemo(() => {
        const start = (page - 1) * limit;
        return filtered.slice(start, start + limit);
    }, [filtered, page, limit]);

    const handleExport = () => {
        if (!filtered.length) return;
        fetch("/api/palo-alto?tab=ipsec&export=1").catch(() => {});
        const headers = ["Tunnel SA", "Gateway", "Remote Peer", "Protocol", "Encryption", "Hash", "Weak Crypto", "Lifetime (s)", "Lifesize (KB)"];
        const lines = filtered.map(t => [
            t.name, t.gateway, t.remoteRaw, t.proto, t.enc, t.hash,
            t.isWeakCrypto ? t.weakReasons.join("; ") : "Modern",
            String(t.lifeSec), String(t.kb)
        ]);
        const csv = [headers.map(csvSafe).join(","), ...lines.map(l => l.map(csvSafe).join(","))].join("\r\n");
        const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `cape-palo-ipsec-tunnels-${new Date().toISOString().slice(0, 10)}.csv`;
        a.click();
        URL.revokeObjectURL(url);
    };

    return (
        <div className="space-y-4">
            {/* KPI Row */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="glass-panel p-4 rounded-xl border border-slate-800/80">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Active IPsec SAs</div>
                    <div className="text-2xl font-bold text-emerald-300 mt-1">{Number(data?.totalTunnels ?? tunnels.length).toLocaleString()}</div>
                    <div className="text-[11px] text-slate-500 mt-1">Live from PA-3020-Primary XML API</div>
                </div>

                <div className="glass-panel p-4 rounded-xl border border-slate-800/80">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Unique IKE Gateways</div>
                    <div className="text-2xl font-bold text-sky-300 mt-1">{Number(data?.uniqueGateways ?? gateways.length).toLocaleString()}</div>
                    <div className="text-[11px] text-slate-500 mt-1">Partner &amp; site-to-site VPN peers</div>
                </div>

                <button
                    type="button"
                    onClick={() => { setWeakOnly(!weakOnly); setPage(1); }}
                    className={`text-left glass-panel p-4 rounded-xl border transition cursor-pointer ${
                        weakOnly ? "border-amber-400 ring-1 ring-amber-400/40" : "border-amber-500/35 hover:border-amber-400/60"
                    }`}
                >
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-amber-300 flex items-center gap-1.5">
                        <AlertTriangle size={13} /> Legacy Crypto SAs (SHA1 / 3DES)
                    </div>
                    <div className="text-2xl font-bold text-amber-200 mt-1">{Number(data?.weakCryptoCount ?? 0).toLocaleString()}</div>
                    <div className="text-[11px] text-slate-400 mt-1">Click to filter tunnels needing Phase 2 upgrade</div>
                </button>
            </div>

            {/* Filter + Table */}
            <div className="glass-panel rounded-xl border border-slate-800/80 overflow-hidden">
                <div className="p-3.5 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2.5">
                    <div className="flex flex-wrap items-center gap-2.5">
                        <div className="relative min-w-[240px]">
                            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                            <input
                                type="text"
                                value={search}
                                onChange={e => { setSearch(e.target.value); setPage(1); }}
                                placeholder="Search tunnel name, gateway, peer IP, cipher..."
                                className="w-full pl-9 pr-3 py-1.5 text-xs rounded-lg bg-slate-950/90 border border-slate-700/80 text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-orange-500/60"
                            />
                        </div>

                        <select
                            value={gatewayFilter}
                            onChange={e => { setGatewayFilter(e.target.value); setPage(1); }}
                            className="px-3 py-1.5 text-xs rounded-lg bg-slate-950/90 border border-slate-700/80 text-slate-200"
                        >
                            <option value="">All IKE Gateways ({gateways.length})</option>
                            {gateways.map((g: any) => (
                                <option key={g.gateway} value={g.gateway}>
                                    {g.gateway} ({g.count})
                                </option>
                            ))}
                        </select>

                        {(gatewayFilter || weakOnly || search) && (
                            <button
                                type="button"
                                onClick={() => { setGatewayFilter(""); setWeakOnly(false); setSearch(""); setPage(1); }}
                                className="px-2.5 py-1.5 rounded-lg text-xs bg-rose-500/15 text-rose-300 border border-rose-500/30 flex items-center gap-1 cursor-pointer"
                            >
                                <X size={12} /> Clear
                            </button>
                        )}
                    </div>

                    <button
                        type="button"
                        onClick={handleExport}
                        disabled={filtered.length === 0}
                        className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
                    >
                        <Download size={14} /> Export CSV ({filtered.length})
                    </button>
                </div>

                {filtered.length > 0 && (
                    <div className="px-3 py-2 border-b border-slate-800/80">
                        <PaginationControls
                            totalRecords={filtered.length}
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
                            <tr className="border-b border-slate-800 bg-slate-900/70 text-[11px] uppercase tracking-wider text-slate-400">
                                <th className="py-2.5 px-3">Tunnel / Proxy ID</th>
                                <th className="py-2.5 px-3">IKE Gateway</th>
                                <th className="py-2.5 px-3">Remote Peer</th>
                                <th className="py-2.5 px-3">Phase 2 Crypto</th>
                                <th className="py-2.5 px-3 text-right">Remaining Life</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/60 font-mono">
                            {loading ? (
                                <tr>
                                    <td colSpan={5} className="py-12 text-center text-slate-400 font-sans">
                                        <RefreshCw size={18} className="animate-spin inline mr-2 text-emerald-400" />
                                        Polling live IPsec SAs from PA-3020-Primary...
                                    </td>
                                </tr>
                            ) : paginated.length === 0 ? (
                                <tr>
                                    <td colSpan={5} className="py-10 text-center text-slate-400 font-sans">
                                        No IPsec SAs matched the current filter.
                                    </td>
                                </tr>
                            ) : (
                                paginated.map((t: any, idx: number) => (
                                    <tr key={`${t.name}-${t.tid}-${idx}`} className="hover:bg-slate-800/35">
                                        <td className="py-2.5 px-3 text-slate-100 font-semibold">{t.name}</td>
                                        <td className="py-2.5 px-3 text-sky-300">{t.gateway}</td>
                                        <td className="py-2.5 px-3 whitespace-nowrap">
                                            <EntityHoverTrigger ip={t.remoteIp} onOpenDrawer={onOpenDrawer}>
                                                <span className="text-amber-300 hover:underline">{t.remoteRaw}</span>
                                            </EntityHoverTrigger>
                                        </td>
                                        <td className="py-2.5 px-3 whitespace-nowrap">
                                            <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                                                t.isWeakCrypto
                                                    ? "bg-amber-500/20 text-amber-300 border-amber-500/45"
                                                    : "bg-emerald-500/15 text-emerald-300 border-emerald-500/35"
                                            }`}>
                                                <Lock size={10} />
                                                {t.proto} · {t.enc} / {t.hash || "GCM"}
                                            </span>
                                        </td>
                                        <td className="py-2.5 px-3 text-right text-slate-300 whitespace-nowrap">
                                            {formatLife(t.lifeSec)}
                                        </td>
                                    </tr>
                                ))
                            )}
                        </tbody>
                    </table>
                </div>
            </div>
        </div>
    );
}

export function PaloPolicyTesterTab({ zones }: { zones: string[] }) {
    const [sourceIp, setSourceIp] = useState("");
    const [destinationIp, setDestinationIp] = useState("");
    const [destinationPort, setDestinationPort] = useState("443");
    const [protocol, setProtocol] = useState("6");
    const [fromZone, setFromZone] = useState("");
    const [toZone, setToZone] = useState("");
    const [application, setApplication] = useState("");

    const [testing, setTesting] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [result, setResult] = useState<any>(null);

    const handleTest = async (e: React.FormEvent) => {
        e.preventDefault();
        setTesting(true);
        setError(null);
        setResult(null);
        try {
            const res = await fetch("/api/palo-alto", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    sourceIp: sourceIp.trim(),
                    destinationIp: destinationIp.trim(),
                    destinationPort: Number(destinationPort || 443),
                    protocol: Number(protocol || 6),
                    fromZone: fromZone.trim() || undefined,
                    toZone: toZone.trim() || undefined,
                    application: application.trim() || undefined
                })
            });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || "Policy match test failed");
            setResult(json);
        } catch (err: any) {
            setError(err.message || "Failed to test security policy");
        } finally {
            setTesting(false);
        }
    };

    return (
        <div className="space-y-4">
            <div className="glass-panel p-5 rounded-xl border border-slate-800/80 space-y-4">
                <div>
                    <h2 className="text-sm font-bold text-white">Live PAN-OS Security Policy Match Tester</h2>
                    <p className="text-xs text-slate-400 mt-0.5">
                        Executes read-only <code className="text-orange-300">test security-policy-match</code> directly on PA-3020-Primary to verify which rule permits or denies a flow.
                    </p>
                </div>

                <form onSubmit={handleTest} className="grid grid-cols-1 md:grid-cols-4 gap-3">
                    <div>
                        <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1">Source IP *</label>
                        <input
                            type="text"
                            required
                            value={sourceIp}
                            onChange={e => setSourceIp(e.target.value)}
                            placeholder="e.g. 192.168.18.244"
                            className="w-full px-3 py-2 text-xs font-mono rounded-lg bg-slate-950 border border-slate-700 text-white placeholder:text-slate-600 focus:outline-none focus:border-orange-500"
                        />
                    </div>
                    <div>
                        <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1">Destination IP *</label>
                        <input
                            type="text"
                            required
                            value={destinationIp}
                            onChange={e => setDestinationIp(e.target.value)}
                            placeholder="e.g. 8.8.8.8"
                            className="w-full px-3 py-2 text-xs font-mono rounded-lg bg-slate-950 border border-slate-700 text-white placeholder:text-slate-600 focus:outline-none focus:border-orange-500"
                        />
                    </div>
                    <div>
                        <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1">Dest Port *</label>
                        <input
                            type="number"
                            required
                            min={1}
                            max={65535}
                            value={destinationPort}
                            onChange={e => setDestinationPort(e.target.value)}
                            className="w-full px-3 py-2 text-xs font-mono rounded-lg bg-slate-950 border border-slate-700 text-white focus:outline-none focus:border-orange-500"
                        />
                    </div>
                    <div>
                        <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1">Protocol</label>
                        <select
                            value={protocol}
                            onChange={e => setProtocol(e.target.value)}
                            className="w-full px-3 py-2 text-xs rounded-lg bg-slate-950 border border-slate-700 text-white focus:outline-none focus:border-orange-500"
                        >
                            <option value="6">TCP (6)</option>
                            <option value="17">UDP (17)</option>
                            <option value="1">ICMP (1)</option>
                        </select>
                    </div>

                    <div>
                        <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1">From Zone (optional)</label>
                        <input
                            type="text"
                            list="palo-zones-list"
                            value={fromZone}
                            onChange={e => setFromZone(e.target.value)}
                            placeholder="Auto-resolve from VR"
                            className="w-full px-3 py-2 text-xs rounded-lg bg-slate-950 border border-slate-700 text-white placeholder:text-slate-600 focus:outline-none focus:border-orange-500"
                        />
                    </div>
                    <div>
                        <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1">To Zone (optional)</label>
                        <input
                            type="text"
                            list="palo-zones-list"
                            value={toZone}
                            onChange={e => setToZone(e.target.value)}
                            placeholder="Auto-resolve from VR"
                            className="w-full px-3 py-2 text-xs rounded-lg bg-slate-950 border border-slate-700 text-white placeholder:text-slate-600 focus:outline-none focus:border-orange-500"
                        />
                    </div>
                    <div>
                        <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1">App-ID (optional)</label>
                        <input
                            type="text"
                            value={application}
                            onChange={e => setApplication(e.target.value)}
                            placeholder="e.g. ssl, web-browsing, dns"
                            className="w-full px-3 py-2 text-xs font-mono rounded-lg bg-slate-950 border border-slate-700 text-white placeholder:text-slate-600 focus:outline-none focus:border-orange-500"
                        />
                    </div>
                    <div className="flex items-end">
                        <button
                            type="submit"
                            disabled={testing}
                            className="w-full px-4 py-2 rounded-lg text-xs font-semibold bg-orange-600 hover:bg-orange-500 text-white flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer transition"
                        >
                            <Play size={14} />
                            {testing ? "Testing on PA-3020..." : "Run Policy Match"}
                        </button>
                    </div>
                </form>

                <datalist id="palo-zones-list">
                    {zones.map(z => <option key={z} value={z} />)}
                </datalist>

                {error && (
                    <div className="p-3 rounded-lg bg-rose-500/15 border border-rose-500/35 text-rose-300 text-xs flex items-center gap-2">
                        <AlertTriangle size={14} />
                        <span>{error}</span>
                    </div>
                )}

                {result && (
                    <div className="pt-2 space-y-2.5">
                        {!result.matched ? (
                            <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/35 text-amber-200 text-xs">
                                No explicit security policy matched (would hit default interzone/intrazone rule). Try specifying From/To zones if routing is asymmetric.
                            </div>
                        ) : (
                            result.rules.map((r: any, idx: number) => {
                                const isAllow = String(r.action || "").toLowerCase() === "allow";
                                return (
                                    <div
                                        key={`${r.name}-${idx}`}
                                        className={`p-4 rounded-xl border space-y-2 ${
                                            isAllow
                                                ? "bg-emerald-500/10 border-emerald-500/40"
                                                : "bg-rose-500/10 border-rose-500/40"
                                        }`}
                                    >
                                        <div className="flex flex-wrap items-center justify-between gap-2">
                                            <div className="flex items-center gap-2">
                                                <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold uppercase border ${
                                                    isAllow
                                                        ? "bg-emerald-500/20 text-emerald-300 border-emerald-500/45"
                                                        : "bg-rose-500/20 text-rose-300 border-rose-500/45"
                                                }`}>
                                                    {isAllow ? <CheckCircle2 size={13} /> : <Ban size={13} />}
                                                    {r.action}
                                                </span>
                                                <span className="font-mono text-sm font-bold text-white">{r.name}</span>
                                                {r.index !== null && <span className="text-[11px] font-mono text-slate-400">Rule #{r.index}</span>}
                                            </div>
                                        </div>
                                        <div className="grid grid-cols-1 md:grid-cols-3 gap-2 text-[11px] font-mono text-slate-300 pt-1">
                                            <div><span className="text-slate-500">Zones:</span> {(r.from || []).join(", ") || "any"} → {(r.to || []).join(", ") || "any"}</div>
                                            <div><span className="text-slate-500">Apps:</span> {(r.application || []).join(", ") || "any"}</div>
                                            <div><span className="text-slate-500">Services:</span> {(r.service || []).join(", ") || "application-default"}</div>
                                        </div>
                                    </div>
                                );
                            })
                        )}
                    </div>
                )}
            </div>
        </div>
    );
}
