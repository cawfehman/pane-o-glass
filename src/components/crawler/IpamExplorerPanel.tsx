"use client";

import React, { useState, useEffect, useCallback, useMemo } from "react";
import {
    Database,
    Search,
    X,
    Download,
    RefreshCw,
    Clock,
    Network,
    Server,
    Route as RouteIcon,
    History,
    AlertTriangle,
    ArrowRightLeft,
    Calendar,
    Copy,
    Check,
    Loader2
} from "lucide-react";
import { PaginationControls } from "@/components/common/PaginationControls";
import { EntityEnrichmentDrawer, EntityHoverTrigger, type EntityDrawerTarget } from "@/components/enrichment/EntityEnrichmentDrawer";

interface IpamExplorerPanelProps {
    onTraceIp: (ip: string, role: "source" | "dest", snapshotId?: string) => void;
    onInspectSwitch: (hostname: string) => void;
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

function formatDateTime(iso: string) {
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

export default function IpamExplorerPanel({
    onTraceIp,
    onInspectSwitch
}: IpamExplorerPanelProps) {
    const [subView, setSubView] = useState<"subnets" | "ips">("subnets");
    const [recordTypeFilter, setRecordTypeFilter] = useState<"ALL" | "ARP" | "SVI" | "WIRELESS" | "VPN_CLIENT">("ALL");
    const [timeWindow, setTimeWindow] = useState<"latest" | "24h" | "7d" | "30d">("30d");
    const [selectedSnapshotId, setSelectedSnapshotId] = useState<string>("");
    const [selectedSubnet, setSelectedSubnet] = useState<string | null>(null);
    const [searchInput, setSearchInput] = useState("");
    const [searchQuery, setSearchQuery] = useState("");
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [needsSchemaPush, setNeedsSchemaPush] = useState(false);

    const [summary, setSummary] = useState({
        totalSubnets: 0,
        activeIpsLatest: 0,
        uniqueIpsWindow: 0,
        uniqueMacsWindow: 0,
        wirelessClientIpsWindow: 0,
        vpnClientIpsWindow: 0,
        totalSightings: 0,
        snapshotsCovered: 0
    });
    const [snapshots, setSnapshots] = useState<any[]>([]);
    const [subnets, setSubnets] = useState<any[]>([]);
    const [ipRecords, setIpRecords] = useState<any[]>([]);
    const [totalIpRecords, setTotalIpRecords] = useState(0);
    const [page, setPage] = useState(1);
    const [limit, setLimit] = useState(25);
    const [subnetPage, setSubnetPage] = useState(1);
    const [subnetLimit, setSubnetLimit] = useState(25);
    const [subnetSort, setSubnetSort] = useState<{ key: string; dir: "asc" | "desc" }>({ key: "seenWindowCount", dir: "desc" });
    const [ipSort, setIpSort] = useState<{ key: string; dir: "asc" | "desc" }>({ key: "lastSeen", dir: "desc" });
    const [showColFilters, setShowColFilters] = useState(false);
    const [subnetColFilters, setSubnetColFilters] = useState({ cidr: "", vlan: "", description: "", gateway: "", site: "" });
    const [ipColInputs, setIpColInputs] = useState({ ip: "", mac: "", sw: "", subnet: "", site: "" });
    const [ipColFilters, setIpColFilters] = useState({ ip: "", mac: "", sw: "", subnet: "", site: "" });

    useEffect(() => {
        const t = setTimeout(() => {
            setIpColFilters(ipColInputs);
            setPage(1);
        }, 250);
        return () => clearTimeout(t);
    }, [ipColInputs]);

    const activeColFilterCount =
        Object.values(subnetColFilters).filter(v => v.trim()).length +
        Object.values(ipColInputs).filter(v => v.trim()).length;

    const clearColFilters = () => {
        setSubnetColFilters({ cidr: "", vlan: "", description: "", gateway: "", site: "" });
        setIpColInputs({ ip: "", mac: "", sw: "", subnet: "", site: "" });
        setIpColFilters({ ip: "", mac: "", sw: "", subnet: "", site: "" });
        setPage(1);
        setSubnetPage(1);
    };

    const toggleSubnetSort = (key: string) => {
        setSubnetSort(prev => prev.key === key ? { key, dir: prev.dir === "asc" ? "desc" : "asc" } : { key, dir: key === "cidr" || key === "vlan" || key === "description" || key === "gateway" || key === "site" ? "asc" : "desc" });
        setSubnetPage(1);
    };
    const toggleIpSort = (key: string) => {
        setIpSort(prev => prev.key === key ? { key, dir: prev.dir === "asc" ? "desc" : "asc" } : { key, dir: key === "ip" || key === "mac" || key === "switch" || key === "subnet" || key === "site" ? "asc" : "desc" });
        setPage(1);
    };
    const sortArrow = (cur: { key: string; dir: "asc" | "desc" }, key: string) =>
        cur.key === key ? (cur.dir === "asc" ? " ↑" : " ↓") : " ↕";
    const [copiedText, setCopiedText] = useState<string | null>(null);

    // 30-day IP Timeline Drawer + Cross-Platform Entity Enrichment Drawer
    const [timelineIp, setTimelineIp] = useState<string | null>(null);
    const [timelineRows, setTimelineRows] = useState<any[]>([]);
    const [loadingTimeline, setLoadingTimeline] = useState(false);
    const [drawerTarget, setDrawerTarget] = useState<EntityDrawerTarget | null>(null);

    // Debounce search
    useEffect(() => {
        const t = setTimeout(() => {
            setSearchQuery(searchInput.trim());
            setPage(1);
            setSubnetPage(1);
        }, 250);
        return () => clearTimeout(t);
    }, [searchInput]);

    const buildIpamParams = useCallback((extra?: Record<string, string>) => {
        const params = new URLSearchParams();
        if (selectedSnapshotId) params.set("snapshotId", selectedSnapshotId);
        else params.set("window", timeWindow);
        if (selectedSubnet) params.set("subnet", selectedSubnet);
        if (recordTypeFilter && recordTypeFilter !== "ALL") params.set("recordType", recordTypeFilter);
        if (searchQuery) params.set("q", searchQuery);
        if (ipColFilters.ip.trim()) params.set("colIp", ipColFilters.ip.trim());
        if (ipColFilters.mac.trim()) params.set("colMac", ipColFilters.mac.trim());
        if (ipColFilters.sw.trim()) params.set("colSwitch", ipColFilters.sw.trim());
        if (ipColFilters.subnet.trim()) params.set("colSubnet", ipColFilters.subnet.trim());
        if (ipColFilters.site.trim()) params.set("colSite", ipColFilters.site.trim());
        if (extra) {
            for (const [k, v] of Object.entries(extra)) params.set(k, v);
        }
        return params;
    }, [timeWindow, selectedSnapshotId, selectedSubnet, recordTypeFilter, searchQuery, ipColFilters]);

    const fetchIpamData = useCallback(async () => {
        setLoading(true);
        setError(null);
        try {
            const params = buildIpamParams({
                page: String(page),
                limit: String(limit),
                sortBy: ipSort.key,
                sortDir: ipSort.dir
            });
            const res = await fetch(`/api/crawler/ipam?${params.toString()}`);
            const data = await res.json();
            if (data.needsSchemaPush) {
                setNeedsSchemaPush(true);
                setLoading(false);
                return;
            }
            if (!res.ok) throw new Error(data.error || "Failed to load IPAM repository");

            setNeedsSchemaPush(false);
            setSummary(data.summary || { totalSubnets: 0, activeIpsLatest: 0, uniqueIpsWindow: 0, uniqueMacsWindow: 0, totalSightings: 0, snapshotsCovered: 0 });
            setSnapshots(data.snapshots || []);
            setSubnets(data.subnets || []);
            setIpRecords(data.ipRecords || []);
            setTotalIpRecords(typeof data.totalIpRecords === "number" ? data.totalIpRecords : (data.ipRecords || []).length);
        } catch (err: any) {
            setError(err.message || "Failed to load IPAM data");
        } finally {
            setLoading(false);
        }
    }, [buildIpamParams, page, limit, ipSort]);

    useEffect(() => {
        fetchIpamData();
    }, [fetchIpamData]);

    const openIpTimeline = async (ip: string) => {
        setTimelineIp(ip);
        setLoadingTimeline(true);
        setTimelineRows([]);
        try {
            const res = await fetch(`/api/crawler/ipam?ip=${encodeURIComponent(ip)}`);
            const data = await res.json();
            setTimelineRows(data.history || []);
        } catch {
            setTimelineRows([]);
        } finally {
            setLoadingTimeline(false);
        }
    };

    const paginatedIps = ipRecords;
    const sortedSubnets = useMemo(() => {
        const ipNum = (cidr: string) => {
            const p = (cidr || "").split("/")[0].split(".").map(Number);
            return p.length === 4 && p.every(n => !isNaN(n)) ? ((p[0] * 16777216) + (p[1] * 65536) + (p[2] * 256) + p[3]) : 0;
        };
        const fCidr = subnetColFilters.cidr.trim().toLowerCase();
        const fVlan = subnetColFilters.vlan.trim().toLowerCase();
        const fDesc = subnetColFilters.description.trim().toLowerCase();
        const fGw = subnetColFilters.gateway.trim().toLowerCase();
        const fSite = subnetColFilters.site.trim().toLowerCase();
        const mul = subnetSort.dir === "asc" ? 1 : -1;
        return [...subnets].filter(s => {
            if (fCidr && !String(s.cidr || "").toLowerCase().includes(fCidr)) return false;
            if (fVlan && !`${s.vlanId || ""} ${s.gatewayInterface || ""}`.toLowerCase().includes(fVlan)) return false;
            if (fDesc && !String(s.description || "").toLowerCase().includes(fDesc)) return false;
            if (fGw && !String(s.gatewaySwitch || "").toLowerCase().includes(fGw)) return false;
            if (fSite && !String(s.site || "").toLowerCase().includes(fSite)) return false;
            return true;
        }).sort((a, b) => {
            let cmp = 0;
            switch (subnetSort.key) {
                case "cidr": cmp = ipNum(a.cidr) - ipNum(b.cidr); break;
                case "vlan": cmp = String(a.vlanId || a.gatewayInterface || "").localeCompare(String(b.vlanId || b.gatewayInterface || ""), undefined, { numeric: true }); break;
                case "description": cmp = String(a.description || "").localeCompare(String(b.description || "")); break;
                case "gateway": cmp = String(a.gatewaySwitch || "").localeCompare(String(b.gatewaySwitch || ""), undefined, { numeric: true }); break;
                case "site": cmp = String(a.site || "").localeCompare(String(b.site || "")); break;
                case "seenWindowCount": cmp = (a.activeCount || 0) - (b.activeCount || 0); break;
                case "utilPct": cmp = (a.utilPct || 0) - (b.utilPct || 0); break;
                default: cmp = 0;
            }
            return cmp * mul;
        });
    }, [subnets, subnetSort, subnetColFilters]);
    const paginatedSubnets = useMemo(() => {
        const start = (subnetPage - 1) * subnetLimit;
        return sortedSubnets.slice(start, start + subnetLimit);
    }, [sortedSubnets, subnetPage, subnetLimit]);

    const handleCopy = (val: string) => {
        navigator.clipboard.writeText(val);
        setCopiedText(val);
        setTimeout(() => setCopiedText(null), 1500);
    };

    const dateStamp = new Date().toISOString().slice(0, 10);

    const handleExportCsv = async () => {
        if (subView === "subnets") {
            downloadCsv(
                `ipam_subnets_${dateStamp}.csv`,
                ["Subnet (CIDR)", "VLAN", "Description", "Gateway Switch", "Gateway Interface", "Site", "Active IPs", "Seen in Window", "Usable Capacity", "Utilization %"],
                subnets.map(s => [
                    s.cidr, s.vlanId || "", s.description || "", s.gatewaySwitch || "", s.gatewayInterface || "",
                    s.site, s.activeCount, s.seenWindowCount, s.usableHosts, `${s.utilPct}%`
                ])
            );
        } else {
            try {
                const params = buildIpamParams({ export: "1" });
                const res = await fetch(`/api/crawler/ipam?${params.toString()}`);
                const json = await res.json();
                const exportRows = Array.isArray(json?.ipRecords) ? json.ipRecords : ipRecords;
                downloadCsv(
                    `ipam_ip_sightings_${dateStamp}.csv`,
                    ["IP Address", "MAC Address", "Type", "Subnet", "VLAN", "Access Switch", "Access Port / SVI", "Gateway Switch", "Site", "Closet", "First Seen", "Last Seen", "Sightings", "Last Snapshot #"],
                    exportRows.map((r: any) => [
                        r.ipAddress, r.macAddress || "", r.recordType, r.subnetCidr || "", r.vlanId || "",
                        r.accessSwitch || "", r.accessPort || "", r.gatewaySwitch || "", r.site, r.idf,
                        r.firstSeen, r.lastSeen, r.sightingCount, r.lastSnapshotNumber
                    ])
                );
            } catch {
                downloadCsv(
                    `ipam_ip_sightings_${dateStamp}.csv`,
                    ["IP Address", "MAC Address", "Type", "Subnet", "VLAN", "Access Switch", "Access Port / SVI", "Gateway Switch", "Site", "Closet", "First Seen", "Last Seen", "Sightings", "Last Snapshot #"],
                    ipRecords.map(r => [
                        r.ipAddress, r.macAddress || "", r.recordType, r.subnetCidr || "", r.vlanId || "",
                        r.accessSwitch || "", r.accessPort || "", r.gatewaySwitch || "", r.site, r.idf,
                        r.firstSeen, r.lastSeen, r.sightingCount, r.lastSnapshotNumber
                    ])
                );
            }
        }
    };

    if (needsSchemaPush) {
        return (
            <div className="flex-1 h-full flex items-center justify-center p-8 bg-slate-900/60 border border-slate-800 rounded-2xl">
                <div className="max-w-lg text-center space-y-3 p-6 bg-slate-950/90 border border-amber-700/60 rounded-2xl">
                    <AlertTriangle className="w-10 h-10 text-amber-400 mx-auto" />
                    <h3 className="text-base font-bold text-white">One-Time Database Table Initialization Needed</h3>
                    <p className="text-xs text-slate-400">
                        Run <code className="px-1.5 py-0.5 rounded bg-slate-800 text-amber-300 font-mono">npm run db:push</code> once on <code className="text-slate-300">infosecutil02</code> to create the indexed <code className="text-slate-300">CrawlerIpSighting</code> table. Once pushed, it will automatically backfill your last 30 days of crawl snapshots!
                    </p>
                    <button
                        type="button"
                        onClick={fetchIpamData}
                        className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold cursor-pointer"
                    >
                        Retry Now
                    </button>
                </div>
            </div>
        );
    }

    return (
        <div className="flex-1 h-full min-h-0 flex flex-col bg-slate-900/60 border border-slate-800 rounded-2xl shadow-xl overflow-hidden relative">
            {/* Header & Controls */}
            <div className="p-4 border-b border-slate-800 bg-slate-950/80 flex flex-col gap-3 shrink-0">
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                        <div className="p-2.5 rounded-xl bg-cyan-500/10 border border-cyan-500/30 text-cyan-400 shrink-0">
                            <Database className="w-6 h-6" />
                        </div>
                        <div>
                            <h2 className="text-base font-bold text-white tracking-tight flex items-center gap-2">
                                IPAM &amp; 30-Day IP / MAC Tracker
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-cyan-500/10 text-cyan-300 border border-cyan-500/30 font-mono">
                                    {summary.snapshotsCovered} snapshot{summary.snapshotsCovered === 1 ? "" : "s"} indexed
                                </span>
                            </h2>
                            <p className="text-xs text-slate-400">
                                Real-world VLAN SVI subnets, 30-day IP → MAC → switch/port sightings, and historic Path Tracer replay.
                            </p>
                        </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                        {/* Time Window Pills */}
                        <div className="flex items-center bg-slate-900 p-0.5 rounded-xl border border-slate-800 text-xs">
                            {(["latest", "24h", "7d", "30d"] as const).map(w => (
                                <button
                                    key={w}
                                    type="button"
                                    onClick={() => { setSelectedSnapshotId(""); setTimeWindow(w); setPage(1); }}
                                    className={`px-2.5 py-1 rounded-lg font-semibold transition cursor-pointer ${
                                        !selectedSnapshotId && timeWindow === w
                                            ? "bg-cyan-600 text-white"
                                            : "text-slate-400 hover:text-white"
                                    }`}
                                >
                                    {w === "latest" ? "Latest" : w.toUpperCase()}
                                </button>
                            ))}
                        </div>

                        {/* Specific Historical Snapshot Date Picker */}
                        <div className="flex items-center gap-1.5 bg-slate-900 border border-slate-800 rounded-xl px-2.5 py-1">
                            <Calendar className="w-3.5 h-3.5 text-slate-400" />
                            <select
                                value={selectedSnapshotId}
                                onChange={(e) => { setSelectedSnapshotId(e.target.value); setPage(1); }}
                                className="bg-transparent text-xs text-slate-200 font-mono outline-none cursor-pointer max-w-[190px]"
                            >
                                <option value="" className="bg-slate-900">All in Window</option>
                                {snapshots.map(s => (
                                    <option key={s.id} value={s.id} className="bg-slate-900">
                                        #{s.snapshotNumber} — {formatDateTime(s.timestamp)}
                                    </option>
                                ))}
                            </select>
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
                            onClick={fetchIpamData}
                            className="p-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 cursor-pointer"
                            title="Refresh IPAM data"
                        >
                            <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin text-cyan-400" : ""}`} />
                        </button>
                    </div>
                </div>

                {/* KPI Strip */}
                <div className="grid grid-cols-2 md:grid-cols-6 gap-2.5">
                    <div className="px-3 py-2 rounded-xl bg-slate-900/80 border border-slate-800">
                        <div className="text-[10px] uppercase tracking-wider text-slate-400 font-bold">Discovered Subnets</div>
                        <div className="text-lg font-bold text-white font-mono">{summary.totalSubnets.toLocaleString()}</div>
                    </div>
                    <div className="px-3 py-2 rounded-xl bg-slate-900/80 border border-slate-800">
                        <div className="text-[10px] uppercase tracking-wider text-slate-400 font-bold">Active IPs (Latest)</div>
                        <div className="text-lg font-bold text-emerald-400 font-mono">{summary.activeIpsLatest.toLocaleString()}</div>
                    </div>
                    <div className="px-3 py-2 rounded-xl bg-slate-900/80 border border-slate-800">
                        <div className="text-[10px] uppercase tracking-wider text-slate-400 font-bold">Unique IPs (Window)</div>
                        <div className="text-lg font-bold text-cyan-300 font-mono">{summary.uniqueIpsWindow.toLocaleString()}</div>
                    </div>
                    <div className="px-3 py-2 rounded-xl bg-slate-900/80 border border-slate-800">
                        <div className="text-[10px] uppercase tracking-wider text-slate-400 font-bold">Unique MACs</div>
                        <div className="text-lg font-bold text-purple-300 font-mono">{summary.uniqueMacsWindow.toLocaleString()}</div>
                    </div>
                    <button
                        type="button"
                        onClick={() => { setSubView("ips"); setRecordTypeFilter("WIRELESS"); setPage(1); }}
                        className="text-left px-3 py-2 rounded-xl bg-slate-900/80 hover:bg-sky-950/50 border border-sky-800/50 transition cursor-pointer"
                        title="Click to filter WLC Wireless client IPs (AP & SSID)"
                    >
                        <div className="text-[10px] uppercase tracking-wider text-sky-300 font-bold">Wireless (WLC)</div>
                        <div className="text-lg font-bold text-sky-300 font-mono">{(summary.wirelessClientIpsWindow || 0).toLocaleString()}</div>
                    </button>
                    <button
                        type="button"
                        onClick={() => { setSubView("ips"); setRecordTypeFilter("VPN_CLIENT"); setPage(1); }}
                        className="text-left px-3 py-2 rounded-xl bg-slate-900/80 hover:bg-indigo-950/50 border border-indigo-800/50 transition cursor-pointer"
                        title="Click to filter Remote Access VPN assigned client IPs"
                    >
                        <div className="text-[10px] uppercase tracking-wider text-indigo-300 font-bold">Remote VPN IPs</div>
                        <div className="text-lg font-bold text-indigo-300 font-mono">{(summary.vpnClientIpsWindow || 0).toLocaleString()}</div>
                    </button>
                </div>

                {/* Sub-view Switcher & Search */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div className="flex items-center gap-2 flex-wrap">
                        <button
                            type="button"
                            onClick={() => setSubView("subnets")}
                            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer flex items-center gap-1.5 ${
                                subView === "subnets"
                                    ? "bg-blue-600 text-white"
                                    : "bg-slate-900 text-slate-400 hover:text-white border border-slate-800"
                            }`}
                        >
                            <Network className="w-3.5 h-3.5" />
                            <span>Subnets &amp; VLANs ({subnets.length})</span>
                        </button>
                        <button
                            type="button"
                            onClick={() => setSubView("ips")}
                            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer flex items-center gap-1.5 ${
                                subView === "ips"
                                    ? "bg-blue-600 text-white"
                                    : "bg-slate-900 text-slate-400 hover:text-white border border-slate-800"
                            }`}
                        >
                            <History className="w-3.5 h-3.5" />
                            <span>IP / MAC Sightings ({totalIpRecords.toLocaleString()})</span>
                        </button>

                        {subView === "ips" && (
                            <div className="flex items-center bg-slate-900 p-0.5 rounded-lg border border-slate-800 text-[11px]">
                                {([
                                    { id: "ALL", label: "All" },
                                    { id: "ARP", label: "LAN / ARP" },
                                    { id: "WIRELESS", label: "Wireless" },
                                    { id: "SVI", label: "SVI / Intf" },
                                    { id: "VPN_CLIENT", label: "Remote VPN" }
                                ] as const).map(t => (
                                    <button
                                        key={t.id}
                                        type="button"
                                        onClick={() => { setRecordTypeFilter(t.id); setPage(1); }}
                                        className={`px-2 py-0.5 rounded font-semibold transition cursor-pointer ${
                                            recordTypeFilter === t.id
                                                ? "bg-indigo-600 text-white"
                                                : "text-slate-400 hover:text-white"
                                        }`}
                                    >
                                        {t.label}
                                    </button>
                                ))}
                            </div>
                        )}

                        <button
                            type="button"
                            onClick={() => setShowColFilters(v => !v)}
                            className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition cursor-pointer ${
                                showColFilters || activeColFilterCount > 0
                                    ? "bg-indigo-600 text-white border border-indigo-400"
                                    : "bg-slate-900 text-slate-300 hover:text-white border border-slate-800"
                            }`}
                            title="Toggle per-column inline filter inputs"
                        >
                            Column Filters{activeColFilterCount > 0 ? ` (${activeColFilterCount})` : ""}
                        </button>

                        {selectedSubnet && (
                            <span className="px-2.5 py-1 rounded-full bg-cyan-950 text-cyan-300 border border-cyan-700 text-xs font-mono flex items-center gap-1.5">
                                Subnet: {selectedSubnet}
                                <button type="button" onClick={() => setSelectedSubnet(null)} className="cursor-pointer hover:text-white">
                                    <X className="w-3.5 h-3.5" />
                                </button>
                            </span>
                        )}
                    </div>

                    <div className="relative w-full sm:w-72">
                        <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-500 pointer-events-none" />
                        <input
                            type="text"
                            value={searchInput}
                            onChange={(e) => setSearchInput(e.target.value)}
                            placeholder="Search IP, CIDR, MAC, VLAN, switch, port..."
                            className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-9 pr-7 py-1.5 text-xs text-white placeholder:text-slate-600 focus:outline-none focus:border-cyan-500"
                            style={{ paddingLeft: "2.25rem" }}
                        />
                        {searchInput && (
                            <button type="button" onClick={() => setSearchInput("")} className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-300 cursor-pointer">
                                <X className="w-3.5 h-3.5" />
                            </button>
                        )}
                    </div>
                </div>
            </div>

            {error && (
                <div className="px-4 py-2 bg-rose-950/60 border-b border-rose-800 text-xs text-rose-300">{error}</div>
            )}

            {/* Pinned Top Pagination Bar (never scrolls off screen) */}
            {!loading && subView === "subnets" && sortedSubnets.length > 0 && (
                <div className="shrink-0 px-4 py-2 bg-slate-950/90 border-b border-slate-800/80">
                    <PaginationControls
                        totalRecords={sortedSubnets.length}
                        page={subnetPage}
                        limit={subnetLimit}
                        limitOptions={[25, 50, 100, 250]}
                        onPageChange={setSubnetPage}
                        onLimitChange={(l) => { setSubnetLimit(l); setSubnetPage(1); }}
                        showLimitSelector={true}
                    />
                </div>
            )}
            {!loading && subView === "ips" && totalIpRecords > 0 && (
                <div className="shrink-0 px-4 py-2 bg-slate-950/90 border-b border-slate-800/80">
                    <PaginationControls
                        totalRecords={totalIpRecords}
                        page={page}
                        limit={limit}
                        limitOptions={[25, 50, 100, 250]}
                        onPageChange={setPage}
                        onLimitChange={(l) => { setLimit(l); setPage(1); }}
                        showLimitSelector={true}
                    />
                </div>
            )}

            {/* Main Scrollable Table Area (headers stay sticky at top) */}
            <div className="flex-1 min-h-0 overflow-auto custom-scrollbar bg-slate-950/40">
                {loading ? (
                    <div className="h-64 flex flex-col items-center justify-center gap-2 text-slate-400 text-xs">
                        <Loader2 className="w-6 h-6 animate-spin text-cyan-400" />
                        <span>Loading 30-day IPAM &amp; ARP sightings...</span>
                    </div>
                ) : subView === "subnets" ? (
                    <table className="w-full text-left border-collapse text-xs">
                        <thead className="sticky top-0 z-10 bg-slate-950 text-[10px] uppercase tracking-wider text-slate-400 border-b border-slate-800 shadow-sm">
                            <tr>
                                <th onClick={() => toggleSubnetSort("cidr")} className="py-2.5 px-4 bg-slate-950 cursor-pointer hover:text-white select-none">Subnet (CIDR)<span className="text-cyan-400">{sortArrow(subnetSort, "cidr")}</span></th>
                                <th onClick={() => toggleSubnetSort("vlan")} className="py-2.5 px-3 bg-slate-950 cursor-pointer hover:text-white select-none">VLAN / SVI<span className="text-cyan-400">{sortArrow(subnetSort, "vlan")}</span></th>
                                <th onClick={() => toggleSubnetSort("description")} className="py-2.5 px-3 bg-slate-950 cursor-pointer hover:text-white select-none">Description<span className="text-cyan-400">{sortArrow(subnetSort, "description")}</span></th>
                                <th onClick={() => toggleSubnetSort("gateway")} className="py-2.5 px-3 bg-slate-950 cursor-pointer hover:text-white select-none">Gateway Switch<span className="text-cyan-400">{sortArrow(subnetSort, "gateway")}</span></th>
                                <th onClick={() => toggleSubnetSort("site")} className="py-2.5 px-3 bg-slate-950 cursor-pointer hover:text-white select-none">Site<span className="text-cyan-400">{sortArrow(subnetSort, "site")}</span></th>
                                <th onClick={() => toggleSubnetSort("seenWindowCount")} className="py-2.5 px-3 text-right bg-slate-950 cursor-pointer hover:text-white select-none">Active / Seen / Cap<span className="text-cyan-400">{sortArrow(subnetSort, "seenWindowCount")}</span></th>
                                <th onClick={() => toggleSubnetSort("utilPct")} className="py-2.5 px-4 w-40 bg-slate-950 cursor-pointer hover:text-white select-none">Utilization<span className="text-cyan-400">{sortArrow(subnetSort, "utilPct")}</span></th>
                            </tr>
                            {showColFilters && (
                                <tr className="bg-slate-900/95 border-t border-slate-800/80">
                                    <th className="py-1.5 px-3 bg-slate-900"><input type="text" value={subnetColFilters.cidr} onChange={(e) => { setSubnetColFilters(f => ({ ...f, cidr: e.target.value })); setSubnetPage(1); }} placeholder="Filter CIDR..." className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1 text-[11px] font-mono text-white placeholder:text-slate-600 focus:outline-none focus:border-cyan-500" /></th>
                                    <th className="py-1.5 px-2 bg-slate-900"><input type="text" value={subnetColFilters.vlan} onChange={(e) => { setSubnetColFilters(f => ({ ...f, vlan: e.target.value })); setSubnetPage(1); }} placeholder="VLAN/SVI..." className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1 text-[11px] font-mono text-white placeholder:text-slate-600 focus:outline-none focus:border-cyan-500" /></th>
                                    <th className="py-1.5 px-2 bg-slate-900"><input type="text" value={subnetColFilters.description} onChange={(e) => { setSubnetColFilters(f => ({ ...f, description: e.target.value })); setSubnetPage(1); }} placeholder="Description..." className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1 text-[11px] font-mono text-white placeholder:text-slate-600 focus:outline-none focus:border-cyan-500" /></th>
                                    <th className="py-1.5 px-2 bg-slate-900"><input type="text" value={subnetColFilters.gateway} onChange={(e) => { setSubnetColFilters(f => ({ ...f, gateway: e.target.value })); setSubnetPage(1); }} placeholder="Gateway..." className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1 text-[11px] font-mono text-white placeholder:text-slate-600 focus:outline-none focus:border-cyan-500" /></th>
                                    <th className="py-1.5 px-2 bg-slate-900"><input type="text" value={subnetColFilters.site} onChange={(e) => { setSubnetColFilters(f => ({ ...f, site: e.target.value })); setSubnetPage(1); }} placeholder="Site..." className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1 text-[11px] font-mono text-white placeholder:text-slate-600 focus:outline-none focus:border-cyan-500" /></th>
                                    <th colSpan={2} className="py-1.5 px-3 text-right bg-slate-900">
                                        {activeColFilterCount > 0 && (
                                            <button type="button" onClick={clearColFilters} className="text-[10px] text-rose-400 hover:underline font-semibold cursor-pointer">Clear Filters</button>
                                        )}
                                    </th>
                                </tr>
                            )}
                        </thead>
                        <tbody className="divide-y divide-slate-800/70 font-mono">
                            {paginatedSubnets.map((s) => (
                                <tr
                                    key={s.cidr}
                                    onClick={() => {
                                        setSelectedSubnet(s.cidr);
                                        setSubView("ips");
                                        setPage(1);
                                    }}
                                    className="hover:bg-slate-900/70 transition cursor-pointer"
                                >
                                    <td className="py-2.5 px-4 font-bold text-cyan-300">{s.cidr}</td>
                                    <td className="py-2.5 px-3 text-slate-200">{s.vlanId ? `VLAN ${s.vlanId}` : (s.gatewayInterface || "—")}</td>
                                    <td className="py-2.5 px-3 font-sans text-slate-300 max-w-[220px] truncate" title={s.description || ""}>{s.description || "—"}</td>
                                    <td className="py-2.5 px-3">
                                        {s.gatewaySwitch ? (
                                            <button
                                                type="button"
                                                onClick={(e) => { e.stopPropagation(); onInspectSwitch(s.gatewaySwitch); }}
                                                className="text-blue-300 hover:underline cursor-pointer"
                                            >
                                                {s.gatewaySwitch}
                                            </button>
                                        ) : "—"}
                                    </td>
                                    <td className="py-2.5 px-3 text-slate-300">{s.site}</td>
                                    <td className="py-2.5 px-3 text-right">
                                        <span className="text-emerald-400 font-bold">{s.activeCount}</span>
                                        <span className="text-slate-500"> / {s.seenWindowCount} / {s.usableHosts}</span>
                                    </td>
                                    <td className="py-2.5 px-4">
                                        <div className="flex items-center gap-2">
                                            <div className="flex-1 h-1.5 rounded-full bg-slate-800 overflow-hidden">
                                                <div
                                                    className={`h-full rounded-full ${s.utilPct >= 85 ? "bg-amber-500" : "bg-cyan-500"}`}
                                                    style={{ width: `${s.utilPct}%` }}
                                                />
                                            </div>
                                            <span className="text-[11px] text-slate-300 w-9 text-right">{s.utilPct}%</span>
                                        </div>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                ) : (
                    <table className="w-full text-left border-collapse text-xs">
                        <thead className="sticky top-0 z-10 bg-slate-950 text-[10px] uppercase tracking-wider text-slate-400 border-b border-slate-800 shadow-sm">
                            <tr>
                                <th onClick={() => toggleIpSort("ip")} className="py-2.5 px-4 bg-slate-950 cursor-pointer hover:text-white select-none">IP Address<span className="text-cyan-400">{sortArrow(ipSort, "ip")}</span></th>
                                <th onClick={() => toggleIpSort("mac")} className="py-2.5 px-3 bg-slate-950 cursor-pointer hover:text-white select-none">MAC Address<span className="text-cyan-400">{sortArrow(ipSort, "mac")}</span></th>
                                <th onClick={() => toggleIpSort("switch")} className="py-2.5 px-3 bg-slate-950 cursor-pointer hover:text-white select-none">Switch &amp; Port / SVI<span className="text-cyan-400">{sortArrow(ipSort, "switch")}</span></th>
                                <th onClick={() => toggleIpSort("subnet")} className="py-2.5 px-3 bg-slate-950 cursor-pointer hover:text-white select-none">Subnet / VLAN<span className="text-cyan-400">{sortArrow(ipSort, "subnet")}</span></th>
                                <th onClick={() => toggleIpSort("site")} className="py-2.5 px-3 bg-slate-950 cursor-pointer hover:text-white select-none">Site / Closet<span className="text-cyan-400">{sortArrow(ipSort, "site")}</span></th>
                                <th onClick={() => toggleIpSort("lastSeen")} className="py-2.5 px-3 bg-slate-950 cursor-pointer hover:text-white select-none">Last Seen<span className="text-cyan-400">{sortArrow(ipSort, "lastSeen")}</span></th>
                                <th className="py-2.5 px-4 text-right bg-slate-950">Actions</th>
                            </tr>
                            {showColFilters && (
                                <tr className="bg-slate-900/95 border-t border-slate-800/80">
                                    <th className="py-1.5 px-3 bg-slate-900"><input type="text" value={ipColInputs.ip} onChange={(e) => setIpColInputs(f => ({ ...f, ip: e.target.value }))} placeholder="Filter IP..." className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1 text-[11px] font-mono text-white placeholder:text-slate-600 focus:outline-none focus:border-cyan-500" /></th>
                                    <th className="py-1.5 px-2 bg-slate-900"><input type="text" value={ipColInputs.mac} onChange={(e) => setIpColInputs(f => ({ ...f, mac: e.target.value }))} placeholder="Filter MAC..." className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1 text-[11px] font-mono text-white placeholder:text-slate-600 focus:outline-none focus:border-cyan-500" /></th>
                                    <th className="py-1.5 px-2 bg-slate-900"><input type="text" value={ipColInputs.sw} onChange={(e) => setIpColInputs(f => ({ ...f, sw: e.target.value }))} placeholder="Switch/Port/AP..." className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1 text-[11px] font-mono text-white placeholder:text-slate-600 focus:outline-none focus:border-cyan-500" /></th>
                                    <th className="py-1.5 px-2 bg-slate-900"><input type="text" value={ipColInputs.subnet} onChange={(e) => setIpColInputs(f => ({ ...f, subnet: e.target.value }))} placeholder="Subnet/VLAN..." className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1 text-[11px] font-mono text-white placeholder:text-slate-600 focus:outline-none focus:border-cyan-500" /></th>
                                    <th className="py-1.5 px-2 bg-slate-900"><input type="text" value={ipColInputs.site} onChange={(e) => setIpColInputs(f => ({ ...f, site: e.target.value }))} placeholder="Site/IDF..." className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1 text-[11px] font-mono text-white placeholder:text-slate-600 focus:outline-none focus:border-cyan-500" /></th>
                                    <th colSpan={2} className="py-1.5 px-3 text-right bg-slate-900">
                                        {activeColFilterCount > 0 && (
                                            <button type="button" onClick={clearColFilters} className="text-[10px] text-rose-400 hover:underline font-semibold cursor-pointer">Clear Filters</button>
                                        )}
                                    </th>
                                </tr>
                            )}
                        </thead>
                            <tbody className="divide-y divide-slate-800/70 font-mono">
                                {paginatedIps.map((r) => (
                                    <tr key={`${r.ipAddress}-${r.macAddress || "x"}`} className="hover:bg-slate-900/60 transition">
                                        <td className="py-2.5 px-4">
                                            <div className="flex items-center gap-1.5">
                                                <span className={`w-2 h-2 rounded-full ${r.inLatest ? "bg-emerald-400" : "bg-slate-600"}`} title={r.inLatest ? "Active in latest crawl" : "Historical sighting only"} />
                                                <EntityHoverTrigger
                                                    ip={r.ipAddress}
                                                    mac={r.macAddress}
                                                    ap={r.recordType === "WIRELESS" ? r.accessSwitch : null}
                                                    onOpenDrawer={setDrawerTarget}
                                                >
                                                    <span className="font-bold text-white group-hover:text-cyan-300 group-hover:underline">{r.ipAddress}</span>
                                                </EntityHoverTrigger>
                                                <button type="button" onClick={() => handleCopy(r.ipAddress)} className="text-slate-500 hover:text-slate-200 cursor-pointer">
                                                    {copiedText === r.ipAddress ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                                                </button>
                                            </div>
                                            <div className="text-[10px] text-slate-500 mt-0.5">{r.recordType} • {r.sightingCount}x seen</div>
                                        </td>
                                        <td className="py-2.5 px-3">
                                            <div className="text-slate-200">{r.macAddress || "—"}</div>
                                            {r.macChanged && (
                                                <span className="inline-block mt-0.5 px-1.5 py-0.2 rounded bg-amber-950/80 text-amber-300 border border-amber-700/60 text-[9px] font-sans font-bold">
                                                    MAC Changed
                                                </span>
                                            )}
                                        </td>
                                        <td className="py-2.5 px-3">
                                            {r.accessSwitch ? (
                                                <button
                                                    type="button"
                                                    onClick={() => onInspectSwitch(r.accessSwitch)}
                                                    className="text-blue-300 hover:underline font-semibold cursor-pointer block"
                                                >
                                                    {r.accessSwitch}
                                                </button>
                                            ) : "—"}
                                            <div className="text-[11px] text-cyan-400 flex items-center gap-1.5">
                                                <span>{r.accessPort || "—"}</span>
                                                {r.portMoved && (
                                                    <span className="px-1 py-0.2 rounded bg-purple-950/80 text-purple-300 border border-purple-700/60 text-[9px] font-sans font-bold">
                                                        Moved
                                                    </span>
                                                )}
                                            </div>
                                        </td>
                                        <td className="py-2.5 px-3">
                                            <div className="text-slate-200">{r.subnetCidr || "—"}</div>
                                            <div className="text-[10px] text-slate-400">{r.vlanId ? `VLAN ${r.vlanId}` : ""}</div>
                                        </td>
                                        <td className="py-2.5 px-3 text-slate-300">
                                            {r.site} <span className="text-slate-500">/ {r.idf}</span>
                                        </td>
                                        <td className="py-2.5 px-3 text-[11px] text-slate-300">
                                            <div>{formatDateTime(r.lastSeen)}</div>
                                            <div className="text-[10px] text-slate-500">Snap #{r.lastSnapshotNumber}</div>
                                        </td>
                                        <td className="py-2.5 px-4 text-right font-sans">
                                            <div className="flex items-center justify-end gap-1">
                                                <button
                                                    type="button"
                                                    onClick={() => openIpTimeline(r.ipAddress)}
                                                    className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-cyan-300 border border-slate-700 text-[11px] font-semibold cursor-pointer flex items-center gap-1"
                                                    title="View 30-day IP movement & MAC history"
                                                >
                                                    <Clock className="w-3 h-3" />
                                                    <span>30d</span>
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => onTraceIp(r.ipAddress, "source", selectedSnapshotId || r.lastSnapshotId)}
                                                    className="px-2 py-1 rounded-lg bg-blue-950/70 hover:bg-blue-900/80 text-blue-300 border border-blue-700/60 text-[11px] font-semibold cursor-pointer"
                                                    title={`Trace from ${r.ipAddress} on Snapshot #${r.lastSnapshotNumber}`}
                                                >
                                                    Src
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => onTraceIp(r.ipAddress, "dest", selectedSnapshotId || r.lastSnapshotId)}
                                                    className="px-2 py-1 rounded-lg bg-emerald-950/70 hover:bg-emerald-900/80 text-emerald-300 border border-emerald-700/60 text-[11px] font-semibold cursor-pointer"
                                                    title={`Trace to ${r.ipAddress} on Snapshot #${r.lastSnapshotNumber}`}
                                                >
                                                    Dst
                                                </button>
                                            </div>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                )}
            </div>

