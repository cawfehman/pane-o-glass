"use client";

import React, { useState, useMemo } from "react";
import {
    Building2,
    ChevronRight,
    ChevronDown,
    ChevronLeft,
    Folder,
    FolderOpen,
    Search,
    X,
    CheckSquare,
    Square,
    Layers,
    Server,
    Star,
    GripVertical,
    Crosshair,
    LayoutGrid,
    Eye
} from "lucide-react";
import {
    SiteMetadataLookup,
    getCanonicalHostname,
    parseDeviceSiteAndIdf,
    parseFloorFromIdf,
    detectSwitchStack
} from "./TopologyGraph";
import { getDeviceFreshness } from "./SiteInventoryManager";

interface TopologyHierarchySidebarProps {
    isOpen: boolean;
    onToggle: () => void;
    devices: any[];
    siteDirectory?: Record<string, SiteMetadataLookup>;
    folders?: string[];
    deselectedSwitches: Set<string>;
    onDeselectedSwitchesChange: (next: Set<string>) => void;
    onLocateSite?: (siteCode: string) => void;
    onSelectDevice?: (dev: any) => void;
    onStartBlankCanvas?: () => void;
    highlightedSiteCode?: string | null;
}

interface FloorBucket {
    idfCode: string;
    floorNum: number;
    floorLabel: string;
    switches: any[];
}

interface SiteBucket {
    siteCode: string;
    siteName: string;
    folderPath: string;
    isHub: boolean;
    switches: any[];
    floors: FloorBucket[];
}

