"use client";

import React, { useState, useMemo } from "react";
import {
    AlertTriangle,
    ShieldAlert,
    ShieldCheck,
    Server,
    Search,
    Copy,
    Check,
    Info,
    Wrench,
    ArrowUp,
    ArrowDown,
    ArrowUpDown,
    X,
    Tag,
    Loader2,
    Download,
    KeyRound,
    LockOpen,
    Building2,
    ArrowRightLeft
} from "lucide-react";
import { PaginationControls } from "@/components/common/PaginationControls";

interface FailureInvestigationTableProps {
    unreachableDevices: any[];
    allDevices?: any[];
    siteDirectory?: Record<string, any>;
    onSelectDevice: (hostname: string) => void;
    onRefresh?: () => void;
}

type SortField = "hostname" | "site" | "platform" | "discoveredVia" | "category" | "reason" | "ip";

type FindingCategory =
    | "all"
    | "auth_failed"
    | "unreachable"
    | "crmc_tacacs"
    | "local_fallback"
    | "telnet"
    | "legacy_ssh"
    | "site_verify"
    | "vendor";

interface FindingItem {
    device: any;
    hostname: string;
    ip: string;
    site: string;
    platform: string;
    discoveredVia: string;
    discoveredPort: string;
    peerDesc: string;
    effectiveCred: string;
    isVendor: boolean;
    categories: Set<FindingCategory>;
    primaryBadge: { label: string; tone: "red" | "amber" | "orange" | "purple" | "cyan" | "blue" };
    reason: string;
    remediationTip: string;
    siteVerifyReasons: string[];
}

function getEffectiveCredential(dev: any): string {
    const raw = dev.credentialProfile || dev.credentialUsed || "";
    return String(raw).replace(/\s*\(telnet\)\s*$/i, "").trim().toUpperCase();
}

