"use client";

import React, { useState, useMemo, useRef, useEffect, useCallback } from "react";
import {
    Network,
    Building2,
    Layers,
    Server,
    ChevronRight,
    ArrowLeft,
    ZoomIn,
    ZoomOut,
    Maximize2,
    RotateCcw,
    Sparkles,
    AlertTriangle,
    CheckCircle2,
    Cable,
    X,
    ExternalLink,
    Globe,
    Star,
    SlidersHorizontal,
    Lock,
    Unlock,
    Share2,
    Bookmark,
    ChevronDown,
    Trash2,
    Plus,
    Wifi
} from "lucide-react";
import {
    MapScope,
    DetailDensity,
    AtlasNode,
    AtlasEdge,
    buildScopedAtlasGraph,
    getScopeKey
} from "@/lib/crawler/hierarchy-graph";
import { SiteMetadataLookup } from "./TopologyGraph";

interface HierarchicalMapCanvasProps {
    devices: any[];
    links: any[];
    siteDirectory?: Record<string, SiteMetadataLookup>;
    snapshotId?: string;
    locateSiteCode?: string | null;
    onInspectDevice?: (hostname: string) => void;
    className?: string;
}

const SPEED_STROKE: Record<AtlasEdge["dominantSpeedTier"], { color: string; width: number; label: string }> = {
    "100g": { color: "#f59e0b", width: 4.5, label: "100G+" },
    "40g": { color: "#a855f7", width: 3.8, label: "40G" },
    "25g": { color: "#06b6d4", width: 3.2, label: "25G" },
    "10g": { color: "#3b82f6", width: 2.6, label: "10G" },
    "1g": { color: "#10b981", width: 1.8, label: "1G" },
    "unknown": { color: "#64748b", width: 1.6, label: "Link" }
};

