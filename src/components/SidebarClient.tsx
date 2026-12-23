"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { 
    LayoutDashboard, Wrench, Shield, Server, Network, Lock, 
    ShieldAlert, ShieldCheck, Globe, Map, Users, Key, 
    ClipboardList, Activity, MessageSquare, Mail, BellRing, FileText, Layers,
    DownloadCloud, Link2, UserX, Archive, Cloud, Wifi, PhoneCall, Flame
} from "lucide-react";
import packageJson from "../../package.json";
import FeedbackModal from "./FeedbackModal";
import Clock from "./Clock";
import { useSidebar } from "./SidebarContext";

export default function SidebarClient({ role, permissions = [] }: { role: string, permissions?: string[] }) {
    const pathname = usePathname();
    const { isCollapsed, isMobileOpen, closeMobile } = useSidebar();
    const normalizedRole = String(role || "USER").toUpperCase();
    const isAdmin = normalizedRole === "ADMIN";
    const isAnalyst = normalizedRole === "ANALYST" || isAdmin;

    const hasPermission = (toolId: string) => isAdmin || permissions.includes(toolId);

    return (
        <>
            {isMobileOpen && (
                <div 
                    className="sidebar-backdrop" 
                    onClick={closeMobile}
                    aria-hidden="true"
                />
            )}
            <aside className={`sidebar ${isCollapsed ? "collapsed" : ""} ${isMobileOpen ? "mobile-open" : ""}`}>
                <div className="brand mb-2">
                    <Shield size={24} color="var(--accent-primary)" className="shrink-0" />
                    <span className="brand-text">InfoSec Tools</span>
                </div>

                <div className="pl-4 clock-container">
                    <Clock />
                </div>

                <nav className="flex flex-col gap-1">
                    <div className="nav-section">Main</div>
                    <Link 
                        href="/" 
                        onClick={closeMobile} 
                        title={isCollapsed ? "Dashboard" : undefined}
                        className={`nav-link ${pathname === "/" ? "active" : ""}`}
                    >
                        <LayoutDashboard size={20} className="shrink-0" />
                        <span className="nav-text">Dashboard</span>
                    </Link>

                    <Link 
                        href="/queries" 
                        onClick={closeMobile} 
                        title={isCollapsed ? "System Tools" : undefined}
                        className={`nav-link ${pathname === "/queries" ? "active" : ""}`}
                    >
                        <Wrench size={20} className="shrink-0" />
                        <span className="nav-text">System Tools</span>
                    </Link>

                    {/* Consolidated Tool Links */}
                    {(isAnalyst || permissions.length > 0) && (
                        <>
                            {/* Perimeter & Access Group */}
                            {(hasPermission('firewall') || hasPermission('cisco-ftd') || hasPermission('palo-alto') || hasPermission('meraki') || hasPermission('wireless') || hasPermission('crawler') || hasPermission('voice') || hasPermission('ise') || hasPermission('ise-tacacs') || hasPermission('account-lockout')) && (
                                <>
                                    <div className="nav-section mt-3">Perimeter & Access</div>
                                    <div className={isCollapsed ? "flex flex-col gap-1" : "ml-4 flex flex-col gap-1"}>
                                        {hasPermission('firewall') && (
                                            <Link 
                                                href="/queries/firewall" 
                                                onClick={closeMobile}
                                                title={isCollapsed ? "Cisco Firewall Utilities" : undefined}
                                                className={`nav-link text-[0.9rem] ${pathname.startsWith("/queries/firewall") ? "active" : ""}`}
                                            >
                                                <Shield size={18} className="shrink-0" />
                                                <span className="nav-text">Cisco Firewall Utilities</span>
                                            </Link>
                                        )}
                                        {hasPermission('cisco-ftd') && (
                                            <Link 
                                                href="/queries/cisco-ftd" 
                                                onClick={closeMobile}
                                                title={isCollapsed ? "Cisco FTD Monitor" : undefined}
                                                className={`nav-link text-[0.9rem] ${pathname.startsWith("/queries/cisco-ftd") ? "active" : ""}`}
                                            >
                                                <ShieldCheck size={18} className="shrink-0 text-sky-400" />
                                                <span className="nav-text">Cisco FTD Monitor</span>
                                            </Link>
                                        )}
                                        {hasPermission('palo-alto') && (
                                            <Link 
                                                href="/queries/palo-alto" 
                                                onClick={closeMobile}
                                                title={isCollapsed ? "Cape Palo Alto Firewalls" : undefined}
                                                className={`nav-link text-[0.9rem] ${pathname.startsWith("/queries/palo-alto") ? "active" : ""}`}
                                            >
                                                <Flame size={18} className="shrink-0 text-orange-400" />
                                                <span className="nav-text">Cape Palo Alto</span>
                                            </Link>
                                        )}
                                        {hasPermission('meraki') && (
                                            <Link 
                                                href="/queries/meraki" 
                                                onClick={closeMobile}
                                                title={isCollapsed ? "Cisco Meraki Infrastructure" : undefined}
                                                className={`nav-link text-[0.9rem] ${pathname.startsWith("/queries/meraki") ? "active" : ""}`}
                                            >
                                                <Cloud size={18} className="shrink-0 text-emerald-400" />
                                                <span className="nav-text">Cisco Meraki Cloud</span>
                                            </Link>
                                        )}
                                        {hasPermission('wireless') && (
                                            <Link 
                                                href="/queries/wireless" 
                                                onClick={closeMobile}
                                                title={isCollapsed ? "Enterprise Wireless Monitor" : undefined}
                                                className={`nav-link text-[0.9rem] ${pathname.startsWith("/queries/wireless") ? "active" : ""}`}
                                            >
                                                <Wifi size={18} className="shrink-0 text-cyan-400" />
                                                <span className="nav-text">Enterprise Wireless</span>
                                            </Link>
                                        )}
                                        {hasPermission('voice') && (
                                            <Link 
                                                href="/queries/voice" 
                                                onClick={closeMobile}
                                                title={isCollapsed ? "Cisco Voice & Unity Triage" : undefined}
                                                className={`nav-link text-[0.9rem] ${pathname.startsWith("/queries/voice") ? "active" : ""}`}
                                            >
                                                <PhoneCall size={18} className="shrink-0 text-emerald-400" />
                                                <span className="nav-text">Cisco Voice &amp; Unity</span>
                                            </Link>
                                        )}
                                        {hasPermission('crawler') && (
                                            <Link 
                                                href="/admin/crawler" 
                                                onClick={closeMobile}
                                                title={isCollapsed ? "Enterprise Network" : undefined}
                                                className={`nav-link text-[0.9rem] ${pathname.startsWith("/admin/crawler") ? "active" : ""}`}
                                            >
                                                <Network size={18} className="shrink-0 text-cyan-400" />
                                                <span className="nav-text">Enterprise Network</span>
                                            </Link>
                                        )}
                                        {hasPermission('ise') && (
                                            <Link 
                                                href="/queries/ise" 
                                                onClick={closeMobile}
                                                title={isCollapsed ? "Cisco ISE Center" : undefined}
                                                className={`nav-link text-[0.9rem] ${pathname.startsWith("/queries/ise") ? "active" : ""}`}
                                            >
                                                <Server size={18} className="shrink-0" />
                                                <span className="nav-text">Cisco ISE Center</span>
                                            </Link>
                                        )}
                                        {hasPermission('account-lockout') && (
                                            <Link 
                                                href="/queries/account-lockout" 
                                                onClick={closeMobile}
                                                title={isCollapsed ? "Account Lockout Investigator" : undefined}
                                                className={`nav-link text-[0.9rem] ${pathname.startsWith("/queries/account-lockout") ? "active" : ""}`}
                                            >
                                                <UserX size={18} className="shrink-0 text-amber-400" />
                                                <span className="nav-text">Account Lockouts</span>
                                            </Link>
                                        )}
                                        {hasPermission('ise-tacacs') && (
                                            <Link 
                                                href="/queries/tacacs" 
                                                onClick={closeMobile}
                                                title={isCollapsed ? "TACACS+ Administration" : undefined}
                                                className={`nav-link text-[0.9rem] ${pathname.startsWith("/queries/tacacs") ? "active" : ""}`}
                                            >
                                                <Lock size={18} className="shrink-0" />
                                                <span className="nav-text">TACACS+ Administration</span>
                                            </Link>
                                        )}
                                    </div>
                                </>
                            )}

                            {/* VPN Solutions Group */}
                            {(hasPermission('vpn') || hasPermission('vpn-reporting') || hasPermission('vpn-s2s')) && (
                                <>
                                    <div className="nav-section mt-3">VPN Solutions</div>
                                    <div className={isCollapsed ? "flex flex-col gap-1" : "ml-4 flex flex-col gap-1"}>
                                        {hasPermission('vpn') && (
                                            <Link 
                                                href="/queries/vpn" 
                                                onClick={closeMobile}
                                                title={isCollapsed ? "Remote Access VPN" : undefined}
                                                className={`nav-link text-[0.9rem] ${pathname === "/queries/vpn" ? "active" : ""}`}
                                            >
                                                <Network size={18} className="shrink-0 text-sky-400" />
                                                <span className="nav-text">Remote Access VPN</span>
                                            </Link>
                                        )}
                                        {hasPermission('vpn-reporting') && (
                                            <Link 
                                                href="/queries/vpn-reporting" 
                                                onClick={closeMobile}
                                                title={isCollapsed ? "Remote Access VPN Reporting" : undefined}
                                                className={`nav-link text-[0.9rem] ${pathname.startsWith("/queries/vpn-reporting") ? "active" : ""}`}
                                            >
                                                <FileText size={18} className="shrink-0 text-indigo-400" />
                                                <span className="nav-text">RA VPN Reporting</span>
                                            </Link>
                                        )}
                                        {hasPermission('vpn-s2s') && (
                                            <Link 
                                                href="/queries/vpn-s2s" 
                                                onClick={closeMobile}
                                                title={isCollapsed ? "Site-to-Site VPN" : undefined}
                                                className={`nav-link text-[0.9rem] ${pathname.startsWith("/queries/vpn-s2s") ? "active" : ""}`}
                                            >
                                                <Link2 size={18} className="shrink-0 text-cyan-400" />
                                                <span className="nav-text">Site-to-Site VPN</span>
                                            </Link>
                                        )}
                                    </div>
                                </>
                            )}

                            {/* Threat Intelligence & Telemetry Group */}
                            {(hasPermission('protocol-hygiene') || hasPermission('hibp-account') || hasPermission('hibp-domain') || hasPermission('threat-intel') || hasPermission('ironport') || hasPermission('bec') || hasPermission('etd') || hasPermission('netscaler') || hasPermission('notification-center')) && (
                                <>
                                    <div className="nav-section mt-3">Threat & Mail Telemetry</div>
                                    <div className={isCollapsed ? "flex flex-col gap-1" : "ml-4 flex flex-col gap-1"}>
                                    {hasPermission('protocol-hygiene') && (
                                        <Link 
                                            href="/queries/protocol-hygiene" 
                                            onClick={closeMobile}
                                            title={isCollapsed ? "Protocol Hygiene & Legacy Crypto" : undefined}
                                            className={`nav-link text-[0.9rem] ${pathname.startsWith("/queries/protocol-hygiene") ? "active" : ""}`}
                                        >
                                            <Lock size={18} className="shrink-0 text-rose-400" />
                                            <span className="nav-text">Protocol Hygiene</span>
                                        </Link>
                                    )}
                                    {hasPermission('hibp-account') && (
                                        <Link 
                                            href="/queries/hibp/account" 
                                            onClick={closeMobile}
                                            title={isCollapsed ? "HIBP Account Security" : undefined}
                                            className={`nav-link text-[0.9rem] ${pathname.startsWith("/queries/hibp/account") ? "active" : ""}`}
                                        >
                                            <ShieldAlert size={18} className="shrink-0" />
                                            <span className="nav-text">HIBP Account Security</span>
                                        </Link>
                                    )}
                                    {hasPermission('hibp-domain') && (
                                        <Link 
                                            href="/queries/hibp/domain" 
                                            onClick={closeMobile}
                                            title={isCollapsed ? "HIBP Domain Security" : undefined}
                                            className={`nav-link text-[0.9rem] ${pathname.startsWith("/queries/hibp/domain") ? "active" : ""}`}
                                        >
                                            <ShieldCheck size={18} className="shrink-0" />
                                            <span className="nav-text">HIBP Domain Security</span>
                                        </Link>
                                    )}
                                    {hasPermission('threat-intel') && (
                                        <Link 
                                            href="/queries/threat-intel" 
                                            onClick={closeMobile}
                                            title={isCollapsed ? "Threat Intelligence" : undefined}
                                            className={`nav-link text-[0.9rem] ${pathname.startsWith("/queries/threat-intel") ? "active" : ""}`}
                                        >
                                            <Globe size={18} className="shrink-0" />
                                            <span className="nav-text">Threat Intelligence</span>
                                        </Link>
                                    )}
                                    {hasPermission('ironport') && (
                                        <Link 
                                            href="/queries/ironport" 
                                            onClick={closeMobile}
                                            title={isCollapsed ? "IronPort Telemetry" : undefined}
                                            className={`nav-link text-[0.9rem] ${pathname === "/queries/ironport" ? "active" : ""}`}
                                        >
                                            <Mail size={18} className="shrink-0" />
                                            <span className="nav-text">IronPort Telemetry</span>
                                        </Link>
                                    )}
                                    {hasPermission('bec') && (
                                        <Link 
                                            href="/queries/bec" 
                                            onClick={closeMobile}
                                            title={isCollapsed ? "M365 BEC Threat Hunter" : undefined}
                                            className={`nav-link text-[0.9rem] ${pathname.startsWith("/queries/bec") ? "active" : ""}`}
                                        >
                                            <ShieldAlert size={18} className="shrink-0 text-amber-400" />
                                            <span className="nav-text">M365 BEC Threat Hunter</span>
                                        </Link>
                                    )}
                                    {hasPermission('etd') && (
                                        <Link 
                                            href="/queries/etd" 
                                            onClick={closeMobile}
                                            title={isCollapsed ? "Cisco ETD Center" : undefined}
                                            className={`nav-link text-[0.9rem] ${pathname.startsWith("/queries/etd") ? "active" : ""}`}
                                        >
                                            <ShieldAlert size={18} className="shrink-0 text-red-400" />
                                            <span className="nav-text">Cisco ETD Center</span>
                                        </Link>
                                    )}
                                    {hasPermission('netscaler') && (
                                        <Link 
                                            href="/queries/netscaler" 
                                            onClick={closeMobile}
                                            title={isCollapsed ? "NetScaler Gateway & ADC" : undefined}
                                            className={`nav-link text-[0.9rem] ${pathname.startsWith("/queries/netscaler") ? "active" : ""}`}
                                        >
                                            <Layers size={18} className="shrink-0 text-teal-400" />
                                            <span className="nav-text">NetScaler Gateway</span>
                                        </Link>
                                    )}
                                    {hasPermission('notification-center') && (
                                        <Link 
                                            href="/notifications" 
                                            onClick={closeMobile}
                                            title={isCollapsed ? "Notification Center" : undefined}
                                            className={`nav-link text-[0.9rem] ${pathname.startsWith("/notifications") ? "active" : ""}`}
                                        >
                                            <BellRing size={18} className="shrink-0 text-amber-400" />
                                            <span className="nav-text">Notification Center</span>
                                        </Link>
                                    )}
                                    </div>
                                </>
                            )}
                        </>
                    )}

                    {(isAdmin || hasPermission('graylog-exporter')) && (
                        <>
                            <div className="nav-section mt-4">Utilities</div>
                            <Link 
                                href="/utilities/graylog-exporter" 
                                onClick={closeMobile} 
                                title={isCollapsed ? "Graylog Exporter" : undefined}
                                className={`nav-link ${pathname.startsWith("/utilities/graylog-exporter") ? "active" : ""}`}
                            >
                                <DownloadCloud size={20} className="shrink-0 text-cyan-400" />
                                <span className="nav-text">Graylog Exporter</span>
                            </Link>
                        </>
                    )}

                    {isAdmin && (
                        <>
                            <div className="nav-section mt-4">Settings & Admin</div>
                            <Link 
                                href="/users" 
                                onClick={closeMobile}
                                title={isCollapsed ? "Account Management" : undefined}
                                className={`nav-link ${pathname === "/users" ? "active" : ""}`}
                            >
                                <Users size={20} className="shrink-0" />
                                <span className="nav-text">Account Management</span>
                            </Link>
                            <Link 
                                href="/users/permissions" 
                                onClick={closeMobile}
                                title={isCollapsed ? "Tool Permissions" : undefined}
                                className={`nav-link ${pathname === "/users/permissions" ? "active" : ""}`}
                            >
                                <Key size={20} className="shrink-0" />
                                <span className="nav-text">Tool Permissions</span>
                            </Link>
                            <Link 
                                href="/users/audit" 
                                onClick={closeMobile}
                                title={isCollapsed ? "Audit Logs" : undefined}
                                className={`nav-link ${pathname === "/users/audit" ? "active" : ""}`}
                            >
                                <ClipboardList size={20} className="shrink-0" />
                                <span className="nav-text">Audit Logs</span>
                            </Link>
                            <Link 
                                href="/users/health" 
                                onClick={closeMobile}
                                title={isCollapsed ? "System Health" : undefined}
                                className={`nav-link ${pathname === "/users/health" ? "active" : ""}`}
                            >
                                <Activity size={20} className="shrink-0" />
                                <span className="nav-text">System Health</span>
                            </Link>
                            <Link 
                                href="/admin/feedback" 
                                onClick={closeMobile}
                                title={isCollapsed ? "User Feedback" : undefined}
                                className={`nav-link ${pathname === "/admin/feedback" ? "active" : ""}`}
                            >
                                <MessageSquare size={20} className="shrink-0" />
                                <span className="nav-text">User Feedback</span>
                            </Link>
                            <Link 
                                href="/admin/vectra" 
                                onClick={closeMobile}
                                title={isCollapsed ? "Vectra Time Machine" : undefined}
                                className={`nav-link ${pathname === "/admin/vectra" ? "active" : ""}`}
                            >
                                <Network size={20} className="shrink-0" />
                                <span className="nav-text">Vectra Time Machine</span>
                            </Link>
                            <Link 
                                href="/admin/firewall-v2" 
                                onClick={closeMobile} 
                                title={isCollapsed ? "FTD Operations (V2)" : undefined}
                                className={`nav-link ${pathname === "/admin/firewall-v2" ? "active" : ""}`}
                            >
                                <Shield size={20} className="shrink-0 text-amber-400" />
                                <span className="nav-text flex items-center justify-between w-full">
                                    <span>FTD Operations</span>
                                    <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30">V2</span>
                                </span>
                            </Link>
                            <Link 
                                href="/admin/incidents" 
                                onClick={closeMobile} 
                                title={isCollapsed ? "Incident Archive" : undefined}
                                className={`nav-link ${pathname.startsWith("/admin/incidents") ? "active" : ""}`}
                            >
                                <Archive size={20} className="shrink-0 text-red-400" />
                                <span className="nav-text">Incident Archive</span>
                            </Link>
                        </>
                    )}

                    {(isAdmin || hasPermission('api-keys')) && (
                        <Link 
                            href="/admin/api-keys" 
                            onClick={closeMobile} 
                            title={isCollapsed ? "API Credentials" : undefined}
                            className={`nav-link ${pathname === "/admin/api-keys" ? "active" : ""}`}
                        >
                            <Key size={20} className="shrink-0 text-indigo-400" />
                            <span className="nav-text">API Credentials</span>
                        </Link>
                    )}
                </nav>

                {/* Feedback & Version Footer */}
                <div className="mt-auto pt-4 flex flex-col gap-3">
                    <FeedbackModal />
                    <div 
                        className="text-center text-xs text-text-muted version-text select-none"
                        title={`InfoSec Tools v${packageJson.version}`}
                    >
                        v{packageJson.version}
                    </div>
                </div>
            </aside>
        </>
    );
}