export default function TopologyHierarchySidebar({
    isOpen,
    onToggle,
    devices,
    siteDirectory = {},
    folders = [],
    deselectedSwitches,
    onDeselectedSwitchesChange,
    onLocateSite,
    onSelectDevice,
    onStartBlankCanvas,
    highlightedSiteCode
}: TopologyHierarchySidebarProps) {
    const [searchQuery, setSearchQuery] = useState("");
    const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({});
    const [expandedSites, setExpandedSites] = useState<Record<string, boolean>>({});
    const [expandedFloors, setExpandedFloors] = useState<Record<string, boolean>>({});

    // Canonical deduplicated devices (matching TopologyGraph's unifiedDevices)
    const canonicalDevices = useMemo(() => {
        const seen = new Set<string>();
        const list: any[] = [];
        for (const d of devices) {
            if (d.excludeFromTopology || d.isVendorManaged || d.tag === "VENDOR_MANAGED") continue;
            const canon = getCanonicalHostname(d.hostname || d.ipAddress || "");
            if (!canon || seen.has(canon)) continue;
            seen.add(canon);
            list.push({ ...d, canonicalHostname: canon });
        }
        return list;
    }, [devices]);

    // Build Folder -> Site -> Floor/IDF -> Switch hierarchy
    const { folderGroups, totalVisible, totalDevices } = useMemo(() => {
        const siteMap = new Map<string, SiteBucket>();

        for (const dev of canonicalDevices) {
            const { site, idf } = parseDeviceSiteAndIdf(dev.hostname, dev.siteOverride || dev.site, dev.idfOverride || dev.idf);
            const meta = siteDirectory[site] || siteDirectory[site.toUpperCase()];
            if (!siteMap.has(site)) {
                siteMap.set(site, {
                    siteCode: site,
                    siteName: meta?.name || site,
                    folderPath: meta?.folderPath?.trim() || "Unassigned",
                    isHub: Boolean(meta?.isHub) || ["KEL", "CRM", "WDC", "RDG", "VMM"].includes(site),
                    switches: [],
                    floors: []
                });
            }
            siteMap.get(site)!.switches.push(dev);
        }

        // Build floors inside each site
        for (const bucket of siteMap.values()) {
            const floorMap = new Map<string, FloorBucket>();
            for (const sw of bucket.switches) {
                const { idf } = parseDeviceSiteAndIdf(sw.hostname, sw.siteOverride || sw.site, sw.idfOverride || sw.idf);
                if (!floorMap.has(idf)) {
                    const fInfo = parseFloorFromIdf(idf);
                    floorMap.set(idf, {
                        idfCode: idf,
                        floorNum: fInfo.floorNum,
                        floorLabel: fInfo.floorLabel,
                        switches: []
                    });
                }
                floorMap.get(idf)!.switches.push(sw);
            }
            for (const fl of floorMap.values()) {
                fl.switches.sort((a, b) => (a.canonicalHostname || a.hostname).localeCompare(b.canonicalHostname || b.hostname, undefined, { numeric: true }));
            }
            bucket.floors = Array.from(floorMap.values()).sort((a, b) => b.floorNum - a.floorNum || a.idfCode.localeCompare(b.idfCode));
        }

        // Group sites by top-level folder path
        const groupMap = new Map<string, SiteBucket[]>();
        for (const f of folders) {
            if (f && !groupMap.has(f)) groupMap.set(f, []);
        }
        for (const bucket of siteMap.values()) {
            const fp = bucket.folderPath || "Unassigned";
            if (!groupMap.has(fp)) groupMap.set(fp, []);
            groupMap.get(fp)!.push(bucket);
        }

        const groups = Array.from(groupMap.entries())
            .filter(([, sites]) => sites.length > 0)
            .map(([folderName, sites]) => ({
                folderName,
                sites: sites.sort((a, b) => (b.isHub ? 1 : 0) - (a.isHub ? 1 : 0) || a.siteCode.localeCompare(b.siteCode))
            }))
            .sort((a, b) => {
                if (a.folderName === "Unassigned") return 1;
                if (b.folderName === "Unassigned") return -1;
                return a.folderName.localeCompare(b.folderName);
            });

        const visible = canonicalDevices.filter(d => !deselectedSwitches.has(d.canonicalHostname)).length;
        return { folderGroups: groups, totalVisible: visible, totalDevices: canonicalDevices.length };
    }, [canonicalDevices, siteDirectory, folders, deselectedSwitches]);

    const toggleHosts = (hosts: string[]) => {
        const anyVisible = hosts.some(h => !deselectedSwitches.has(h));
        const next = new Set(deselectedSwitches);
        for (const h of hosts) {
            if (anyVisible) next.add(h);
            else next.delete(h);
        }
        onDeselectedSwitchesChange(next);
    };

    const isolateHosts = (hosts: string[]) => {
        const keep = new Set(hosts);
        const next = new Set<string>();
        for (const d of canonicalDevices) {
            if (!keep.has(d.canonicalHostname)) next.add(d.canonicalHostname);
        }
        onDeselectedSwitchesChange(next);
    };

    const selectAll = () => onDeselectedSwitchesChange(new Set());
    const clearAll = () => {
        if (onStartBlankCanvas) {
            onStartBlankCanvas();
        } else {
            onDeselectedSwitchesChange(new Set(canonicalDevices.map(d => d.canonicalHostname)));
        }
    };

    if (!isOpen) {
        return (
            <div className="shrink-0 flex flex-col items-center py-3 px-1.5 bg-slate-900/70 border border-slate-800 rounded-2xl shadow-xl">
                <button
                    type="button"
                    onClick={onToggle}
                    className="p-2 rounded-xl bg-slate-800 hover:bg-blue-600/30 text-slate-300 hover:text-blue-300 border border-slate-700 transition cursor-pointer"
                    title="Expand Network Hierarchy Sidebar"
                >
                    <ChevronRight className="w-4 h-4" />
                </button>
                <span className="mt-3 text-[10px] font-bold uppercase tracking-widest text-slate-500 [writing-mode:vertical-rl] rotate-180">
                    Hierarchy
                </span>
            </div>
        );
    }

    const q = searchQuery.trim().toLowerCase();

    return (
        <div className="w-80 md:w-88 rounded-2xl border border-slate-800 flex flex-col bg-slate-900/70 shadow-xl shrink-0 overflow-hidden select-none">
            {/* Header — Read-only (no site/group edit buttons; strictly for map building & navigation) */}
            <div className="p-3 border-b border-slate-800 space-y-2.5 bg-slate-950/80">
                <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                        <Building2 className="w-4 h-4 text-blue-400 shrink-0" />
                        <div className="min-w-0">
                            <h3 className="text-xs font-bold text-white tracking-wide uppercase truncate">
                                Network Hierarchy
                            </h3>
                            <p className="text-[10px] text-slate-400 font-mono">
                                {totalVisible}/{totalDevices} on canvas • drag to map
                            </p>
                        </div>
                    </div>
                    <button
                        type="button"
                        onClick={onToggle}
                        className="p-1.5 rounded-lg bg-slate-800/80 hover:bg-slate-700 text-slate-400 hover:text-white border border-slate-700/70 transition cursor-pointer"
                        title="Collapse Hierarchy Sidebar"
                    >
                        <ChevronLeft className="w-3.5 h-3.5" />
                    </button>
                </div>

                {/* Quick Canvas Actions */}
                <div className="flex items-center gap-1.5">
                    <button
                        type="button"
                        onClick={clearAll}
                        className="flex-1 px-2 py-1 rounded-lg bg-emerald-950/60 hover:bg-emerald-900/70 text-emerald-300 border border-emerald-700/60 text-[11px] font-semibold flex items-center justify-center gap-1 transition cursor-pointer"
                        title="Clear all nodes to start from a blank canvas"
                    >
                        <LayoutGrid className="w-3 h-3" />
                        <span>Blank Canvas</span>
                    </button>
                    <button
                        type="button"
                        onClick={selectAll}
                        className="flex-1 px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-[11px] font-semibold flex items-center justify-center gap-1 transition cursor-pointer"
                        title="Show all switches on canvas"
                    >
                        <Eye className="w-3 h-3 text-blue-400" />
                        <span>Show All</span>
                    </button>
                </div>

                {/* Search Input */}
                <div className="relative">
                    <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-500 pointer-events-none" />
                    <input
                        type="text"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Filter folders, sites, IDFs, switches..."
                        className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-9 pr-7 py-1.5 text-xs text-white placeholder:text-slate-600 focus:outline-none focus:border-blue-500 transition"
                        style={{ paddingLeft: "2.25rem" }}
                    />
                    {searchQuery && (
                        <button
                            type="button"
                            onClick={() => setSearchQuery("")}
                            className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-300 cursor-pointer"
                        >
                            <X className="w-3.5 h-3.5" />
                        </button>
                    )}
                </div>
            </div>

            {/* Read-Only Scrollable Tree (zero onDrop handlers — impossible to accidentally reorganize) */}
            <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar p-2 space-y-1">
                {folderGroups.map(({ folderName, sites }) => {
                    const matchingSites = q
                        ? sites.filter(s =>
                            folderName.toLowerCase().includes(q) ||
                            s.siteCode.toLowerCase().includes(q) ||
                            s.siteName.toLowerCase().includes(q) ||
                            s.switches.some(sw =>
                                (sw.canonicalHostname || "").toLowerCase().includes(q) ||
                                (sw.ipAddress || "").toLowerCase().includes(q) ||
                                (sw.idf || "").toLowerCase().includes(q)
                            )
                        )
                        : sites;

                    if (matchingSites.length === 0) return null;

                    const isFolderExpanded = q ? true : (expandedFolders[folderName] ?? (folderName !== "Unassigned"));
                    const folderHosts = matchingSites.flatMap(s => s.switches.map(sw => sw.canonicalHostname));
                    const folderVisibleCount = folderHosts.filter(h => !deselectedSwitches.has(h)).length;

                    return (
                        <div key={folderName} className="space-y-0.5">
                            {/* Folder Row */}
                            <div
                                draggable
                                onDragStart={(e) => {
                                    e.dataTransfer.setData("application/json", JSON.stringify({ type: "folder", folderPath: folderName }));
                                    e.dataTransfer.effectAllowed = "copy";
                                }}
                                className="flex items-center justify-between px-2 py-1.5 rounded-lg hover:bg-slate-800/60 transition group"
                            >
                                <div className="flex items-center gap-1.5 min-w-0">
                                    <GripVertical className="w-3 h-3 text-slate-600 opacity-0 group-hover:opacity-100 shrink-0 cursor-grab" />
                                    <button
                                        type="button"
                                        onClick={() => setExpandedFolders(prev => ({ ...prev, [folderName]: !isFolderExpanded }))}
                                        className="text-slate-500 hover:text-slate-200 cursor-pointer"
                                    >
                                        {isFolderExpanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => toggleHosts(folderHosts)}
                                        className="text-slate-400 hover:text-blue-400 cursor-pointer"
                                        title={`Toggle all ${folderHosts.length} switches in ${folderName}`}
                                    >
                                        {folderVisibleCount === folderHosts.length && folderHosts.length > 0 ? (
                                            <CheckSquare className="w-3.5 h-3.5 text-blue-400" />
                                        ) : folderVisibleCount > 0 ? (
                                            <CheckSquare className="w-3.5 h-3.5 text-amber-400" />
                                        ) : (
                                            <Square className="w-3.5 h-3.5 text-slate-600" />
                                        )}
                                    </button>
                                    {isFolderExpanded
                                        ? <FolderOpen className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                                        : <Folder className="w-3.5 h-3.5 text-sky-500/80 shrink-0" />}
                                    <button
                                        type="button"
                                        onClick={() => setExpandedFolders(prev => ({ ...prev, [folderName]: !isFolderExpanded }))}
                                        className="text-xs font-bold text-slate-200 truncate text-left cursor-pointer"
                                    >
                                        {folderName}
                                    </button>
                                </div>
                                <span className="text-[10px] font-mono px-1.5 py-0.2 rounded-full bg-slate-800 text-slate-400 shrink-0">
                                    {matchingSites.length}
                                </span>
                            </div>

                            {/* Sites inside Folder */}
                            {isFolderExpanded && (
                                <div className="pl-3 space-y-0.5 border-l border-slate-800/80 ml-3.5">
                                    {matchingSites.map((site) => {
                                        const siteHosts = site.switches.map(sw => sw.canonicalHostname);
                                        const siteVisibleCount = siteHosts.filter(h => !deselectedSwitches.has(h)).length;
                                        const isSiteExpanded = q ? true : Boolean(expandedSites[site.siteCode]);
                                        const isHighlighted = highlightedSiteCode?.toUpperCase() === site.siteCode;

                                        return (
                                            <div key={site.siteCode} className="space-y-0.5">
                                                {/* Site Row */}
                                                <div
                                                    draggable
                                                    onDragStart={(e) => {
                                                        e.dataTransfer.setData("application/json", JSON.stringify({ type: "site", siteCode: site.siteCode }));
                                                        e.dataTransfer.effectAllowed = "copy";
                                                    }}
                                                    className={`flex items-center justify-between px-1.5 py-1 rounded-lg transition group ${
                                                        isHighlighted
                                                            ? "bg-blue-600/20 border border-blue-500/40"
                                                            : "hover:bg-slate-800/50"
                                                    }`}
                                                >
                                                    <div className="flex items-center gap-1.5 min-w-0">
                                                        <GripVertical className="w-3 h-3 text-slate-600 opacity-0 group-hover:opacity-100 shrink-0 cursor-grab" />
                                                        <button
                                                            type="button"
                                                            onClick={() => setExpandedSites(prev => ({ ...prev, [site.siteCode]: !isSiteExpanded }))}
                                                            className="text-slate-500 hover:text-slate-200 cursor-pointer"
                                                        >
                                                            {isSiteExpanded ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={() => toggleHosts(siteHosts)}
                                                            className="cursor-pointer"
                                                            title={`Toggle ${site.siteCode} on canvas`}
                                                        >
                                                            {siteVisibleCount === siteHosts.length ? (
                                                                <CheckSquare className="w-3.5 h-3.5 text-blue-400" />
                                                            ) : siteVisibleCount > 0 ? (
                                                                <CheckSquare className="w-3.5 h-3.5 text-amber-400" />
                                                            ) : (
                                                                <Square className="w-3.5 h-3.5 text-slate-600" />
                                                            )}
                                                        </button>
                                                        {site.isHub && <Star className="w-3 h-3 text-amber-400 fill-amber-400 shrink-0" />}
                                                        <button
                                                            type="button"
                                                            onClick={() => {
                                                                if (siteVisibleCount === 0) toggleHosts(siteHosts);
                                                                if (onLocateSite) onLocateSite(site.siteCode);
                                                            }}
                                                            className="text-left truncate cursor-pointer flex items-center gap-1.5 min-w-0"
                                                            title={`${site.siteCode} — ${site.siteName} (${site.switches.length} switches)`}
                                                        >
                                                            <span className="font-mono text-xs font-bold text-slate-100">{site.siteCode}</span>
                                                            {site.siteName && site.siteName !== site.siteCode && (
                                                                <span className="text-[11px] text-slate-400 truncate">{site.siteName}</span>
                                                            )}
                                                        </button>
                                                    </div>

                                                    <div className="flex items-center gap-1 shrink-0">
                                                        <button
                                                            type="button"
                                                            onClick={() => isolateHosts(siteHosts)}
                                                            className="opacity-0 group-hover:opacity-100 px-1.5 py-0.2 rounded text-[9px] font-semibold bg-slate-800 hover:bg-blue-600/40 text-slate-300 hover:text-blue-200 transition cursor-pointer"
                                                            title={`Show only ${site.siteCode} on canvas`}
                                                        >
                                                            Only
                                                        </button>
                                                        {onLocateSite && (
                                                            <button
                                                                type="button"
                                                                onClick={() => {
                                                                    if (siteVisibleCount === 0) toggleHosts(siteHosts);
                                                                    onLocateSite(site.siteCode);
                                                                }}
                                                                className="opacity-0 group-hover:opacity-100 p-0.5 rounded text-slate-400 hover:text-cyan-300 transition cursor-pointer"
                                                                title={`Locate ${site.siteCode} on canvas`}
                                                            >
                                                                <Crosshair className="w-3 h-3" />
                                                            </button>
                                                        )}
                                                        <span className="text-[10px] font-mono text-slate-500">
                                                            {siteVisibleCount}/{siteHosts.length}
                                                        </span>
                                                    </div>
                                                </div>

                                                {/* Floors / IDFs inside Site */}
                                                {isSiteExpanded && (
                                                    <div className="pl-4 space-y-0.5 border-l border-slate-800/60 ml-3">
                                                        {site.floors.map((fl) => {
                                                            const floorKey = `${site.siteCode}::${fl.idfCode}`;
                                                            const floorHosts = fl.switches.map(sw => sw.canonicalHostname);
                                                            const floorVisible = floorHosts.filter(h => !deselectedSwitches.has(h)).length;
                                                            const isFloorExpanded = q ? true : Boolean(expandedFloors[floorKey]);

                                                            return (
                                                                <div key={floorKey} className="space-y-0.5">
                                                                    <div className="flex items-center justify-between px-1.5 py-1 rounded hover:bg-slate-800/40 group">
                                                                        <div className="flex items-center gap-1.5 min-w-0">
                                                                            <button
                                                                                type="button"
                                                                                onClick={() => setExpandedFloors(prev => ({ ...prev, [floorKey]: !isFloorExpanded }))}
                                                                                className="text-slate-500 hover:text-slate-200 cursor-pointer"
                                                                            >
                                                                                {isFloorExpanded ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
                                                                            </button>
                                                                            <button
                                                                                type="button"
                                                                                onClick={() => toggleHosts(floorHosts)}
                                                                                className="cursor-pointer"
                                                                            >
                                                                                {floorVisible === floorHosts.length ? (
                                                                                    <CheckSquare className="w-3 h-3 text-blue-400" />
                                                                                ) : floorVisible > 0 ? (
                                                                                    <CheckSquare className="w-3 h-3 text-amber-400" />
                                                                                ) : (
                                                                                    <Square className="w-3 h-3 text-slate-600" />
                                                                                )}
                                                                            </button>
                                                                            <Layers className="w-3 h-3 text-slate-500 shrink-0" />
                                                                            <button
                                                                                type="button"
                                                                                onClick={() => setExpandedFloors(prev => ({ ...prev, [floorKey]: !isFloorExpanded }))}
                                                                                className="text-[11px] font-mono text-slate-300 truncate cursor-pointer"
                                                                            >
                                                                                {fl.idfCode} <span className="text-slate-500">({fl.floorLabel})</span>
                                                                            </button>
                                                                        </div>
                                                                        <span className="text-[10px] font-mono text-slate-500 shrink-0">
                                                                            {floorVisible}/{floorHosts.length}
                                                                        </span>
                                                                    </div>

                                                                    {/* Switches inside Floor */}
                                                                    {isFloorExpanded && (
                                                                        <div className="pl-4 space-y-0.5">
                                                                            {fl.switches.map((sw) => {
                                                                                const canon = sw.canonicalHostname;
                                                                                const isVis = !deselectedSwitches.has(canon);
                                                                                const fresh = getDeviceFreshness(sw);
                                                                                const stack = detectSwitchStack(sw);
                                                                                const isL3 = sw.role === "Router" || sw.role === "L3 Switch";

                                                                                if (q && !(
                                                                                    canon.toLowerCase().includes(q) ||
                                                                                    (sw.ipAddress || "").toLowerCase().includes(q) ||
                                                                                    site.siteCode.toLowerCase().includes(q) ||
                                                                                    fl.idfCode.toLowerCase().includes(q)
                                                                                )) {
                                                                                    return null;
                                                                                }

                                                                                return (
                                                                                    <div
                                                                                        key={canon}
                                                                                        draggable
                                                                                        onDragStart={(e) => {
                                                                                            e.dataTransfer.setData("application/json", JSON.stringify({
                                                                                                type: "switch",
                                                                                                hostname: canon,
                                                                                                siteCode: site.siteCode
                                                                                            }));
                                                                                            e.dataTransfer.effectAllowed = "copy";
                                                                                        }}
                                                                                        className="flex items-center justify-between px-1.5 py-1 rounded hover:bg-slate-800/50 transition group"
                                                                                    >
                                                                                        <div className="flex items-center gap-1.5 min-w-0">
                                                                                            <button
                                                                                                type="button"
                                                                                                onClick={() => toggleHosts([canon])}
                                                                                                className="cursor-pointer shrink-0"
                                                                                            >
                                                                                                {isVis ? (
                                                                                                    <CheckSquare className="w-3 h-3 text-blue-400" />
                                                                                                ) : (
                                                                                                    <Square className="w-3 h-3 text-slate-600" />
                                                                                                )}
                                                                                            </button>
                                                                                            <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${fresh.dotClass}`} title={fresh.label} />
                                                                                            <Server className="w-3 h-3 text-slate-500 shrink-0" />
                                                                                            <button
                                                                                                type="button"
                                                                                                onClick={() => {
                                                                                                    if (!isVis) toggleHosts([canon]);
                                                                                                    if (onSelectDevice) onSelectDevice(sw);
                                                                                                }}
                                                                                                className="text-[11px] font-mono text-slate-200 hover:text-blue-300 truncate text-left cursor-pointer"
                                                                                                title={`${canon} (${sw.ipAddress || "No IP"}) — click to inspect`}
                                                                                            >
                                                                                                {canon}
                                                                                            </button>
                                                                                        </div>
                                                                                        <div className="flex items-center gap-1 shrink-0">
                                                                                            {stack.isStack && (
                                                                                                <span className="text-[9px] font-mono px-1 rounded bg-purple-500/20 text-purple-300 border border-purple-500/30">
                                                                                                    {stack.stackSize}x
                                                                                                </span>
                                                                                            )}
                                                                                            <span className={`text-[9px] font-mono px-1 rounded ${
                                                                                                isL3 ? "bg-cyan-500/20 text-cyan-300" : "bg-emerald-500/20 text-emerald-300"
                                                                                            }`}>
                                                                                                {isL3 ? "L3" : "L2"}
                                                                                            </span>
                                                                                        </div>
                                                                                    </div>
                                                                                );
                                                                            })}
                                                                        </div>
                                                                    )}
                                                                </div>
                                                            );
                                                        })}
                                                    </div>
                                                )}
                                            </div>
                                        );
                                    })}
                                </div>
                            )}
                        </div>
                    );
                })}
            </div>

            {/* Footer hint */}
            <div className="px-3 py-2 border-t border-slate-800/80 bg-slate-950/70 text-[10px] text-slate-500">
                Read-only map picker — edit sites/groups/IDFs in <span className="text-slate-300 font-semibold">Site &amp; IDF Manager</span>.
            </div>
        </div>
    );
}