export default function HierarchicalMapCanvas({
    devices,
    links,
    siteDirectory = {},
    snapshotId = "master",
    locateSiteCode,
    onInspectDevice,
    className
}: HierarchicalMapCanvasProps) {
    const [scope, setScope] = useState<MapScope>({ level: "enterprise" });
    const [detailDensity, setDetailDensity] = useState<DetailDensity>("auto");
    const [selectedEdge, setSelectedEdge] = useState<AtlasEdge | null>(null);
    const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);

    // Per-scope saved offsets map: scopeKey -> { nodeId -> { dx, dy } }
    const [scopeOffsetsMap, setScopeOffsetsMap] = useState<Record<string, Record<string, { dx: number; dy: number }>>>({});
    // Per-scope saved viewport map: scopeKey -> { zoom, pan }
    const [scopeViewportMap, setScopeViewportMap] = useState<Record<string, { zoom: number; pan: { x: number; y: number } }>>({});
    const [allSavedViews, setAllSavedViews] = useState<Array<{
        id: string;
        name: string;
        displayName: string;
        scopeKey: string;
        isPublic: boolean;
        isPreset: boolean;
        createdBy?: string | null;
        nodeOffsets: Record<string, { dx: number; dy: number }>;
        viewport?: { zoom: number; pan: { x: number; y: number } } | null;
    }>>([]);
    const [activePresetName, setActivePresetName] = useState<string | null>(null);
    const [presetMenuOpen, setPresetMenuOpen] = useState(false);
    const [newPresetName, setNewPresetName] = useState("");
    const [newPresetShared, setNewPresetShared] = useState(false);
    const [currentUser, setCurrentUser] = useState<string>("user");
    const [isLocked, setIsLocked] = useState<boolean>(true);
    const [savingBlueprint, setSavingBlueprint] = useState(false);
    const [saveToast, setSaveToast] = useState<string | null>(null);
    const autoSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    // Restore user's lock preference
    useEffect(() => {
        if (typeof window === "undefined") return;
        const stored = window.localStorage.getItem("atlas_layout_locked");
        if (stored === "false") setIsLocked(false);
    }, []);

    const toggleLock = () => {
        setIsLocked(prev => {
            const next = !prev;
            if (typeof window !== "undefined") {
                window.localStorage.setItem("atlas_layout_locked", String(next));
            }
            return next;
        });
    };

    // Pan & Zoom state
    const svgWrapRef = useRef<HTMLDivElement | null>(null);
    const [zoom, setZoom] = useState(1);
    const [pan, setPan] = useState({ x: 0, y: 0 });
    const zoomRef = useRef(1);
    const panRef = useRef({ x: 0, y: 0 });
    useEffect(() => { zoomRef.current = zoom; }, [zoom]);
    useEffect(() => { panRef.current = pan; }, [pan]);
    const isPanningRef = useRef(false);
    const panMovedRef = useRef(false);
    const panStartRef = useRef({ x: 0, y: 0, panX: 0, panY: 0 });
    const isLockedRef = useRef(isLocked);
    useEffect(() => { isLockedRef.current = isLocked; }, [isLocked]);

    // Triggered after offsets/views update so fitToView uses fresh graph.nodes (never stale closures)
    const [viewportSyncTick, setViewportSyncTick] = useState(0);
    const pendingViewportRef = useRef<{ type: "fit" } | { type: "restore"; viewport: { zoom: number; pan: { x: number; y: number } } } | null>(null);

    // Node dragging state
    const draggingNodeRef = useRef<{
        nodeId: string;
        startX: number;
        startY: number;
        initDx: number;
        initDy: number;
        moved: boolean;
    } | null>(null);

    const currentScopeKey = getScopeKey(scope);
    const currentOffsets = scopeOffsetsMap[currentScopeKey] || {};
    const currentScopeKeyRef = useRef(currentScopeKey);
    const scopeOffsetsMapRef = useRef(scopeOffsetsMap);
    useEffect(() => { currentScopeKeyRef.current = currentScopeKey; }, [currentScopeKey]);
    useEffect(() => { scopeOffsetsMapRef.current = scopeOffsetsMap; }, [scopeOffsetsMap]);

    // Load saved v3 per-scope blueprints & named presets from /api/crawler/views
    const loadSavedViews = useCallback(async (applyInitialOffsets = false) => {
        try {
            const res = await fetch(`/api/crawler/views?snapshotId=${encodeURIComponent(snapshotId || "master")}`);
            if (!res.ok) return;
            const data = await res.json();
            if (!Array.isArray(data.views)) return;
            if (data.currentUser) setCurrentUser(String(data.currentUser));

            const sharedLoaded: Record<string, Record<string, { dx: number; dy: number }>> = {};
            const personalLoaded: Record<string, Record<string, { dx: number; dy: number }>> = {};
            const sharedViewports: Record<string, { zoom: number; pan: { x: number; y: number } }> = {};
            const personalViewports: Record<string, { zoom: number; pan: { x: number; y: number } }> = {};
            const parsedList: typeof allSavedViews = [];

            for (const v of data.views) {
                if (v?.layoutData?.__v === 3 && v.layoutData.scopeKey && v.layoutData.nodeOffsets) {
                    const sk = String(v.layoutData.scopeKey);
                    const isPreset = Boolean(v.layoutData.presetLabel) || String(v.name || "").startsWith("Atlas Preset");
                    const displayName = v.layoutData.presetLabel
                        || (String(v.name || "").startsWith("Atlas Blueprint:") ? "Shared Default" : String(v.name || ""));
                    const vp = v.layoutData.viewport && typeof v.layoutData.viewport.zoom === "number" && v.layoutData.viewport.pan
                        ? {
                            zoom: Math.min(Math.max(Number(v.layoutData.viewport.zoom), 0.2), 3.5),
                            pan: {
                                x: Number(v.layoutData.viewport.pan.x) || 0,
                                y: Number(v.layoutData.viewport.pan.y) || 0
                            }
                        }
                        : null;
                    parsedList.push({
                        id: v.id,
                        name: v.name,
                        displayName,
                        scopeKey: sk,
                        isPublic: v.isPublic !== false,
                        isPreset,
                        createdBy: v.createdBy || null,
                        nodeOffsets: v.layoutData.nodeOffsets,
                        viewport: vp
                    });
                    if (!isPreset) {
                        if (v.isPublic === false) {
                            personalLoaded[sk] = v.layoutData.nodeOffsets;
                            if (vp) personalViewports[sk] = vp;
                        } else {
                            sharedLoaded[sk] = v.layoutData.nodeOffsets;
                            if (vp) sharedViewports[sk] = vp;
                        }
                    }
                }
            }

            setAllSavedViews(parsedList);
            if (applyInitialOffsets) {
                const merged = { ...sharedLoaded, ...personalLoaded };
                const mergedVp = { ...sharedViewports, ...personalViewports };
                if (Object.keys(mergedVp).length > 0) {
                    setScopeViewportMap(prev => ({ ...mergedVp, ...prev }));
                }
                if (Object.keys(merged).length > 0) {
                    setScopeOffsetsMap(prev => ({ ...merged, ...prev }));
                }
                // After saved layouts arrive, restore saved viewport for the current scope OR fit all nodes cleanly
                const activeVp = mergedVp[currentScopeKey];
                pendingViewportRef.current = activeVp
                    ? { type: "restore", viewport: activeVp }
                    : { type: "fit" };
                setViewportSyncTick(t => t + 1);
            }
        } catch {
            // ignore
        }
    }, [snapshotId]);

    useEffect(() => {
        loadSavedViews(true);
    }, [loadSavedViews]);

    const currentScopePresets = useMemo(
        () => allSavedViews.filter(v => v.scopeKey === currentScopeKey && (v.isPreset || v.name.startsWith("Atlas Blueprint:"))),
        [allSavedViews, currentScopeKey]
    );

    const handleApplyPreset = (preset: (typeof allSavedViews)[0]) => {
        setScopeOffsetsMap(prev => ({
            ...prev,
            [currentScopeKey]: { ...preset.nodeOffsets }
        }));
        if (preset.viewport) {
            setScopeViewportMap(prev => ({ ...prev, [currentScopeKey]: preset.viewport! }));
            pendingViewportRef.current = { type: "restore", viewport: preset.viewport };
        } else {
            pendingViewportRef.current = { type: "fit" };
        }
        setViewportSyncTick(t => t + 1);
        setActivePresetName(preset.displayName);
        setPresetMenuOpen(false);
        setSaveToast(`Loaded "${preset.displayName}"`);
        setTimeout(() => setSaveToast(null), 2000);
    };

    const handleSaveNamedPreset = async () => {
        const label = newPresetName.trim();
        if (!label) return;
        setSavingBlueprint(true);
        try {
            const ownerTag = newPresetShared ? "shared" : currentUser;
            const viewName = `Atlas Preset [${ownerTag}][${currentScopeKey}]: ${label}`;
            const res = await fetch("/api/crawler/views", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    name: viewName,
                    description: `${newPresetShared ? "Shared" : "Personal"} preset "${label}" for ${currentScopeKey}`,
                    snapshotId: snapshotId || "master",
                    isPublic: newPresetShared,
                    layoutData: {
                        __v: 3,
                        scopeKey: currentScopeKey,
                        presetLabel: label,
                        nodeOffsets: currentOffsets,
                        viewport: { zoom: zoomRef.current, pan: panRef.current }
                    }
                })
            });
            if (res.ok) {
                setNewPresetName("");
                setActivePresetName(label);
                setSaveToast(`Saved preset "${label}"`);
                setTimeout(() => setSaveToast(null), 2500);
                await loadSavedViews(false);
            }
        } catch {
            // ignore
        } finally {
            setSavingBlueprint(false);
        }
    };

    const handleDeletePreset = async (id: string, label: string) => {
        try {
            const res = await fetch(`/api/crawler/views?id=${encodeURIComponent(id)}`, { method: "DELETE" });
            if (res.ok) {
                if (activePresetName === label) setActivePresetName(null);
                setSaveToast(`Deleted preset "${label}"`);
                setTimeout(() => setSaveToast(null), 2000);
                await loadSavedViews(false);
            }
        } catch {
            // ignore
        }
    };

    // Jump directly to a site when located from the left sidebar
    useEffect(() => {
        if (!locateSiteCode) return;
        setScope({ level: "site", siteCode: locateSiteCode.toUpperCase() });
        setSelectedEdge(null);
    }, [locateSiteCode]);

    // Build scoped graph
    const graph = useMemo(
        () => buildScopedAtlasGraph(devices, links, siteDirectory, scope, detailDensity, currentOffsets),
        [devices, links, siteDirectory, scope, detailDensity, currentOffsets]
    );

    const nodeById = useMemo(() => {
        const map = new Map<string, AtlasNode>();
        for (const n of graph.nodes) map.set(n.id, n);
        return map;
    }, [graph.nodes]);

    // Fit all nodes cleanly into viewport
    const fitToView = useCallback((nodesToFit: AtlasNode[] = graph.nodes) => {
        const el = svgWrapRef.current;
        if (!el || nodesToFit.length === 0) {
            setZoom(1);
            setPan({ x: 0, y: 0 });
            return;
        }
        const rect = el.getBoundingClientRect();
        if (rect.width < 50 || rect.height < 50) return;

        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const n of nodesToFit) {
            minX = Math.min(minX, n.x);
            minY = Math.min(minY, n.y);
            maxX = Math.max(maxX, n.x + n.width);
            maxY = Math.max(maxY, n.y + n.height);
        }
        const pad = 70;
        const contentW = Math.max(maxX - minX + pad * 2, 300);
        const contentH = Math.max(maxY - minY + pad * 2, 200);
        const scale = Math.min(Math.max(Math.min(rect.width / contentW, rect.height / contentH), 0.25), 1.25);

        const cx = (minX + maxX) / 2;
        const cy = (minY + maxY) / 2;
        setZoom(scale);
        setPan({
            x: rect.width / 2 - cx * scale,
            y: rect.height / 2 - cy * scale
        });
    }, [graph.nodes]);

    // Auto-restore saved viewport or fit all nodes cleanly when drilling to a new scope or after views load
    useEffect(() => {
        const pending = pendingViewportRef.current;
        pendingViewportRef.current = null;
        const t = requestAnimationFrame(() => {
            if (pending?.type === "restore") {
                setZoom(pending.viewport.zoom);
                setPan(pending.viewport.pan);
            } else if (pending?.type === "fit") {
                fitToView(graph.nodes);
            } else {
                const savedVp = scopeViewportMap[currentScopeKey];
                if (savedVp) {
                    setZoom(savedVp.zoom);
                    setPan(savedVp.pan);
                } else {
                    fitToView(graph.nodes);
                }
            }
        });
        return () => cancelAnimationFrame(t);
    }, [currentScopeKey, viewportSyncTick]); // eslint-disable-line react-hooks/exhaustive-deps

    // Pure mouse wheel zoom (never hijacks to drill down)
    useEffect(() => {
        const el = svgWrapRef.current;
        if (!el) return;
        const onWheel = (e: WheelEvent) => {
            if ((e.target as HTMLElement)?.closest?.('[data-stop-atlas-wheel="true"]')) return;
            e.preventDefault();
            const rect = el.getBoundingClientRect();
            const mouseX = e.clientX - rect.left;
            const mouseY = e.clientY - rect.top;
            const factor = e.deltaY < 0 ? 1.12 : 0.89;

            setZoom(prevZ => {
                const nextZ = Math.min(Math.max(prevZ * factor, 0.2), 3.5);
                const ratio = nextZ / prevZ;
                setPan(prevP => {
                    const nextP = {
                        x: mouseX - (mouseX - prevP.x) * ratio,
                        y: mouseY - (mouseY - prevP.y) * ratio
                    };
                    if (!isLockedRef.current) {
                        const sk = currentScopeKeyRef.current;
                        const offsets = scopeOffsetsMapRef.current[sk] || {};
                        persistPersonalLayoutRef.current?.(sk, offsets, { zoom: nextZ, pan: nextP });
                    }
                    return nextP;
                });
                return nextZ;
            });
        };
        el.addEventListener("wheel", onWheel, { passive: false });
        return () => el.removeEventListener("wheel", onWheel);
    }, []);

    const handleCanvasPointerDown = (e: React.PointerEvent) => {
        if (e.button !== 0) return;
        if ((e.target as HTMLElement).closest("[data-atlas-node], button, input, select")) return;
        isPanningRef.current = true;
        panMovedRef.current = false;
        panStartRef.current = { x: e.clientX, y: e.clientY, panX: pan.x, panY: pan.y };
        setSelectedNodeId(null);
    };

    const handleNodePointerDown = (e: React.PointerEvent, node: AtlasNode) => {
        if (e.button !== 0) return;
        if ((e.target as HTMLElement).closest("button")) return;
        e.stopPropagation();
        setSelectedNodeId(node.id);
        if (isLocked) return; // Locked mode: prevent accidental node dragging
        const cur = currentOffsets[node.id] || { dx: 0, dy: 0 };
        draggingNodeRef.current = {
            nodeId: node.id,
            startX: e.clientX,
            startY: e.clientY,
            initDx: cur.dx,
            initDy: cur.dy,
            moved: false
        };
    };

    const handlePointerMove = (e: React.PointerEvent) => {
        if (draggingNodeRef.current) {
            const d = draggingNodeRef.current;
            const dxScreen = e.clientX - d.startX;
            const dyScreen = e.clientY - d.startY;
            if (Math.abs(dxScreen) > 3 || Math.abs(dyScreen) > 3) d.moved = true;
            const newDx = Math.round(d.initDx + dxScreen / zoom);
            const newDy = Math.round(d.initDy + dyScreen / zoom);
            setScopeOffsetsMap(prev => ({
                ...prev,
                [currentScopeKey]: {
                    ...(prev[currentScopeKey] || {}),
                    [d.nodeId]: { dx: newDx, dy: newDy }
                }
            }));
            return;
        }
        if (isPanningRef.current) {
            const dx = e.clientX - panStartRef.current.x;
            const dy = e.clientY - panStartRef.current.y;
            if (Math.abs(dx) > 3 || Math.abs(dy) > 3) panMovedRef.current = true;
            setPan({ x: panStartRef.current.panX + dx, y: panStartRef.current.panY + dy });
        }
    };

    const persistPersonalLayout = useCallback((
        scopeKeyToSave: string,
        offsetsToSave: Record<string, { dx: number; dy: number }>,
        viewportToSave?: { zoom: number; pan: { x: number; y: number } }
    ) => {
        if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current);
        autoSaveTimerRef.current = setTimeout(async () => {
            setSavingBlueprint(true);
            const vp = viewportToSave || { zoom: zoomRef.current, pan: panRef.current };
            setScopeViewportMap(prev => ({ ...prev, [scopeKeyToSave]: vp }));
            try {
                const viewName = `Atlas User Layout [${currentUser}]: ${scopeKeyToSave}`;
                const res = await fetch("/api/crawler/views", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                        name: viewName,
                        description: `Personal layout for ${currentUser} (${scopeKeyToSave})`,
                        snapshotId: snapshotId || "master",
                        isPublic: false,
                        layoutData: {
                            __v: 3,
                            scopeKey: scopeKeyToSave,
                            nodeOffsets: offsetsToSave,
                            viewport: vp
                        }
                    })
                });
                if (res.ok) {
                    setSaveToast("Personal layout & zoom saved");
                    setTimeout(() => setSaveToast(null), 2000);
                }
            } catch {
                // ignore
            } finally {
                setSavingBlueprint(false);
            }
        }, 450);
    }, [currentUser, snapshotId]);

    const persistPersonalLayoutRef = useRef<typeof persistPersonalLayout | null>(null);
    useEffect(() => { persistPersonalLayoutRef.current = persistPersonalLayout; }, [persistPersonalLayout]);

    const handlePointerUp = () => {
        const wasDragged = Boolean(draggingNodeRef.current?.moved);
        const wasPanned = isPanningRef.current && panMovedRef.current;
        isPanningRef.current = false;
        panMovedRef.current = false;
        draggingNodeRef.current = null;
        if (wasDragged || (wasPanned && !isLocked)) {
            const latestOffsets = scopeOffsetsMap[currentScopeKey] || {};
            persistPersonalLayout(currentScopeKey, latestOffsets, { zoom: zoomRef.current, pan: panRef.current });
        }
    };

    const handleDrillInto = (target?: MapScope) => {
        if (!target) return;
        setSelectedEdge(null);
        setSelectedNodeId(null);
        setActivePresetName(null);
        setPresetMenuOpen(false);
        setScope(target);
    };

    const handleStepUp = () => {
        if (graph.breadcrumbs.length <= 1) return;
        const parent = graph.breadcrumbs[graph.breadcrumbs.length - 2];
        handleDrillInto(parent.scope);
    };

    const handleSaveScopeBlueprint = async () => {
        setSavingBlueprint(true);
        try {
            const viewName = `Atlas Blueprint: ${currentScopeKey}`;
            const res = await fetch("/api/crawler/views", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    name: viewName,
                    description: `Shared default hierarchical layout for ${currentScopeKey}`,
                    snapshotId: snapshotId || "master",
                    isPublic: true,
                    layoutData: {
                        __v: 3,
                        scopeKey: currentScopeKey,
                        nodeOffsets: currentOffsets,
                        viewport: { zoom: zoomRef.current, pan: panRef.current }
                    }
                })
            });
            if (res.ok) {
                setSaveToast(`Published shared layout for ${currentScopeKey}`);
                setTimeout(() => setSaveToast(null), 3000);
            }
        } catch (err) {
            console.error("Failed saving blueprint:", err);
        } finally {
            setSavingBlueprint(false);
        }
    };

    const handleResetScopeLayout = async () => {
        setScopeOffsetsMap(prev => {
            const next = { ...prev };
            delete next[currentScopeKey];
            return next;
        });
        setScopeViewportMap(prev => {
            const next = { ...prev };
            delete next[currentScopeKey];
            return next;
        });
        pendingViewportRef.current = { type: "fit" };
        setViewportSyncTick(t => t + 1);
        try {
            const viewName = `Atlas User Layout [${currentUser}]: ${currentScopeKey}`;
            await fetch(`/api/crawler/views?name=${encodeURIComponent(viewName)}`, { method: "DELETE" });
            setSaveToast("Reset personal layout");
            setTimeout(() => setSaveToast(null), 2000);
        } catch {
            // ignore
        }
    };

    const hasCustomOffsets = Object.keys(currentOffsets).length > 0;

    return (
        <div className={`select-none overflow-hidden flex flex-col bg-slate-950/60 ${className || "relative w-full flex-1 h-full min-h-[660px] rounded-2xl border border-slate-800"}`}>
            {/* Top Docked Header: Breadcrumbs + LOD + Zoom + Blueprint Save */}
            <div className="relative z-30 shrink-0 flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-slate-950/95 border-b border-slate-800">
                {/* Left: Up Button & Breadcrumbs */}
                <div className="flex items-center gap-1.5 flex-wrap">
                    {graph.breadcrumbs.length > 1 && (
                        <button
                            type="button"
                            onClick={handleStepUp}
                            className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-semibold flex items-center gap-1 cursor-pointer transition"
                            title="Step up one container level"
                        >
                            <ArrowLeft className="w-3.5 h-3.5 text-cyan-400" />
                            <span>Up</span>
                        </button>
                    )}

                    <div className="flex items-center gap-1 bg-slate-900/90 border border-slate-800 rounded-xl px-2.5 py-1">
                        {graph.breadcrumbs.map((bc, idx) => {
                            const isLast = idx === graph.breadcrumbs.length - 1;
                            return (
                                <React.Fragment key={`${bc.label}-${idx}`}>
                                    {idx > 0 && <ChevronRight className="w-3.5 h-3.5 text-slate-600 shrink-0" />}
                                    <button
                                        type="button"
                                        onClick={() => !isLast && handleDrillInto(bc.scope)}
                                        className={`text-xs font-semibold px-1.5 py-0.5 rounded transition ${
                                            isLast
                                                ? "text-white bg-blue-600/30 border border-blue-500/40"
                                                : "text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
                                        }`}
                                    >
                                        {bc.label}
                                    </button>
                                </React.Fragment>
                            );
                        })}
                    </div>

                    <span className="text-[11px] font-mono text-slate-500 ml-1 hidden xl:inline">
                        {graph.stats.nodesCount} containers • {graph.stats.physicalLinksCount} physical links
                    </span>
                </div>

                {/* Right: Detail Density + Zoom + Save Blueprint */}
                <div className="flex items-center gap-2 flex-wrap">
                    <div className="flex items-center gap-1.5 bg-slate-900 border border-slate-800 rounded-lg px-2 py-1">
                        <SlidersHorizontal className="w-3.5 h-3.5 text-cyan-400" />
                        <span className="text-[10px] uppercase tracking-wider font-bold text-slate-400">Detail:</span>
                        <select
                            value={detailDensity}
                            onChange={(e) => setDetailDensity(e.target.value as DetailDensity)}
                            className="bg-transparent text-xs font-semibold text-white outline-none cursor-pointer"
                        >
                            <option value="auto" className="bg-slate-900">Auto ({graph.resolvedDetail})</option>
                            <option value="high" className="bg-slate-900">High-Level (Speeds)</option>
                            <option value="operational" className="bg-slate-900">Operational (Bundles/L3)</option>
                            <option value="engineering" className="bg-slate-900">Engineering (Ports)</option>
                        </select>
                    </div>

                    <div className="flex items-center bg-slate-900 border border-slate-800 rounded-lg overflow-hidden">
                        <button type="button" onClick={() => setZoom(z => Math.max(z * 0.85, 0.2))} className="p-1.5 text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer" title="Zoom out">
                            <ZoomOut className="w-3.5 h-3.5" />
                        </button>
                        <span className="px-2 text-[11px] font-mono text-slate-300">{Math.round(zoom * 100)}%</span>
                        <button type="button" onClick={() => setZoom(z => Math.min(z * 1.18, 3.5))} className="p-1.5 text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer" title="Zoom in">
                            <ZoomIn className="w-3.5 h-3.5" />
                        </button>
                        <button type="button" onClick={() => fitToView()} className="p-1.5 text-slate-400 hover:text-cyan-300 hover:bg-slate-800 border-l border-slate-800 cursor-pointer" title="Fit to screen">
                            <Maximize2 className="w-3.5 h-3.5" />
                        </button>
                    </div>

                    <button
                        type="button"
                        onClick={toggleLock}
                        className={`px-2.5 py-1 rounded-lg text-xs font-semibold border flex items-center gap-1.5 cursor-pointer transition ${
                            isLocked
                                ? "bg-slate-900 hover:bg-slate-800 text-amber-300 border-amber-700/60"
                                : "bg-emerald-950/70 hover:bg-emerald-900/70 text-emerald-300 border-emerald-500/50"
                        }`}
                        title={isLocked ? "Layout Locked — click to unlock and drag nodes (auto-saves per user)" : "Layout Unlocked — drag any node to reposition (auto-saves to your profile)"}
                    >
                        {isLocked ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
                        <span>{isLocked ? "Locked" : "Unlocked"}</span>
                    </button>

                    {/* Named Layout Presets Switcher */}
                    <div className="relative" data-stop-atlas-wheel="true">
                        <button
                            type="button"
                            onClick={() => setPresetMenuOpen(o => !o)}
                            className={`px-2.5 py-1 rounded-lg text-xs font-semibold border flex items-center gap-1.5 cursor-pointer transition ${
                                presetMenuOpen || activePresetName
                                    ? "bg-indigo-950/80 text-indigo-200 border-indigo-500/60"
                                    : "bg-slate-900 hover:bg-slate-800 text-slate-200 border-slate-700"
                            }`}
                            title="Switch between saved personal/shared layout presets or save the current arrangement"
                        >
                            <Bookmark className="w-3.5 h-3.5 text-indigo-400" />
                            <span className="max-w-[130px] truncate">{activePresetName || "Layouts"}</span>
                            {currentScopePresets.length > 0 && (
                                <span className="px-1 py-0.2 rounded bg-indigo-500/20 text-indigo-300 text-[10px] font-mono">
                                    {currentScopePresets.length}
                                </span>
                            )}
                            <ChevronDown className="w-3 h-3 text-slate-400" />
                        </button>

                        {presetMenuOpen && (
                            <div className="absolute right-0 top-full mt-1.5 z-50 w-72 rounded-xl bg-slate-900 border border-slate-700 shadow-2xl p-3 space-y-2.5 text-xs">
                                <div className="flex items-center justify-between border-b border-slate-800 pb-1.5">
                                    <span className="font-bold text-slate-200 text-[11px] uppercase tracking-wider">Layout Presets</span>
                                    <button type="button" onClick={() => setPresetMenuOpen(false)} className="text-slate-400 hover:text-white cursor-pointer">
                                        <X className="w-3.5 h-3.5" />
                                    </button>
                                </div>

                                <div className="space-y-1 max-h-44 overflow-y-auto custom-scrollbar">
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setActivePresetName(null);
                                            setPresetMenuOpen(false);
                                            handleResetScopeLayout();
                                        }}
                                        className="w-full text-left px-2 py-1.5 rounded-lg hover:bg-slate-800 text-slate-300 flex items-center justify-between cursor-pointer"
                                    >
                                        <span>Auto-Layout (Default Grid)</span>
                                        <RotateCcw className="w-3 h-3 text-slate-500" />
                                    </button>

                                    {currentScopePresets.map(p => (
                                        <div key={p.id} className="flex items-center justify-between gap-1 px-2 py-1.5 rounded-lg hover:bg-slate-800/80 group">
                                            <button
                                                type="button"
                                                onClick={() => handleApplyPreset(p)}
                                                className="flex-1 text-left min-w-0 cursor-pointer"
                                            >
                                                <div className="font-semibold text-white truncate flex items-center gap-1.5">
                                                    <span className="truncate">{p.displayName}</span>
                                                    <span className={`px-1 py-0.2 rounded text-[9px] font-mono border shrink-0 ${
                                                        p.isPublic
                                                            ? "bg-sky-500/15 text-sky-300 border-sky-500/30"
                                                            : "bg-purple-500/15 text-purple-300 border-purple-500/30"
                                                    }`}>
                                                        {p.isPublic ? "Shared" : "Personal"}
                                                    </span>
                                                </div>
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => handleDeletePreset(p.id, p.displayName)}
                                                className="p-1 text-slate-500 hover:text-rose-400 opacity-0 group-hover:opacity-100 cursor-pointer shrink-0"
                                                title="Delete preset"
                                            >
                                                <Trash2 className="w-3 h-3" />
                                            </button>
                                        </div>
                                    ))}
                                </div>

                                <div className="pt-2 border-t border-slate-800 space-y-2">
                                    <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Save Current As Preset</div>
                                    <input
                                        type="text"
                                        value={newPresetName}
                                        onChange={(e) => setNewPresetName(e.target.value)}
                                        onKeyDown={(e) => { if (e.key === "Enter") handleSaveNamedPreset(); }}
                                        placeholder="e.g. WAN Failover, Exec View..."
                                        className="w-full px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs text-white placeholder:text-slate-600 focus:outline-none focus:border-indigo-500"
                                    />
                                    <div className="flex items-center justify-between gap-2">
                                        <label className="flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer">
                                            <input
                                                type="checkbox"
                                                checked={newPresetShared}
                                                onChange={(e) => setNewPresetShared(e.target.checked)}
                                                className="accent-sky-500 cursor-pointer"
                                            />
                                            <span>Share with all users</span>
                                        </label>
                                        <button
                                            type="button"
                                            onClick={handleSaveNamedPreset}
                                            disabled={!newPresetName.trim() || savingBlueprint}
                                            className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1 cursor-pointer"
                                        >
                                            <Plus className="w-3 h-3" />
                                            <span>Save</span>
                                        </button>
                                    </div>
                                </div>
                            </div>
                        )}
                    </div>

                    {hasCustomOffsets && (
                        <>
                            <button
                                type="button"
                                onClick={handleSaveScopeBlueprint}
                                disabled={savingBlueprint}
                                className="px-2.5 py-1 rounded-lg bg-sky-600/20 hover:bg-sky-600/30 text-sky-300 border border-sky-500/40 text-xs font-semibold flex items-center gap-1 cursor-pointer transition"
                                title="Publish your current arrangement as the shared default layout for all users"
                            >
                                <Share2 className="w-3.5 h-3.5" />
                                <span>{savingBlueprint ? "Saving..." : "Share Default"}</span>
                            </button>
                            <button
                                type="button"
                                onClick={handleResetScopeLayout}
                                className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-amber-400 border border-slate-700 cursor-pointer"
                                title="Reset your personal layout for this level"
                            >
                                <RotateCcw className="w-3.5 h-3.5" />
                            </button>
                        </>
                    )}
                </div>
            </div>

            {saveToast && (
                <div className="absolute top-14 right-4 z-40 px-3 py-1.5 rounded-xl bg-emerald-950/95 border border-emerald-600/60 text-emerald-300 text-xs font-semibold shadow-xl flex items-center gap-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>{saveToast}</span>
                </div>
            )}

            {/* Main Interactive SVG Area */}
            <div
                ref={svgWrapRef}
                onPointerDown={handleCanvasPointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerLeave={handlePointerUp}
                className="relative flex-1 min-h-0 w-full cursor-grab active:cursor-grabbing overflow-hidden"
            >
                <svg className="w-full h-full">
                    <defs>
                        <pattern id="atlas-grid" width="36" height="36" patternUnits="userSpaceOnUse">
                            <path d="M 36 0 L 0 0 0 36" fill="none" stroke="rgba(148,163,184,0.06)" strokeWidth="1" />
                        </pattern>
                    </defs>
                    <rect width="100%" height="100%" fill="url(#atlas-grid)" />

                    <g transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}>
                        {/* 1. Render Aggregated Speed-Weighted Edges */}
                        {graph.edges.map((edge) => {
                            const src = nodeById.get(edge.sourceId);
                            const dst = nodeById.get(edge.targetId);
                            if (!src || !dst) return null;

                            const x1 = src.x + src.width / 2;
                            const y1 = src.y + src.height / 2;
                            const x2 = dst.x + dst.width / 2;
                            const y2 = dst.y + dst.height / 2;
                            const mx = (x1 + x2) / 2;
                            const my = (y1 + y2) / 2;

                            const style = SPEED_STROKE[edge.dominantSpeedTier];
                            const strokeColor = edge.hasDown ? "#f43f5e" : style.color;
                            const isSelected = selectedEdge?.id === edge.id;
                            const labelW = Math.max(edge.summaryLabel.length * 6.5 + 16, 48);

                            return (
                                <g
                                    key={edge.id}
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        setSelectedEdge(isSelected ? null : edge);
                                    }}
                                    className="cursor-pointer group"
                                >
                                    {/* Invisible fat hit target for easy clicking */}
                                    <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="transparent" strokeWidth={16} />
                                    <line
                                        x1={x1}
                                        y1={y1}
                                        x2={x2}
                                        y2={y2}
                                        stroke={strokeColor}
                                        strokeWidth={isSelected ? style.width + 2 : style.width}
                                        strokeDasharray={edge.hasL3 ? "8 5" : undefined}
                                        strokeOpacity={isSelected ? 1 : 0.78}
                                    />
                                    {/* Midpoint Speed / Bundle Pill */}
                                    <g transform={`translate(${mx - labelW / 2}, ${my - 11})`}>
                                        <rect
                                            width={labelW}
                                            height={22}
                                            rx={11}
                                            fill={isSelected ? "#0f172a" : "rgba(15, 23, 42, 0.92)"}
                                            stroke={strokeColor}
                                            strokeWidth={isSelected ? 1.8 : 1}
                                        />
                                        <text
                                            x={labelW / 2}
                                            y={14.5}
                                            textAnchor="middle"
                                            fill="#e2e8f0"
                                            fontSize={10}
                                            fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                                            fontWeight="700"
                                        >
                                            {edge.summaryLabel}
                                        </text>
                                    </g>
                                </g>
                            );
                        })}

                        {/* 2. Render Container & Switch Nodes */}
                        {graph.nodes.map((node) => {
                            const isSelected = selectedNodeId === node.id;
                            const isPeer = node.isPeerAnchor;
                            const isRemote = node.isRemoteWan;

                            const isAp = Boolean(node.isAp || node.role === "Access Point");
                            const borderColor = isSelected
                                ? "#38bdf8"
                                : isPeer
                                ? "#475569"
                                : isRemote
                                ? "#0ea5e9"
                                : node.isHub
                                ? "#f59e0b"
                                : node.kind === "switch" && node.unreachableCount > 0
                                ? "#ef4444"
                                : isAp
                                ? "#fb923c"
                                : "#334155";

                            const fillColor = isPeer
                                ? "rgba(15, 23, 42, 0.78)"
                                : isRemote
                                ? "rgba(12, 74, 110, 0.35)"
                                : isAp
                                ? (node.unreachableCount > 0 ? "rgba(69, 10, 10, 0.72)" : "rgba(30, 27, 24, 0.92)")
                                : node.isHub
                                ? "rgba(30, 41, 59, 0.95)"
                                : "rgba(15, 23, 42, 0.92)";

                            return (
                                <g
                                    key={node.id}
                                    data-atlas-node="true"
                                    transform={`translate(${node.x}, ${node.y})`}
                                    onPointerDown={(e) => handleNodePointerDown(e, node)}
                                    onDoubleClick={(e) => {
                                        e.stopPropagation();
                                        if (node.drillTarget) {
                                            handleDrillInto(node.drillTarget);
                                        } else if (node.kind === "switch" && onInspectDevice) {
                                            onInspectDevice(node.label);
                                        }
                                    }}
                                    className={isLocked ? "cursor-pointer" : "cursor-grab active:cursor-grabbing"}
                                >
                                    <rect
                                        width={node.width}
                                        height={node.height}
                                        rx={isAp ? Math.round(node.height / 2) : 14}
                                        fill={fillColor}
                                        stroke={borderColor}
                                        strokeWidth={isSelected ? 2.4 : node.isHub ? 2 : 1.4}
                                        strokeDasharray={isPeer || isRemote ? "6 4" : undefined}
                                    />

                                    <foreignObject width={node.width} height={node.height} className="pointer-events-none">
                                        <div className={`w-full h-full ${isAp ? "px-5 py-2.5" : "p-3"} flex flex-col justify-between text-left select-none`}>
                                            {/* Top row: Icon + Label + Drill/Inspect button */}
                                            <div className="flex items-start justify-between gap-2">
                                                <div className="flex items-center gap-1.5 min-w-0">
                                                    {node.kind === "group" ? (
                                                        node.isRemoteWan
                                                            ? <Globe className="w-4 h-4 text-sky-400 shrink-0" />
                                                            : <Network className="w-4 h-4 text-amber-400 shrink-0" />
                                                    ) : node.kind === "site" ? (
                                                        node.isHub
                                                            ? <Star className="w-4 h-4 text-amber-400 fill-amber-400 shrink-0" />
                                                            : <Building2 className="w-4 h-4 text-blue-400 shrink-0" />
                                                    ) : node.kind === "idf" ? (
                                                        <Layers className="w-4 h-4 text-cyan-400 shrink-0" />
                                                    ) : node.kind === "switch" ? (
                                                        isAp
                                                            ? <Wifi className={`w-4 h-4 shrink-0 ${node.unreachableCount > 0 ? "text-rose-400" : "text-orange-400"}`} />
                                                            : <Server className="w-4 h-4 text-emerald-400 shrink-0" />
                                                    ) : (
                                                        <ExternalLink className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                                                    )}
                                                    <span className="text-xs font-bold text-white font-mono truncate">
                                                        {node.label}
                                                    </span>
                                                </div>

                                                {node.drillTarget && (
                                                    <button
                                                        type="button"
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            handleDrillInto(node.drillTarget);
                                                        }}
                                                        className="pointer-events-auto px-1.5 py-0.5 rounded-md bg-blue-600/25 hover:bg-blue-600/50 text-blue-300 border border-blue-500/40 text-[10px] font-semibold cursor-pointer shrink-0 transition"
                                                        title={isPeer ? `Jump to ${node.label}` : `Double-click or click to drill into ${node.label}`}
                                                    >
                                                        {isPeer ? "Jump" : "Drill ↘"}
                                                    </button>
                                                )}
                                                {!node.drillTarget && node.kind === "switch" && onInspectDevice && (
                                                    <button
                                                        type="button"
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            onInspectDevice(node.label);
                                                        }}
                                                        className="pointer-events-auto px-1.5 py-0.5 rounded-md bg-emerald-600/25 hover:bg-emerald-600/50 text-emerald-300 border border-emerald-500/40 text-[10px] font-semibold cursor-pointer shrink-0 transition"
                                                    >
                                                        Inspect
                                                    </button>
                                                )}
                                            </div>

                                            {/* Subtitle */}
                                            <div className="text-[11px] text-slate-400 truncate font-mono">
                                                {node.sublabel}
                                            </div>

                                            {/* Footer Stats Row */}
                                            {!isPeer && (
                                                <div className="flex items-center justify-between gap-1 text-[10px] font-mono">
                                                    <div className="flex items-center gap-1.5">
                                                        {isAp ? (
                                                            <span className={`font-semibold ${node.unreachableCount > 0 ? "text-rose-400" : "text-emerald-400"}`}>
                                                                {node.unreachableCount > 0 ? "AP • offline" : "AP • online"}
                                                            </span>
                                                        ) : (
                                                            <>
                                                                <span className="text-emerald-400 font-semibold">
                                                                    {node.reachableCount} up
                                                                </span>
                                                                {node.unreachableCount > 0 && (
                                                                    <span className="text-rose-400">
                                                                        {node.unreachableCount} down
                                                                    </span>
                                                                )}
                                                            </>
                                                        )}
                                                        {node.stackSize && (
                                                            <span className="px-1 rounded bg-purple-500/20 text-purple-300 border border-purple-500/30">
                                                                {node.stackSize}x
                                                            </span>
                                                        )}
                                                    </div>
                                                    {node.warningCount > 0 && (
                                                        <span className="flex items-center gap-0.5 text-amber-400" title={`${node.warningCount} hygiene/auth finding(s)`}>
                                                            <AlertTriangle className="w-3 h-3" />
                                                            {node.warningCount}
                                                        </span>
                                                    )}
                                                </div>
                                            )}
                                        </div>
                                    </foreignObject>
                                </g>
                            );
                        })}
                    </g>
                </svg>

                {/* Bottom-Left Speed & Interaction Legend */}
                <div className="absolute bottom-3 left-3 z-20 flex flex-wrap items-center gap-3 px-3 py-1.5 rounded-xl bg-slate-900/90 backdrop-blur-md border border-slate-800 text-[10px] font-mono text-slate-300 pointer-events-none">
                    <span className="flex items-center gap-1"><span className="w-3 h-1 rounded bg-amber-500 inline-block" />100G+</span>
                    <span className="flex items-center gap-1"><span className="w-3 h-1 rounded bg-purple-500 inline-block" />40G</span>
                    <span className="flex items-center gap-1"><span className="w-3 h-1 rounded bg-cyan-500 inline-block" />25G</span>
                    <span className="flex items-center gap-1"><span className="w-3 h-1 rounded bg-blue-500 inline-block" />10G</span>
                    <span className="flex items-center gap-1"><span className="w-3 h-1 rounded bg-emerald-500 inline-block" />1G</span>
                    <span className="text-slate-600">|</span>
                    <span className="text-slate-400 font-sans">Wheel = Zoom • Drag = Move • Double-Click = Drill Down • Click Link = Ports</span>
                </div>

                {/* Right-Hand Clickable Link Bundle Inspector */}
                {selectedEdge && (
                    <div
                        data-stop-atlas-wheel="true"
                        onWheel={(e) => e.stopPropagation()}
                        className="absolute top-3 right-3 bottom-14 z-30 w-96 max-w-[calc(100%-1.5rem)] bg-slate-900/95 backdrop-blur-md border border-slate-700 rounded-2xl shadow-2xl flex flex-col overflow-hidden"
                    >
                        <div className="p-3.5 border-b border-slate-800 bg-slate-950/80 flex items-start justify-between gap-2">
                            <div>
                                <div className="flex items-center gap-1.5 text-xs font-bold text-white">
                                    <Cable className="w-4 h-4 text-cyan-400" />
                                    <span>Link Bundle Details</span>
                                </div>
                                <p className="text-[11px] font-mono text-slate-400 mt-0.5">
                                    {selectedEdge.linkCount} physical link{selectedEdge.linkCount === 1 ? "" : "s"}
                                    {selectedEdge.totalSpeedLabel ? ` • Total ${selectedEdge.totalSpeedLabel}` : ""}
                                </p>
                            </div>
                            <button
                                type="button"
                                onClick={() => setSelectedEdge(null)}
                                className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
                            >
                                <X className="w-4 h-4" />
                            </button>
                        </div>

                        <div className="flex-1 overflow-y-auto custom-scrollbar p-3 space-y-2">
                            {selectedEdge.members.map((m, idx) => (
                                <div key={idx} className="p-2.5 rounded-xl bg-slate-950/80 border border-slate-800 space-y-1.5 text-[11px] font-mono">
                                    <div className="flex items-center justify-between gap-2">
                                        <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                            m.linkType === "L3_ROUTED"
                                                ? "bg-cyan-950 text-cyan-300 border border-cyan-800/60"
                                                : m.linkType === "PORT_CHANNEL"
                                                ? "bg-purple-950 text-purple-300 border border-purple-800/60"
                                                : "bg-emerald-950 text-emerald-300 border border-emerald-800/60"
                                        }`}>
                                            {m.linkType.replace("_", " ")}
                                        </span>
                                        <span className="text-amber-300 font-bold">{m.speedLabel || "—"}</span>
                                    </div>
                                    <div className="flex items-center justify-between gap-1 text-slate-200">
                                        <button
                                            type="button"
                                            onClick={() => onInspectDevice && onInspectDevice(m.sourceDevice)}
                                            className="hover:text-blue-300 underline decoration-slate-700 cursor-pointer truncate"
                                        >
                                            {m.sourceDevice}
                                        </button>
                                        <span className="text-cyan-400 shrink-0">{m.sourceInterface}</span>
                                    </div>
                                    <div className="flex items-center justify-between gap-1 text-slate-200">
                                        <button
                                            type="button"
                                            onClick={() => onInspectDevice && onInspectDevice(m.targetDevice)}
                                            className="hover:text-blue-300 underline decoration-slate-700 cursor-pointer truncate"
                                        >
                                            {m.targetDevice}
                                        </button>
                                        <span className="text-emerald-400 shrink-0">{m.targetInterface}</span>
                                    </div>
                                    {(m.sourceIp || m.targetIp) && (
                                        <div className="text-[10px] text-slate-500">
                                            {m.sourceIp || "—"} ↔ {m.targetIp || "—"}
                                        </div>
                                    )}
                                </div>
                            ))}
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
}
