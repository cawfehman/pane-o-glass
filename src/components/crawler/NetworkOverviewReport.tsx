"use client";

import React, { useState, useMemo } from "react";
import {
    BarChart3,
    Building2,
    Server,
    Layers,
    Cable,
    Cpu,
    HardDrive,
    Download,
    Search,
    X,
    ArrowUp,
    ArrowDown,
    ArrowUpDown,
    CheckCircle2,
    XCircle,
    AlertTriangle,
    Filter
} from "lucide-react";
import { PaginationControls } from "@/components/common/PaginationControls";
import { getInterfaceStatus } from "./DeviceInspectorDrawer";
import { SiteMetadataLookup, parseDeviceSiteAndIdf } from "./TopologyGraph";

interface NetworkOverviewReportProps {
    devices: any[];
    siteDirectory?: Record<string, SiteMetadataLookup>;
    onSelectDevice?: (dev: any) => void;
}

interface PortStats {
    total: number;
    up: number;
    down: number;
    adminDown: number;
    errDisabled: number;
}

const LOGICAL_INTF_RE = /^(vlan|vl\d|loopback|lo\d|port-channel|po\d|null|tunnel|tu\d|nve|bdi|mgmt|bluetooth|appgigabit|virtual|async|dialer|cellular|ucse|embedded)/i;

function computePhysicalPorts(device: any): PortStats {
    const stats: PortStats = { total: 0, up: 0, down: 0, adminDown: 0, errDisabled: 0 };
    const raw = device?.interfaces;
    if (!raw) return stats;

    let entries: Array<{ name: string; val: any }> = [];
    if (Array.isArray(raw)) {
        entries = raw.map((v: any) => ({ name: String(v?.name || ""), val: v }));
    } else if (typeof raw === "object") {
        entries = Object.entries(raw).map(([name, val]) => ({ name, val }));
    } else if (typeof raw === "string") {
        try {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === "object") {
                entries = Object.entries(parsed).map(([name, val]) => ({ name, val }));
            }
        } catch {
            return stats;
        }
    }

    for (const { name, val } of entries) {
        if (!name) continue;
        if (val?.is_svi || LOGICAL_INTF_RE.test(name.trim())) continue;
        // Skip subinterfaces (e.g. Gi0/0/1.100)
        if (name.includes(".")) continue;

        const st = getInterfaceStatus(val);
        stats.total++;
        if (st.isUp) {
            stats.up++;
        } else if (st.label === "ADMIN DOWN") {
            stats.adminDown++;
        } else if (st.label === "ERR-DISABLED") {
            stats.errDisabled++;
        } else {
            stats.down++;
        }
    }
    return stats;
}

function downloadCsv(filename: string, headers: string[], rows: Array<Array<string | number>>) {
    const esc = (v: string | number) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const csv = [headers.map(esc).join(","), ...rows.map(r => r.map(esc).join(","))].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
}

