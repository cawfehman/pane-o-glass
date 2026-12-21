"use client";

import React, { useState, useEffect, useCallback, useMemo } from "react";
import {
    Wifi,
    Radio,
    Building2,
    Server,
    AlertTriangle,
    Search,
    X,
    RefreshCw,
    Download,
    Activity,
    Signal,
    Clock,
    Loader2,
    CheckCircle2
} from "lucide-react";
import { PaginationControls } from "@/components/common/PaginationControls";
import { ToolHelp } from "@/components/ToolHelp";
import { WirelessFleetTrendCard } from "@/components/wireless/WirelessFleetTrendCard";
import { EntityEnrichmentDrawer, EntityHoverTrigger, type EntityDrawerTarget } from "@/components/enrichment/EntityEnrichmentDrawer";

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

function downloadCsv(filename: string, headers: string[], rows: Array<Array<string | number>>) {
    const esc = (v: string | number) => {
        const s = String(v ?? "");
        const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
        return `"${safe.replace(/"/g, '""')}"`;
    };
    const csv = [headers.map(esc).join(","), ...rows.map(r => r.map(esc).join(","))].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
}

function getVendorStyle(vendor?: string | null) {
    const v = String(vendor || "").toLowerCase();
    if (v.includes("meraki")) {
        return {
            label: "Meraki",
            dot: "bg-emerald-400",
            text: "text-emerald-400",
            badge: "bg-emerald-500/15 text-emerald-300 border border-emerald-500/35",
            cardSelected: "bg-emerald-950/50 border-emerald-500 border-l-emerald-400",
            cardIdle: "bg-slate-950/70 border-slate-800 border-l-emerald-500/80 hover:border-emerald-700/70"
        };
    }
    if (v.includes("aruba")) {
        return {
            label: "Aruba",
            dot: "bg-orange-400",
            text: "text-orange-400",
            badge: "bg-orange-500/15 text-orange-300 border border-orange-500/35",
            cardSelected: "bg-orange-950/50 border-orange-500 border-l-orange-400",
            cardIdle: "bg-slate-950/70 border-slate-800 border-l-orange-500/80 hover:border-orange-700/70"
        };
    }
    return {
        label: vendor || "Cisco",
        dot: "bg-sky-400",
        text: "text-sky-400",
        badge: "bg-sky-500/15 text-sky-300 border border-sky-500/35",
        cardSelected: "bg-sky-950/50 border-sky-500 border-l-sky-400",
        cardIdle: "bg-slate-950/70 border-slate-800 border-l-sky-500/80 hover:border-sky-700/70"
    };
}

function VendorMetricStrip({ cisco, aruba, meraki }: { cisco: number; aruba: number; meraki: number }) {
    return (
        <div className="mt-2 pt-2 border-t border-slate-800/80 flex items-center justify-between gap-1.5 text-[10px] font-mono">
            <span className="inline-flex items-center gap-1 text-sky-300" title="Cisco">
                <span className="w-1.5 h-1.5 rounded-full bg-sky-400 shrink-0" />
                {cisco.toLocaleString()}
            </span>
            <span className="inline-flex items-center gap-1 text-orange-300" title="Aruba">
                <span className="w-1.5 h-1.5 rounded-full bg-orange-400 shrink-0" />
                {aruba.toLocaleString()}
            </span>
            <span className="inline-flex items-center gap-1 text-emerald-300" title="Meraki">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
                {meraki.toLocaleString()}
            </span>
        </div>
    );
}

