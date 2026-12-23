import { auth } from "@/lib/auth";
import { getEffectivePermissions } from "@/app/actions/permissions";
import { ShieldAlert, Activity, Lock, Terminal, ShieldCheck, Wifi, Globe, Shield, Server, Network, Mail, FileText, Link2, UserX, Cloud } from "lucide-react";
import QueriesPageClient from "./QueriesPageClient";

export default async function QueriesPage() {
    const session = await auth();
    const role = (session?.user as any)?.role || "USER";
    const userId = session?.user?.id;
    const normalizedRole = String(role).toUpperCase();
    const isAdmin = normalizedRole === "ADMIN";
    
    // Fetch dynamic effective permissions (role + user overrides)
    const permissions = await getEffectivePermissions(userId, normalizedRole);
    const hasPermission = (toolId: string) => isAdmin || permissions.includes(toolId);

    const tools = [
        {
            id: 'firewall',
            category: 'Perimeter & Access',
            title: "Cisco Firewall Utilities",
            href: "/queries/firewall",
            description: "Query IP shuns across edge firewalls and audit background 'Guardian' automation events.",
            icon: <Shield size={24} />
        },
        {
            id: 'cisco-ftd',
            category: 'Perimeter & Access',
            title: "Cisco FTD Monitor",
            href: "/queries/cisco-ftd",
            description: "FMC-backed live FTD fleet & HA health, operational interface inspector, Packet Tracer, health alerts, and FMC audit logs.",
            icon: <Shield size={24} className="text-sky-400" />
        },
        {
            id: 'palo-alto',
            category: 'Perimeter & Access',
            title: "Cape Palo Alto Firewall",
            href: "/queries/palo-alto",
            description: "PA-3020 interface throughput & utilization, top talkers, traffic allow/deny search, IPS threats, and HA system alerts.",
            icon: <Shield size={24} className="text-orange-400" />
        },
        {
            id: 'meraki',
            category: 'Perimeter & Access',
            title: "Cisco Meraki Cloud Infrastructure",
            href: "/queries/meraki",
            description: "Multi-org Cooper Health & Cape Regional (CRMC) MS switchport/CDP inspector, MX WAN & DHCP pool exhaustion monitor, and MR wireless telemetry.",
            icon: <Cloud size={24} className="text-emerald-400" />
        },
        {
            id: 'wireless',
            category: 'Perimeter & Access',
            title: "Enterprise Wireless Monitor",
            href: "/queries/wireless",
            description: "Unified wireless fleet monitor across Cisco 8540/9800 WLCs, CRMC Aruba controllers, and Meraki MR APs with client search, AP load, and live RSSI/SNR.",
            icon: <Wifi size={24} className="text-cyan-400" />
        },
        {
            id: 'voice',
            category: 'Perimeter & Access',
            title: "Cisco Voice & Unity Triage",
            href: "/queries/voice",
            description: "Search CUBE/VGW call history (CDR) by calling/called number or correlation ID, decode Q.850 disconnect causes, and inspect Cisco Unity VMREST audit failures.",
            icon: <Server size={24} className="text-emerald-400" />
        },
        {
            id: 'protocol-hygiene',
            category: 'Threat & Mail Telemetry',
            title: "Protocol Hygiene & Legacy Crypto",
            href: "/queries/protocol-hygiene",
            description: "Enterprise-wide deprecation radar powered by Vectra Stream metadata: Legacy TLS (< 1.2), Cleartext LDAP, Weak SSH, and NTLM failure hotspots.",
            icon: <Shield size={24} className="text-rose-400" />
        },
        {
            id: 'crawler',
            category: 'Perimeter & Access',
            title: "Enterprise Network",
            href: "/admin/crawler",
            description: "5-tier Auto-Atlas topology, Site & IDF Manager, 30-day real-CIDR IPAM & MAC tracker, Remediation & Hygiene, and hop-by-hop Path Tracer.",
            icon: <Network size={24} className="text-cyan-400" />
        },
        {
            id: 'ise',
            category: 'Perimeter & Access',
            title: "Cisco ISE Center",
            href: "/queries/ise",
            description: "Monitor real-time network authentication sessions and identity services for wired and wireless clients.",
            icon: <Server size={24} />
        },
        {
            id: 'account-lockout',
            category: 'Perimeter & Access',
            title: "Account Lockout & Auth Failure Investigator",
            href: "/queries/account-lockout",
            description: "Correlate Active Directory security logs with Cisco ISE EAP wireless telemetry to triage domain account lockouts.",
            icon: <UserX size={24} className="text-amber-400" />
        },
        {
            id: 'ise-tacacs',
            category: 'Perimeter & Access',
            title: "TACACS+ Administration",
            href: "/queries/tacacs",
            description: "Audit administrative access to network devices and track command executions across the infrastructure.",
            icon: <Lock size={24} />
        },
        {
            id: 'vpn',
            category: 'VPN Solutions',
            title: "Remote Access VPN Troubleshooting",
            href: "/queries/vpn",
            description: "Real-time AnyConnect active sessions, IP pool capacity, live session termination, and Graylog event telemetry.",
            icon: <Network size={24} className="text-sky-400" />
        },
        {
            id: 'vpn-reporting',
            category: 'VPN Solutions',
            title: "Remote Access VPN Reporting",
            href: "/queries/vpn-reporting",
            description: "Query historical AnyConnect connection and disconnect logs by username or IP address with customizable date ranges and 1-click CSV export.",
            icon: <FileText size={24} className="text-indigo-400" />
        },
        {
            id: 'vpn-s2s',
            category: 'VPN Solutions',
            title: "Site-to-Site VPN Monitor",
            href: "/queries/vpn-s2s",
            description: "Monitor and troubleshoot IPsec/IKE site-to-site VPN tunnels on Cisco FTD firewalls managed by Firepower Management Center (FMC).",
            icon: <Link2 size={24} className="text-cyan-400" />
        },
        {
            id: 'hibp-account',
            category: 'Threat Intelligence & Telemetry',
            title: "HIBP Account Security",
            href: "/queries/hibp/account",
            description: "Search the 'Have I Been Pwned' database to identify if specific accounts have been compromised in breaches.",
            icon: <ShieldAlert size={24} />
        },
        {
            id: 'hibp-domain',
            category: 'Threat Intelligence & Telemetry',
            title: "HIBP Domain Security",
            href: "/queries/hibp/domain",
            description: "Monitor domain-wide breach data to identify leaked credentials across all corporate employees.",
            icon: <ShieldCheck size={24} />
        },
        {
            id: 'threat-intel',
            category: 'Threat Intelligence & Telemetry',
            title: "Threat Intelligence",
            href: "/queries/threat-intel",
            description: "Query IP reputation, DNS zones, and file signatures correlated with Cisco Umbrella categorization.",
            icon: <Globe size={24} />
        },
        {
            id: 'ironport',
            category: 'Threat Intelligence & Telemetry',
            title: "IronPort Telemetry",
            href: "/queries/ironport",
            description: "Monitor Cisco IronPort logs from Old Graylog for health, mail delays, and threat metrics.",
            icon: <Mail size={24} />
        }
    ];

    const visibleTools = tools.filter(tool => hasPermission(tool.id));

    return <QueriesPageClient visibleTools={visibleTools} role={role} />;
}