export default function NetworkOverviewReport({
    devices,
    siteDirectory = {},
    onSelectDevice
}: NetworkOverviewReportProps) {
    const [subView, setSubView] = useState<"sites" | "devices">("sites");
    const [search, setSearch] = useState("");
    const [modelFilter, setModelFilter] = useState<string | null>(null);
    const [osFilter, setOsFilter] = useState<string | null>(null);
    const [siteFilter, setSiteFilter] = useState<string | null>(null);
    const [statusFilter, setStatusFilter] = useState<"ALL" | "REACHABLE" | "UNREACHABLE">("ALL");
    const [page, setPage] = useState(1);
    const [limit, setLimit] = useState(25);
    const [siteSort, setSiteSort] = useState<{ field: string; asc: boolean }>({ field: "switches", asc: false });
    const [devSort, setDevSort] = useState<{ field: string; asc: boolean }>({ field: "hostname", asc: true });

    // Enrich all non-vendor devices with port stats & normalized fields
    const report = useMemo(() => {
        const activeDevices = devices.filter(d => !d.isVendorManaged && d.tag !== "VENDOR_MANAGED");

        let reachableCount = 0;
        let unreachableCount = 0;
        const totalPorts: PortStats = { total: 0, up: 0, down: 0, adminDown: 0, errDisabled: 0 };

        const modelMap = new Map<string, { model: string; count: number; ports: PortStats }>();
        const osMap = new Map<string, { version: string; count: number }>();
        const siteMap = new Map<string, {
            siteCode: string;
            siteName: string;
            closets: Set<string>;
            switches: number;
            reachable: number;
            unreachable: number;
            ports: PortStats;
        }>();
        const closetSet = new Set<string>();

        const enriched = activeDevices.map((d) => {
            const { site, idf } = parseDeviceSiteAndIdf(d.hostname, d.siteOverride || d.site, d.idfOverride || d.idf);
            const isReachable = d.status === "REACHABLE";
            if (isReachable) reachableCount++;
            else unreachableCount++;

            const ports = isReachable ? computePhysicalPorts(d) : { total: 0, up: 0, down: 0, adminDown: 0, errDisabled: 0 };
            totalPorts.total += ports.total;
            totalPorts.up += ports.up;
            totalPorts.down += ports.down;
            totalPorts.adminDown += ports.adminDown;
            totalPorts.errDisabled += ports.errDisabled;

            const model = String(d.platform || "Unknown").trim() || "Unknown";
            const osVersion = String(d.osVersion || (isReachable ? "Unknown" : "N/A (Unreachable)")).trim() || "Unknown";
            const cred = String(d.credentialProfile || d.credentialUsed || "—").replace(/\s*\(telnet\)\s*$/i, "").trim().toUpperCase();
            const proto = String(d.protocol || d.protocolOverride || "ssh").toLowerCase();

            closetSet.add(`${site}::${idf}`);

            // Aggregate model
            if (!modelMap.has(model)) {
                modelMap.set(model, { model, count: 0, ports: { total: 0, up: 0, down: 0, adminDown: 0, errDisabled: 0 } });
            }
            const mEntry = modelMap.get(model)!;
            mEntry.count++;
            mEntry.ports.total += ports.total;
            mEntry.ports.up += ports.up;
            mEntry.ports.down += ports.down;
            mEntry.ports.adminDown += ports.adminDown;
            mEntry.ports.errDisabled += ports.errDisabled;

            // Aggregate OS version (reachable devices)
            if (isReachable) {
                if (!osMap.has(osVersion)) osMap.set(osVersion, { version: osVersion, count: 0 });
                osMap.get(osVersion)!.count++;
            }

            // Aggregate site
            const meta = siteDirectory[site] || siteDirectory[site.toUpperCase()];
            if (!siteMap.has(site)) {
                siteMap.set(site, {
                    siteCode: site,
                    siteName: meta?.name || site,
                    closets: new Set<string>(),
                    switches: 0,
                    reachable: 0,
                    unreachable: 0,
                    ports: { total: 0, up: 0, down: 0, adminDown: 0, errDisabled: 0 }
                });
            }
            const sEntry = siteMap.get(site)!;
            sEntry.closets.add(idf);
            sEntry.switches++;
            if (isReachable) sEntry.reachable++;
            else sEntry.unreachable++;
            sEntry.ports.total += ports.total;
            sEntry.ports.up += ports.up;
            sEntry.ports.down += ports.down;
            sEntry.ports.adminDown += ports.adminDown;
            sEntry.ports.errDisabled += ports.errDisabled;

            const utilPct = ports.total > 0 ? Math.round((ports.up / ports.total) * 100) : 0;

            return {
                raw: d,
                hostname: d.hostname || d.ipAddress || "Unknown",
                ip: d.ipAddress || "",
                site,
                siteName: meta?.name || site,
                idf,
                role: d.role || "Switch",
                status: d.status || "UNKNOWN",
                isReachable,
                model,
                osVersion,
                serial: d.serialNumber || "—",
                cred,
                proto,
                ports,
                utilPct
            };
        });

        const models = Array.from(modelMap.values()).sort((a, b) => b.count - a.count || a.model.localeCompare(b.model));
        const osVersions = Array.from(osMap.values()).sort((a, b) => b.count - a.count || a.version.localeCompare(b.version));
        const sites = Array.from(siteMap.values()).map(s => ({
            ...s,
            closetCount: s.closets.size,
            utilPct: s.ports.total > 0 ? Math.round((s.ports.up / s.ports.total) * 100) : 0
        }));

        const overallUtilPct = totalPorts.total > 0 ? Math.round((totalPorts.up / totalPorts.total) * 100) : 0;

        return {
            enriched,
            totalDevices: enriched.length,
            reachableCount,
            unreachableCount,
            siteCount: sites.length,
            closetCount: closetSet.size,
            totalPorts,
            overallUtilPct,
            models,
            osVersions,
            sites
        };
    }, [devices, siteDirectory]);

    const filteredSites = useMemo(() => {
        const q = search.trim().toLowerCase();
        let list = report.sites;
        if (q) {
            list = list.filter(s => s.siteCode.toLowerCase().includes(q) || s.siteName.toLowerCase().includes(q));
        }
        return [...list].sort((a, b) => {
            const { field, asc } = siteSort;
            let cmp = 0;
            if (field === "siteCode") cmp = a.siteCode.localeCompare(b.siteCode);
            else if (field === "closets") cmp = a.closetCount - b.closetCount;
            else if (field === "switches") cmp = a.switches - b.switches;
            else if (field === "up") cmp = a.ports.up - b.ports.up;
            else if (field === "down") cmp = (a.ports.down + a.ports.adminDown) - (b.ports.down + b.ports.adminDown);
            else if (field === "total") cmp = a.ports.total - b.ports.total;
            else if (field === "util") cmp = a.utilPct - b.utilPct;
            return asc ? cmp : -cmp;
        });
    }, [report.sites, search, siteSort]);

    const filteredDevices = useMemo(() => {
        const q = search.trim().toLowerCase();
        let list = report.enriched;
        if (modelFilter) list = list.filter(d => d.model === modelFilter);
        if (osFilter) list = list.filter(d => d.osVersion === osFilter);
        if (siteFilter) list = list.filter(d => d.site === siteFilter);
        if (statusFilter === "REACHABLE") list = list.filter(d => d.isReachable);
        if (statusFilter === "UNREACHABLE") list = list.filter(d => !d.isReachable);
        if (q) {
            list = list.filter(d =>
                d.hostname.toLowerCase().includes(q) ||
                d.ip.toLowerCase().includes(q) ||
                d.site.toLowerCase().includes(q) ||
                d.idf.toLowerCase().includes(q) ||
                d.model.toLowerCase().includes(q) ||
                d.osVersion.toLowerCase().includes(q) ||
                d.serial.toLowerCase().includes(q) ||
                d.cred.toLowerCase().includes(q)
            );
        }
        return [...list].sort((a, b) => {
            const { field, asc } = devSort;
            let cmp = 0;
            if (field === "hostname") cmp = a.hostname.localeCompare(b.hostname, undefined, { numeric: true });
            else if (field === "site") cmp = a.site.localeCompare(b.site) || a.idf.localeCompare(b.idf);
            else if (field === "model") cmp = a.model.localeCompare(b.model);
            else if (field === "os") cmp = a.osVersion.localeCompare(b.osVersion);
            else if (field === "up") cmp = a.ports.up - b.ports.up;
            else if (field === "total") cmp = a.ports.total - b.ports.total;
            else if (field === "util") cmp = a.utilPct - b.utilPct;
            return asc ? cmp : -cmp;
        });
    }, [report.enriched, modelFilter, osFilter, siteFilter, statusFilter, search, devSort]);

    const paginatedDevices = useMemo(() => {
        const start = (page - 1) * limit;
        return filteredDevices.slice(start, start + limit);
    }, [filteredDevices, page, limit]);

    const hasActiveFilters = Boolean(modelFilter || osFilter || siteFilter || statusFilter !== "ALL");
    const dateStamp = new Date().toISOString().slice(0, 10);

    const exportDeviceCsv = () => {
        downloadCsv(
            `network_inventory_report_${dateStamp}.csv`,
            ["Hostname", "IP Address", "Site", "Closet (IDF)", "Role", "Status", "Model", "IOS / OS Version", "Serial Number", "Credential Profile", "Protocol", "Physical Ports Total", "Up Ports", "Down Ports", "Admin Down", "Err-Disabled", "Port Utilization %"],
            filteredDevices.map(d => [
                d.hostname, d.ip, d.site, d.idf, d.role, d.status, d.model, d.osVersion, d.serial,
                d.cred, d.proto, d.ports.total, d.ports.up, d.ports.down, d.ports.adminDown, d.ports.errDisabled, `${d.utilPct}%`
            ])
        );
    };

    const exportSiteCsv = () => {
        downloadCsv(
            `site_port_capacity_report_${dateStamp}.csv`,
            ["Site Code", "Site Name", "Closets (IDFs)", "Total Switches", "Reachable", "Unreachable", "Physical Ports Total", "Up Ports", "Down Ports", "Admin Down", "Err-Disabled", "Port Utilization %"],
            filteredSites.map(s => [
                s.siteCode, s.siteName, s.closetCount, s.switches, s.reachable, s.unreachable,
                s.ports.total, s.ports.up, s.ports.down, s.ports.adminDown, s.ports.errDisabled, `${s.utilPct}%`
            ])
        );
    };

    const exportModelsOsCsv = () => {
        downloadCsv(
            `hardware_and_ios_summary_${dateStamp}.csv`,
            ["Category", "Name / Version", "Device Count", "Fleet %", "Total Ports", "Up Ports"],
            [
                ...report.models.map(m => [
                    "Hardware Model",
                    m.model,
                    m.count,
                    `${report.totalDevices > 0 ? ((m.count / report.totalDevices) * 100).toFixed(1) : 0}%`,
                    m.ports.total,
                    m.ports.up
                ]),
                ...report.osVersions.map(o => [
                    "OS / IOS Version",
                    o.version,
                    o.count,
                    `${report.reachableCount > 0 ? ((o.count / report.reachableCount) * 100).toFixed(1) : 0}%`,
                    "—",
                    "—"
                ])
            ]
        );
    };

    const toggleSiteSort = (field: string) =>
        setSiteSort(prev => prev.field === field ? { field, asc: !prev.asc } : { field, asc: false });

    const toggleDevSort = (field: string) =>
        setDevSort(prev => prev.field === field ? { field, asc: !prev.asc } : { field, asc: true });

    const sortIcon = (activeField: string, field: string, asc: boolean) => {
        if (activeField !== field) return <ArrowUpDown className="w-3 h-3 text-slate-600 inline ml-1" />;
        return asc ? <ArrowUp className="w-3 h-3 text-blue-400 inline ml-1" /> : <ArrowDown className="w-3 h-3 text-blue-400 inline ml-1" />;
    };

    return (
        <div className="flex-1 h-full min-h-0 flex flex-col bg-slate-900/60 border border-slate-800 rounded-2xl shadow-xl overflow-hidden">
            {/* Top Header & CSV Export Actions */}
            <div className="p-4 border-b border-slate-800 bg-slate-950/80 flex flex-col lg:flex-row lg:items-center justify-between gap-3 shrink-0">
                <div className="flex items-center gap-3">
                    <div className="p-2.5 rounded-xl bg-blue-500/10 border border-blue-500/30 text-blue-400 shrink-0">
                        <BarChart3 className="w-6 h-6" />
                    </div>
                    <div>
                        <h2 className="text-base font-bold text-white tracking-tight">
                            Network Overview &amp; Reporting
                        </h2>
                        <p className="text-xs text-slate-400">
                            Executive fleet metrics across locations, closets, physical switchport capacity, hardware models, and IOS versions.
                        </p>
                    </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                    <button
                        type="button"
                        onClick={exportSiteCsv}
                        className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 hover:text-white text-xs font-semibold border border-slate-700 transition flex items-center gap-1.5 cursor-pointer"
                    >
                        <Download className="w-3.5 h-3.5 text-cyan-400" />
                        <span>Site Capacity CSV</span>
                    </button>
                    <button
                        type="button"
                        onClick={exportModelsOsCsv}
                        className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 hover:text-white text-xs font-semibold border border-slate-700 transition flex items-center gap-1.5 cursor-pointer"
                    >
                        <Download className="w-3.5 h-3.5 text-purple-400" />
                        <span>Models &amp; IOS CSV</span>
                    </button>
                    <button
                        type="button"
                        onClick={exportDeviceCsv}
                        className="px-3 py-1.5 rounded-xl bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-300 text-xs font-semibold border border-emerald-500/40 transition flex items-center gap-1.5 cursor-pointer"
                    >
                        <Download className="w-3.5 h-3.5" />
                        <span>Full Device &amp; Port CSV</span>
                    </button>
                </div>
            </div>

            {/* Scrollable Body */}
            <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar p-4 space-y-5">
                {/* 1. Executive KPI Cards */}
                <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
                    <div className="p-3.5 rounded-xl bg-slate-950/70 border border-slate-800">
                        <div className="flex items-center justify-between text-[11px] text-slate-400 font-semibold">
                            <span>Switches / Devices</span>
                            <Server className="w-4 h-4 text-blue-400" />
                        </div>
                        <div className="mt-1.5 text-2xl font-bold text-white font-mono">{report.totalDevices.toLocaleString()}</div>
                        <div className="mt-1 flex items-center gap-2 text-[11px] font-mono">
                            <span className="text-emerald-400">{report.reachableCount} up</span>
                            <span className="text-slate-600">•</span>
                            <span className="text-rose-400">{report.unreachableCount} unreach</span>
                        </div>
                    </div>

                    <div className="p-3.5 rounded-xl bg-slate-950/70 border border-slate-800">
                        <div className="flex items-center justify-between text-[11px] text-slate-400 font-semibold">
                            <span>Locations &amp; Closets</span>
                            <Building2 className="w-4 h-4 text-cyan-400" />
                        </div>
                        <div className="mt-1.5 text-2xl font-bold text-white font-mono">{report.siteCount}</div>
                        <div className="mt-1 text-[11px] text-slate-400 font-mono">
                            {report.closetCount} closets / IDFs
                        </div>
                    </div>

                    <div className="p-3.5 rounded-xl bg-slate-950/70 border border-slate-800">
                        <div className="flex items-center justify-between text-[11px] text-slate-400 font-semibold">
                            <span>Physical Ports</span>
                            <Cable className="w-4 h-4 text-indigo-400" />
                        </div>
                        <div className="mt-1.5 text-2xl font-bold text-white font-mono">{report.totalPorts.total.toLocaleString()}</div>
                        <div className="mt-1.5 w-full h-1.5 rounded-full bg-slate-800 overflow-hidden">
                            <div className="h-full bg-emerald-500 rounded-full" style={{ width: `${report.overallUtilPct}%` }} />
                        </div>
                        <div className="mt-1 text-[10px] text-slate-400 font-mono">{report.overallUtilPct}% active utilization</div>
                    </div>

                    <div className="p-3.5 rounded-xl bg-slate-950/70 border border-emerald-900/50">
                        <div className="flex items-center justify-between text-[11px] text-emerald-300 font-semibold">
                            <span>Ports Up</span>
                            <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                        </div>
                        <div className="mt-1.5 text-2xl font-bold text-emerald-300 font-mono">{report.totalPorts.up.toLocaleString()}</div>
                        <div className="mt-1 text-[11px] text-slate-400 font-mono">
                            Active / connected links
                        </div>
                    </div>

                    <div className="p-3.5 rounded-xl bg-slate-950/70 border border-slate-800">
                        <div className="flex items-center justify-between text-[11px] text-slate-300 font-semibold">
                            <span>Ports Down / Free</span>
                            <XCircle className="w-4 h-4 text-slate-400" />
                        </div>
                        <div className="mt-1.5 text-2xl font-bold text-slate-200 font-mono">
                            {(report.totalPorts.down + report.totalPorts.adminDown + report.totalPorts.errDisabled).toLocaleString()}
                        </div>
                        <div className="mt-1 text-[10px] text-slate-400 font-mono flex flex-wrap gap-1.5">
                            <span>{report.totalPorts.down.toLocaleString()} down</span>
                            <span>•</span>
                            <span>{report.totalPorts.adminDown.toLocaleString()} shut</span>
                            {report.totalPorts.errDisabled > 0 && (
                                <span className="text-amber-400">• {report.totalPorts.errDisabled} err-dis</span>
                            )}
                        </div>
                    </div>

                    <div className="p-3.5 rounded-xl bg-slate-950/70 border border-slate-800">
                        <div className="flex items-center justify-between text-[11px] text-slate-400 font-semibold">
                            <span>Models &amp; IOS</span>
                            <Cpu className="w-4 h-4 text-purple-400" />
                        </div>
                        <div className="mt-1.5 text-2xl font-bold text-white font-mono">{report.models.length}</div>
                        <div className="mt-1 text-[11px] text-slate-400 font-mono">
                            {report.osVersions.length} unique OS versions
                        </div>
                    </div>
                </div>

                {/* 2. Hardware Models & IOS Versions Breakdown */}
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                    {/* Hardware Models */}
                    <div className="rounded-2xl bg-slate-950/70 border border-slate-800 p-4 flex flex-col">
                        <div className="flex items-center justify-between mb-3">
                            <div className="flex items-center gap-2">
                                <HardDrive className="w-4 h-4 text-purple-400" />
                                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                                    Hardware Models ({report.models.length})
                                </h3>
                            </div>
                            <span className="text-[10px] text-slate-500">Click a model to filter inventory</span>
                        </div>
                        <div className="space-y-2 max-h-64 overflow-y-auto custom-scrollbar pr-1">
                            {report.models.map((m) => {
                                const pct = report.totalDevices > 0 ? Math.round((m.count / report.totalDevices) * 100) : 0;
                                const isSelected = modelFilter === m.model;
                                return (
                                    <button
                                        key={m.model}
                                        type="button"
                                        onClick={() => {
                                            setModelFilter(isSelected ? null : m.model);
                                            setSubView("devices");
                                            setPage(1);
                                        }}
                                        className={`w-full text-left p-2 rounded-xl border transition cursor-pointer ${
                                            isSelected
                                                ? "bg-purple-950/50 border-purple-500/60"
                                                : "bg-slate-900/50 border-slate-800/80 hover:border-slate-700"
                                        }`}
                                    >
                                        <div className="flex items-center justify-between text-xs gap-2">
                                            <span className="font-mono font-semibold text-slate-200 truncate" title={m.model}>{m.model}</span>
                                            <span className="font-mono text-[11px] text-slate-400 shrink-0">
                                                <strong className="text-white">{m.count}</strong> ({pct}%)
                                                {m.ports.total > 0 && ` • ${m.ports.up}/${m.ports.total} ports`}
                                            </span>
                                        </div>
                                        <div className="mt-1.5 w-full h-1.5 rounded-full bg-slate-800 overflow-hidden">
                                            <div className="h-full bg-purple-500 rounded-full" style={{ width: `${Math.max(pct, 2)}%` }} />
                                        </div>
                                    </button>
                                );
                            })}
                        </div>
                    </div>

                    {/* IOS / NX-OS Versions */}
                    <div className="rounded-2xl bg-slate-950/70 border border-slate-800 p-4 flex flex-col">
                        <div className="flex items-center justify-between mb-3">
                            <div className="flex items-center gap-2">
                                <Cpu className="w-4 h-4 text-cyan-400" />
                                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                                    IOS / NX-OS Versions ({report.osVersions.length})
                                </h3>
                            </div>
                            <span className="text-[10px] text-slate-500">Click a version to filter inventory</span>
                        </div>
                        <div className="space-y-2 max-h-64 overflow-y-auto custom-scrollbar pr-1">
                            {report.osVersions.map((o) => {
                                const pct = report.reachableCount > 0 ? Math.round((o.count / report.reachableCount) * 100) : 0;
                                const isSelected = osFilter === o.version;
                                return (
                                    <button
                                        key={o.version}
                                        type="button"
                                        onClick={() => {
                                            setOsFilter(isSelected ? null : o.version);
                                            setSubView("devices");
                                            setPage(1);
                                        }}
                                        className={`w-full text-left p-2 rounded-xl border transition cursor-pointer ${
                                            isSelected
                                                ? "bg-cyan-950/50 border-cyan-500/60"
                                                : "bg-slate-900/50 border-slate-800/80 hover:border-slate-700"
                                        }`}
                                    >
                                        <div className="flex items-center justify-between text-xs gap-2">
                                            <span className="font-mono font-semibold text-slate-200 truncate" title={o.version}>{o.version}</span>
                                            <span className="font-mono text-[11px] text-slate-400 shrink-0">
                                                <strong className="text-white">{o.count}</strong> ({pct}%)
                                            </span>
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

                {/* 3. Report Tables Section */}
                <div className="rounded-2xl bg-slate-950/70 border border-slate-800 overflow-hidden">
                    <div className="p-3 border-b border-slate-800 flex flex-col md:flex-row md:items-center justify-between gap-3 bg-slate-950/90">
                        <div className="flex items-center gap-2 flex-wrap">
                            <button
                                type="button"
                                onClick={() => setSubView("sites")}
                                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer flex items-center gap-1.5 ${
                                    subView === "sites"
                                        ? "bg-blue-600 text-white shadow-sm"
                                        : "bg-slate-900 text-slate-400 hover:text-white border border-slate-800"
                                }`}
                            >
                                <Building2 className="w-3.5 h-3.5" />
                                <span>Site &amp; Closet Capacity ({filteredSites.length})</span>
                            </button>
                            <button
                                type="button"
                                onClick={() => setSubView("devices")}
                                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer flex items-center gap-1.5 ${
                                    subView === "devices"
                                        ? "bg-blue-600 text-white shadow-sm"
                                        : "bg-slate-900 text-slate-400 hover:text-white border border-slate-800"
                                }`}
                            >
                                <Server className="w-3.5 h-3.5" />
                                <span>Device &amp; Port Inventory ({filteredDevices.length})</span>
                            </button>

                            {/* Active Filter Chips */}
                            {hasActiveFilters && (
                                <div className="flex items-center gap-1.5 flex-wrap ml-1">
                                    {siteFilter && (
                                        <span className="px-2 py-0.5 rounded-full bg-blue-950 text-blue-300 border border-blue-700 text-[11px] font-mono flex items-center gap-1">
                                            Site: {siteFilter}
                                            <button type="button" onClick={() => setSiteFilter(null)} className="cursor-pointer"><X className="w-3 h-3" /></button>
                                        </span>
                                    )}
                                    {modelFilter && (
                                        <span className="px-2 py-0.5 rounded-full bg-purple-950 text-purple-300 border border-purple-700 text-[11px] font-mono flex items-center gap-1">
                                            Model: {modelFilter}
                                            <button type="button" onClick={() => setModelFilter(null)} className="cursor-pointer"><X className="w-3 h-3" /></button>
                                        </span>
                                    )}
                                    {osFilter && (
                                        <span className="px-2 py-0.5 rounded-full bg-cyan-950 text-cyan-300 border border-cyan-700 text-[11px] font-mono flex items-center gap-1">
                                            OS: {osFilter}
                                            <button type="button" onClick={() => setOsFilter(null)} className="cursor-pointer"><X className="w-3 h-3" /></button>
                                        </span>
                                    )}
                                    <button
                                        type="button"
                                        onClick={() => { setModelFilter(null); setOsFilter(null); setSiteFilter(null); setStatusFilter("ALL"); setPage(1); }}
                                        className="text-[11px] text-slate-400 hover:text-white underline cursor-pointer ml-1"
                                    >
                                        Clear filters
                                    </button>
                                </div>
                            )}
                        </div>

                        <div className="flex items-center gap-2">
                            {subView === "devices" && (
                                <select
                                    value={statusFilter}
                                    onChange={(e) => { setStatusFilter(e.target.value as any); setPage(1); }}
                                    className="bg-slate-900 border border-slate-700 rounded-lg px-2 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-blue-500 cursor-pointer"
                                >
                                    <option value="ALL">All Statuses</option>
                                    <option value="REACHABLE">Reachable Only</option>
                                    <option value="UNREACHABLE">Unreachable Only</option>
                                </select>
                            )}
                            <div className="relative w-56">
                                <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-500 pointer-events-none" />
                                <input
                                    type="text"
                                    value={search}
                                    onChange={(e) => { setSearch(e.target.value); setPage(1); }}
                                    placeholder={subView === "sites" ? "Filter sites..." : "Filter devices, IP, IOS..."}
                                    className="w-full bg-slate-900 border border-slate-800 rounded-xl pl-9 pr-7 py-1.5 text-xs text-white placeholder:text-slate-600 focus:outline-none focus:border-blue-500"
                                    style={{ paddingLeft: "2.25rem" }}
                                />
                                {search && (
                                    <button type="button" onClick={() => setSearch("")} className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-300 cursor-pointer">
                                        <X className="w-3.5 h-3.5" />
                                    </button>
                                )}
                            </div>
                        </div>
                    </div>

                    {subView === "sites" ? (
                        <div className="overflow-x-auto">
                            <table className="w-full text-left border-collapse text-xs">
                                <thead className="bg-slate-950/90 text-[10px] uppercase tracking-wider text-slate-400 border-b border-slate-800">
                                    <tr>
                                        <th className="py-2.5 px-4 cursor-pointer hover:text-white" onClick={() => toggleSiteSort("siteCode")}>
                                            Location / Site {sortIcon(siteSort.field, "siteCode", siteSort.asc)}
                                        </th>
                                        <th className="py-2.5 px-3 text-right cursor-pointer hover:text-white" onClick={() => toggleSiteSort("closets")}>
                                            Closets {sortIcon(siteSort.field, "closets", siteSort.asc)}
                                        </th>
                                        <th className="py-2.5 px-3 text-right cursor-pointer hover:text-white" onClick={() => toggleSiteSort("switches")}>
                                            Switches {sortIcon(siteSort.field, "switches", siteSort.asc)}
                                        </th>
                                        <th className="py-2.5 px-3 text-right cursor-pointer hover:text-white" onClick={() => toggleSiteSort("up")}>
                                            Up Ports {sortIcon(siteSort.field, "up", siteSort.asc)}
                                        </th>
                                        <th className="py-2.5 px-3 text-right cursor-pointer hover:text-white" onClick={() => toggleSiteSort("down")}>
                                            Down / Free {sortIcon(siteSort.field, "down", siteSort.asc)}
                                        </th>
                                        <th className="py-2.5 px-3 text-right cursor-pointer hover:text-white" onClick={() => toggleSiteSort("total")}>
                                            Total Ports {sortIcon(siteSort.field, "total", siteSort.asc)}
                                        </th>
                                        <th className="py-2.5 px-4 cursor-pointer hover:text-white w-44" onClick={() => toggleSiteSort("util")}>
                                            Port Utilization {sortIcon(siteSort.field, "util", siteSort.asc)}
                                        </th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-800/70 font-mono">
                                    {filteredSites.map((s) => (
                                        <tr
                                            key={s.siteCode}
                                            onClick={() => {
                                                setSiteFilter(s.siteCode);
                                                setSubView("devices");
                                                setPage(1);
                                            }}
                                            className="hover:bg-slate-900/70 transition cursor-pointer"
                                            title={`Click to view all ${s.switches} switches in ${s.siteCode}`}
                                        >
                                            <td className="py-2.5 px-4">
                                                <span className="font-bold text-slate-100">{s.siteCode}</span>
                                                {s.siteName && s.siteName !== s.siteCode && (
                                                    <span className="ml-2 font-sans text-[11px] text-slate-400">{s.siteName}</span>
                                                )}
                                            </td>
                                            <td className="py-2.5 px-3 text-right text-slate-300">{s.closetCount}</td>
                                            <td className="py-2.5 px-3 text-right">
                                                <span className="text-white font-semibold">{s.switches}</span>
                                                {s.unreachable > 0 && (
                                                    <span className="ml-1.5 text-[10px] text-rose-400">({s.unreachable} unreach)</span>
                                                )}
                                            </td>
                                            <td className="py-2.5 px-3 text-right text-emerald-400 font-semibold">{s.ports.up.toLocaleString()}</td>
                                            <td className="py-2.5 px-3 text-right text-slate-400">{(s.ports.down + s.ports.adminDown).toLocaleString()}</td>
                                            <td className="py-2.5 px-3 text-right text-slate-200">{s.ports.total.toLocaleString()}</td>
                                            <td className="py-2.5 px-4">
                                                <div className="flex items-center gap-2">
                                                    <div className="flex-1 h-1.5 rounded-full bg-slate-800 overflow-hidden">
                                                        <div
                                                            className={`h-full rounded-full ${
                                                                s.utilPct >= 85 ? "bg-amber-500" : "bg-emerald-500"
                                                            }`}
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
                        </div>
                    ) : (
                        <>
                            {filteredDevices.length > 0 && (
                                <div className="px-4 py-2 bg-slate-950/60 border-b border-slate-800/80">
                                    <PaginationControls
                                        totalRecords={filteredDevices.length}
                                        page={page}
                                        limit={limit}
                                        limitOptions={[25, 50, 100]}
                                        onPageChange={setPage}
                                        onLimitChange={(l) => { setLimit(l); setPage(1); }}
                                        showLimitSelector={true}
                                    />
                                </div>
                            )}
                            <div className="overflow-x-auto">
                                <table className="w-full text-left border-collapse text-xs">
                                    <thead className="bg-slate-950/90 text-[10px] uppercase tracking-wider text-slate-400 border-b border-slate-800">
                                        <tr>
                                            <th className="py-2.5 px-4 cursor-pointer hover:text-white" onClick={() => toggleDevSort("hostname")}>
                                                Device / IP {sortIcon(devSort.field, "hostname", devSort.asc)}
                                            </th>
                                            <th className="py-2.5 px-3 cursor-pointer hover:text-white" onClick={() => toggleDevSort("site")}>
                                                Site / Closet {sortIcon(devSort.field, "site", devSort.asc)}
                                            </th>
                                            <th className="py-2.5 px-3 cursor-pointer hover:text-white" onClick={() => toggleDevSort("model")}>
                                                Model {sortIcon(devSort.field, "model", devSort.asc)}
                                            </th>
                                            <th className="py-2.5 px-3 cursor-pointer hover:text-white" onClick={() => toggleDevSort("os")}>
                                                IOS / OS Version {sortIcon(devSort.field, "os", devSort.asc)}
                                            </th>
                                            <th className="py-2.5 px-3">Serial #</th>
                                            <th className="py-2.5 px-3 text-right cursor-pointer hover:text-white" onClick={() => toggleDevSort("up")}>
                                                Up / Total Ports {sortIcon(devSort.field, "up", devSort.asc)}
                                            </th>
                                            <th className="py-2.5 px-4 cursor-pointer hover:text-white w-36" onClick={() => toggleDevSort("util")}>
                                                Util % {sortIcon(devSort.field, "util", devSort.asc)}
                                            </th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-slate-800/70 font-mono">
                                        {paginatedDevices.map((d) => (
                                            <tr
                                                key={`${d.hostname}-${d.ip}`}
                                                onClick={() => onSelectDevice && onSelectDevice(d.raw)}
                                                className="hover:bg-slate-900/70 transition cursor-pointer"
                                            >
                                                <td className="py-2.5 px-4">
                                                    <div className="font-bold text-slate-100">{d.hostname}</div>
                                                    <div className="text-[10px] text-slate-400">{d.ip || "No IP"}</div>
                                                </td>
                                                <td className="py-2.5 px-3">
                                                    <span className="text-slate-200 font-semibold">{d.site}</span>
                                                    <span className="text-slate-500 ml-1">/ {d.idf}</span>
                                                </td>
                                                <td className="py-2.5 px-3 text-slate-300 max-w-[160px] truncate" title={d.model}>{d.model}</td>
                                                <td className="py-2.5 px-3 text-cyan-300 max-w-[170px] truncate" title={d.osVersion}>{d.osVersion}</td>
                                                <td className="py-2.5 px-3 text-slate-400">{d.serial}</td>
                                                <td className="py-2.5 px-3 text-right">
                                                    {d.isReachable ? (
                                                        <>
                                                            <span className="text-emerald-400 font-semibold">{d.ports.up}</span>
                                                            <span className="text-slate-500"> / {d.ports.total}</span>
                                                        </>
                                                    ) : (
                                                        <span className="text-rose-400 text-[10px] uppercase">{d.status}</span>
                                                    )}
                                                </td>
                                                <td className="py-2.5 px-4">
                                                    {d.isReachable && d.ports.total > 0 ? (
                                                        <div className="flex items-center gap-2">
                                                            <div className="flex-1 h-1.5 rounded-full bg-slate-800 overflow-hidden">
                                                                <div
                                                                    className={`h-full rounded-full ${d.utilPct >= 85 ? "bg-amber-500" : "bg-emerald-500"}`}
                                                                    style={{ width: `${d.utilPct}%` }}
                                                                />
                                                            </div>
                                                            <span className="text-[11px] text-slate-300 w-9 text-right">{d.utilPct}%</span>
                                                        </div>
                                                    ) : (
                                                        <span className="text-slate-600">—</span>
                                                    )}
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        </>
                    )}
                </div>
            </div>
        </div>
    );
}
