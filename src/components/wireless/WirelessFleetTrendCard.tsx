"use client";

import React, { useState } from "react";
import { TrendingUp, ChevronDown, ChevronUp } from "lucide-react";

interface TrendPoint {
    timestamp: string;
    activeClients: number;
    uniqueClients24h: number;
    activeAps: number;
    avgAssocPerAp: number;
    ciscoClients: number;
    arubaClients: number;
    merakiClients: number;
    avgRssi: number | null;
    weakClients: number;
}

interface FleetStats {
    sampleCount: number;
    activeClients: { peak: number; peakAt: string | null; avg: number; min: number };
    uniqueClients24h: { peak: number; peakAt: string | null; avg: number; min: number };
    activeAps: { peak: number; peakAt: string | null; avg: number; min: number };
    apAssociations?: {
        avgPerAp: number;
        peakAvgPerAp: number;
        peakAvgPerApAt: string | null;
        minAvgPerAp: number;
        busiestApPeak: number;
        busiestApName: string | null;
        busiestApAt: string | null;
    };
    avgRssi: { avg: number | null; worst: number | null };
    weakClients: { peak: number; avg: number };
    byVendor: {
        cisco: { peakClients: number; avgClients: number; peakAps: number; avgAps: number };
        aruba: { peakClients: number; avgClients: number; peakAps: number; avgAps: number };
        meraki: { peakClients: number; avgClients: number; peakAps: number; avgAps: number };
    };
}

