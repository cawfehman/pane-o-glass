"use client";

import React, { useEffect, useState, useRef } from "react";
import Link from "next/link";
import {
    X,
    Wifi,
    Signal,
    Server,
    ShieldCheck,
    ShieldAlert,
    User,
    Cpu,
    Loader2,
    ExternalLink,
    AlertTriangle,
    Radio,
    Activity,
    RefreshCw
} from "lucide-react";

export interface EntityDrawerTarget {
    ip?: string | null;
    mac?: string | null;
    ap?: string | null;
    label?: string | null;
}

const hoverPreviewCache = new Map<string, any>();

function formatShortTime(iso?: string | null) {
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

function getGradeBadge(grade?: string) {
    switch (grade) {
        case "EXCELLENT":
            return "bg-emerald-500/20 text-emerald-300 border-emerald-500/40";
        case "GOOD":
            return "bg-sky-500/20 text-sky-300 border-sky-500/40";
        case "FAIR":
            return "bg-amber-500/20 text-amber-300 border-amber-500/40";
        case "POOR":
            return "bg-rose-500/20 text-rose-300 border-rose-500/40";
        default:
            return "bg-slate-800 text-slate-400 border-slate-700";
    }
}

function RfSparkline({ timeline }: { timeline: Array<{ seenAt: string; rssi: number | null; apName: string }> }) {
    // Chronological oldest -> newest, only points with RSSI
    const pts = [...timeline].reverse().filter(p => typeof p.rssi === "number");
    if (pts.length < 2) {
        return (
            <div className="h-20 rounded-xl bg-slate-950/80 border border-slate-800/80 flex items-center justify-center text-[11px] text-slate-500">
                {pts.length === 1
                    ? `1 RF sample recorded (${pts[0].rssi} dBm) — trend line appears after 2+ samples`
                    : "No RSSI samples recorded yet for this endpoint"}
            </div>
        );
    }

    const W = 440;
    const H = 84;
    const padX = 10;
    const padY = 10;
    const minVal = -90;
    const maxVal = -35;
    const yFor = (rssi: number) => {
        const clamped = Math.max(minVal, Math.min(maxVal, rssi));
        const pct = (clamped - minVal) / (maxVal - minVal);
        return H - padY - pct * (H - padY * 2);
    };
    const xFor = (i: number) => padX + (i / (pts.length - 1)) * (W - padX * 2);

    const pathD = pts.map((p, i) => `${i === 0 ? "M" : "L"} ${xFor(i).toFixed(1)} ${yFor(p.rssi!).toFixed(1)}`).join(" ");
    const yGood = yFor(-65);
    const yWeak = yFor(-72);

    return (
        <div className="rounded-xl bg-slate-950/90 border border-slate-800 p-2">
            <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-20 overflow-visible">
                {/* -65 dBm Good reference line */}
                <line x1={padX} y1={yGood} x2={W - padX} y2={yGood} stroke="#10b981" strokeOpacity="0.3" strokeDasharray="3 3" strokeWidth="1" />
                <text x={W - padX} y={yGood - 2} textAnchor="end" fill="#34d399" fontSize="8" opacity="0.75">-65 dBm</text>

                {/* -72 dBm Weak reference line */}
                <line x1={padX} y1={yWeak} x2={W - padX} y2={yWeak} stroke="#f43f5e" strokeOpacity="0.35" strokeDasharray="3 3" strokeWidth="1" />
                <text x={W - padX} y={yWeak + 9} textAnchor="end" fill="#fb7185" fontSize="8" opacity="0.75">-72 dBm</text>

                {/* Signal polyline */}
                <path d={pathD} fill="none" stroke="#38bdf8" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />

                {/* Data points */}
                {pts.map((p, i) => {
                    const color = p.rssi! >= -65 ? "#34d399" : p.rssi! >= -72 ? "#fbbf24" : "#fb7185";
                    return (
                        <circle key={i} cx={xFor(i)} cy={yFor(p.rssi!)} r="3" fill={color} stroke="#0f172a" strokeWidth="1">
                            <title>{`${formatShortTime(p.seenAt)} • ${p.rssi} dBm • ${p.apName}`}</title>
                        </circle>
                    );
                })}
            </svg>
        </div>
    );
}

/**
 * Situational hover preview + click-to-open trigger for any IP or MAC address.
 * Hover loads instant PostgreSQL context (~25ms, no ISE load); clicking opens the full expandable drawer.
 */
export function EntityHoverTrigger({
    ip,
    mac,
    ap,
    children,
    onOpenDrawer
}: {
    ip?: string | null;
    mac?: string | null;
    ap?: string | null;
    children: React.ReactNode;
    onOpenDrawer: (target: EntityDrawerTarget) => void;
}) {
    const [hovered, setHovered] = useState(false);
    const [preview, setPreview] = useState<any>(null);
    const [loadingPreview, setLoadingPreview] = useState(false);
    const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const cacheKey = `${mac || ""}|${ip || ""}|${ap || ""}`;

    const handleMouseEnter = () => {
        if (timerRef.current) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(async () => {
            setHovered(true);
            if (hoverPreviewCache.has(cacheKey)) {
                setPreview(hoverPreviewCache.get(cacheKey));
                return;
            }
            setLoadingPreview(true);
            try {
                const params = new URLSearchParams();
                if (mac && mac !== "—") params.set("mac", mac);
                if (ip && ip !== "—") params.set("ip", ip);
                if (ap) params.set("ap", ap);
                const res = await fetch(`/api/enrichment/entity?${params.toString()}`);
                if (res.ok) {
                    const json = await res.json();
                    hoverPreviewCache.set(cacheKey, json);
                    setPreview(json);
                }
            } catch {
                // Silent preview failure
            } finally {
                setLoadingPreview(false);
            }
        }, 350);
    };

    const handleMouseLeave = () => {
        if (timerRef.current) clearTimeout(timerRef.current);
        setHovered(false);
    };

    return (
        <div
            className="relative inline-block"
            onMouseEnter={handleMouseEnter}
            onMouseLeave={handleMouseLeave}
        >
            <button
                type="button"
                onClick={(e) => {
                    e.stopPropagation();
                    setHovered(false);
                    onOpenDrawer({ ip, mac, ap });
                }}
                className="text-left group cursor-pointer focus:outline-none"
                title="Hover for quick context • Click to open full ISE & 30-day RF drawer"
            >
                {children}
            </button>

            {hovered && (
                <div
                    className="absolute left-0 top-full mt-1.5 z-50 w-72 p-3 rounded-xl bg-slate-900/95 border border-slate-700 shadow-2xl backdrop-blur-md text-xs font-sans pointer-events-none"
                    style={{ minWidth: "17rem" }}
                >
                    <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-slate-800">
                        <span className="font-mono font-bold text-white truncate">{ip || mac}</span>
                        {preview?.wirelessExperience?.grade && preview.wirelessExperience.grade !== "NO_RF_DATA" && (
                            <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold border ${getGradeBadge(preview.wirelessExperience.grade)}`}>
                                {preview.wirelessExperience.grade}
                            </span>
                        )}
                    </div>
                    {loadingPreview ? (
                        <div className="py-3 flex items-center gap-2 text-[11px] text-slate-400">
                            <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-400" />
                            <span>Loading endpoint context...</span>
                        </div>
                    ) : preview ? (
                        <div className="mt-2 space-y-1.5 text-[11px]">
                            {preview.canonicalMac && (
                                <div className="flex justify-between gap-2">
                                    <span className="text-slate-500">MAC</span>
                                    <span className="font-mono text-slate-200">{preview.canonicalMac}</span>
                                </div>
                            )}
                            {preview.latest?.subnetCidr && (
                                <div className="flex justify-between gap-2">
                                    <span className="text-slate-500">Subnet</span>
                                    <span className="font-mono text-cyan-300">{preview.latest.subnetCidr}</span>
                                </div>
                            )}
                            {preview.apUpstream && (
                                <div className="flex justify-between gap-2">
                                    <span className="text-slate-500">AP Switch</span>
                                    <span className="font-mono text-sky-300 truncate">{preview.apUpstream.switchHostname}:{preview.apUpstream.switchPort}</span>
                                </div>
                            )}
                            {preview.wirelessExperience?.avgRssi !== null && preview.wirelessExperience?.avgRssi !== undefined && (
                                <div className="flex justify-between gap-2">
                                    <span className="text-slate-500">30d Avg RF</span>
                                    <span className="font-mono text-emerald-300">
                                        {preview.wirelessExperience.avgRssi} dBm ({preview.wirelessExperience.uniqueAps} APs)
                                    </span>
                                </div>
                            )}
                            <div className="pt-1.5 border-t border-slate-800 text-[10px] text-sky-400 font-semibold">
                                Click for ISE Identity, Live RSSI &amp; 30d RF Drawer →
                            </div>
                        </div>
                    ) : (
                        <div className="py-2 text-[11px] text-slate-400">Click to inspect endpoint context</div>
                    )}
                </div>
            )}
        </div>
    );
}

/**
 * Expandable Slide-Over Entity Enrichment Drawer:
 * - Cisco ISE Identity & Device Profile (lazy fetched on open)
 * - MAC-Pinned 30-Day Historical Wireless Experience + RF Sparkline
 * - Live SNMP / Meraki Signal Probe
 * - Physical Attachment (AP -> Upstream Switchport or Wired Switchport)
 */
export function EntityEnrichmentDrawer({
    target,
    onClose
}: {
    target: EntityDrawerTarget | null;
    onClose: () => void;
}) {
    const [loading, setLoading] = useState(false);
    const [liveLoading, setLiveLoading] = useState(false);
    const [data, setData] = useState<any>(null);
    const [liveRf, setLiveRf] = useState<any>(null);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        if (!target) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") onClose();
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [target, onClose]);

    useEffect(() => {
        if (!target) {
            setData(null);
            setLiveRf(null);
            return;
        }
        let cancelled = false;
        const load = async () => {
            setLoading(true);
            setError(null);
            setLiveRf(null);
            try {
                const params = new URLSearchParams({ includeIse: "1" });
                if (target.mac && target.mac !== "—") params.set("mac", target.mac);
                if (target.ip && target.ip !== "—") params.set("ip", target.ip);
                if (target.ap) params.set("ap", target.ap);
                const res = await fetch(`/api/enrichment/entity?${params.toString()}`);
                const json = await res.json();
                if (!res.ok) throw new Error(json.error || "Failed to load endpoint details");
                if (!cancelled) setData(json);
            } catch (err: any) {
                if (!cancelled) setError(err.message || "Failed to load endpoint details");
            } finally {
                if (!cancelled) setLoading(false);
            }
        };
        load();
        return () => { cancelled = true; };
    }, [target]);

    const runLiveProbe = async () => {
        const mac = data?.canonicalMac || target?.mac;
        if (!mac || mac === "—") return;
        setLiveLoading(true);
        try {
            const params = new URLSearchParams({ mac, includeLiveRf: "1" });
            const res = await fetch(`/api/enrichment/entity?${params.toString()}`);
            const json = await res.json();
            setLiveRf(json.liveRf || { found: false });
        } catch {
            setLiveRf({ found: false });
        } finally {
            setLiveLoading(false);
        }
    };

    if (!target) return null;

    const exp = data?.wirelessExperience;
    const ise = data?.ise;
    const apUp = data?.apUpstream;
    const latest = data?.latest;
    const lookupKey = data?.canonicalMac || target.mac || target.ip || "";

    return (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-xs" onClick={onClose}>
            <div
                className="w-full max-w-xl h-full bg-slate-900 border-l border-slate-700 shadow-2xl flex flex-col overflow-hidden"
                onClick={(e) => e.stopPropagation()}
            >
                {/* Header */}
                <div className="p-4 border-b border-slate-800 bg-slate-950/90 flex items-start justify-between gap-3 shrink-0">
                    <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                            <Cpu className="w-4 h-4 text-sky-400 shrink-0" />
                            <h3 className="text-sm font-bold text-white font-mono truncate">
                                {latest?.ipAddress || target.ip || data?.canonicalMac || target.mac}
                            </h3>
                            {data?.canonicalMac && (
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-sky-500/15 text-sky-300 border border-sky-500/35">
                                    MAC-Pinned: {data.canonicalMac}
                                </span>
                            )}
                        </div>
                        <p className="text-[11px] text-slate-400 mt-1">
                            Cross-platform identity, physical switch attachment, and 30-day wireless experience
                        </p>
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer shrink-0"
                        aria-label="Close drawer"
                    >
                        <X className="w-4 h-4" />
                    </button>
                </div>

                {/* Body */}
                <div className="flex-1 overflow-y-auto custom-scrollbar p-4 space-y-4">
                    {loading ? (
                        <div className="py-16 flex flex-col items-center gap-2 text-xs text-slate-400">
                            <Loader2 className="w-6 h-6 animate-spin text-sky-400" />
                            <span>Enriching from Cisco ISE, IPAM, and Network Topology...</span>
                        </div>
                    ) : error ? (
                        <div className="p-3 rounded-xl bg-rose-950/60 border border-rose-800 text-xs text-rose-300">{error}</div>
                    ) : (
                        <>
                            {/* Shared IP / DHCP Churn notice */}
                            {data?.sharedIpWarning && (
                                <div className="p-2.5 rounded-xl bg-amber-950/50 border border-amber-700/60 text-[11px] text-amber-200 flex items-start gap-2">
                                    <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                                    <span>
                                        This IP was used by <strong>{data.sharedIpWarning.length}</strong> distinct MACs over 30 days. History below is strictly pinned to endpoint MAC <code className="font-mono text-amber-100">{data.canonicalMac}</code>.
                                    </span>
                                </div>
                            )}

                            {/* 1. Cisco ISE Identity & Device Profile */}
                            <div className="p-3.5 rounded-2xl bg-slate-950/80 border border-slate-800 space-y-2.5">
                                <div className="flex items-center justify-between">
                                    <h4 className="text-[11px] font-bold uppercase tracking-wider text-slate-300 flex items-center gap-1.5">
                                        <User className="w-3.5 h-3.5 text-indigo-400" />
                                        Cisco ISE Identity &amp; Device Profile
                                    </h4>
                                    <div className="flex items-center gap-1.5 flex-wrap">
                                        {ise?.found && ise.isLegacyTls && (
                                            <span
                                                className="px-2 py-0.5 rounded-full text-[10px] font-bold border flex items-center gap-1 bg-rose-500/20 text-rose-200 border-rose-500/50"
                                                title="This endpoint authenticated over EAP using a deprecated TLS version (< 1.2)"
                                            >
                                                <AlertTriangle className="w-3 h-3 text-rose-400" />
                                                Legacy {ise.tlsVersion || "TLS < 1.2"}
                                            </span>
                                        )}
                                        {ise?.found && (
                                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border flex items-center gap-1 ${
                                                ise.authStatus === "PASSED"
                                                    ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/35"
                                                    : "bg-rose-500/15 text-rose-300 border-rose-500/35"
                                            }`}>
                                                {ise.authStatus === "PASSED" ? <ShieldCheck className="w-3 h-3" /> : <ShieldAlert className="w-3 h-3" />}
                                                {ise.authStatus}
                                            </span>
                                        )}
                                    </div>
                                </div>
                                {ise?.found ? (
                                    <div className="grid grid-cols-2 gap-2 text-xs font-mono">
                                        <div className="p-2 rounded-lg bg-slate-900/90 border border-slate-800/80">
                                            <div className="text-[10px] text-slate-500 font-sans">Username / Identity</div>
                                            <div className="text-white font-bold truncate">{ise.userName || "MAC Auth / Host"}</div>
                                        </div>
                                        <div className="p-2 rounded-lg bg-slate-900/90 border border-slate-800/80">
                                            <div className="text-[10px] text-slate-500 font-sans">Endpoint Profile</div>
                                            <div className="text-indigo-300 font-semibold truncate">{ise.endpointProfile || "Unknown"}</div>
                                        </div>
                                        {(ise.hardwareManufacturer || ise.hardwareModel || ise.osVersion) && (
                                            <div className="p-2 rounded-lg bg-slate-900/90 border border-slate-800/80 col-span-2">
                                                <div className="text-[10px] text-slate-500 font-sans">Hardware / OS</div>
                                                <div className="text-slate-200 truncate">
                                                    {[ise.hardwareManufacturer, ise.hardwareModel, ise.osVersion].filter(Boolean).join(" • ")}
                                                </div>
                                            </div>
                                        )}
                                        {ise.tlsVersion && (
                                            <div className={`p-2 rounded-lg border col-span-2 ${
                                                ise.isLegacyTls
                                                    ? "bg-rose-950/50 border-rose-700/60"
                                                    : "bg-slate-900/90 border-slate-800/80"
                                            }`}>
                                                <div className={`text-[10px] font-sans flex items-center justify-between ${
                                                    ise.isLegacyTls ? "text-rose-300 font-semibold" : "text-slate-500"
                                                }`}>
                                                    <span>EAP TLS Protocol</span>
                                                    {ise.isLegacyTls && <span className="uppercase tracking-wider">Deprecated (&lt; TLS 1.2)</span>}
                                                </div>
                                                <div className={`truncate mt-0.5 ${ise.isLegacyTls ? "text-rose-200 font-bold" : "text-slate-200"}`}>
                                                    {ise.tlsVersion}
                                                    {ise.tlsCipher ? ` • ${ise.tlsCipher}` : ""}
                                                    {ise.eapTunnel ? ` (${ise.eapTunnel})` : ""}
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                ) : (
                                    <div className="text-xs text-slate-500">
                                        No active Cisco ISE session found for this endpoint (may be guest, Aruba/Meraki-local, or currently offline).
                                    </div>
                                )}
                            </div>

                            {/* 2. Physical Attachment (AP -> Upstream Switchport / Wired Port) */}
                            <div className="p-3.5 rounded-2xl bg-slate-950/80 border border-slate-800 space-y-2.5">
                                <h4 className="text-[11px] font-bold uppercase tracking-wider text-slate-300 flex items-center gap-1.5">
                                    <Server className="w-3.5 h-3.5 text-cyan-400" />
                                    Physical Network Attachment
                                </h4>
                                <div className="grid grid-cols-2 gap-2 text-xs font-mono">
                                    <div className="p-2 rounded-lg bg-slate-900/90 border border-slate-800/80">
                                        <div className="text-[10px] text-slate-500 font-sans">Subnet / VLAN</div>
                                        <div className="text-cyan-300 font-bold">{latest?.subnetCidr || "—"}</div>
                                        <div className="text-[10px] text-slate-400">{latest?.vlanId ? `VLAN ${latest.vlanId}` : "—"}</div>
                                    </div>
                                    <div className="p-2 rounded-lg bg-slate-900/90 border border-slate-800/80">
                                        <div className="text-[10px] text-slate-500 font-sans">Site / Closet</div>
                                        <div className="text-white font-bold">{latest?.site || apUp?.site || "—"}</div>
                                        <div className="text-[10px] text-slate-400">IDF: {latest?.idf || apUp?.idf || "—"}</div>
                                    </div>
                                    {apUp && (
                                        <div className="p-2 rounded-lg bg-sky-950/40 border border-sky-800/60 col-span-2">
                                            <div className="text-[10px] text-sky-300 font-sans flex items-center gap-1">
                                                <Radio className="w-3 h-3" />
                                                Access Point Upstream Switch &amp; Port (CDP)
                                            </div>
                                            <div className="text-white font-bold mt-0.5">
                                                {apUp.apName} → {apUp.switchHostname} ({apUp.switchPort})
                                            </div>
                                            <div className="text-[10px] text-slate-400">{apUp.switchIp}{apUp.platform ? ` • ${apUp.platform}` : ""}</div>
                                        </div>
                                    )}
                                    {!apUp && data?.wiredAttachment && (
                                        <div className="p-2 rounded-lg bg-slate-900/90 border border-slate-800/80 col-span-2">
                                            <div className="text-[10px] text-slate-500 font-sans">Wired Switch &amp; Port</div>
                                            <div className="text-white font-bold">
                                                {data.wiredAttachment.switchHostname} ({data.wiredAttachment.switchPort})
                                            </div>
                                        </div>
                                    )}
                                </div>
                            </div>

                            {/* 3. Historical Wireless Experience (MAC-Pinned 30-Day RF) */}
                            {exp && exp.totalSightings > 0 && (
                                <div className="p-3.5 rounded-2xl bg-slate-950/80 border border-slate-800 space-y-3">
                                    <div className="flex items-center justify-between gap-2">
                                        <h4 className="text-[11px] font-bold uppercase tracking-wider text-slate-300 flex items-center gap-1.5">
                                            <Activity className="w-3.5 h-3.5 text-emerald-400" />
                                            30-Day Wireless Experience
                                        </h4>
                                        <div className="flex items-center gap-2">
                                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${getGradeBadge(exp.grade)}`}>
                                                {exp.grade.replace("_", " ")}
                                            </span>
                                            <button
                                                type="button"
                                                onClick={runLiveProbe}
                                                disabled={liveLoading}
                                                className="px-2 py-0.5 rounded-lg bg-sky-950 hover:bg-sky-900 text-sky-300 border border-sky-700/60 text-[10px] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                                            >
                                                <RefreshCw className={`w-3 h-3 ${liveLoading ? "animate-spin" : ""}`} />
                                                <span>Live Probe</span>
                                            </button>
                                        </div>
                                    </div>

                                    {liveRf && (
                                        <div className="p-2.5 rounded-xl bg-sky-950/40 border border-sky-700/60 text-xs font-mono">
                                            {liveRf.found ? (
                                                <div className="flex items-center justify-between gap-2 flex-wrap">
                                                    <span className="text-emerald-300 font-bold flex items-center gap-1">
                                                        <Signal className="w-3.5 h-3.5" />
                                                        LIVE: {liveRf.rssi !== undefined ? `${liveRf.rssi} dBm` : "—"}
                                                        {liveRf.snr !== undefined ? ` / ${liveRf.snr} dB` : ""}
                                                    </span>
                                                    <span className="text-[11px] text-slate-300">
                                                        {liveRf.apName || liveRf.wlcName} • {liveRf.status || "Associated"}
                                                    </span>
                                                </div>
                                            ) : (
                                                <span className="text-slate-400">Live probe: endpoint not currently associated on Cisco/Aruba/Meraki.</span>
                                            )}
                                        </div>
                                    )}

                                    <div className="grid grid-cols-4 gap-2 text-center font-mono">
                                        <div className="p-2 rounded-lg bg-slate-900/90 border border-slate-800/80">
                                            <div className="text-[9px] text-slate-500 font-sans">Avg RSSI</div>
                                            <div className="text-xs font-bold text-white">{exp.avgRssi !== null ? `${exp.avgRssi} dBm` : "—"}</div>
                                        </div>
                                        <div className="p-2 rounded-lg bg-slate-900/90 border border-slate-800/80">
                                            <div className="text-[9px] text-slate-500 font-sans">Min / Max</div>
                                            <div className="text-xs font-bold text-slate-200">
                                                {exp.minRssi !== null ? `${exp.minRssi}/${exp.maxRssi}` : "—"}
                                            </div>
                                        </div>
                                        <div className="p-2 rounded-lg bg-slate-900/90 border border-slate-800/80">
                                            <div className="text-[9px] text-slate-500 font-sans">Weak %</div>
                                            <div className={`text-xs font-bold ${exp.weakSamplePct > 25 ? "text-rose-400" : "text-emerald-300"}`}>
                                                {exp.weakSamplePct}%
                                            </div>
                                        </div>
                                        <div className="p-2 rounded-lg bg-slate-900/90 border border-slate-800/80">
                                            <div className="text-[9px] text-slate-500 font-sans">APs / IPs</div>
                                            <div className="text-xs font-bold text-purple-300">{exp.uniqueAps} / {exp.uniqueIps.length}</div>
                                        </div>
                                    </div>

                                    <RfSparkline timeline={exp.rfTimeline || []} />

                                    <div className="max-h-48 overflow-y-auto custom-scrollbar border border-slate-800 rounded-xl">
                                        <table className="w-full text-left text-[11px] font-mono">
                                            <thead className="bg-slate-900 text-[9px] text-slate-500 uppercase sticky top-0">
                                                <tr>
                                                    <th className="py-1.5 px-2">Seen</th>
                                                    <th className="py-1.5 px-2">AP</th>
                                                    <th className="py-1.5 px-2">IP</th>
                                                    <th className="py-1.5 px-2 text-right">RSSI / SNR</th>
                                                </tr>
                                            </thead>
                                            <tbody className="divide-y divide-slate-800/60">
                                                {(exp.rfTimeline || []).map((row: any, i: number) => (
                                                    <tr key={i} className="hover:bg-slate-900/60">
                                                        <td className="py-1 px-2 text-slate-400 whitespace-nowrap">{formatShortTime(row.seenAt)}</td>
                                                        <td className="py-1 px-2 text-slate-200 truncate max-w-[140px]" title={row.apName}>{row.apName}</td>
                                                        <td className="py-1 px-2 text-slate-400">{row.ipAddress}</td>
                                                        <td className="py-1 px-2 text-right whitespace-nowrap">
                                                            {typeof row.rssi === "number" ? (
                                                                <span className={row.rssi >= -65 ? "text-emerald-300" : row.rssi >= -72 ? "text-amber-300" : "text-rose-300"}>
                                                                    {row.rssi} dBm{typeof row.snr === "number" ? ` / ${row.snr}dB` : ""}
                                                                </span>
                                                            ) : <span className="text-slate-600">—</span>}
                                                        </td>
                                                    </tr>
                                                ))}
                                            </tbody>
                                        </table>
                                    </div>
                                </div>
                            )}
                        </>
                    )}
                </div>

                {/* Footer Cross-Links */}
                <div className="p-3 border-t border-slate-800 bg-slate-950/90 flex items-center justify-between gap-2 flex-wrap text-xs shrink-0">
                    <div className="flex items-center gap-2 flex-wrap">
                        {lookupKey && (
                            <Link
                                href={`/queries/ise?query=${encodeURIComponent(lookupKey)}`}
                                className="px-2.5 py-1.5 rounded-lg bg-indigo-950/80 hover:bg-indigo-900 text-indigo-200 border border-indigo-700/60 font-semibold inline-flex items-center gap-1 no-underline"
                            >
                                <ShieldCheck className="w-3.5 h-3.5" />
                                <span>Open in ISE</span>
                                <ExternalLink className="w-3 h-3" />
                            </Link>
                        )}
                        {lookupKey && (
                            <Link
                                href={`/queries/wireless?q=${encodeURIComponent(lookupKey)}`}
                                className="px-2.5 py-1.5 rounded-lg bg-sky-950/80 hover:bg-sky-900 text-sky-200 border border-sky-700/60 font-semibold inline-flex items-center gap-1 no-underline"
                            >
                                <Wifi className="w-3.5 h-3.5" />
                                <span>Wireless Monitor</span>
                                <ExternalLink className="w-3 h-3" />
                            </Link>
                        )}
                        <Link
                            href="/admin/crawler"
                            className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 font-semibold inline-flex items-center gap-1 no-underline"
                        >
                            <Server className="w-3.5 h-3.5" />
                            <span>Enterprise Network</span>
                        </Link>
                    </div>
                </div>
            </div>
        </div>
    );
}