            {/* Pinned Bottom Pagination Bar */}
            {!loading && subView === "subnets" && sortedSubnets.length > 0 && (
                <div className="shrink-0 px-4 py-2 bg-slate-950/90 border-t border-slate-800/80">
                    <PaginationControls
                        totalRecords={sortedSubnets.length}
                        page={subnetPage}
                        limit={subnetLimit}
                        limitOptions={[25, 50, 100, 250]}
                        onPageChange={setSubnetPage}
                        onLimitChange={(l) => { setSubnetLimit(l); setSubnetPage(1); }}
                        showLimitSelector={true}
                    />
                </div>
            )}
            {!loading && subView === "ips" && totalIpRecords > 0 && (
                <div className="shrink-0 px-4 py-2 bg-slate-950/90 border-t border-slate-800/80">
                    <PaginationControls
                        totalRecords={totalIpRecords}
                        page={page}
                        limit={limit}
                        limitOptions={[25, 50, 100, 250]}
                        onPageChange={setPage}
                        onLimitChange={(l) => { setLimit(l); setPage(1); }}
                        showLimitSelector={true}
                    />
                </div>
            )}

            {/* 30-Day IP Sighting Timeline Drawer */}
            {timelineIp && (
                <div className="absolute top-0 right-0 bottom-0 z-30 w-[420px] max-w-full bg-slate-900/95 backdrop-blur-md border-l border-slate-700 shadow-2xl flex flex-col">
                    <div className="p-4 border-b border-slate-800 bg-slate-950/90 flex items-start justify-between gap-2">
                        <div>
                            <div className="flex items-center gap-2 text-sm font-bold text-white font-mono">
                                <History className="w-4 h-4 text-cyan-400" />
                                <span>{timelineIp}</span>
                            </div>
                            <p className="text-xs text-slate-400 mt-0.5">
                                30-day historical sightings • click Trace to replay routes from that exact day
                            </p>
                        </div>
                        <button
                            type="button"
                            onClick={() => setTimelineIp(null)}
                            className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
                        >
                            <X className="w-4 h-4" />
                        </button>
                    </div>

                    <div className="flex-1 overflow-y-auto custom-scrollbar p-3 space-y-2">
                        {loadingTimeline ? (
                            <div className="py-12 flex justify-center">
                                <Loader2 className="w-5 h-5 animate-spin text-cyan-400" />
                            </div>
                        ) : timelineRows.length === 0 ? (
                            <div className="py-12 text-center text-xs text-slate-500">No sightings recorded in the last 30 days.</div>
                        ) : (
                            timelineRows.map((row) => (
                                <div key={row.id} className="p-3 rounded-xl bg-slate-950/80 border border-slate-800 space-y-1.5 text-xs font-mono">
                                    <div className="flex items-center justify-between gap-2">
                                        <span className="text-cyan-300 font-bold">{formatDateTime(row.seenAt)}</span>
                                        <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 text-[10px]">
                                            Snap #{row.snapshotNumber}
                                        </span>
                                    </div>
                                    <div className="text-[11px] text-slate-300">
                                        MAC: <span className="text-white">{row.macAddress || "—"}</span>
                                    </div>
                                    <div className="text-[11px] text-slate-300 flex items-center justify-between gap-2">
                                        <span className="truncate">
                                            {row.accessSwitch || row.gatewaySwitch || "—"} : <span className="text-emerald-400">{row.accessPort || row.gatewayInterface || "—"}</span>
                                        </span>
                                        <span className="text-slate-500 shrink-0">{row.site || "UNK"}</span>
                                    </div>
                                    <div className="flex items-center gap-1.5 pt-1.5 border-t border-slate-800/80 font-sans">
                                        <button
                                            type="button"
                                            onClick={() => onTraceIp(row.ipAddress, "source", row.snapshotId)}
                                            className="flex-1 px-2 py-1 rounded-lg bg-blue-950/70 hover:bg-blue-900/80 text-blue-300 border border-blue-700/60 text-[11px] font-semibold cursor-pointer flex items-center justify-center gap-1"
                                        >
                                            <RouteIcon className="w-3 h-3" />
                                            <span>Trace as Source (Snap #{row.snapshotNumber})</span>
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => onTraceIp(row.ipAddress, "dest", row.snapshotId)}
                                            className="px-2.5 py-1 rounded-lg bg-emerald-950/70 hover:bg-emerald-900/80 text-emerald-300 border border-emerald-700/60 text-[11px] font-semibold cursor-pointer"
                                        >
                                            Dest
                                        </button>
                                    </div>
                                </div>
                            ))
                        )}
                    </div>
                </div>
            )}
            {/* Cross-Platform Entity Enrichment Drawer */}
            <EntityEnrichmentDrawer target={drawerTarget} onClose={() => setDrawerTarget(null)} />
        </div>
    );
}