function formatShortTs(iso?: string | null) {
    if (!iso) return "";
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

export function WirelessFleetTrendCard({
    fleetStats,
    trend,
    windowLabel
}: {
    fleetStats?: FleetStats | null;
    trend?: TrendPoint[];
    windowLabel: string;
}) {
    const [mode, setMode] = useState<"activeClients" | "uniqueClients24h" | "activeAps" | "avgAssocPerAp" | "vendors">("activeClients");
    const [collapsed, setCollapsed] = useState(false);

    const pts = Array.isArray(trend) ? trend : [];

    const W = 920;
    const H = 160;
    const padX = 46;
    const padY = 16;

    const getSeriesValues = () => {
        if (mode === "vendors") {
            return pts.flatMap(p => [p.ciscoClients, p.arubaClients, p.merakiClients]);
        }
        return pts.map(p => p[mode]);
    };

    const vals = getSeriesValues();
    const rawMax = vals.length ? Math.max(...vals) : 100;
    const rawMin = vals.length ? Math.min(...vals) : 0;
    const maxVal = Math.max(rawMax * 1.08, rawMax + 5, 10);
    const minVal = mode === "vendors" ? 0 : Math.max(0, Math.floor(rawMin * 0.85));
    const span = Math.max(1, maxVal - minVal);

    const xFor = (i: number) =>
        pts.length <= 1 ? W / 2 : padX + (i / (pts.length - 1)) * (W - padX * 2);
    const yFor = (v: number) =>
        H - padY - ((v - minVal) / span) * (H - padY * 2);

    const buildPath = (getter: (p: TrendPoint) => number) =>
        pts.map((p, i) => `${i === 0 ? "M" : "L"} ${xFor(i).toFixed(1)} ${yFor(getter(p)).toFixed(1)}`).join(" ");

    const buildArea = (getter: (p: TrendPoint) => number) => {
        if (pts.length < 2) return "";
        const line = buildPath(getter);
        return `${line} L ${xFor(pts.length - 1).toFixed(1)} ${(H - padY).toFixed(1)} L ${xFor(0).toFixed(1)} ${(H - padY).toFixed(1)} Z`;
    };

    const activeMetric =
        mode === "activeClients"
            ? { label: "Active Clients", color: "#34d399", stats: fleetStats?.activeClients }
            : mode === "uniqueClients24h"
            ? { label: "Unique Clients (24h)", color: "#38bdf8", stats: fleetStats?.uniqueClients24h }
            : mode === "activeAps"
            ? { label: "Active APs", color: "#22d3ee", stats: fleetStats?.activeAps }
            : mode === "avgAssocPerAp"
            ? {
                label: "Avg Associations / AP",
                color: "#c084fc",
                stats: fleetStats?.apAssociations
                    ? {
                        peak: fleetStats.apAssociations.peakAvgPerAp,
                        peakAt: fleetStats.apAssociations.peakAvgPerApAt,
                        avg: fleetStats.apAssociations.avgPerAp,
                        min: fleetStats.apAssociations.minAvgPerAp
                    }
                    : null
            }
            : { label: "Clients by Vendor", color: "#38bdf8", stats: null };

    return (
        <div className="rounded-2xl bg-slate-900/70 border border-slate-800 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                    <TrendingUp className="w-4 h-4 text-emerald-400" />
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                        Peak &amp; Average Capacity Trend ({windowLabel})
                    </h3>
                    {fleetStats && (
                        <span className="text-[10px] font-mono text-slate-500">
                            • {fleetStats.sampleCount} snapshots (30m cadence)
                        </span>
                    )}
                </div>

                <div className="flex items-center gap-2 flex-wrap">
                    <div className="flex items-center bg-slate-950 p-0.5 rounded-xl border border-slate-800 text-[11px]">
                        {([
                            { id: "activeClients", label: "Active Clients" },
                            { id: "uniqueClients24h", label: "Unique (24h)" },
                            { id: "activeAps", label: "Active APs" },
                            { id: "avgAssocPerAp", label: "Assoc / AP" },
                            { id: "vendors", label: "By Vendor" }
                        ] as const).map(tab => (
                            <button
                                key={tab.id}
                                type="button"
                                onClick={() => setMode(tab.id)}
                                className={`px-2.5 py-1 rounded-lg font-semibold transition cursor-pointer ${
                                    mode === tab.id ? "bg-sky-600 text-white" : "text-slate-400 hover:text-white"
                                }`}
                            >
                                {tab.label}
                            </button>
                        ))}
                    </div>

                    <button
                        type="button"
                        onClick={() => setCollapsed(c => !c)}
                        className="p-1.5 rounded-lg bg-slate-950 border border-slate-800 text-slate-400 hover:text-white cursor-pointer"
                        title={collapsed ? "Expand trend chart" : "Collapse trend chart"}
                    >
                        {collapsed ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
                    </button>
                </div>
            </div>

            {!collapsed && (
                <>
                    {/* Peak / Avg / Min Stat Bar */}
                    {fleetStats && mode !== "vendors" && activeMetric.stats && (
                        <div className="flex flex-wrap items-center gap-4 text-xs font-mono">
                            <div className="flex items-center gap-1.5">
                                <span className="text-[10px] font-sans uppercase text-slate-500">Peak:</span>
                                <span className="text-emerald-300 font-bold">{activeMetric.stats.peak.toLocaleString()}</span>
                                {activeMetric.stats.peakAt && (
                                    <span className="text-[10px] text-slate-500">({formatShortTs(activeMetric.stats.peakAt)})</span>
                                )}
                            </div>
                            <div className="flex items-center gap-1.5">
                                <span className="text-[10px] font-sans uppercase text-slate-500">Avg:</span>
                                <span className="text-sky-300 font-bold">{activeMetric.stats.avg.toLocaleString()}</span>
                            </div>
                            <div className="flex items-center gap-1.5">
                                <span className="text-[10px] font-sans uppercase text-slate-500">Low:</span>
                                <span className="text-slate-300">{activeMetric.stats.min.toLocaleString()}</span>
                            </div>
                            {mode === "avgAssocPerAp" && fleetStats.apAssociations?.busiestApName && (
                                <div className="flex items-center gap-1.5">
                                    <span className="text-[10px] font-sans uppercase text-slate-500">Busiest AP Peak:</span>
                                    <span className="text-amber-300 font-bold">{fleetStats.apAssociations.busiestApPeak}</span>
                                    <span className="text-[10px] text-slate-400">on {fleetStats.apAssociations.busiestApName}</span>
                                </div>
                            )}
                            {fleetStats.avgRssi.avg !== null && (
                                <div className="flex items-center gap-1.5 ml-auto">
                                    <span className="text-[10px] font-sans uppercase text-slate-500">Fleet Avg RF:</span>
                                    <span className="text-cyan-300 font-bold">{fleetStats.avgRssi.avg} dBm</span>
                                    <span className="text-[10px] text-slate-500">
                                        (Weak avg {fleetStats.weakClients.avg.toLocaleString()} / peak {fleetStats.weakClients.peak.toLocaleString()})
                                    </span>
                                </div>
                            )}
                        </div>
                    )}

                    {fleetStats && mode === "vendors" && (
                        <div className="flex flex-wrap items-center gap-5 text-xs font-mono">
                            <span className="text-sky-300">
                                Cisco: <strong>Peak {fleetStats.byVendor.cisco.peakClients.toLocaleString()}</strong> / Avg {fleetStats.byVendor.cisco.avgClients.toLocaleString()}
                            </span>
                            <span className="text-orange-300">
                                Aruba: <strong>Peak {fleetStats.byVendor.aruba.peakClients.toLocaleString()}</strong> / Avg {fleetStats.byVendor.aruba.avgClients.toLocaleString()}
                            </span>
                            <span className="text-emerald-300">
                                Meraki: <strong>Peak {fleetStats.byVendor.meraki.peakClients.toLocaleString()}</strong> / Avg {fleetStats.byVendor.meraki.avgClients.toLocaleString()}
                            </span>
                        </div>
                    )}

                    {/* Chart */}
                    {pts.length < 2 ? (
                        <div className="h-32 rounded-xl bg-slate-950/80 border border-slate-800/80 flex flex-col items-center justify-center text-xs text-slate-400 gap-1">
                            <span>
                                {pts.length === 1
                                    ? `1 telemetry snapshot recorded (${pts[0].activeClients.toLocaleString()} clients, ${pts[0].activeAps.toLocaleString()} APs) — trendline appears after the next 30-minute sync.`
                                    : "Collecting 30-minute wireless telemetry snapshots — Peak & Average trendlines will populate automatically after 2+ syncs."}
                            </span>
                        </div>
                    ) : (
                        <div className="rounded-xl bg-slate-950/90 border border-slate-800 p-2">
                            <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-36 overflow-visible">
                                {/* Horizontal grid lines */}
                                {[0, 0.5, 1].map((frac, idx) => {
                                    const v = Math.round(minVal + span * frac);
                                    const y = yFor(v);
                                    return (
                                        <g key={idx}>
                                            <line x1={padX} y1={y} x2={W - padX} y2={y} stroke="#1e293b" strokeWidth="1" />
                                            <text x={padX - 6} y={y + 3} textAnchor="end" fill="#64748b" fontSize="9" fontFamily="monospace">
                                                {v.toLocaleString()}
                                            </text>
                                        </g>
                                    );
                                })}

                                {/* Average dashed line */}
                                {mode !== "vendors" && activeMetric.stats && (
                                    <>
                                        <line
                                            x1={padX}
                                            y1={yFor(activeMetric.stats.avg)}
                                            x2={W - padX}
                                            y2={yFor(activeMetric.stats.avg)}
                                            stroke="#38bdf8"
                                            strokeOpacity="0.45"
                                            strokeDasharray="4 4"
                                            strokeWidth="1.2"
                                        />
                                        <text
                                            x={W - padX + 4}
                                            y={yFor(activeMetric.stats.avg) + 3}
                                            fill="#38bdf8"
                                            fontSize="9"
                                            fontFamily="monospace"
                                        >
                                            Avg
                                        </text>
                                    </>
                                )}

                                {mode === "vendors" ? (
                                    <>
                                        <path d={buildPath(p => p.ciscoClients)} fill="none" stroke="#38bdf8" strokeWidth="2" strokeLinejoin="round" />
                                        <path d={buildPath(p => p.arubaClients)} fill="none" stroke="#fb923c" strokeWidth="2" strokeLinejoin="round" />
                                        <path d={buildPath(p => p.merakiClients)} fill="none" stroke="#34d399" strokeWidth="2" strokeLinejoin="round" />
                                    </>
                                ) : (
                                    <>
                                        <path d={buildArea(p => p[mode])} fill={activeMetric.color} fillOpacity="0.12" />
                                        <path d={buildPath(p => p[mode])} fill="none" stroke={activeMetric.color} strokeWidth="2" strokeLinejoin="round" />
                                        {pts.map((p, i) => (
                                            <circle key={i} cx={xFor(i)} cy={yFor(p[mode])} r="2.6" fill={activeMetric.color} stroke="#0f172a" strokeWidth="1">
                                                <title>{`${formatShortTs(p.timestamp)} • ${activeMetric.label}: ${p[mode].toLocaleString()}`}</title>
                                            </circle>
                                        ))}
                                    </>
                                )}
                            </svg>
                            <div className="flex justify-between text-[10px] font-mono text-slate-500 px-10 mt-1">
                                <span>{formatShortTs(pts[0]?.timestamp)}</span>
                                <span>{formatShortTs(pts[Math.floor(pts.length / 2)]?.timestamp)}</span>
                                <span>{formatShortTs(pts[pts.length - 1]?.timestamp)}</span>
                            </div>
                        </div>
                    )}
                </>
            )}
        </div>
    );
}