export default function WirelessMonitorPage() {
    const [windowParam, setWindowParam] = useState<"live" | "24h" | "7d" | "30d">("24h");
    const [activeTab, setActiveTab] = useState<"aps" | "dark" | "clients">("aps");
    const [controllerFilter, setControllerFilter] = useState<string | null>(null);
    const [ssidFilter, setSsidFilter] = useState<string | null>(null);
    const [siteFilter, setSiteFilter] = useState<string | null>(null);
    const [apFilter, setApFilter] = useState<string | null>(null);
    const [weakOnly, setWeakOnly] = useState(false);
    const [searchInput, setSearchInput] = useState("");
    const [searchQuery, setSearchQuery] = useState("");

    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [data, setData] = useState<any>(null);
    const [page, setPage] = useState(1);
    const [limit, setLimit] = useState(25);
    const [apPage, setApPage] = useState(1);
    const [apLimit, setApLimit] = useState(25);
    const [apSort, setApSort] = useState<{ key: string; dir: "asc" | "desc" }>({ key: "activeClients", dir: "desc" });
    const [clientSort, setClientSort] = useState<{ key: string; dir: "asc" | "desc" }>({ key: "lastSeen", dir: "desc" });
    const [showColFilters, setShowColFilters] = useState(false);
    // Per-column filters for AP tables (client-side across all 2,000+ APs)
    const [apColFilters, setApColFilters] = useState({ apName: "", upstream: "", site: "", controller: "", ssid: "" });
    // Per-column filters for Wireless Clients (debounced -> server-side across all 11,700+ clients)
    const [clColInputs, setClColInputs] = useState({ client: "", ap: "", ssid: "", site: "", ctrl: "" });
    const [clColFilters, setClColFilters] = useState({ client: "", ap: "", ssid: "", site: "", ctrl: "" });

    useEffect(() => {
        const t = setTimeout(() => {
            setClColFilters(clColInputs);
            setPage(1);
        }, 250);
        return () => clearTimeout(t);
    }, [clColInputs]);

    const toggleApSort = (key: string) => {
        setApSort(prev => prev.key === key ? { key, dir: prev.dir === "asc" ? "desc" : "asc" } : { key, dir: key === "apName" || key === "upstream" || key === "site" || key === "controller" ? "asc" : "desc" });
        setApPage(1);
    };
    const toggleClientSort = (key: string) => {
        setClientSort(prev => prev.key === key ? { key, dir: prev.dir === "asc" ? "desc" : "asc" } : { key, dir: key === "ip" || key === "ap" || key === "ssid" || key === "site" || key === "controller" ? "asc" : "desc" });
        setPage(1);
    };
    const sortArrow = (cur: { key: string; dir: "asc" | "desc" }, key: string) =>
        cur.key === key ? (cur.dir === "asc" ? " ↑" : " ↓") : " ↕";

    // Live SNMP Signal Probe + 30-Day History Modal
    const [liveProbeMac, setLiveProbeMac] = useState<string | null>(null);
    const [liveProbeLoading, setLiveProbeLoading] = useState(false);
    const [liveProbeResult, setLiveProbeResult] = useState<any>(null);
    const [liveProbeHistory, setLiveProbeHistory] = useState<any[]>([]);

    // Expandable Cross-Platform Entity Enrichment Drawer (ISE + 30d RF + Upstream Switchport)
    const [drawerTarget, setDrawerTarget] = useState<EntityDrawerTarget | null>(null);

    // Support deep-link query param (?q=<mac|ip|ap>) from ISE or Entity Drawer
    useEffect(() => {
        if (typeof window === "undefined") return;
        const urlQ = new URLSearchParams(window.location.search).get("q")?.trim();
        if (urlQ) {
            setSearchInput(urlQ);
            setSearchQuery(urlQ);
            setActiveTab("clients");
        }
    }, []);

    useEffect(() => {
        const t = setTimeout(() => {
            setSearchQuery(searchInput.trim());
            setPage(1);
            setApPage(1);
        }, 250);
        return () => clearTimeout(t);
    }, [searchInput]);

    const buildFilterParams = useCallback((extra?: Record<string, string>) => {
        const params = new URLSearchParams({ window: windowParam });
        if (controllerFilter) params.set("controller", controllerFilter);
        if (ssidFilter) params.set("ssid", ssidFilter);
        if (siteFilter) params.set("site", siteFilter);
        if (apFilter) params.set("ap", apFilter);
        if (weakOnly) params.set("weakOnly", "1");
        if (searchQuery) params.set("q", searchQuery);
        if (clColFilters.client.trim()) params.set("colClient", clColFilters.client.trim());
        if (clColFilters.ap.trim()) params.set("colAp", clColFilters.ap.trim());
        if (clColFilters.ssid.trim()) params.set("colSsid", clColFilters.ssid.trim());
        if (clColFilters.site.trim()) params.set("colSite", clColFilters.site.trim());
        if (clColFilters.ctrl.trim()) params.set("colCtrl", clColFilters.ctrl.trim());
        if (extra) {
            for (const [k, v] of Object.entries(extra)) params.set(k, v);
        }
        return params;
    }, [windowParam, controllerFilter, ssidFilter, siteFilter, apFilter, weakOnly, searchQuery, clColFilters]);

    const fetchTelemetry = useCallback(async () => {
        setLoading(true);
        setError(null);
        try {
            const params = buildFilterParams({
                page: String(page),
                limit: String(limit),
                sortBy: clientSort.key,
                sortDir: clientSort.dir
            });
            const res = await fetch(`/api/wireless/monitor?${params.toString()}`);
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || "Failed to load wireless telemetry");
            setData(json);
        } catch (err: any) {
            setError(err.message || "Failed to load wireless telemetry");
        } finally {
            setLoading(false);
        }
    }, [buildFilterParams, page, limit, clientSort]);

    useEffect(() => {
        fetchTelemetry();
    }, [fetchTelemetry]);

    const handleLiveProbe = async (mac: string) => {
        setLiveProbeMac(mac);
        setLiveProbeLoading(true);
        setLiveProbeResult(null);
        setLiveProbeHistory([]);
        try {
            const res = await fetch(`/api/wireless/monitor?liveMac=${encodeURIComponent(mac)}`);
            const json = await res.json();
            setLiveProbeResult(json.telemetry || { found: false });
            setLiveProbeHistory(Array.isArray(json.history) ? json.history : []);
        } catch {
            setLiveProbeResult({ found: false });
            setLiveProbeHistory([]);
        } finally {
            setLiveProbeLoading(false);
        }
    };

    const clients = data?.clients || [];
    const totalClients: number = data?.totalClients ?? clients.length;
    const paginatedClients = clients;

    const activeApList = useMemo(() => {
        const fAp = apColFilters.apName.trim().toLowerCase();
        const fUp = apColFilters.upstream.trim().toLowerCase();
        const fSite = apColFilters.site.trim().toLowerCase();
        const fCtrl = apColFilters.controller.trim().toLowerCase();
        const fSsid = apColFilters.ssid.trim().toLowerCase();
        const list = [...(activeTab === "dark" ? (data?.goneDarkAps || []) : (data?.busiestAps || []))].filter((a: any) => {
            if (fAp && !String(a.apName || "").toLowerCase().includes(fAp)) return false;
            if (fUp && !`${a.upstreamSwitch?.switchHostname || ""} ${a.upstreamSwitch?.switchPort || ""}`.toLowerCase().includes(fUp)) return false;
            if (fSite && !`${a.site || ""} ${a.idf || ""}`.toLowerCase().includes(fSite)) return false;
            if (fCtrl && !`${a.controller || ""} ${a.vendor || ""}`.toLowerCase().includes(fCtrl)) return false;
            if (fSsid && !(a.ssids || []).some((s: string) => s.toLowerCase().includes(fSsid))) return false;
            return true;
        });
        const mul = apSort.dir === "asc" ? 1 : -1;
        list.sort((a: any, b: any) => {
            let cmp = 0;
            switch (apSort.key) {
                case "apName": cmp = String(a.apName || "").localeCompare(String(b.apName || ""), undefined, { numeric: true }); break;
                case "upstream": cmp = String(a.upstreamSwitch?.switchHostname || "zzz").localeCompare(String(b.upstreamSwitch?.switchHostname || "zzz"), undefined, { numeric: true }); break;
                case "site": cmp = `${a.site}/${a.idf}`.localeCompare(`${b.site}/${b.idf}`); break;
                case "controller": cmp = String(a.controller || "").localeCompare(String(b.controller || "")); break;
                case "ssids": cmp = (a.ssids || []).join(",").localeCompare((b.ssids || []).join(",")); break;
                case "avgRssi": cmp = (a.avgRssi ?? -999) - (b.avgRssi ?? -999); break;
                case "activeClients": cmp = (a.activeClients || 0) - (b.activeClients || 0); break;
                case "peakClients": cmp = (a.peakClients || 0) - (b.peakClients || 0); break;
                case "recent7dClients": cmp = (a.recent7dClients || 0) - (b.recent7dClients || 0); break;
                case "lastSeen": cmp = new Date(a.lastSeen).getTime() - new Date(b.lastSeen).getTime(); break;
                default: cmp = 0;
            }
            return cmp * mul;
        });
        return list;
    }, [activeTab, data?.goneDarkAps, data?.busiestAps, apSort, apColFilters]);
    const paginatedAps = useMemo(() => {
        const start = (apPage - 1) * apLimit;
        return activeApList.slice(start, start + apLimit);
    }, [activeApList, apPage, apLimit]);

    const clearAllFilters = () => {
        setControllerFilter(null);
        setSsidFilter(null);
        setSiteFilter(null);
        setApFilter(null);
        setWeakOnly(false);
        setSearchInput("");
        setSearchQuery("");
        setApColFilters({ apName: "", upstream: "", site: "", controller: "", ssid: "" });
        setClColInputs({ client: "", ap: "", ssid: "", site: "", ctrl: "" });
        setClColFilters({ client: "", ap: "", ssid: "", site: "", ctrl: "" });
        setPage(1);
        setApPage(1);
    };

    const activeColFilterCount =
        Object.values(apColFilters).filter(v => v.trim()).length +
        Object.values(clColInputs).filter(v => v.trim()).length;

    const summary = data?.summary || {
        activeClients: 0,
        uniqueClientsWindow: 0,
        activeAps: 0,
        totalApsKnown: 0,
        ssidsCount: 0,
        controllersCount: 0,
        goneDarkApsCount: 0
    };

    const hasFilters = Boolean(controllerFilter || ssidFilter || siteFilter || apFilter || weakOnly);

    const handleExportCsv = async () => {
        const stamp = new Date().toISOString().slice(0, 10);
        if (activeTab === "clients") {
            try {
                const params = buildFilterParams({ export: "1" });
                const res = await fetch(`/api/wireless/monitor?${params.toString()}`);
                const json = await res.json();
                const exportRows = Array.isArray(json?.clients) ? json.clients : clients;
                downloadCsv(
                    `wireless_clients_${stamp}.csv`,
                    ["IP Address", "MAC Address", "AP Name", "SSID", "Controller", "Vendor", "Site", "Floor/IDF", "VLAN", "APs Roamed", "Last Seen"],
                    exportRows.map((c: any) => [
                        c.ipAddress, c.macAddress, c.apName, c.ssid, c.controller, c.vendor, c.site, c.idf, c.vlan, c.roamCount, c.lastSeen
                    ])
                );
            } catch {
                downloadCsv(
                    `wireless_clients_${stamp}.csv`,
                    ["IP Address", "MAC Address", "AP Name", "SSID", "Controller", "Vendor", "Site", "Floor/IDF", "VLAN", "APs Roamed", "Last Seen"],
                    clients.map((c: any) => [
                        c.ipAddress, c.macAddress, c.apName, c.ssid, c.controller, c.vendor, c.site, c.idf, c.vlan, c.roamCount, c.lastSeen
                    ])
                );
            }
        } else {
            const list = activeTab === "dark" ? (data?.goneDarkAps || []) : (data?.busiestAps || []);
            downloadCsv(
                `wireless_aps_${activeTab}_${stamp}.csv`,
                ["AP Name", "Controller", "Vendor", "Site", "Floor/IDF", "Active Clients", "Peak Clients", "Avg Clients", "7d Unique Clients", "SSIDs", "Last Seen"],
                list.map((a: any) => [
                    a.apName, a.controller, a.vendor, a.site, a.idf, a.activeClients, a.peakClients ?? a.activeClients, a.avgClients ?? a.activeClients, a.recent7dClients, (a.ssids || []).join("; "), a.lastSeen
                ])
            );
        }
    };

    return (
        <div className="p-4 lg:p-6 space-y-5 max-w-[1680px] mx-auto">
            {/* Page Header */}
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 bg-slate-900/70 border border-slate-800 rounded-2xl p-4 shadow-xl">
                <div className="flex items-center gap-3">
                    <div className="p-3 rounded-2xl bg-sky-500/10 border border-sky-500/30 text-sky-400 shrink-0">
                        <Wifi className="w-6 h-6" />
                    </div>
                    <div>
                        <h1 className="text-lg font-bold text-white tracking-tight flex items-center gap-2 flex-wrap">
                            Enterprise Wireless Monitor
                            <ToolHelp toolId="wireless" iconSize={16} />
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-sky-500/15 text-sky-300 border border-sky-500/35">
                                Cisco
                            </span>
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-orange-500/15 text-orange-300 border border-orange-500/35">
                                Aruba
                            </span>
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/35">
                                Meraki
                            </span>
                        </h1>
                        <p className="text-xs text-slate-400">
                            Multi-vendor wireless fleet health, AP congestion, gone-dark AP watch, and 30-day client roaming telemetry.
                            {data?.syncJob?.lastRun && (
                                <span className="ml-2 text-emerald-400 font-mono">
                                    • Last Sync: {formatTime(data.syncJob.lastRun)}
                                </span>
                            )}
                        </p>
                    </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                    <div className="flex items-center bg-slate-950 p-0.5 rounded-xl border border-slate-800 text-xs">
                        {(["live", "24h", "7d", "30d"] as const).map(w => (
                            <button
                                key={w}
                                type="button"
                                onClick={() => { setWindowParam(w); setPage(1); }}
                                className={`px-2.5 py-1 rounded-lg font-semibold transition cursor-pointer ${
                                    windowParam === w ? "bg-sky-600 text-white" : "text-slate-400 hover:text-white"
                                }`}
                            >
                                {w === "live" ? "Live" : w.toUpperCase()}
                            </button>
                        ))}
                    </div>

                    <button
                        type="button"
                        onClick={handleExportCsv}
                        className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold border border-slate-700 flex items-center gap-1.5 cursor-pointer"
                    >
                        <Download className="w-3.5 h-3.5 text-emerald-400" />
                        <span>Export CSV</span>
                    </button>

                    <button
                        type="button"
                        onClick={fetchTelemetry}
                        className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 cursor-pointer"
                        title="Refresh wireless data"
                    >
                        <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin text-sky-400" : ""}`} />
                    </button>
                </div>
            </div>

            {error && (
                <div className="p-3 rounded-xl bg-rose-950/60 border border-rose-800 text-xs text-rose-300">{error}</div>
            )}

            {/* Empty State if first sync hasn't run yet */}
            {!loading && summary.totalApsKnown === 0 && (
                <div className="p-8 rounded-2xl bg-slate-900/60 border border-slate-800 text-center space-y-2">
                    <Radio className="w-10 h-10 text-sky-400 mx-auto" />
                    <h2 className="text-sm font-bold text-white">No Wireless Telemetry Synced Yet</h2>
                    <p className="text-xs text-slate-400 max-w-lg mx-auto">
                        Run <code className="px-1.5 py-0.5 rounded bg-slate-800 text-sky-300 font-mono">node /opt/linux-dash/dist-scripts/cron/sync-wlc-clients.js</code> on <code className="text-slate-300">infosecutil02</code> (and add it to <code className="text-slate-300">crontab -e</code> every 30 minutes) to populate Cisco 8540, Aruba, and Meraki wireless telemetry.
                    </p>
                </div>
            )}

            {/* 6 Fleet KPI Cards */}
            <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
                <div className="p-4 rounded-2xl bg-slate-900/70 border border-slate-800">
                    <div className="text-[11px] font-semibold text-slate-400 flex items-center justify-between">
                        <span>Active Clients</span>
                        <Wifi className="w-4 h-4 text-emerald-400" />
                    </div>
                    <div className="mt-1.5 text-2xl font-bold text-emerald-300 font-mono">{summary.activeClients.toLocaleString()}</div>
                    <div className="text-[10px] text-slate-400 mt-0.5 font-mono">
                        {data?.fleetStats?.activeClients
                            ? `Peak ${data.fleetStats.activeClients.peak.toLocaleString()} • Avg ${data.fleetStats.activeClients.avg.toLocaleString()}`
                            : "Latest sync window"}
                    </div>
                    <VendorMetricStrip
                        cisco={data?.vendorSummary?.cisco?.activeClients || 0}
                        aruba={data?.vendorSummary?.aruba?.activeClients || 0}
                        meraki={data?.vendorSummary?.meraki?.activeClients || 0}
                    />
                </div>

                <div className="p-4 rounded-2xl bg-slate-900/70 border border-slate-800">
                    <div className="text-[11px] font-semibold text-slate-400 flex items-center justify-between">
                        <span>Unique Clients ({windowParam.toUpperCase()})</span>
                        <Activity className="w-4 h-4 text-sky-400" />
                    </div>
                    <div className="mt-1.5 text-2xl font-bold text-white font-mono">{summary.uniqueClientsWindow.toLocaleString()}</div>
                    <div className="text-[10px] text-slate-400 mt-0.5 font-mono">
                        {data?.fleetStats?.uniqueClients24h
                            ? `24h Peak ${data.fleetStats.uniqueClients24h.peak.toLocaleString()} • Avg ${data.fleetStats.uniqueClients24h.avg.toLocaleString()}`
                            : "Distinct wireless MACs"}
                    </div>
                    <VendorMetricStrip
                        cisco={data?.vendorSummary?.cisco?.uniqueClientsWindow || 0}
                        aruba={data?.vendorSummary?.aruba?.uniqueClientsWindow || 0}
                        meraki={data?.vendorSummary?.meraki?.uniqueClientsWindow || 0}
                    />
                </div>

                <div className="p-4 rounded-2xl bg-slate-900/70 border border-slate-800">
                    <div className="text-[11px] font-semibold text-slate-400 flex items-center justify-between">
                        <span>Active APs</span>
                        <Radio className="w-4 h-4 text-cyan-400" />
                    </div>
                    <div className="mt-1.5 text-2xl font-bold text-cyan-300 font-mono">{summary.activeAps.toLocaleString()}</div>
                    <div className="text-[10px] text-slate-400 mt-0.5 font-mono">
                        {data?.fleetStats?.activeAps
                            ? `Peak ${data.fleetStats.activeAps.peak.toLocaleString()} • Avg ${data.fleetStats.activeAps.avg.toLocaleString()}${data?.fleetStats?.apAssociations ? ` (${data.fleetStats.apAssociations.avgPerAp}/AP)` : ""}`
                            : `${summary.totalApsKnown.toLocaleString()} known (7d)`}
                    </div>
                    <VendorMetricStrip
                        cisco={data?.vendorSummary?.cisco?.activeAps || 0}
                        aruba={data?.vendorSummary?.aruba?.activeAps || 0}
                        meraki={data?.vendorSummary?.meraki?.activeAps || 0}
                    />
                </div>

                <div className="p-4 rounded-2xl bg-slate-900/70 border border-slate-800">
                    <div className="text-[11px] font-semibold text-slate-400 flex items-center justify-between">
                        <span>Controllers</span>
                        <Server className="w-4 h-4 text-blue-400" />
                    </div>
                    <div className="mt-1.5 text-2xl font-bold text-white font-mono">{summary.controllersCount}</div>
                    <div className="text-[10px] text-slate-500 mt-0.5">Cisco / Aruba / Meraki</div>
                    <VendorMetricStrip
                        cisco={data?.vendorSummary?.cisco?.controllersCount || 0}
                        aruba={data?.vendorSummary?.aruba?.controllersCount || 0}
                        meraki={data?.vendorSummary?.meraki?.controllersCount || 0}
                    />
                </div>

                <div className="p-4 rounded-2xl bg-slate-900/70 border border-slate-800">
                    <div className="text-[11px] font-semibold text-slate-400 flex items-center justify-between">
                        <span>Active SSIDs</span>
                        <Signal className="w-4 h-4 text-purple-400" />
                    </div>
                    <div className="mt-1.5 text-2xl font-bold text-purple-300 font-mono">{summary.ssidsCount}</div>
                    <div className="text-[10px] text-slate-500 mt-0.5">Across all sites</div>
                    <VendorMetricStrip
                        cisco={data?.vendorSummary?.cisco?.ssidsCount || 0}
                        aruba={data?.vendorSummary?.aruba?.ssidsCount || 0}
                        meraki={data?.vendorSummary?.meraki?.ssidsCount || 0}
                    />
                </div>

                <button
                    type="button"
                    onClick={() => setActiveTab("dark")}
                    className="text-left p-4 rounded-2xl bg-slate-900/70 hover:bg-amber-950/30 border border-amber-800/50 transition cursor-pointer"
                >
                    <div className="text-[11px] font-semibold text-amber-300 flex items-center justify-between">
                        <span>Gone-Dark APs</span>
                        <AlertTriangle className="w-4 h-4 text-amber-400" />
                    </div>
                    <div className="mt-1.5 text-2xl font-bold text-amber-300 font-mono">{summary.goneDarkApsCount}</div>
                    <div className="text-[10px] text-slate-400 mt-0.5">Dropped to 0 clients (&gt;2h)</div>
                    <VendorMetricStrip
                        cisco={data?.vendorSummary?.cisco?.goneDarkApsCount || 0}
                        aruba={data?.vendorSummary?.aruba?.goneDarkApsCount || 0}
                        meraki={data?.vendorSummary?.meraki?.goneDarkApsCount || 0}
                    />
                </button>
            </div>

            {/* Fleet Peak / Average Capacity Trend Chart */}
            {summary.totalApsKnown > 0 && (
                <WirelessFleetTrendCard
                    fleetStats={data?.fleetStats}
                    trend={data?.trend}
                    windowLabel={windowParam === "live" ? "24H" : windowParam.toUpperCase()}
                />
            )}

            {/* Controllers + SSIDs + Site Load (3-column summary) */}
            {summary.totalApsKnown > 0 && (
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                    {/* Controllers */}
                    <div className="p-4 rounded-2xl bg-slate-900/70 border border-slate-800 space-y-2.5">
                        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300 flex items-center gap-2">
                            <Server className="w-4 h-4 text-blue-400" />
                            Wireless Controllers
                        </h3>
                        <div className="space-y-2 max-h-56 overflow-y-auto custom-scrollbar pr-1">
                            {(data?.controllers || []).map((c: any) => {
                                const isSel = controllerFilter === c.name;
                                const vs = getVendorStyle(c.vendor);
                                return (
                                    <button
                                        key={c.name}
                                        type="button"
                                        onClick={() => {
                                            setControllerFilter(isSel ? null : c.name);
                                            setSiteFilter(null);
                                            setSsidFilter(null);
                                            setApFilter(null);
                                            if (activeTab === "dark") setActiveTab("aps");
                                            setPage(1);
                                        }}
                                        className={`w-full text-left p-2.5 rounded-xl border border-l-4 transition cursor-pointer flex items-center justify-between gap-2 ${
                                            isSel ? vs.cardSelected : vs.cardIdle
                                        }`}
                                    >
                                        <div className="min-w-0">
                                            <div className="text-xs font-mono font-bold text-white truncate flex items-center gap-1.5">
                                                <span className={`w-2 h-2 rounded-full shrink-0 ${vs.dot}`} />
                                                <span className="truncate">{c.name}</span>
                                            </div>
                                            <div className="text-[10px] text-slate-400 flex items-center gap-1.5 mt-0.5">
                                                <span className={`px-1.5 py-0.5 rounded text-[9px] font-semibold ${vs.badge}`}>{vs.label}</span>
                                                <span>{c.apCount} APs</span>
                                            </div>
                                        </div>
                                        <div className="text-right font-mono shrink-0">
                                            <div className={`text-sm font-bold ${vs.text}`}>{c.activeClients.toLocaleString()}</div>
                                            <div className="text-[10px] text-slate-500">{c.windowClients.toLocaleString()} ({windowParam})</div>
                                        </div>
                                    </button>
                                );
                            })}
                        </div>
                    </div>

                    {/* SSID Breakdown */}
                    <div className="p-4 rounded-2xl bg-slate-900/70 border border-slate-800 space-y-2.5">
                        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300 flex items-center gap-2">
                            <Signal className="w-4 h-4 text-purple-400" />
                            SSID Distribution
                        </h3>
                        <div className="space-y-2 max-h-56 overflow-y-auto custom-scrollbar pr-1">
                            {(data?.ssids || []).map((s: any) => {
                                const pct = summary.activeClients > 0 ? Math.round((s.activeClients / summary.activeClients) * 100) : 0;
                                const isSel = ssidFilter === s.ssid;
                                return (
                                    <button
                                        key={s.ssid}
                                        type="button"
                                        onClick={() => { setSsidFilter(isSel ? null : s.ssid); setActiveTab("clients"); setPage(1); }}
                                        className={`w-full text-left p-2 rounded-xl border transition cursor-pointer ${
                                            isSel ? "bg-purple-950/60 border-purple-500" : "bg-slate-950/70 border-slate-800 hover:border-slate-700"
                                        }`}
                                    >
                                        <div className="flex items-center justify-between text-xs font-mono">
                                            <span className="font-semibold text-slate-200 truncate">{s.ssid}</span>
                                            <span className="text-slate-400 shrink-0"><strong className="text-white">{s.activeClients.toLocaleString()}</strong> ({pct}%)</span>
                                        </div>
                                        <div className="mt-1.5 w-full h-1.5 rounded-full bg-slate-800 overflow-hidden">
                                            <div className="h-full bg-purple-500 rounded-full" style={{ width: `${Math.max(pct, 2)}%` }} />
                                        </div>
                                    </button>
                                );
                            })}
                        </div>
                    </div>

                    {/* Site / Building Distribution */}
                    <div className="p-4 rounded-2xl bg-slate-900/70 border border-slate-800 space-y-2.5">
                        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300 flex items-center gap-2">
                            <Building2 className="w-4 h-4 text-cyan-400" />
                            Load by Site / Building
                        </h3>
                        <div className="space-y-2 max-h-56 overflow-y-auto custom-scrollbar pr-1">
                            {(data?.sites || []).slice(0, 25).map((st: any) => {
                                const pct = summary.activeClients > 0 ? Math.round((st.activeClients / summary.activeClients) * 100) : 0;
                                const isSel = siteFilter === st.site;
                                return (
                                    <button
                                        key={st.site}
                                        type="button"
                                        onClick={() => { setSiteFilter(isSel ? null : st.site); setApFilter(null); setPage(1); }}
                                        className={`w-full text-left p-2 rounded-xl border transition cursor-pointer ${
                                            isSel ? "bg-cyan-950/60 border-cyan-500" : "bg-slate-950/70 border-slate-800 hover:border-slate-700"
                                        }`}
                                    >
                                        <div className="flex items-center justify-between text-xs font-mono">
                                            <span className="font-bold text-slate-100">{st.site} <span className="text-slate-500 font-normal">({st.apCount} APs)</span></span>
                                            <span className="text-cyan-300 font-bold">{st.activeClients.toLocaleString()}</span>
                                        </div>
                                        <div className="mt-1.5 w-full h-1.5 rounded-full bg-slate-800 overflow-hidden">
                                            <div className="h-full bg-cyan-500 rounded-full" style={{ width: `${Math.max(pct, 2)}%` }} />
                                        </div>
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                </div>
            )}

            {/* Main Detail Tables */}
            <div className="rounded-2xl bg-slate-900/70 border border-slate-800 overflow-hidden shadow-xl">
                <div className="p-3.5 border-b border-slate-800 bg-slate-950/80 flex flex-col md:flex-row md:items-center justify-between gap-3">
                    <div className="flex items-center gap-2 flex-wrap">
                        <button
                            type="button"
                            onClick={() => { setActiveTab("aps"); setApPage(1); }}
                            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                                activeTab === "aps" ? "bg-sky-600 text-white" : "bg-slate-900 text-slate-400 hover:text-white border border-slate-800"
                            }`}
                        >
                            AP Congestion ({(data?.busiestAps?.length || 0).toLocaleString()})
                        </button>
                        <button
                            type="button"
                            onClick={() => { setActiveTab("dark"); setApPage(1); }}
                            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                                activeTab === "dark" ? "bg-amber-600 text-white" : "bg-slate-900 text-slate-400 hover:text-white border border-slate-800"
                            }`}
                        >
                            Gone-Dark AP Watch ({(data?.goneDarkAps?.length || 0).toLocaleString()})
                        </button>
                        <button
                            type="button"
                            onClick={() => setActiveTab("clients")}
                            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                                activeTab === "clients" ? "bg-blue-600 text-white" : "bg-slate-900 text-slate-400 hover:text-white border border-slate-800"
                            }`}
                        >
                            Wireless Clients ({totalClients.toLocaleString()})
                        </button>
                        <button
                            type="button"
                            onClick={() => { setWeakOnly(v => !v); setActiveTab("clients"); setPage(1); }}
                            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer flex items-center gap-1.5 ${
                                weakOnly
                                    ? "bg-rose-600 text-white border border-rose-400"
                                    : "bg-slate-900 text-rose-300 hover:text-white border border-rose-900/60"
                            }`}
                            title="Filter to clients with RSSI weaker than -72 dBm"
                        >
                            <Signal className="w-3.5 h-3.5" />
                            <span>Weak Signal ({(data?.summary?.weakSignalCount || 0).toLocaleString()})</span>
                        </button>

                        <button
                            type="button"
                            onClick={() => setShowColFilters(v => !v)}
                            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer flex items-center gap-1.5 ${
                                showColFilters || activeColFilterCount > 0
                                    ? "bg-indigo-600 text-white border border-indigo-400"
                                    : "bg-slate-900 text-slate-300 hover:text-white border border-slate-800"
                            }`}
                            title="Toggle per-column inline filter inputs"
                        >
                            <span>Column Filters{activeColFilterCount > 0 ? ` (${activeColFilterCount})` : ""}</span>
                        </button>

                        {hasFilters && (
                            <div className="flex items-center gap-1.5 flex-wrap ml-1">
                                {controllerFilter && (
                                    <span className="px-2 py-0.5 rounded-full bg-blue-950 text-blue-300 border border-blue-700 text-[11px] font-mono flex items-center gap-1">
                                        {controllerFilter}
                                        <button type="button" onClick={() => { setControllerFilter(null); setPage(1); }} className="cursor-pointer"><X className="w-3 h-3" /></button>
                                    </span>
                                )}
                                {ssidFilter && (
                                    <span className="px-2 py-0.5 rounded-full bg-purple-950 text-purple-300 border border-purple-700 text-[11px] font-mono flex items-center gap-1">
                                        SSID: {ssidFilter}
                                        <button type="button" onClick={() => { setSsidFilter(null); setPage(1); }} className="cursor-pointer"><X className="w-3 h-3" /></button>
                                    </span>
                                )}
                                {siteFilter && (
                                    <span className="px-2 py-0.5 rounded-full bg-cyan-950 text-cyan-300 border border-cyan-700 text-[11px] font-mono flex items-center gap-1">
                                        Site: {siteFilter}
                                        <button type="button" onClick={() => { setSiteFilter(null); setPage(1); }} className="cursor-pointer"><X className="w-3 h-3" /></button>
                                    </span>
                                )}
                                {apFilter && (
                                    <span className="px-2 py-0.5 rounded-full bg-emerald-950 text-emerald-300 border border-emerald-700 text-[11px] font-mono flex items-center gap-1">
                                        AP: {apFilter}
                                        <button type="button" onClick={() => { setApFilter(null); setPage(1); }} className="cursor-pointer"><X className="w-3 h-3" /></button>
                                    </span>
                                )}
                                <button
                                    type="button"
                                    onClick={clearAllFilters}
                                    className="px-2 py-0.5 rounded-full bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 text-[11px] font-semibold cursor-pointer"
                                >
                                    Clear All
                                </button>
                            </div>
                        )}
                    </div>

                    <div className="relative w-full md:w-72">
                        <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-500 pointer-events-none" />
                        <input
                            type="text"
                            value={searchInput}
                            onChange={(e) => setSearchInput(e.target.value)}
                            placeholder="Search IP, MAC, AP, switch, SSID, site..."
                            className="w-full bg-slate-900 border border-slate-800 rounded-xl pl-9 pr-7 py-1.5 text-xs text-white placeholder:text-slate-600 focus:outline-none focus:border-sky-500"
                            style={{ paddingLeft: "2.25rem" }}
                        />
                        {searchInput && (
                            <button type="button" onClick={() => setSearchInput("")} className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-300 cursor-pointer">
                                <X className="w-3.5 h-3.5" />
                            </button>
                        )}
                    </div>
                </div>

                {loading ? (
                    <div className="py-16 flex flex-col items-center justify-center gap-2 text-xs text-slate-400">
                        <Loader2 className="w-6 h-6 animate-spin text-sky-400" />
                        <span>Loading wireless telemetry...</span>
                    </div>
                ) : activeTab === "aps" || activeTab === "dark" ? (
                    <>
                        {activeApList.length > 0 && (
                            <div className="px-4 py-2 bg-slate-950/60 border-b border-slate-800">
                                <PaginationControls
                                    totalRecords={activeApList.length}
                                    page={apPage}
                                    limit={apLimit}
                                    limitOptions={[25, 50, 100, 250]}
                                    onPageChange={setApPage}
                                    onLimitChange={(l) => { setApLimit(l); setApPage(1); }}
                                    showLimitSelector={true}
                                />
                            </div>
                        )}
                        <div className="overflow-auto max-h-[65vh] custom-scrollbar">
                            <table className="w-full text-left border-collapse text-xs">
                                <thead className="sticky top-0 z-10 bg-slate-950 text-[10px] uppercase tracking-wider text-slate-400 border-b border-slate-800 shadow-sm">
                                    <tr>
                                        <th onClick={() => toggleApSort("apName")} className="py-2.5 px-4 bg-slate-950 cursor-pointer hover:text-white select-none">Access Point<span className="text-sky-400">{sortArrow(apSort, "apName")}</span></th>
                                        <th onClick={() => toggleApSort("upstream")} className="py-2.5 px-3 bg-slate-950 cursor-pointer hover:text-white select-none">Upstream Switch / Port<span className="text-sky-400">{sortArrow(apSort, "upstream")}</span></th>
                                        <th onClick={() => toggleApSort("site")} className="py-2.5 px-3 bg-slate-950 cursor-pointer hover:text-white select-none">Site / Floor<span className="text-sky-400">{sortArrow(apSort, "site")}</span></th>
                                        <th onClick={() => toggleApSort("controller")} className="py-2.5 px-3 bg-slate-950 cursor-pointer hover:text-white select-none">Controller<span className="text-sky-400">{sortArrow(apSort, "controller")}</span></th>
                                        <th onClick={() => toggleApSort("ssids")} className="py-2.5 px-3 bg-slate-950 cursor-pointer hover:text-white select-none">SSIDs Observed<span className="text-sky-400">{sortArrow(apSort, "ssids")}</span></th>
                                        <th onClick={() => toggleApSort("avgRssi")} className="py-2.5 px-3 text-right bg-slate-950 cursor-pointer hover:text-white select-none">Avg RF<span className="text-sky-400">{sortArrow(apSort, "avgRssi")}</span></th>
                                        <th onClick={() => toggleApSort("activeClients")} className="py-2.5 px-3 text-right bg-slate-950 cursor-pointer hover:text-white select-none">Active Clients<span className="text-sky-400">{sortArrow(apSort, "activeClients")}</span></th>
                                        <th onClick={() => toggleApSort("peakClients")} className="py-2.5 px-3 text-right bg-slate-950 cursor-pointer hover:text-white select-none">Peak / Avg<span className="text-sky-400">{sortArrow(apSort, "peakClients")}</span></th>
                                        <th onClick={() => toggleApSort("recent7dClients")} className="py-2.5 px-3 text-right bg-slate-950 cursor-pointer hover:text-white select-none">7d Unique<span className="text-sky-400">{sortArrow(apSort, "recent7dClients")}</span></th>
                                        <th onClick={() => toggleApSort("lastSeen")} className="py-2.5 px-4 text-right bg-slate-950 cursor-pointer hover:text-white select-none">Last Seen<span className="text-sky-400">{sortArrow(apSort, "lastSeen")}</span></th>
                                    </tr>
                                    {showColFilters && (
                                        <tr className="bg-slate-900/95 border-t border-slate-800/80">
                                            <th className="py-1.5 px-3 bg-slate-900"><input type="text" value={apColFilters.apName} onChange={(e) => { setApColFilters(f => ({ ...f, apName: e.target.value })); setApPage(1); }} placeholder="Filter AP..." className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1 text-[11px] font-mono text-white placeholder:text-slate-600 focus:outline-none focus:border-sky-500" /></th>
                                            <th className="py-1.5 px-2 bg-slate-900"><input type="text" value={apColFilters.upstream} onChange={(e) => { setApColFilters(f => ({ ...f, upstream: e.target.value })); setApPage(1); }} placeholder="Filter switch/port..." className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1 text-[11px] font-mono text-white placeholder:text-slate-600 focus:outline-none focus:border-sky-500" /></th>
                                            <th className="py-1.5 px-2 bg-slate-900"><input type="text" value={apColFilters.site} onChange={(e) => { setApColFilters(f => ({ ...f, site: e.target.value })); setApPage(1); }} placeholder="Site/IDF..." className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1 text-[11px] font-mono text-white placeholder:text-slate-600 focus:outline-none focus:border-sky-500" /></th>
                                            <th className="py-1.5 px-2 bg-slate-900"><input type="text" value={apColFilters.controller} onChange={(e) => { setApColFilters(f => ({ ...f, controller: e.target.value })); setApPage(1); }} placeholder="Vendor/WLC..." className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1 text-[11px] font-mono text-white placeholder:text-slate-600 focus:outline-none focus:border-sky-500" /></th>
                                            <th className="py-1.5 px-2 bg-slate-900"><input type="text" value={apColFilters.ssid} onChange={(e) => { setApColFilters(f => ({ ...f, ssid: e.target.value })); setApPage(1); }} placeholder="Filter SSID..." className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1 text-[11px] font-mono text-white placeholder:text-slate-600 focus:outline-none focus:border-sky-500" /></th>
                                            <th colSpan={5} className="py-1.5 px-3 text-right bg-slate-900">
                                                {activeColFilterCount > 0 && (
                                                    <button type="button" onClick={clearAllFilters} className="text-[10px] text-rose-400 hover:underline font-semibold cursor-pointer">Clear Filters</button>
                                                )}
                                            </th>
                                        </tr>
                                    )}
                                </thead>
                                <tbody className="divide-y divide-slate-800/70 font-mono">
                                    {paginatedAps.length === 0 && (
                                        <tr>
                                            <td colSpan={10} className="py-10 text-center text-slate-400 font-sans text-xs">
                                                {activeTab === "dark"
                                                    ? "No gone-dark APs detected for the current filters."
                                                    : "No access points match the active filters."}
                                                {(hasFilters || searchQuery) && (
                                                    <button type="button" onClick={clearAllFilters} className="ml-2 text-sky-400 hover:underline font-semibold cursor-pointer">
                                                        Clear Filters
                                                    </button>
                                                )}
                                            </td>
                                        </tr>
                                    )}
                                    {paginatedAps.map((ap: any) => {
                                    const vs = getVendorStyle(ap.vendor);
                                    return (
                                    <tr
                                        key={ap.apName}
                                        onClick={() => { setApFilter(ap.apName); setActiveTab("clients"); setPage(1); }}
                                        className="hover:bg-slate-800/50 transition cursor-pointer"
                                    >
                                        <td className="py-2.5 px-4 font-bold text-white">
                                            <div className="flex items-center gap-2">
                                                <span className={`w-2 h-2 rounded-full shrink-0 ${vs.dot}`} />
                                                <span>{ap.apName}</span>
                                            </div>
                                        </td>
                                        <td className="py-2.5 px-3">
                                            {ap.upstreamSwitch ? (
                                                <div className="text-[11px]">
                                                    <div className="text-sky-300 font-semibold">{ap.upstreamSwitch.switchHostname}</div>
                                                    <div className="text-[10px] text-slate-500">{ap.upstreamSwitch.switchPort}</div>
                                                </div>
                                            ) : (
                                                <span className="text-slate-600">—</span>
                                            )}
                                        </td>
                                        <td className="py-2.5 px-3 text-slate-300">{ap.site} <span className="text-slate-500">/ {ap.idf}</span></td>
                                        <td className="py-2.5 px-3">
                                            <div className="flex items-center gap-1.5">
                                                <span className={`px-1.5 py-0.5 rounded text-[9px] font-sans font-semibold ${vs.badge}`}>{vs.label}</span>
                                                <span className="text-slate-300">{ap.controller}</span>
                                            </div>
                                        </td>
                                        <td className="py-2.5 px-3 text-slate-400 max-w-[220px]">
                                            {(ap.ssids || []).length === 0 ? (
                                                <span>—</span>
                                            ) : (
                                                <div className="relative group/ssid inline-flex items-center gap-1 max-w-full" title={(ap.ssids || []).join(", ")}>
                                                    <span className="truncate">{(ap.ssids || []).slice(0, 2).join(", ")}</span>
                                                    {(ap.ssids || []).length > 2 && (
                                                        <span className="px-1.5 py-0.2 rounded bg-purple-500/20 text-purple-300 border border-purple-500/35 text-[9px] font-bold shrink-0">
                                                            +{(ap.ssids || []).length - 2}
                                                        </span>
                                                    )}
                                                    <div className="hidden group-hover/ssid:block absolute left-0 top-full mt-1.5 z-50 w-64 p-2.5 rounded-xl bg-slate-900/95 border border-slate-700 shadow-2xl backdrop-blur-md pointer-events-none">
                                                        <div className="text-[10px] font-sans font-bold uppercase tracking-wider text-slate-400 mb-1.5">
                                                            SSIDs Observed ({(ap.ssids || []).length})
                                                        </div>
                                                        <div className="flex flex-wrap gap-1">
                                                            {(ap.ssids || []).map((s: string) => (
                                                                <span key={s} className="px-1.5 py-0.5 rounded bg-purple-950/80 text-purple-200 border border-purple-700/60 text-[10px] font-mono break-all">
                                                                    {s}
                                                                </span>
                                                            ))}
                                                        </div>
                                                    </div>
                                                </div>
                                            )}
                                        </td>
                                        <td className="py-2.5 px-3 text-right whitespace-nowrap">
                                            {typeof ap.avgRssi === "number" ? (
                                                <div>
                                                    <span className={ap.avgRssi >= -65 ? "text-emerald-300" : ap.avgRssi >= -72 ? "text-amber-300" : "text-rose-300"}>
                                                        {ap.avgRssi} dBm
                                                    </span>
                                                    {ap.weakClients > 0 && (
                                                        <div className="text-[9px] text-rose-400">{ap.weakClients} weak</div>
                                                    )}
                                                </div>
                                            ) : (
                                                <span className="text-slate-600">—</span>
                                            )}
                                        </td>
                                        <td className="py-2.5 px-3 text-right">
                                            <span className={`px-2 py-0.5 rounded-full font-bold ${
                                                ap.activeClients >= 50
                                                    ? "bg-rose-950 text-rose-300 border border-rose-700"
                                                    : ap.activeClients >= 30
                                                    ? "bg-amber-950 text-amber-300 border border-amber-700"
                                                    : ap.activeClients === 0
                                                    ? "bg-slate-800 text-slate-400"
                                                    : "bg-emerald-950/70 text-emerald-300 border border-emerald-800/60"
                                            }`}>
                                                {ap.activeClients}
                                            </span>
                                        </td>
                                        <td className="py-2.5 px-3 text-right whitespace-nowrap">
                                            <span className="text-emerald-300 font-bold">{ap.peakClients ?? ap.activeClients}</span>
                                            <span className="text-slate-600 mx-1">/</span>
                                            <span className="text-sky-300">{ap.avgClients ?? ap.activeClients}</span>
                                        </td>
                                        <td className="py-2.5 px-3 text-right text-slate-300">{ap.recent7dClients}</td>
                                        <td className="py-2.5 px-4 text-right text-slate-400">{formatTime(ap.lastSeen)}</td>
                                    </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                        </div>
                        {activeApList.length > 0 && (
                            <div className="px-4 py-2 bg-slate-950/80 border-t border-slate-800">
                                <PaginationControls
                                    totalRecords={activeApList.length}
                                    page={apPage}
                                    limit={apLimit}
                                    limitOptions={[25, 50, 100, 250]}
                                    onPageChange={setApPage}
                                    onLimitChange={(l) => { setApLimit(l); setApPage(1); }}
                                    showLimitSelector={true}
                                />
                            </div>
                        )}
                    </>
                ) : (
                    <>
                        {totalClients > 0 && (
                            <div className="px-4 py-2 bg-slate-950/60 border-b border-slate-800">
                                <PaginationControls
                                    totalRecords={totalClients}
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
                            <table className="w-full text-left border-collapse text-xs">
                                <thead className="sticky top-0 z-10 bg-slate-950 text-[10px] uppercase tracking-wider text-slate-400 border-b border-slate-800 shadow-sm">
                                    <tr>
                                        <th onClick={() => toggleClientSort("ip")} className="py-2.5 px-4 bg-slate-950 cursor-pointer hover:text-white select-none">Client IP / MAC<span className="text-sky-400">{sortArrow(clientSort, "ip")}</span></th>
                                        <th onClick={() => toggleClientSort("ap")} className="py-2.5 px-3 bg-slate-950 cursor-pointer hover:text-white select-none">Access Point<span className="text-sky-400">{sortArrow(clientSort, "ap")}</span></th>
                                        <th onClick={() => toggleClientSort("ssid")} className="py-2.5 px-3 bg-slate-950 cursor-pointer hover:text-white select-none">SSID / VLAN<span className="text-sky-400">{sortArrow(clientSort, "ssid")}</span></th>
                                        <th onClick={() => toggleClientSort("site")} className="py-2.5 px-3 bg-slate-950 cursor-pointer hover:text-white select-none">Site / Floor<span className="text-sky-400">{sortArrow(clientSort, "site")}</span></th>
                                        <th onClick={() => toggleClientSort("controller")} className="py-2.5 px-3 bg-slate-950 cursor-pointer hover:text-white select-none">Controller<span className="text-sky-400">{sortArrow(clientSort, "controller")}</span></th>
                                        <th onClick={() => toggleClientSort("lastSeen")} className="py-2.5 px-3 bg-slate-950 cursor-pointer hover:text-white select-none">Last Seen<span className="text-sky-400">{sortArrow(clientSort, "lastSeen")}</span></th>
                                        <th onClick={() => toggleClientSort("rssi")} className="py-2.5 px-4 text-right bg-slate-950 cursor-pointer hover:text-white select-none">Live Signal<span className="text-sky-400">{sortArrow(clientSort, "rssi")}</span></th>
                                    </tr>
                                    {showColFilters && (
                                        <tr className="bg-slate-900/95 border-t border-slate-800/80">
                                            <th className="py-1.5 px-3 bg-slate-900"><input type="text" value={clColInputs.client} onChange={(e) => setClColInputs(f => ({ ...f, client: e.target.value }))} placeholder="Filter IP/MAC..." className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1 text-[11px] font-mono text-white placeholder:text-slate-600 focus:outline-none focus:border-sky-500" /></th>
                                            <th className="py-1.5 px-2 bg-slate-900"><input type="text" value={clColInputs.ap} onChange={(e) => setClColInputs(f => ({ ...f, ap: e.target.value }))} placeholder="Filter AP..." className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1 text-[11px] font-mono text-white placeholder:text-slate-600 focus:outline-none focus:border-sky-500" /></th>
                                            <th className="py-1.5 px-2 bg-slate-900"><input type="text" value={clColInputs.ssid} onChange={(e) => setClColInputs(f => ({ ...f, ssid: e.target.value }))} placeholder="SSID/VLAN..." className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1 text-[11px] font-mono text-white placeholder:text-slate-600 focus:outline-none focus:border-sky-500" /></th>
                                            <th className="py-1.5 px-2 bg-slate-900"><input type="text" value={clColInputs.site} onChange={(e) => setClColInputs(f => ({ ...f, site: e.target.value }))} placeholder="Site/IDF..." className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1 text-[11px] font-mono text-white placeholder:text-slate-600 focus:outline-none focus:border-sky-500" /></th>
                                            <th className="py-1.5 px-2 bg-slate-900"><input type="text" value={clColInputs.ctrl} onChange={(e) => setClColInputs(f => ({ ...f, ctrl: e.target.value }))} placeholder="Vendor/WLC..." className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1 text-[11px] font-mono text-white placeholder:text-slate-600 focus:outline-none focus:border-sky-500" /></th>
                                            <th colSpan={2} className="py-1.5 px-3 text-right bg-slate-900">
                                                {activeColFilterCount > 0 && (
                                                    <button type="button" onClick={clearAllFilters} className="text-[10px] text-rose-400 hover:underline font-semibold cursor-pointer">Clear Filters</button>
                                                )}
                                            </th>
                                        </tr>
                                    )}
                                </thead>
                                <tbody className="divide-y divide-slate-800/70 font-mono">
                                    {paginatedClients.length === 0 && (
                                        <tr>
                                            <td colSpan={7} className="py-10 text-center text-slate-400 font-sans text-xs">
                                                No wireless clients match the active filters.
                                                {(hasFilters || searchQuery) && (
                                                    <button type="button" onClick={clearAllFilters} className="ml-2 text-sky-400 hover:underline font-semibold cursor-pointer">
                                                        Clear Filters
                                                    </button>
                                                )}
                                            </td>
                                        </tr>
                                    )}
                                    {paginatedClients.map((cl: any) => {
                                        const vs = getVendorStyle(cl.vendor);
                                        return (
                                        <tr key={`${cl.macAddress}-${cl.ipAddress}`} className="hover:bg-slate-800/40 transition">
                                            <td className="py-2.5 px-4">
                                                <EntityHoverTrigger
                                                    ip={cl.ipAddress}
                                                    mac={cl.macAddress}
                                                    ap={cl.apName}
                                                    onOpenDrawer={setDrawerTarget}
                                                >
                                                    <div className="flex items-center gap-1.5">
                                                        <span className={`w-2 h-2 rounded-full ${cl.isActive ? "bg-emerald-400" : "bg-slate-600"}`} />
                                                        <span className="font-bold text-white group-hover:text-sky-300 group-hover:underline">{cl.ipAddress}</span>
                                                    </div>
                                                    <div className="text-[10px] text-slate-400 group-hover:text-slate-200 mt-0.5">{cl.macAddress}</div>
                                                </EntityHoverTrigger>
                                            </td>
                                            <td className="py-2.5 px-3">
                                                <div className={`font-semibold ${vs.text}`}>{cl.apName}</div>
                                                {cl.roamCount > 1 && (
                                                    <div className="text-[10px] text-purple-300">Roamed {cl.roamCount} APs</div>
                                                )}
                                            </td>
                                            <td className="py-2.5 px-3">
                                                <div className="text-slate-200">{cl.ssid}</div>
                                                <div className="text-[10px] text-slate-500">{cl.vlan}</div>
                                            </td>
                                            <td className="py-2.5 px-3 text-slate-300">{cl.site} <span className="text-slate-500">/ {cl.idf}</span></td>
                                            <td className="py-2.5 px-3">
                                                <div className="flex items-center gap-1.5">
                                                    <span className={`px-1.5 py-0.5 rounded text-[9px] font-sans font-semibold ${vs.badge}`}>{vs.label}</span>
                                                    <span className="text-slate-300">{cl.controller}</span>
                                                </div>
                                            </td>
                                            <td className="py-2.5 px-3 text-slate-400">{formatTime(cl.lastSeen)}</td>
                                            <td className="py-2.5 px-4 text-right font-sans">
                                                <div className="inline-flex items-center justify-end gap-1.5">
                                                    {typeof cl.rssi === "number" && (
                                                        <span
                                                            className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-bold border ${
                                                                cl.rssi >= -65
                                                                    ? "bg-emerald-950/70 text-emerald-300 border-emerald-700/60"
                                                                    : cl.rssi >= -72
                                                                    ? "bg-amber-950/70 text-amber-300 border-amber-700/60"
                                                                    : "bg-rose-950/80 text-rose-300 border-rose-700/70"
                                                            }`}
                                                            title={typeof cl.snr === "number" ? `RSSI: ${cl.rssi} dBm | SNR: ${cl.snr} dB` : `RSSI: ${cl.rssi} dBm`}
                                                        >
                                                            {cl.rssi} dBm{typeof cl.snr === "number" ? ` / ${cl.snr}dB` : ""}
                                                        </span>
                                                    )}
                                                    {cl.macAddress && cl.macAddress !== "—" && (
                                                        <button
                                                            type="button"
                                                            onClick={() => handleLiveProbe(cl.macAddress)}
                                                            className="px-2 py-1 rounded-lg bg-sky-950/70 hover:bg-sky-900/80 text-sky-300 border border-sky-700/60 text-[11px] font-semibold cursor-pointer inline-flex items-center gap-1"
                                                            title="Live SNMP RSSI/SNR probe & 30-day RF history"
                                                        >
                                                            <Signal className="w-3 h-3" />
                                                            <span>Live / 30d</span>
                                                        </button>
                                                    )}
                                                </div>
                                            </td>
                                        </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                        {totalClients > 0 && (
                            <div className="px-4 py-2 bg-slate-950/80 border-t border-slate-800">
                                <PaginationControls
                                    totalRecords={totalClients}
                                    page={page}
                                    limit={limit}
                                    limitOptions={[25, 50, 100, 250]}
                                    onPageChange={setPage}
                                    onLimitChange={(l) => { setLimit(l); setPage(1); }}
                                    showLimitSelector={true}
                                />
                            </div>
                        )}
                    </>
                )}
            </div>

            {/* Live SNMP RSSI / Signal Modal */}
            {liveProbeMac && (
                <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
                    <div className="w-full max-w-xl bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl p-5 space-y-4 max-h-[85vh] overflow-y-auto custom-scrollbar">
                        <div className="flex items-start justify-between gap-2">
                            <div>
                                <h3 className="text-sm font-bold text-white flex items-center gap-2">
                                    <Signal className="w-4 h-4 text-sky-400" />
                                    Live Wireless Signal &amp; 30-Day History
                                </h3>
                                <p className="text-xs font-mono text-slate-400 mt-0.5">{liveProbeMac}</p>
                            </div>
                            <button type="button" onClick={() => setLiveProbeMac(null)} className="p-1 text-slate-400 hover:text-white cursor-pointer">
                                <X className="w-4 h-4" />
                            </button>
                        </div>

                        {liveProbeLoading ? (
                            <div className="py-8 flex flex-col items-center gap-2 text-xs text-slate-400">
                                <Loader2 className="w-6 h-6 animate-spin text-sky-400" />
                                <span>Querying WLC via live SNMP &amp; loading 30-day history...</span>
                            </div>
                        ) : (
                            <>
                                {liveProbeResult?.found ? (
                                    <div className="grid grid-cols-2 gap-2.5 text-xs font-mono">
                                        <div className="p-2.5 rounded-xl bg-slate-950 border border-slate-800">
                                            <div className="text-[10px] text-slate-500">Live Status</div>
                                            <div className="text-emerald-400 font-bold">{liveProbeResult.status || "Associated"}</div>
                                        </div>
                                        <div className="p-2.5 rounded-xl bg-slate-950 border border-slate-800">
                                            <div className="text-[10px] text-slate-500">Live Signal (RSSI / SNR)</div>
                                            <div className={`font-bold ${
                                                typeof liveProbeResult.rssi === "number"
                                                    ? liveProbeResult.rssi >= -65 ? "text-emerald-300" : liveProbeResult.rssi >= -72 ? "text-amber-300" : "text-rose-300"
                                                    : "text-sky-300"
                                            }`}>
                                                {liveProbeResult.rssi !== undefined ? `${liveProbeResult.rssi} dBm` : "—"}
                                                {liveProbeResult.snr !== undefined ? ` / ${liveProbeResult.snr} dB` : ""}
                                            </div>
                                        </div>
                                        <div className="p-2.5 rounded-xl bg-slate-950 border border-slate-800 col-span-2">
                                            <div className="text-[10px] text-slate-500">Associated AP &amp; Controller</div>
                                            <div className="text-white font-bold">{liveProbeResult.apName || "—"}</div>
                                            <div className="text-[11px] text-slate-400">
                                                {liveProbeResult.wlcName} • SSID: {liveProbeResult.ssid || "—"}
                                                {liveProbeResult.latencyMs !== undefined ? ` • ${liveProbeResult.latencyMs}ms` : ""}
                                            </div>
                                        </div>
                                    </div>
                                ) : (
                                    <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 text-center text-xs text-slate-400">
                                        Client is not currently associated on Cisco, Aruba, or Meraki wireless (may be offline or roamed).
                                    </div>
                                )}

                                <div className="space-y-2 pt-1">
                                    <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400 flex items-center justify-between">
                                        <span>30-Day RF &amp; Roaming History</span>
                                        <span className="font-mono text-slate-500">{liveProbeHistory.length} sighting(s)</span>
                                    </div>
                                    {liveProbeHistory.length === 0 ? (
                                        <div className="text-xs text-slate-500 text-center py-4">No historical sightings recorded yet.</div>
                                    ) : (
                                        <div className="max-h-56 overflow-y-auto custom-scrollbar border border-slate-800 rounded-xl">
                                            <table className="w-full text-left text-[11px] font-mono">
                                                <thead className="bg-slate-950 text-[10px] text-slate-500 uppercase sticky top-0">
                                                    <tr>
                                                        <th className="py-1.5 px-2.5">Seen</th>
                                                        <th className="py-1.5 px-2">AP</th>
                                                        <th className="py-1.5 px-2">IP</th>
                                                        <th className="py-1.5 px-2.5 text-right">RSSI / SNR</th>
                                                    </tr>
                                                </thead>
                                                <tbody className="divide-y divide-slate-800/70">
                                                    {liveProbeHistory.map((h, i) => (
                                                        <tr key={i} className="hover:bg-slate-800/40">
                                                            <td className="py-1.5 px-2.5 text-slate-400 whitespace-nowrap">{formatTime(h.seenAt)}</td>
                                                            <td className="py-1.5 px-2 text-slate-200 truncate max-w-[160px]" title={h.apName}>{h.apName}</td>
                                                            <td className="py-1.5 px-2 text-slate-400">{h.ipAddress}</td>
                                                            <td className="py-1.5 px-2.5 text-right whitespace-nowrap">
                                                                {typeof h.rssi === "number" ? (
                                                                    <span className={h.rssi >= -65 ? "text-emerald-300" : h.rssi >= -72 ? "text-amber-300" : "text-rose-300"}>
                                                                        {h.rssi} dBm{typeof h.snr === "number" ? ` / ${h.snr}dB` : ""}
                                                                    </span>
                                                                ) : (
                                                                    <span className="text-slate-600">—</span>
                                                                )}
                                                            </td>
                                                        </tr>
                                                    ))}
                                                </tbody>
                                            </table>
                                        </div>
                                    )}
                                </div>
                            </>
                        )}
                    </div>
                </div>
            )}
            {/* Expandable Cross-Platform Entity Enrichment Drawer */}
            <EntityEnrichmentDrawer target={drawerTarget} onClose={() => setDrawerTarget(null)} />
        </div>
    );
}