export default function FailureInvestigationTable({
    unreachableDevices,
    allDevices,
    siteDirectory = {},
    onSelectDevice,
    onRefresh
}: FailureInvestigationTableProps) {
    const [search, setSearch] = useState("");
    const [filterTab, setFilterTab] = useState<FindingCategory>("all");
    const [copiedHost, setCopiedHost] = useState<string | null>(null);
    const [page, setPage] = useState(1);
    const [limit, setLimit] = useState(25);
    const [sortField, setSortField] = useState<SortField>("hostname");
    const [sortAsc, setSortAsc] = useState(true);
    const [updatingHost, setUpdatingHost] = useState<string | null>(null);
    const [localOverrides, setLocalOverrides] = useState<Record<string, { isVendor?: boolean; siteOverride?: string }>>({});
    const [editingSiteHost, setEditingSiteHost] = useState<string | null>(null);
    const [siteDraft, setSiteDraft] = useState("");

    const sourceDevices = useMemo(
        () => (allDevices && allDevices.length > 0 ? allDevices : unreachableDevices),
        [allDevices, unreachableDevices]
    );

    const handleToggleVendorManaged = async (item: FindingItem) => {
        const host = item.hostname;
        const nextIsVendor = !item.isVendor;

        setLocalOverrides(prev => ({ ...prev, [host]: { ...prev[host], isVendor: nextIsVendor } }));
        setUpdatingHost(host);

        try {
            if (!nextIsVendor) {
                const res = await fetch(`/api/crawler/overrides?hostname=${encodeURIComponent(host)}`, {
                    method: "DELETE"
                });
                if (!res.ok) throw new Error("Failed to remove override");
            } else {
                const res = await fetch("/api/crawler/overrides", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                        hostname: host,
                        tag: "VENDOR_MANAGED",
                        reason: `Vendor Managed (${item.platform || "Discovered via CDP"})`,
                        excludeFromTopology: true,
                        excludeFromFailures: false,
                        ipAddress: item.ip || null
                    })
                });
                if (!res.ok) throw new Error("Failed to save override");
            }
            if (onRefresh) onRefresh();
        } catch (err) {
            console.error("Failed to toggle vendor managed state:", err);
            setLocalOverrides(prev => ({ ...prev, [host]: { ...prev[host], isVendor: item.isVendor } }));
        } finally {
            setUpdatingHost(null);
        }
    };

    const handleSaveSiteOverride = async (item: FindingItem) => {
        const cleanSite = siteDraft.trim().toUpperCase();
        if (!cleanSite) return;
        const host = item.hostname;
        setUpdatingHost(host);
        try {
            const res = await fetch("/api/crawler/overrides", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    hostname: host,
                    tag: "CUSTOM",
                    siteOverride: cleanSite,
                    reason: `Verified site code (${cleanSite})`,
                    ipAddress: item.ip || null
                })
            });
            if (!res.ok) throw new Error("Failed to save site override");
            setLocalOverrides(prev => ({ ...prev, [host]: { ...prev[host], siteOverride: cleanSite } }));
            setEditingSiteHost(null);
            setSiteDraft("");
            if (onRefresh) onRefresh();
        } catch (err) {
            console.error("Failed to save site override:", err);
        } finally {
            setUpdatingHost(null);
        }
    };

    // Build site device counts across all devices for single-switch site anomaly detection
    const siteDeviceCounts = useMemo(() => {
        const map: Record<string, number> = {};
        for (const d of sourceDevices) {
            const ov = localOverrides[d.hostname];
            const site = String(ov?.siteOverride || d.siteOverride || d.site || "UNK").trim().toUpperCase();
            map[site] = (map[site] || 0) + 1;
        }
        return map;
    }, [sourceDevices, localOverrides]);

    // Classify every device with one or more actionable findings
    const allFindings = useMemo<FindingItem[]>(() => {
        const items: FindingItem[] = [];

        for (const d of sourceDevices) {
            const host = d.hostname || d.ipAddress || "Unknown";
            const ip = d.ipAddress || d.ip_address || "";
            const ov = localOverrides[host];
            const isVendor = ov?.isVendor !== undefined
                ? ov.isVendor
                : Boolean(d.isVendorManaged || d.tag === "VENDOR_MANAGED");

            const effectiveSite = String(ov?.siteOverride || d.siteOverride || d.site || "").trim().toUpperCase();
            const hasVerifiedSite = Boolean(ov?.siteOverride || d.siteOverride);
            const status = String(d.status || "").toUpperCase();
            const reasonRaw = d.failureReason || d.error || "";
            const reasonLower = reasonRaw.toLowerCase();
            const effectiveCred = getEffectiveCredential(d);
            const proto = String(d.protocol || d.protocolOverride || "ssh").toLowerCase();

            const cats = new Set<FindingCategory>();

            if (isVendor) {
                cats.add("vendor");
            } else {
                const isReachable = status === "REACHABLE";
                const isUnverified = status === "UNVERIFIED";
                const isAuthFailed =
                    status === "AUTH_FAILED" ||
                    reasonLower.includes("auth") ||
                    reasonLower.includes("login") ||
                    reasonLower.includes("credential");

                if (!isReachable && !isUnverified) {
                    if (isAuthFailed) {
                        cats.add("auth_failed");
                    } else {
                        cats.add("unreachable");
                    }
                }

                // Telnet check (both reachable telnet switches & unreachable telnet-only switches)
                const isTelnet =
                    proto === "telnet" ||
                    Boolean(d.telnetDetected) ||
                    reasonLower.includes("telnet");
                if (isTelnet) {
                    cats.add("telnet");
                }

                // Legacy SSH ciphers / weak KEX
                if (Boolean(d.isLegacySsh)) {
                    cats.add("legacy_ssh");
                }

                // CRMC TACACS migration tracking
                if (isReachable) {
                    const isCrmcCred = effectiveCred.startsWith("CRMC_");
                    const isCrmcHost =
                        host.toUpperCase().startsWith("CRMC") ||
                        host.toUpperCase().startsWith("CRDC") ||
                        ip.startsWith("10.7.") ||
                        ip.startsWith("10.15.");
                    if (isCrmcCred || (isCrmcHost && effectiveCred !== "COOPER_TACACS" && proto !== "meraki_api")) {
                        cats.add("crmc_tacacs");
                    }

                    // Local auth fallback (TACACS failed / missing)
                    if (effectiveCred.includes("LOCAL") || effectiveCred === "FALLBACK") {
                        cats.add("local_fallback");
                    }
                }

                // Unusual site names / needs verification
                const siteVerifyReasons: string[] = [];
                if (!hasVerifiedSite && !isUnverified) {
                    const hasOddHostChars = /[^A-Za-z0-9.\-]/.test(host);
                    const hasOddSiteChars = !effectiveSite || /[^A-Z0-9]/.test(effectiveSite) || effectiveSite === "UNK" || effectiveSite === "UNKNOWN";
                    const nonStandardLength = effectiveSite.length !== 3;
                    const singleSwitchUnlisted =
                        effectiveSite.length > 0 &&
                        (siteDeviceCounts[effectiveSite] || 0) === 1 &&
                        !siteDirectory[effectiveSite];

                    if (hasOddHostChars) siteVerifyReasons.push("Odd characters in hostname");
                    if (hasOddSiteChars) siteVerifyReasons.push(`Non-standard site code (${effectiveSite || "empty"})`);
                    else if (nonStandardLength) siteVerifyReasons.push(`Site code length != 3 (${effectiveSite})`);
                    if (singleSwitchUnlisted && (hasOddHostChars || nonStandardLength || !/^[A-Z]{2,3}$/.test(effectiveSite))) {
                        siteVerifyReasons.push("Single-switch unlisted site");
                    } else if (singleSwitchUnlisted && !siteDirectory[effectiveSite]) {
                        siteVerifyReasons.push("Single-switch site not in Site Directory");
                    }

                    if (siteVerifyReasons.length > 0) {
                        cats.add("site_verify");
                    }
                }

                if (cats.size === 0) continue;

                // Determine primary badge, issue summary, and remediation tip
                let primaryBadge: FindingItem["primaryBadge"] = { label: "Unreachable", tone: "red" };
                let reason = reasonRaw;
                let remediationTip = "Verify switch VTY line ACL, management VLAN SVI, or firewall rules";

                if (cats.has("auth_failed")) {
                    primaryBadge = { label: "Auth Failure", tone: "red" };
                    reason = reasonRaw || "SSH authentication failed across all managed profiles";
                    remediationTip = "Check TACACS+/AAA config, add device to ISE/TACACS, or pin working credential profile";
                } else if (cats.has("telnet")) {
                    primaryBadge = { label: isReachable ? "Cleartext Telnet" : "Telnet Only (SSH Disabled)", tone: "amber" };
                    reason = isReachable
                        ? `Connected over cleartext Telnet (port 23) using ${effectiveCred || "unknown"}`
                        : (reasonRaw || "SSH port 22 closed; Telnet port 23 open");
                    remediationTip = "Generate RSA key ('crypto key generate rsa') & enable SSH ('transport input ssh')";
                } else if (cats.has("unreachable")) {
                    const isTimeout = reasonLower.includes("timeout") || reasonLower.includes("timed out");
                    primaryBadge = { label: isTimeout ? "SSH Timeout" : "TCP Refused / Blocked", tone: "red" };
                    reason = reasonRaw || "Connection refused or timed out on management IP";
                    remediationTip = isTimeout
                        ? "Verify reachability from infosecutil02, routing, or intermediate firewall ACLs"
                        : "Verify SSH is enabled on VTY lines and management ACL permits infosecutil02";
                } else if (cats.has("legacy_ssh")) {
                    primaryBadge = { label: "Legacy SSH Crypto", tone: "orange" };
                    const details = [d.sshKex ? `KEX: ${d.sshKex}` : null, d.sshKey ? `Key: ${d.sshKey}` : null].filter(Boolean).join(" | ");
                    reason = details || "Negotiated deprecated SHA-1 / legacy SSH key exchange";
                    remediationTip = "Upgrade IOS/NX-OS or enforce modern KEX/ciphers (diffie-hellman-group14-sha256, aes256-ctr)";
                } else if (cats.has("crmc_tacacs")) {
                    primaryBadge = { label: `CRMC Auth (${effectiveCred || "CRMC"})`, tone: "cyan" };
                    reason = `Authenticated via ${effectiveCred || "CRMC profile"} instead of COOPER_TACACS`;
                    remediationTip = "Migrate AAA/TACACS+ server group to Cooper ISE/TACACS and verify COOPER_TACACS login";
                } else if (cats.has("local_fallback")) {
                    primaryBadge = { label: `Local Fallback (${effectiveCred})`, tone: "amber" };
                    reason = `TACACS failed — fell back to local credentials (${effectiveCred})`;
                    remediationTip = "Investigate TACACS+ reachability, shared secret, or AAA group config on switch";
                } else if (cats.has("site_verify")) {
                    primaryBadge = { label: "Verify Site Name", tone: "blue" };
                    reason = siteVerifyReasons.join(" • ");
                    remediationTip = "Confirm physical site location and click 'Verify Site' to assign authoritative site code";
                }

                items.push({
                    device: d,
                    hostname: host,
                    ip,
                    site: effectiveSite || "UNK",
                    platform: d.platform || "Unknown",
                    discoveredVia: d.discoveredVia || d.discovered_by || "",
                    discoveredPort: d.discoveredPort || d.discovered_port || "",
                    peerDesc: d.peerInterfaceDescription || "",
                    effectiveCred: effectiveCred || (proto === "meraki_api" ? "MERAKI_API" : "—"),
                    isVendor: false,
                    categories: cats,
                    primaryBadge,
                    reason,
                    remediationTip,
                    siteVerifyReasons
                });
                continue;
            }

            // Vendor managed row
            items.push({
                device: d,
                hostname: host,
                ip,
                site: effectiveSite || "UNK",
                platform: d.platform || "Unknown",
                discoveredVia: d.discoveredVia || d.discovered_by || "",
                discoveredPort: d.discoveredPort || d.discovered_port || "",
                peerDesc: d.peerInterfaceDescription || "",
                effectiveCred: effectiveCred || "—",
                isVendor: true,
                categories: cats,
                primaryBadge: { label: "Vendor Managed", tone: "purple" },
                reason: reasonRaw || "Flagged as vendor managed",
                remediationTip: "Flagged as vendor managed (excluded from topology & active remediation)",
                siteVerifyReasons: []
            });
        }

        return items;
    }, [sourceDevices, localOverrides, siteDeviceCounts, siteDirectory]);

    const counts = useMemo(() => {
        const c: Record<FindingCategory, number> = {
            all: 0,
            auth_failed: 0,
            unreachable: 0,
            crmc_tacacs: 0,
            local_fallback: 0,
            telnet: 0,
            legacy_ssh: 0,
            site_verify: 0,
            vendor: 0
        };
        for (const item of allFindings) {
            if (!item.isVendor) c.all++;
            for (const cat of item.categories) {
                c[cat]++;
            }
        }
        return c;
    }, [allFindings]);

    const filtered = useMemo(() => {
        let list = allFindings;
        if (filterTab === "all") {
            list = list.filter(i => !i.isVendor);
        } else {
            list = list.filter(i => i.categories.has(filterTab));
        }

        const query = search.trim().toLowerCase();
        if (!query) return list;

        return list.filter(i =>
            i.hostname.toLowerCase().includes(query) ||
            i.ip.toLowerCase().includes(query) ||
            i.site.toLowerCase().includes(query) ||
            i.platform.toLowerCase().includes(query) ||
            i.discoveredVia.toLowerCase().includes(query) ||
            i.effectiveCred.toLowerCase().includes(query) ||
            i.reason.toLowerCase().includes(query) ||
            i.primaryBadge.label.toLowerCase().includes(query)
        );
    }, [allFindings, filterTab, search]);

    const sorted = useMemo(() => {
        return [...filtered].sort((a, b) => {
            let valA = "";
            let valB = "";
            if (sortField === "hostname") { valA = a.hostname; valB = b.hostname; }
            else if (sortField === "site") { valA = a.site; valB = b.site; }
            else if (sortField === "ip") { valA = a.ip; valB = b.ip; }
            else if (sortField === "platform") { valA = a.platform; valB = b.platform; }
            else if (sortField === "discoveredVia") { valA = a.discoveredVia; valB = b.discoveredVia; }
            else if (sortField === "category") { valA = a.primaryBadge.label; valB = b.primaryBadge.label; }
            else if (sortField === "reason") { valA = a.reason; valB = b.reason; }
            const cmp = valA.localeCompare(valB, undefined, { numeric: true, sensitivity: "base" });
            return sortAsc ? cmp : -cmp;
        });
    }, [filtered, sortField, sortAsc]);

    const paginatedItems = useMemo(() => {
        const start = (page - 1) * limit;
        return sorted.slice(start, start + limit);
    }, [sorted, page, limit]);

    const handleSort = (field: SortField) => {
        if (sortField === field) setSortAsc(!sortAsc);
        else { setSortField(field); setSortAsc(true); }
    };

    const handleCopy = (text: string) => {
        navigator.clipboard.writeText(text);
        setCopiedHost(text);
        setTimeout(() => setCopiedHost(null), 2000);
    };

    const handleExportCsv = () => {
        const esc = (v: string) => `"${String(v ?? "").replace(/"/g, '""')}"`;
        const headers = ["Hostname", "IP Address", "Site", "Platform", "Credential Profile", "Category", "Details", "Remediation Tip", "Discovered Via"];
        const rows = sorted.map(i => [
            i.hostname,
            i.ip,
            i.site,
            i.platform,
            i.effectiveCred,
            i.primaryBadge.label,
            i.reason,
            i.remediationTip,
            i.discoveredVia
        ].map(esc).join(","));
        const csv = [headers.join(","), ...rows].join("\n");
        const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `crawler_remediation_${filterTab}_${new Date().toISOString().slice(0, 10)}.csv`;
        a.click();
        URL.revokeObjectURL(url);
    };

    const renderSortIndicator = (field: SortField) => {
        if (sortField !== field) return <ArrowUpDown className="w-3 h-3 text-slate-600 opacity-60 inline-block ml-1" />;
        return sortAsc
            ? <ArrowUp className="w-3 h-3 text-blue-400 inline-block ml-1" />
            : <ArrowDown className="w-3 h-3 text-blue-400 inline-block ml-1" />;
    };

    const pillDefs: Array<{ id: FindingCategory; label: string; activeClass: string; badgeClass: string; icon?: React.ReactNode }> = [
        { id: "all", label: "All Findings", activeClass: "bg-slate-800 text-white border-slate-600", badgeClass: "bg-slate-700/80 text-slate-200" },
        { id: "auth_failed", label: "Auth Failed", activeClass: "bg-red-950/80 text-red-200 border-red-700/80", badgeClass: "bg-red-500/20 text-red-300", icon: <KeyRound className="w-3 h-3" /> },
        { id: "unreachable", label: "Unreachable", activeClass: "bg-rose-950/80 text-rose-200 border-rose-700/80", badgeClass: "bg-rose-500/20 text-rose-300" },
        { id: "crmc_tacacs", label: "CRMC → Cooper TACACS", activeClass: "bg-cyan-950/80 text-cyan-200 border-cyan-700/80", badgeClass: "bg-cyan-500/20 text-cyan-300", icon: <ArrowRightLeft className="w-3 h-3" /> },
        { id: "local_fallback", label: "Local Fallback", activeClass: "bg-amber-950/80 text-amber-200 border-amber-700/80", badgeClass: "bg-amber-500/20 text-amber-300" },
        { id: "telnet", label: "Telnet", activeClass: "bg-yellow-950/80 text-yellow-200 border-yellow-700/80", badgeClass: "bg-yellow-500/20 text-yellow-300", icon: <LockOpen className="w-3 h-3" /> },
        { id: "legacy_ssh", label: "Legacy SSH", activeClass: "bg-orange-950/80 text-orange-200 border-orange-700/80", badgeClass: "bg-orange-500/20 text-orange-300" },
        { id: "site_verify", label: "Verify Site Names", activeClass: "bg-blue-950/80 text-blue-200 border-blue-700/80", badgeClass: "bg-blue-500/20 text-blue-300", icon: <Building2 className="w-3 h-3" /> },
        { id: "vendor", label: "Vendor Managed", activeClass: "bg-purple-950/80 text-purple-200 border-purple-700/80", badgeClass: "bg-purple-500/20 text-purple-300" },
    ];

    const badgeToneClass = (tone: FindingItem["primaryBadge"]["tone"]) => {
        switch (tone) {
            case "red": return "bg-red-950/80 text-red-300 border border-red-800/70";
            case "amber": return "bg-amber-950/80 text-amber-300 border border-amber-700/70";
            case "orange": return "bg-orange-950/80 text-orange-300 border border-orange-700/70";
            case "cyan": return "bg-cyan-950/80 text-cyan-300 border border-cyan-700/70";
            case "blue": return "bg-blue-950/80 text-blue-300 border border-blue-700/70";
            case "purple": return "bg-purple-950/80 text-purple-300 border border-purple-800/70";
        }
    };

    return (
        <div className="flex-1 h-full min-h-0 flex flex-col bg-slate-900/60 border border-slate-800 rounded-2xl shadow-xl overflow-hidden">
            {/* Header & Search Bar */}
            <div className="p-4 border-b border-slate-800 flex flex-col gap-3 shrink-0 bg-slate-950/80 backdrop-blur-md">
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                        <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-400 shrink-0">
                            <ShieldAlert className="w-6 h-6" />
                        </div>
                        <div>
                            <h2 className="text-base font-bold text-white tracking-tight flex items-center gap-2 flex-wrap">
                                Remediation &amp; Hygiene Center
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/10 text-amber-300 border border-amber-500/30">
                                    {counts.all} Actionable Finding{counts.all === 1 ? "" : "s"}
                                </span>
                            </h2>
                            <p className="text-xs text-slate-400">
                                Surface auth failures, CRMC→Cooper TACACS migration targets, cleartext Telnet, weak SSH ciphers, local fallbacks, and unverified site names.
                            </p>
                        </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                        <div className="relative w-full lg:w-64">
                            <Search className="w-4 h-4 absolute left-3 top-2.5 text-slate-500 pointer-events-none" />
                            <input
                                type="text"
                                placeholder="Filter hostname, IP, site, cred..."
                                value={search}
                                onChange={(e) => { setSearch(e.target.value); setPage(1); }}
                                className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-10 pr-8 py-2 text-xs text-white placeholder:text-slate-600 focus:outline-none focus:border-blue-500 transition"
                                style={{ paddingLeft: "2.5rem" }}
                            />
                            {search && (
                                <button
                                    type="button"
                                    onClick={() => { setSearch(""); setPage(1); }}
                                    className="absolute right-2.5 top-2.5 text-slate-500 hover:text-slate-300 p-0.5 rounded cursor-pointer"
                                    title="Clear search"
                                >
                                    <X className="w-3.5 h-3.5" />
                                </button>
                            )}
                        </div>

                        <button
                            type="button"
                            onClick={handleExportCsv}
                            disabled={sorted.length === 0}
                            className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 hover:text-white text-xs font-semibold border border-slate-700 transition flex items-center gap-1.5 cursor-pointer shrink-0"
                            title="Export current filtered list to CSV"
                        >
                            <Download className="w-3.5 h-3.5 text-emerald-400" />
                            <span>Export CSV</span>
                        </button>
                    </div>
                </div>

                {/* Category Filter Pills */}
                <div className="flex flex-wrap items-center gap-1.5">
                    {pillDefs.map((p) => {
                        const isActive = filterTab === p.id;
                        const cnt = counts[p.id];
                        return (
                            <button
                                key={p.id}
                                type="button"
                                onClick={() => { setFilterTab(p.id); setPage(1); }}
                                className={`px-2.5 py-1 rounded-lg text-xs font-medium border transition cursor-pointer flex items-center gap-1.5 ${
                                    isActive
                                        ? `${p.activeClass} shadow-sm`
                                        : "bg-slate-950/70 border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700"
                                }`}
                            >
                                {p.icon}
                                <span>{p.label}</span>
                                <span className={`px-1.5 py-0.2 rounded-full text-[10px] font-mono ${isActive ? p.badgeClass : "bg-slate-800 text-slate-400"}`}>
                                    {cnt}
                                </span>
                            </button>
                        );
                    })}
                </div>
            </div>

            {/* Top Pagination Controls */}
            {filtered.length > 0 && (
                <div className="shrink-0 px-4 py-2.5 bg-slate-950/80 border-b border-slate-800/90">
                    <PaginationControls
                        totalRecords={filtered.length}
                        page={page}
                        limit={limit}
                        limitOptions={[10, 25, 50, 100]}
                        onPageChange={setPage}
                        onLimitChange={(l) => { setLimit(l); setPage(1); }}
                        showLimitSelector={true}
                    />
                </div>
            )}

            {/* Table Body */}
            <div className="flex-1 min-h-0 overflow-auto custom-scrollbar relative bg-slate-950/40">
                {filtered.length === 0 ? (
                    <div className="h-full min-h-[320px] flex flex-col items-center justify-center p-8 text-center space-y-2">
                        <div className="w-12 h-12 rounded-full bg-emerald-500/10 text-emerald-400 mx-auto flex items-center justify-center">
                            <Wrench className="w-6 h-6" />
                        </div>
                        <p className="text-sm font-semibold text-slate-200">
                            {search ? "No matching findings for your search." : "Clean slate — no findings in this category!"}
                        </p>
                    </div>
                ) : (
                    <table className="w-full text-left border-collapse text-xs">
                        <thead className="sticky top-0 z-10 bg-slate-950/95 backdrop-blur-md text-[10px] uppercase tracking-wider text-slate-400 border-b border-slate-800">
                            <tr>
                                <th className="py-3 px-4 font-bold cursor-pointer select-none hover:text-white" onClick={() => handleSort("hostname")}>
                                    Device / IP {renderSortIndicator("hostname")}
                                </th>
                                <th className="py-3 px-3 font-bold cursor-pointer select-none hover:text-white" onClick={() => handleSort("site")}>
                                    Site {renderSortIndicator("site")}
                                </th>
                                <th className="py-3 px-3 font-bold cursor-pointer select-none hover:text-white" onClick={() => handleSort("platform")}>
                                    Platform / Cred {renderSortIndicator("platform")}
                                </th>
                                <th className="py-3 px-4 font-bold cursor-pointer select-none hover:text-white" onClick={() => handleSort("category")}>
                                    Finding &amp; Details {renderSortIndicator("category")}
                                </th>
                                <th className="py-3 px-4 font-bold">Remediation Action</th>
                                <th className="py-3 px-4 font-bold text-right">Actions</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/70 font-mono">
                            {paginatedItems.map((item) => {
                                const isUpdatingThis = updatingHost === item.hostname;
                                const isEditingSite = editingSiteHost === item.hostname;
                                const discHost = item.discoveredVia ? item.discoveredVia.split(" ")[0].replace(/[()]/g, "") : "";
                                const targetInspectHost = item.device?.status === "REACHABLE" ? item.hostname : discHost;

                                return (
                                    <tr key={`${item.hostname}-${item.ip}`} className="hover:bg-slate-900/60 transition">
                                        {/* Device / IP */}
                                        <td className="py-3 px-4">
                                            <div className="flex items-center gap-2">
                                                <Server className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                                                <div>
                                                    <div className="font-bold text-slate-100 flex items-center gap-1.5">
                                                        <span>{item.hostname}</span>
                                                        <button
                                                            type="button"
                                                            onClick={() => handleCopy(item.ip || item.hostname)}
                                                            className="text-slate-500 hover:text-slate-200 transition cursor-pointer"
                                                            title="Copy IP"
                                                        >
                                                            {copiedHost === (item.ip || item.hostname)
                                                                ? <Check className="w-3 h-3 text-emerald-400" />
                                                                : <Copy className="w-3 h-3" />}
                                                        </button>
                                                    </div>
                                                    <div className="text-[11px] text-slate-400">{item.ip || "No IP"}</div>
                                                </div>
                                            </div>
                                        </td>

                                        {/* Site */}
                                        <td className="py-3 px-3">
                                            {isEditingSite ? (
                                                <div className="flex items-center gap-1">
                                                    <input
                                                        type="text"
                                                        value={siteDraft}
                                                        onChange={(e) => setSiteDraft(e.target.value.toUpperCase())}
                                                        placeholder="e.g. CRMC"
                                                        className="w-20 bg-slate-950 border border-blue-500 rounded px-1.5 py-0.5 text-[11px] text-white uppercase focus:outline-none"
                                                        autoFocus
                                                        onKeyDown={(e) => {
                                                            if (e.key === "Enter") handleSaveSiteOverride(item);
                                                            if (e.key === "Escape") setEditingSiteHost(null);
                                                        }}
                                                    />
                                                    <button
                                                        type="button"
                                                        onClick={() => handleSaveSiteOverride(item)}
                                                        disabled={isUpdatingThis}
                                                        className="p-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white cursor-pointer"
                                                        title="Save Site Override"
                                                    >
                                                        <Check className="w-3 h-3" />
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() => setEditingSiteHost(null)}
                                                        className="p-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                                                        title="Cancel"
                                                    >
                                                        <X className="w-3 h-3" />
                                                    </button>
                                                </div>
                                            ) : (
                                                <span className={`inline-block px-2 py-0.5 rounded text-[11px] font-bold ${
                                                    item.categories.has("site_verify")
                                                        ? "bg-blue-950/70 text-blue-300 border border-blue-700/70"
                                                        : "bg-slate-800/80 text-slate-300 border border-slate-700/60"
                                                }`}>
                                                    {item.site}
                                                </span>
                                            )}
                                        </td>

                                        {/* Platform / Cred */}
                                        <td className="py-3 px-3">
                                            <div className="text-[11px] text-slate-300 max-w-[160px] truncate" title={item.platform}>
                                                {item.platform}
                                            </div>
                                            <div className="mt-1 flex items-center gap-1 flex-wrap">
                                                <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                                                    item.effectiveCred.startsWith("CRMC_")
                                                        ? "bg-cyan-950/80 text-cyan-300 border border-cyan-800/60"
                                                        : item.effectiveCred.includes("LOCAL")
                                                        ? "bg-amber-950/80 text-amber-300 border border-amber-800/60"
                                                        : item.effectiveCred.startsWith("COOPER_TACACS")
                                                        ? "bg-emerald-950/80 text-emerald-300 border border-emerald-800/60"
                                                        : "bg-slate-800 text-slate-400"
                                                }`}>
                                                    {item.effectiveCred}
                                                </span>
                                            </div>
                                        </td>

                                        {/* Finding & Details */}
                                        <td className="py-3 px-4">
                                            <div className="max-w-[300px]">
                                                <div className="flex flex-wrap gap-1 mb-1">
                                                    <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-sans font-bold uppercase ${badgeToneClass(item.primaryBadge.tone)}`}>
                                                        {item.primaryBadge.label}
                                                    </span>
                                                    {item.categories.size > 1 && (
                                                        <span className="inline-block px-1.5 py-0.5 rounded text-[10px] font-sans bg-slate-800 text-slate-300 border border-slate-700">
                                                            +{item.categories.size - 1} more
                                                        </span>
                                                    )}
                                                </div>
                                                <p className="text-[11px] text-slate-300 truncate" title={item.reason}>
                                                    {item.reason}
                                                </p>
                                                {item.discoveredVia && (
                                                    <p className="text-[10px] text-slate-500 truncate mt-0.5" title={item.discoveredVia}>
                                                        via {item.discoveredVia}
                                                    </p>
                                                )}
                                            </div>
                                        </td>

                                        {/* Remediation Action */}
                                        <td className="py-3 px-4 font-sans text-[11px] text-slate-300 max-w-[260px]">
                                            <span className="flex items-start gap-1.5">
                                                {item.isVendor
                                                    ? <ShieldCheck className="w-3.5 h-3.5 shrink-0 text-purple-400 mt-0.5" />
                                                    : item.categories.has("telnet") || item.categories.has("legacy_ssh")
                                                    ? <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-400 mt-0.5" />
                                                    : <Info className="w-3.5 h-3.5 shrink-0 text-blue-400 mt-0.5" />}
                                                <span>{item.remediationTip}</span>
                                            </span>
                                        </td>

                                        {/* Actions */}
                                        <td className="py-3 px-4 text-right font-sans">
                                            <div className="flex items-center justify-end gap-1.5 flex-wrap">
                                                {item.categories.has("site_verify") && !isEditingSite && (
                                                    <button
                                                        type="button"
                                                        onClick={() => {
                                                            setEditingSiteHost(item.hostname);
                                                            setSiteDraft(item.site === "UNK" ? "" : item.site);
                                                        }}
                                                        className="px-2 py-1 text-xs font-semibold rounded-lg bg-blue-950/70 hover:bg-blue-900/80 text-blue-300 border border-blue-700/60 transition cursor-pointer"
                                                        title="Verify or override authoritative site code"
                                                    >
                                                        Verify Site
                                                    </button>
                                                )}

                                                <button
                                                    type="button"
                                                    onClick={() => handleToggleVendorManaged(item)}
                                                    disabled={isUpdatingThis}
                                                    className={`px-2 py-1 text-xs font-semibold rounded-lg border transition flex items-center gap-1 cursor-pointer disabled:opacity-50 ${
                                                        item.isVendor
                                                            ? "bg-purple-950/60 hover:bg-purple-900/80 text-purple-300 border-purple-700/60"
                                                            : "bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white border-slate-700"
                                                    }`}
                                                    title={item.isVendor ? "Remove Vendor Managed flag" : "Flag as Vendor Managed"}
                                                >
                                                    {isUpdatingThis ? (
                                                        <Loader2 className="w-3 h-3 animate-spin text-purple-400" />
                                                    ) : item.isVendor ? (
                                                        <ShieldCheck className="w-3 h-3 text-purple-400" />
                                                    ) : (
                                                        <Tag className="w-3 h-3 text-slate-400" />
                                                    )}
                                                    <span>{item.isVendor ? "Unflag" : "Vendor"}</span>
                                                </button>

                                                {targetInspectHost && (
                                                    <button
                                                        type="button"
                                                        onClick={() => onSelectDevice(targetInspectHost)}
                                                        className="px-2 py-1 text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-slate-200 hover:text-white border border-slate-700 rounded-lg transition cursor-pointer"
                                                        title={`Inspect ${targetInspectHost} on topology`}
                                                    >
                                                        Inspect
                                                    </button>
                                                )}
                                            </div>
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                )}
            </div>

            {/* Bottom Pagination Controls */}
            {filtered.length > 0 && (
                <div className="shrink-0 px-4 py-2.5 bg-slate-950/80 border-t border-slate-800/90">
                    <PaginationControls
                        totalRecords={filtered.length}
                        page={page}
                        limit={limit}
                        limitOptions={[10, 25, 50, 100]}
                        onPageChange={setPage}
                        onLimitChange={(l) => { setLimit(l); setPage(1); }}
                        showLimitSelector={true}
                    />
                </div>
            )}
        </div>
    );
}
