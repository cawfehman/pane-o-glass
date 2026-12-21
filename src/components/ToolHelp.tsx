"use client";

import { useState, useEffect } from "react";
import { HelpCircle, X, Shield, Sparkles, AlertCircle, Wrench, Terminal, Key, Cpu, Info, CheckCircle2, BookOpen, ExternalLink } from "lucide-react";

export interface ColorLegendItem {
    name: string;
    meaning: string;
    rgb: string;
}

export interface CapabilityItem {
    title: string;
    detail: string;
    tag?: string;
}

export interface TooltipDetails {
    title: string;
    version?: string;
    category?: string;
    description?: string;
    docsLink?: {
        label: string;
        href: string;
    };
    capabilities: CapabilityItem[];
    colors: ColorLegendItem[];
    shortcuts?: string[];
    backgroundJobs?: string[];
}

export const helpData: Record<string, TooltipDetails> = {
    "citrix-triage": {
        title: "Citrix NetScaler Login & Abuse Triage (Guardian)",
        version: "3.0.0",
        category: "Perimeter Threat Detection, Abuse Triage & Anomaly Review",
        description: "Real-time correlation of Citrix NetScaler AAA authentication failures, Imprivata RADIUS push timeouts/password errors, origin network intelligence, and verified employee login anomalies to protect corporate accounts and block credential attacks.",
        docsLink: {
            label: "SOC Guide: Reputation Ledger & 3-Strike System",
            href: "/docs/reputation-ledger-guide.html"
        },
        capabilities: [
            {
                title: "Citrix Anomaly Login Review Tracker & Operational Outreach",
                detail: "Surfaces suspicious login events on verified corporate employee accounts across 5 objective patterns: Foreign Origin, Untrusted/Blacklisted ASN, Failure Bursts Before Success, Multi-User Residential Sprays without anchor history, and Mitigated Blocks. Features 1-click SOC actions (Pardon & Allow, Confirm Block, Whitelist with mandatory justification, Acknowledge & Close) and integrates with Notification Center for 1-Click Sanitized Employee Advisories.",
                tag: "Anomaly Tracker"
            },
            {
                title: "Residential Threat Lens & Multi-Employee Household Exemption",
                detail: "Applies enhanced scrutiny to residential & business ISPs (Comcast, Comcast Business, Verizon, Verizon Business, Charter, etc.) to detect compromised routers and proxyware. Protects legitimate corporate users and multi-employee households (up to 2 active corporate AD accounts with prior authentication history) while strictly blocking IPs targeting ≥3 accounts or probing non-existent users.",
                tag: "Residential Lens"
            },
            {
                title: "Individual IP vs. ASN Blacklisting",
                detail: "Guarantees that residential & business broadband ASNs (e.g. AS7922 Comcast / Comcast Business, AS701 Verizon Business / Fios) are never blacklisted to prevent collateral damage to remote employees. Abusive attackers have their specific /32 IP shunned and locked on the Guardian Do-Not-Unshun Blacklist.",
                tag: "Precision Enforcement"
            },
            {
                title: "Triage Utilities ▾ Action Bar",
                detail: "Consolidates secondary analyst utilities into a clean dropdown menu: 'Scan Typo Candidates (7D)' (detects accidental typos on valid AD anchors), 'Search Shunned IPs' (queries active firewalls), 'Shun Confirmation Audit Log' (tracks operator blocks), and 'Export Verdict Matrix CSV' (exports all triage verdicts).",
                tag: "Triage Utilities"
            },
            {
                title: "Credential Stuffing & Password Spray Detection",
                detail: "Identifies horizontal password spray attacks (multiple distinct usernames from a single external IP) and vertical brute-force bursts (≥5 failures in ≤10 minutes).",
                tag: "Spray Detection"
            },
            {
                title: "Imprivata RADIUS & AD Verification",
                detail: "Correlates Imprivata ssoradius events to distinguish real password failures from benign smartphone Confirm ID push timeouts (MFA prompt expired while AD password was correct).",
                tag: "Imprivata Correlation"
            },
            {
                title: "Automated 5-Minute Auto-Shun Cycle",
                detail: "Runs a background cycle to inspect recent failures, evaluate Guardian rules, execute SSH perimeter shuns across all 4 Cisco ASA/FTD firewalls in a single batch, and register positive audit log entries.",
                tag: "Automated Defense"
            },
            {
                title: "Session Timeout & Query Parameter Synchronization",
                detail: "All active views, sub-views, and timeframes sync to URL query parameters (?tab=...&range=...&subview=...). When idle session timeouts occur, logging back in seamlessly restores your exact triage workspace.",
                tag: "Session State"
            }
        ],
        colors: [
            {
                name: "Abusive — Block",
                rgb: "239, 68, 68",
                meaning: "High-confidence attacker or credential spray. Recommended for immediate perimeter shun and Guardian Do-Not-Unshun blacklist."
            },
            {
                name: "Suspicious — Watch",
                rgb: "245, 158, 11",
                meaning: "Anomalous STA ticket probe or non-critical authentication spike. Monitored for repeat abuse."
            },
            {
                name: "Guardian Protected",
                rgb: "16, 185, 129",
                meaning: "Verified corporate user or legitimate 2-employee household with valid AD accounts on a US ISP."
            },
            {
                name: "Blacklisted ASN",
                rgb: "168, 85, 247",
                meaning: "Zero-tolerance cloud/hosting ASN where a single failure triggers immediate autoshun."
            },
            {
                name: "Anomaly: Verified Corporate Block",
                rgb: "239, 68, 68",
                meaning: "Automated block active on connection with a verified corporate employee (requires review in Anomaly Tracker)."
            }
        ],
        shortcuts: [
            "Switch between 'Source IP Evaluation', 'Impacted Users & Diagnosis', and 'Raw Auth Failure Stream' using the subview toggle.",
            "Click 'Triage Utilities ▾' to access Typo Candidate Scanner, Shun Search, Audit Logs, and CSV Export.",
            "Click 'Anomaly Review' tab to triage corporate employee login anomalies and dispatch 1-Click Advisories.",
            "Click 'Re-Evaluate & Reasoning' to view live step-by-step scoring rules.",
            "Click 'Citrix Timeline' on a user to trace full session forensics."
        ]
    },
    crawler: {
        title: "Enterprise Network (Topology, IPAM & Path Tracer)",
        version: "3.0.0",
        category: "Network Discovery, Topology & 30-Day IP/MAC Repository",
        description: "Automated read-only CDP/LLDP/EIGRP discovery, 5-tier Auto-Atlas drill-down topology, Blank Canvas map builder, 30-day real-CIDR IPAM & MAC tracker, Remediation & Hygiene center, and hop-by-hop L3/L2 Path Tracer.",
        capabilities: [
            {
                title: "Auto-Atlas 5-Tier Drill-Down & Blank Canvas",
                detail: "Automatically builds a navigable 5-tier map (Enterprise → Group → Site → Closet/IDF → Switch). Double-click any container to drill down, use mouse wheel for pure zoom, drag to arrange, or switch to Blank Canvas to build and save custom diagrams.",
                tag: "Topology Map"
            },
            {
                title: "IPAM & 30-Day IP / MAC Tracker",
                detail: "Indexes real-world VLAN SVIs, routing table CIDRs, wired ARP/MAC access ports, multi-vendor wireless clients, and Remote Access VPN IPs with 30-day rolling retention, server-side pagination, and full CSV export.",
                tag: "30-Day IPAM"
            },
            {
                title: "Situational Hover & Entity Enrichment Drawer",
                detail: "Hover any IP or MAC in IPAM for an instant PostgreSQL context preview; click to expand the slide-over drawer with Cisco ISE identity & device profile, AP upstream switchport, and MAC-pinned 30-day wireless RF sparkline.",
                tag: "Cross-Enrichment"
            },
            {
                title: "Remediation & Hygiene Center + Overview Reports",
                detail: "Surfaces actionable network hygiene issues (Auth Failures, Unreachable devices, Telnet/Legacy SSH, TACACS migration targets, and unverified site codes) alongside fleet-wide port utilization, hardware model, and IOS version reports.",
                tag: "Hygiene & Reports"
            },
            {
                title: "Strict Read-Only Enforcement & Encrypted Secrets",
                detail: "Whitelists only read-only 'show' inspection commands over SSH (with optional per-device Telnet fallback) and stores all crawl credentials AES-256-GCM encrypted at rest, decrypted only in memory.",
                tag: "Security Guard"
            },
            {
                title: "Hop-by-Hop IPv4 Path Tracer (Live & Historic)",
                detail: "Simulates Longest Prefix Match (LPM) packet forwarding between source and destination IPs across current or historical 30-day snapshots, resolving trunks, Port Channels (LAG), SVIs, and ARP bindings.",
                tag: "Path Tracer"
            }
        ],
        colors: [
            { name: "Cyan Strip (Layer 3 Switch)", meaning: "Routed core or distribution switch participating in IP routing protocols and SVIs.", rgb: "#0284c7" },
            { name: "Emerald Strip (Layer 2 Switch)", meaning: "Switched access closet stack or IDF switch providing port capacity.", rgb: "#10b981" },
            { name: "Amber Dashed Border (Unverified Boundary)", meaning: "Neighbor switch discovered at the max-hop boundary. Reachable via 1-click reseed.", rgb: "#f59e0b" },
            { name: "Red Node (Unreachable / Failed)", meaning: "Switch failed SSH connection (authentication failure, timeout, or refused).", rgb: "#ef4444" },
            { name: "Purple Chip [STK] (Cisco StackWise)", meaning: "Multi-chassis switch stack with per-member port inspection.", rgb: "#a855f7" },
            { name: "Cyan Edge [Po] (Port Channel / LAG)", meaning: "Bundled multi-link physical interfaces forming an EtherChannel / LAG trunk.", rgb: "#06b6d4" }
        ],
        shortcuts: [
            "Double-click any Group, Site, or Closet container in Auto-Atlas to drill down; scroll wheel zooms without unintended drill-down.",
            "Click any IP or MAC in the IPAM tab to open the cross-platform Entity Enrichment Drawer (ISE identity + 30d RF + switchport).",
            "Click Inspect on any item in Remediation & Hygiene to jump straight into Site & IDF Manager with its container highlighted.",
            "Press Esc or click backdrop to close modals and drawers."
        ],
        backgroundJobs: [
            "Nightly Network Crawler: Automated multi-worker read-only discovery with per-snapshot log retention and concurrency lock.",
            "30-Day IPAM Indexer: Correlates wired SVIs/ARP/MAC tables and routing table CIDRs into PostgreSQL with 30-day rolling pruning."
        ]
    },
    firewall: {
        title: "Cisco Firewall & Guardian",
        version: "3.0.0",
        category: "Perimeter Defense, 3-Strike SI Engine & Fleet Shun Operations",
        description: "Unified perimeter security suite orchestrating real-time edge telemetry, Cisco FMC 15-minute dynamic Security Intelligence synchronization, 3-strike progressive residential reputation ledger, Guardian permanent blacklisting, and 4-node ASA fleet shun operations.",
        docsLink: {
            label: "SOC Guide: Reputation Ledger & 3-Strike System",
            href: "/docs/reputation-ledger-guide.html"
        },
        capabilities: [
            {
                title: "Streamlined 4-Task Command Center Layout",
                detail: "Consolidates perimeter operations into 4 focused tabs: (1) 'Perimeter Telemetry' for live traffic and edge drop telemetry, (2) '3-Strike & SI Defense' for reputation triage and dynamic FMC feeds, (3) 'Guardian Blacklist' for permanent Do-Not-Unshun /32 IPs and hostile ASNs, and (4) 'ASA Shuns & CLI' unifying live fleet shun database, auto-unshun logs, and terminal CLI.",
                tag: "Task-Driven UX"
            },
            {
                title: "Collapsible Threat Investigator & Ad-Hoc Feed Drawers",
                detail: "Removes visual clutter via clean header drawers: 'Investigate IP / ASN' (deep-dives threat posture, ISP/ASN intelligence, FTD drops, VPN telemetry, and IPLocate on-the-spot enrichment) and 'Ad-Hoc Feed Block' (adds /32 IPs or CIDRs with optional instant ephemeral bridge shun). Clicking any IP in the ledger automatically opens the investigator drawer.",
                tag: "Collapsible Drawers"
            },
            {
                title: "Unified ASA Shuns & CLI Operations Hub",
                detail: "Combines the 4-firewall Shun Database (with Universalize Fleet failover hardening), Guardian Auto-Unshun Logs (with CSV export and AD resolution details), and interactive Manual Shun CLI under a unified tab with an internal segmented navigation bar.",
                tag: "Unified Fleet Shuns"
            },
            {
                title: "Suggested Problematic ASNs & 1-Click Blacklist",
                detail: "Proactively correlates 16,675 perimeter firewall shuns and 300,000+ VPN brute-force attack logs to surface high-density candidate attack ASNs (e.g. Clouvider, IT Hostline, Datacamp, foreign networks). Excludes legitimate residential telcos (Comcast, Verizon, Charter) and verified employee origins, providing 1-click zero-tolerance ASN blacklisting.",
                tag: "Suggested ASNs"
            },
            {
                title: "Cross-Perimeter SOC Access Alignment",
                detail: "Enables unified cross-gateway correlation across firewalls, Citrix NetScaler, and Cisco AnyConnect VPNs. Read and triage endpoints (reputation ledger, shun database, audit logs) accept firewall, netscaler, or vpn permissions, while destructive raw SSH commands remain strictly restricted to firewall administrators.",
                tag: "Perimeter RBAC"
            },
            {
                title: "Dual Cisco FMC Dynamic Feeds: Threat Block & 'Do Not Block' (Whitelist)",
                detail: "Serves two synchronized, high-speed flat-text dynamic feeds consumed every 15 minutes by Cisco Firepower Management Center (FMC): (1) Threat Block Feed (feed=block) enforcing Snort 3 / TCAM hardware pre-filter drops for active attacks and consolidated /24–/22 BGP subnets, and (2) Do Not Block (Whitelist) Feed (feed=whitelist) enforcing authoritative exceptions for verified corporate/partner assets and precision punch-through exceptions for pardoned remote employees located within blocked CIDR subnets. Because FMC evaluates Do Not Block prior to threat blocks, trusted partner networks and pardoned users pass through without edge disruption.",
                tag: "Security Intelligence"
            },
            {
                title: "Hostile ASN Subnet Condensation Engine",
                detail: "Autonomous BGP route condensation condensing dense clusters of attack IPs from blacklisted ASNs and bulletproof VPS providers into their IPLocate /24 to /22 subnets. Automatically deduplicates the threat feed, saving TCAM memory and preempting rotating botnet IP pools while strictly excluding residential ISPs (Comcast, Verizon, Spectrum) and any subnet with corporate employee history.",
                tag: "Subnet Defense"
            },
            {
                title: "3-Strike Progressive Residential Reputation Ledger",
                detail: "Categorizes inbound residential IP authentication attempts: Strike 1 (14-day silent watchlist, 0 shuns, zero false-positive disruption), Strike 2 (7-day rolling SI block + dynamic bridge shun on repeat failures or multi-user sprays), and Strike 3 (90-day extended botnet quarantine).",
                tag: "Reputation Engine"
            },
            {
                title: "4-Pillar Multi-Factor Auto-Pardon Correlation",
                detail: "Evaluates Single-User Integrity, Multi-IP Spray Collisions, Dual-Platform (Citrix + AnyConnect) History, and AD health. Automatically expunges strikes, cancels pending shuns, and immediately removes legitimate remote employees from the SI Threat Block feed upon verified MFA login (without placing dynamic residential IPs onto the global firewall whitelist).",
                tag: "Auto-Pardon"
            },
            {
                title: "Universal Fleet Shun Synchronizer (Failover Hardening)",
                detail: "Cross-replicates active shuns across all 4 Cisco ASA/FTD perimeter firewalls (Wilmington Primary/Secondary & Keleman Primary/Secondary). Eliminates HA failover security gaps so standby units and secondary DCs never drop perimeter blocks.",
                tag: "Failover Defense"
            },
            {
                title: "Firewall Command Queue & Ephemeral Shun Bridge",
                detail: "Batches all CLI shun and unshun operations into a single SSH session per firewall node to eliminate Cisco VTY line exhaustion. Applies an instant 10–20m dynamic hold bridge during active attack bursts until FMC 15m polling completes.",
                tag: "Queue & Bridge"
            },
            {
                title: "Session Timeout & Query Parameter Synchronization",
                detail: "All top-level tabs (?tab=), sub-tabs (?subtab=), and timeframe ranges (?tf=) mirror directly into the browser URL. When inactivity session timeouts occur, re-authenticating automatically restores the analyst to their exact workspace.",
                tag: "Session State"
            }
        ],
        colors: [
            { name: "Strike 1 (Watchlist)", meaning: "Single-account password failure on home residential ISP (Comcast, Verizon). 14-day observation hold; NOT blocked in SI feed to protect corporate employees.", rgb: "#f59e0b" },
            { name: "Strike 2 (7d Enforced Block)", meaning: "Active 7-day rolling perimeter block in Cisco FMC SI feed + dynamic firewall bridge shun for repeated password failures or multi-user sprays.", rgb: "#f97316" },
            { name: "Strike 3 (90d Quarantine)", meaning: "Extended 90-day quarantine for repeat multi-user credential sprays, botnets, and distributed brute-force origins.", rgb: "#ef4444" },
            { name: "FMC Do Not Block (Whitelist)", meaning: "IP is registered on the FMC Do Not Block feed (corporate/partner watchlist or pardoned CIDR punch-through). Overrides threat blocklists and CIDR subnets at the edge.", rgb: "#10b981" },
            { name: "Consolidated Subnet (CIDR)", meaning: "Tight BGP route (/24 to /22) from a blacklisted ASN or hosting provider, blocking entire rotating botnet clusters.", rgb: "#06b6d4" },
            { name: "Pardoned (MFA OK)", meaning: "IP strikes cleared and expunged from the SI Threat Block feed following verified Active Directory + Duo/Imprivata MFA login or manual SOC pardon.", rgb: "#10b981" },
            { name: "Guardian Blacklist (Permanent Lock)", meaning: "Locked on the Guardian Do-Not-Unshun Blacklist (/32 IP or entire ASN). Barred from auto-unshun cron jobs.", rgb: "#a855f7" }
        ],
        shortcuts: [
            "Use the top tabs to toggle between 'Perimeter Telemetry', '3-Strike & SI Defense', 'Guardian Blacklist', and 'ASA Shuns & CLI'.",
            "In 3-Strike & SI Defense, click 'Investigate IP / ASN' or 'Ad-Hoc Feed Block' to open collapsible tools without losing your place in the ledger.",
            "In Live Feed Inspector, use the top switcher to inspect either the Threat Block Feed (POG_SI_Edge_Defense) or the Do Not Block List (POG_SI_Whitelist).",
            "Click any IP address in the Reputation Ledger table to open the Threat Investigator drawer with full multi-platform history.",
            "In ASA Shuns & CLI, switch between 'Shun Database', 'Guardian Auto-Unshun Logs', and 'Manual Shun CLI' using the segmented sub-nav.",
            "Click '3-Strike & Ledger Guide' to open the SOC Analyst Guide in a new window."
        ],
        backgroundJobs: [
            "Cisco FMC Dual Feeds: Synchronizes perimeter SI threat blocklists (feed=block) and Do Not Block whitelist (feed=whitelist) every 15 minutes across all FTD edge firewalls.",
            "Guardian Automated Scanner: Monitors connection status, processes the queue, and manages threat lists continuously.",
            "Daily Fleet Shun Snapshot: Reconciles active vs. historical shuns across all 4 ASA nodes every 24 hours into PostgreSQL."
        ]
    },
    ise: {
        title: "Cisco ISE Center",
        version: "3.0.0",
        category: "Network Access, RF Telemetry & Endpoint Triage",
        description: "Query active wired/wireless endpoint sessions, diagnose RADIUS authentication failures, and inspect end-to-end connection paths enriched with live & 30-day wireless RF (RSSI/SNR) and CDP upstream switchports.",
        capabilities: [
            {
                title: "Endpoint Session & Device Profile Tracking",
                detail: "Query active wired and wireless sessions by MAC address, username, or IP address. Surfaces hardware manufacturer/model, endpoint profile, AD group context, NAS port, and VLAN/SGT assignment.",
                tag: "Session Lookup"
            },
            {
                title: "Live & 30-Day Historical RF (RSSI / SNR) on Connection Path",
                detail: "Displays real-time RSSI (dBm) and SNR (dB) on the Endpoint ↔ AP link across Cisco, Aruba, and Meraki wireless controllers — and automatically falls back to the MAC-pinned 30-day historical RF average when inspecting past auth failures.",
                tag: "RF Enrichment"
            },
            {
                title: "AP → Upstream Switch & Port Attribution (CDP)",
                detail: "Automatically correlates wireless Access Points in the Connection Path diagram with their physical upstream switch, switchport, and closet/IDF from the latest Network Crawler snapshot.",
                tag: "Topology Link"
            },
            {
                title: "Real-Time RADIUS Failure Analysis & Time-Travel",
                detail: "Diagnose endpoint authentication failures (expired certificates, bad credentials, MAB rejection) and click any historical attempt in the timeline to reconstruct its connection path.",
                tag: "Triage Engine"
            },
            {
                title: "30-Day Wireless Experience Grading",
                detail: "Evaluates each wireless endpoint's 30-day signal history (pinned strictly to its MAC address across DHCP IP renewals) to surface EXCELLENT / GOOD / FAIR / POOR RF health right in the endpoint node.",
                tag: "RF Experience"
            }
        ],
        colors: [
            { name: "Green (Active / Good RF ≥ -68 dBm)", meaning: "Successful authentication or healthy wireless signal strength.", rgb: "#22c55e" },
            { name: "Amber (Fair RF -69 to -72 dBm / Warning)", meaning: "Borderline wireless signal or non-critical session warning.", rgb: "#f59e0b" },
            { name: "Red (Failure / Weak RF < -72 dBm)", meaning: "Authentication rejection in ISE or poor wireless signal quality.", rgb: "#ef4444" },
            { name: "Blue (Informational)", meaning: "Informational syslog profile or passive identity session.", rgb: "#3b82f6" }
        ],
        shortcuts: [
            "Click any node in the Connection Path diagram (Endpoint, Access Point, WLC, ISE) to inspect detailed telemetry and upstream switchport info.",
            "Click any historical attempt in Auth History to load a Time-Travel connection path.",
            "Click any MAC address to copy it to clipboard."
        ]
    },
    vpn: {
        title: "VPN Troubleshooting Dashboard",
        version: "3.0.0",
        category: "Remote Access, Session Telemetry & Perimeter Defense",
        description: "Real-time AnyConnect / Secure Client VPN session tracking, Imprivata Confirm ID RADIUS failure correlation, interactive global mapping, bandwidth consumer profiling, and cross-perimeter 3-strike reputation ledger integration.",
        docsLink: {
            label: "SOC Guide: Reputation Ledger & 3-Strike System",
            href: "/docs/reputation-ledger-guide.html"
        },
        capabilities: [
            {
                title: "Imprivata Confirm ID RADIUS Failure Correlation",
                detail: "Automatically correlates generic Cisco FTD authentication failures ('Rejected: reason = Unspecified' or 'Invalid password') against Imprivata RADIUS logs in Graylog to distinguish Bad AD Password / Policy Denials from MFA Push Timeouts (where the user's AD password was valid) and Invalid Usernames.",
                tag: "Imprivata RADIUS"
            },
            {
                title: "Cross-Perimeter 3-Strike Reputation & Auto-Pardon Correlation",
                detail: "Seamlessly correlates VPN authentication streams (Wilmington Connect & Keleman Reconnect) with the Cisco FMC 3-strike residential reputation ledger and Citrix NetScaler triage. Verified remote employee logins automatically trigger multi-factor strike pardons, while persistent password sprays trigger edge shuns.",
                tag: "Reputation Engine"
            },
            {
                title: "Natural Language Log Search",
                detail: "Search real-time AnyConnect / Secure Client VPN connection logs using natural date queries (e.g. 'username last 7 days', 'june 6-8', 'last 24 hours').",
                tag: "Flex Search"
            },
            {
                title: "Interactive Connection World & US Map",
                detail: "Visualize active global and domestic VPN tunnels with dual World and US State views, pin clustering, and IPLocate geocoding.",
                tag: "Geo Map"
            },
            {
                title: "24-Hour Capacity & Load Telemetry",
                detail: "Track 24-Hour Peak Unique Users, Average Weekday Users, Average Weekend Users, and active session counts across Keleman & Wilmington clusters.",
                tag: "Capacity Metrics"
            },
            {
                title: "Top Bandwidth Consumer Profiling",
                detail: "Troubleshoot session durations and inspect Top Bandwidth Consumers by upload (Tx), download (Rx), and total byte transfer.",
                tag: "Bandwidth Profiler"
            },
            {
                title: "Active Directory Identity Hover Cards",
                detail: "Hover over any username to trigger real-time Active Directory LDAP cards displaying account status, title, department, Locked Out (🔒), and Disabled flags.",
                tag: "AD Hover"
            },
            {
                title: "Protocol & Gateway Badging",
                detail: "Differentiate SSL (blue) vs IKEv2/IPSec (purple) and Reconnect (Kel-3140 in rose) vs Connect (WDC-FTD in green).",
                tag: "Protocol Badging"
            }
        ],
        colors: [
            { name: "Green (Connected / Active)", meaning: "Client successfully authenticated and established an active VPN tunnel.", rgb: "#22c55e" },
            { name: "Red (Failed Connection)", meaning: "Connection rejected. Displays reason (invalid credentials, certificate failure, timeout).", rgb: "#ef4444" },
            { name: "Amber (International / Non-US)", meaning: "Connection originating from outside the United States. Highlighted for security review.", rgb: "#f59e0b" },
            { name: "Blue (Disconnect / Teardown)", meaning: "Session disconnected cleanly; badge contains duration and byte transfer totals.", rgb: "#3b82f6" },
            { name: "Purple (IKEv2 / IPSec)", meaning: "IKEv2 / IPSec protocol badge.", rgb: "#a855f7" },
            { name: "Rose (Reconnect Gateway)", meaning: "Reconnect stream (Keleman Kel-3140 Reconnect).", rgb: "#ec4899" },
            { name: "Orange Lock Badge (🔒)", meaning: "AD account is actively Locked Out in Active Directory.", rgb: "#ffa500" },
            { name: "Red Warning Badge (⚠️)", meaning: "Username not found in Active Directory (potential typo or external probe).", rgb: "#ff4d4d" }
        ],
        shortcuts: [
            "Hover over any username to open real-time AD user profile card.",
            "Click any IP address on the VPN Map to inspect connection details."
        ],
        backgroundJobs: [
            "Graylog VPN Sync: Ingests VPN authentication, disconnect, and byte stats from Graylog clusters.",
            "IP Geolocation Cache: Auto-enriches and caches regional lat/long coordinates for domestic & global source IPs."
        ]
    },
    'vpn-reporting': {
        title: "VPN Event Reporting & Audit Suite",
        version: "2.1.0",
        category: "Historical Telemetry & Compliance Audit",
        description: "Enterprise Remote Access VPN audit engine supporting point-in-time Active Directory identity snapshots, Imprivata Confirm ID RADIUS failure & 2FA method correlation, SIEM-grade boolean search queries, unique valid corporate user analytics, and 1-click CSV export.",
        capabilities: [
            {
                title: "Imprivata Confirm ID RADIUS Verdict & 2FA Method Enrichment",
                detail: "Cross-references AnyConnect VPN failures and logins with OG Graylog Imprivata RADIUS logs (as07a / as07b) to display color-coded verdicts (🔑 Bad AD Password / Policy, 📱 MFA Push Timed Out with AD Password OK, 🚫 Invalid Username) and 2FA methods (Imprivata ID Push vs SMS **XXXX) in the table, KPI summary, and CSV export.",
                tag: "Imprivata Correlation"
            },
            {
                title: "Point-in-Time AD Identity Snapshots",
                detail: "Captures and persists Active Directory Account Status (Active/Disabled/Not Found), Full Display Name, Department, Job Title, and verification date at the exact moment each VPN event is ingested.",
                tag: "AD Identity Snapshot"
            },
            {
                title: "SIEM-Grade Boolean & Multi-Term Search",
                detail: "Supports complex boolean search logic with parentheses, AND/OR/NOT operators, and prefix exclusion—e.g. '(smith-jane OR doe-john) AND NOT 10.20.30.40' or 'comcast -10.20.30.40'—or simple comma/space delimited lists.",
                tag: "Boolean AST Search"
            },
            {
                title: "Unique Valid Corporate User Analytics",
                detail: "Evaluates official corporate username naming conventions (name-name / name-name-name / @cooperhealth.edu) and categorizes Active vs. Disabled AD accounts across the query timeframe.",
                tag: "User Validation"
            },
            {
                title: "Flexible Timeframe & Custom Date Ranges",
                detail: "Filter by 1 Hour, 24 Hours, 7 Days, 30 Days, All Time, or select custom start and end date boundaries for precise compliance and incident timelines.",
                tag: "Date Filtering"
            },
            {
                title: "1-Click Un-Truncated CSV Export",
                detail: "Export complete query results with full log payloads, byte totals, session durations, failure reasons, AD snapshot identity data, and ISP/geo details into CSV format.",
                tag: "CSV Export"
            },
            {
                title: "Role-Based Access Control",
                detail: "Access controlled via centralized Tool Permissions matrix.",
                tag: "RBAC Security"
            }
        ],
        colors: [
            { name: "Emerald Green (Active AD)", meaning: "Active corporate account in Active Directory at ingest time.", rgb: "#34d399" },
            { name: "Strikethrough Rose (Disabled AD)", meaning: "Disabled or terminated account in Active Directory at ingest time.", rgb: "#fb7185" },
            { name: "Amber (Not In AD)", meaning: "Username not found in corporate Active Directory at ingest time.", rgb: "#fbbf24" },
            { name: "Blue (DISCONNECT)", meaning: "Session termination event with total duration and data usage.", rgb: "#3b82f6" }
        ],
        shortcuts: [
            "Use boolean logic in search bar: e.g. (user1 OR user2) AND 10.20.30.40",
            "Hover over any username status pill to inspect employee title, department, and ingest verification timestamp.",
            "Click [Export CSV] to download un-truncated datasets for compliance and incident reports."
        ]
    },
    'ise-tacacs': {
        title: "TACACS+ Administration Audit",
        version: "1.5.0",
        category: "Infrastructure Privilege Audit",
        description: "Audit administrative logins and CLI command executions across corporate switches, routers, and firewalls.",
        capabilities: [
            {
                title: "Administrative Login Audit",
                detail: "Audit administrative logins to network switches, routers, and firewalls across the infrastructure. Tracks operator IP, target device, and session status.",
                tag: "Device Access"
            },
            {
                title: "Executed CLI Command Search",
                detail: "Search executed CLI commands by network engineer username, target device hostname, or specific command syntax (e.g. 'show running-config', 'configure terminal').",
                tag: "Command History"
            },
            {
                title: "Policy Verification (Permit vs Deny)",
                detail: "Verify command authorization status to confirm policy enforcement and detect unauthorized privilege escalation attempts.",
                tag: "Policy Audit"
            }
        ],
        colors: [
            { name: "Green (Permit)", meaning: "Administrative login or CLI command execution permitted by TACACS+ policy.", rgb: "#22c55e" },
            { name: "Red (Deny)", meaning: "Administrative command execution denied by security policy.", rgb: "#ef4444" }
        ]
    },
    'hibp-account': {
        title: "Have I Been Pwned? Account Security",
        version: "1.5.0",
        category: "Credential Exposure Analysis",
        description: "Check corporate email accounts against public breach datasets and paste sites.",
        capabilities: [
            {
                title: "Account Breach Lookup",
                detail: "Query Have I Been Pwned database to check if a specific corporate account has been exposed in public breach datasets.",
                tag: "HIBP Lookup"
            },
            {
                title: "Incident Exposure Triage",
                detail: "Inspect breach incident summaries, exposure dates, leaked data classes (passwords, emails, phone numbers), and severity scores.",
                tag: "Data Classes"
            },
            {
                title: "Public Paste Site Monitoring",
                detail: "Check public paste sites (Pastebin, Ghostbin) for leaked employee credentials.",
                tag: "Paste Site Scan"
            }
        ],
        colors: [
            { name: "Red Warning", meaning: "Account compromised in one or more breach datasets. Password reset recommended.", rgb: "#ef4444" },
            { name: "Green Check", meaning: "No breach history found for the queried corporate email address.", rgb: "#22c55e" }
        ]
    },
    'hibp-domain': {
        title: "Have I Been Pwned? Domain Security",
        version: "2.5.0",
        category: "Enterprise Domain Exposure Intelligence",
        description: "Query compromised email aliases and credential leaks across all verified organizational domains with active AD enrichment.",
        capabilities: [
            {
                title: "Domain-Wide Breach Intelligence",
                detail: "Query compromised email aliases and credential leaks across all verified organizational domains. Surfaces complete breach history across 140+ breach datasets.",
                tag: "Domain Query"
            },
            {
                title: "Active Directory Identity Enrichment",
                detail: "Real-time AD status (Active in yellow, Disabled in red), Title, Department, Locked status, and Password Last Set date.",
                tag: "AD Status"
            },
            {
                title: "Direct 1-Click Notification Staging",
                detail: "Stage filtered breached employees directly into the Corporate Breach Notification Center for automated security advisory campaigns.",
                tag: "1-Click Handoff"
            },
            {
                title: "1-Click Quick Category Presets",
                detail: "Filter by critical threat categories: Passwords (⚠️), Credit cards (💳), Social security numbers (🪪), Bank account numbers (🏦), Auth tokens (🔑), and Health insurance (🩺).",
                tag: "Risk Presets"
            },
            {
                title: "3-Way Outlook Mail Merge Export Suite",
                detail: "One-click export for Active Accounts Only (Outlook Mail Merge), All Accounts (Mail Merge), or Full Diagnostic CSV.",
                tag: "CSV Export"
            }
        ],
        colors: [
            { name: "Yellow Badge (Active AD Account)", meaning: "Active corporate Active Directory account appearing in breach datasets. Prioritize for notification.", rgb: "#facc15" },
            { name: "Red Badge (Disabled / Locked Account)", meaning: "Disabled or locked corporate account appearing in breach datasets.", rgb: "#ef4444" },
            { name: "⚠️ Red Alert (Passwords / Credentials)", meaning: "Breach dataset exposes user passwords, hints, auth tokens, or encryption keys.", rgb: "#f43f5e" },
            { name: "💳 Amber Credit Card (Financial Data)", meaning: "Breach dataset exposes Credit cards, CVVs, Bank account numbers, or crypto wallets.", rgb: "#f59e0b" },
            { name: "🪪 Purple ID Card (Government ID)", meaning: "Breach dataset exposes Social Security Numbers (SSNs), Passports, or Driver's Licenses.", rgb: "#a855f7" },
            { name: "📈 Pink Activity Pulse (Health Info)", meaning: "Breach dataset exposes Health insurance information, medical records, or biometric data.", rgb: "#ec4899" }
        ],
        shortcuts: [
            "Click [Stage for Notification] to send breached users to the Notification Center.",
            "Click [Export CSV] for instant Outlook Mail Merge spreadsheets."
        ]
    },
    'notification-center': {
        title: "Corporate Breach Notification Center",
        version: "2.2.0",
        category: "Automated Security Advisory Campaigns",
        description: "Stage, review, test, approve, and dispatch customized mail-merge security advisories to impacted corporate staff.",
        capabilities: [
            {
                title: "Centralized Campaign Pipeline",
                detail: "Stage, review, spot-check, test, approve, and dispatch customized mail-merge security advisories to impacted corporate staff.",
                tag: "Campaign Engine"
            },
            {
                title: "Dynamic Mail Merge & Conditional Logic",
                detail: "Automatically populate employee and incident details using {{Name}}, {{Email}}, {{BreachName}}, {{BreachDate}}, {{BreachDetails}}, {{ExposedCategories}}, {{AccountStatus}}, and {{#if Key}} conditional blocks.",
                tag: "Mail Merge"
            },
            {
                title: "Visual WYSIWYG & HTML Template Hub",
                detail: "Create and customize reusable templates with rich-text formatting, bullet lists, Cooper Brand Red (#C3002F) styling, and real-time preview.",
                tag: "Template Editor"
            },
            {
                title: "Sandbox Self-Test Simulator",
                detail: "Test any campaign by selecting an actual recipient and safely routing the test email directly to your logged-in administrator inbox.",
                tag: "Safety Sandbox"
            },
            {
                title: "Throttled Relay Delivery & Recovery",
                detail: "Authorized security staff can review and approve batches, sent with throttled relay delivery. Includes 1-click 'Reset & Retry' for stalled campaign recovery.",
                tag: "Throttled Relay"
            }
        ],
        colors: [
            { name: "Amber (Draft)", meaning: "Campaign is currently staged as a draft and awaiting template assignment or sandbox testing.", rgb: "#f59e0b" },
            { name: "Purple (Sandbox Tested)", meaning: "Sandbox test email was safely dispatched to the administrator inbox for review.", rgb: "#a855f7" },
            { name: "Blue (Sending / In-Flight)", meaning: "Campaign is actively dispatching emails in throttled batches through the corporate relay.", rgb: "#3b82f6" },
            { name: "Orange (Stalled)", meaning: "Dispatch loop was interrupted or crashed mid-run. Requires operator review and reset.", rgb: "#f97316" },
            { name: "Green (Completed)", meaning: "All staged recipient notification emails were successfully delivered.", rgb: "#22c55e" },
            { name: "Rose (Breach Incident)", meaning: "Identifies the source breach or security incident badge on campaign cards.", rgb: "#f43f5e" }
        ]
    },
    'threat-intel': {
        title: "Threat Intelligence Reputation Analyzer",
        version: "2.0.0",
        category: "IOC Analysis & Reputation",
        description: "Perform real-time reputation analysis on public/private IPs, Domain Names, and File Signatures.",
        capabilities: [
            {
                title: "Multi-IOC Reputation Analysis",
                detail: "Perform real-time reputation analysis on public/private IPs, Domain Names, and File Signatures across global threat databases.",
                tag: "IOC Analyzer"
            },
            {
                title: "Authoritative Live DNS Resolution",
                detail: "Resolve live DNS zone records (A, MX, NS, TXT) directly from authoritative DNS servers to spot rogue domain redirects.",
                tag: "DNS Resolution"
            },
            {
                title: "Cisco Umbrella Investigate Categories",
                detail: "Check domain safety, risk classifications, and categories against Cisco Umbrella Investigate database.",
                tag: "Cisco Umbrella"
            },
            {
                title: "Malware Signature & Hash Verification",
                detail: "Scan file hashes (MD5, SHA-1, SHA-256) to identify malware families and threat signatures.",
                tag: "Hash Scan"
            }
        ],
        colors: [
            { name: "Green (Benign / Clean)", meaning: "Indicator is determined to be clean with a risk index close to 0.", rgb: "#22c55e" },
            { name: "Amber (Suspicious)", meaning: "Threat assessment identified potential indicators of compromise (risk index 30-70).", rgb: "#f59e0b" },
            { name: "Red (Malicious)", meaning: "High-severity threat indicators, active ransomware, or flagged C2/malware categories.", rgb: "#ef4444" },
            { name: "Blue (Internal)", meaning: "Private RFC 1918 IP address. Bypasses external reputation checks.", rgb: "#3b82f6" }
        ]
    },
    ironport: {
        title: "Cisco IronPort Email Security & Threat Suite",
        version: "2.6.0",
        category: "Email Security, AMP IOCs & ETD Telemetry",
        description: "Monitor real-time email flow, analyze composite URL threat scores, hunt AMP malware attachment hashes, detect SPF/DMARC spoofing, and trace Cisco ETD post-delivery removals with syntax-highlighted log payloads.",
        capabilities: [
            {
                title: "Per-Message Composite URL Threat Engine & Decayed Priority Score",
                detail: "Auto-aggregates worst WRS scores per MID with 2-step batch lookup across separate syslog events. Applies Decayed Priority Index (Severity x Recency weighting) to keep fresh threats actionable while tracking historic incidents.",
                tag: "Decayed Risk Engine"
            },
            {
                title: "Official M365 Authentication Endpoint Registry & Role Matrix",
                detail: "Evaluates inbound email links against 14 official Microsoft authentication and OAuth authorization endpoints (Entra ID, device code flow, SSPR). Eliminates broad keyword false positives while pinpointing fake login portals (+10.0 boost) and external OAuth token theft links (+6.0 boost).",
                tag: "M365 Auth Registry"
            },
            {
                title: "Cisco ETD & ESA Remediation Lifecycle & Exposure Window Tracking",
                detail: "Tracks email delivery status with clear badges: DELIVERED (🟢), PURGED BY ETD (🩵), and QUARANTINED BY ESA (🟣). Calculates the exact elapsed exposure timeframe between delivery and cloud clawback.",
                tag: "Status & Exposure"
            },
            {
                title: "Delivered Messages Only Filter Toggle",
                detail: "1-click toggle to isolate messages delivered to M365 without recorded remediation actions from auto-purged or edge-quarantined emails.",
                tag: "Delivered Filter"
            },
            {
                title: "50-Item Capacity with 10-per-Page Pagination",
                detail: "Evaluates top 50 high-risk messages across selected timeframe with clean 10-per-page client pagination controls ([◀ Prev], [1], [2], [3], [4], [5], [Next ▶]).",
                tag: "50-Item Pagination"
            },
            {
                title: "Executive Threat Summary Modal & CSV Export",
                detail: "Executive reporting modal summarizing inbound volume, critical threats, and remediated threats with 1-click [Export Executive CSV Report] download.",
                tag: "Executive CSV"
            },
            {
                title: "Inline Syslog Trace Syntax Highlighting Engine",
                detail: "Pivoting into raw log traces automatically highlights MIDs (Blue), URLs (Amber), WRS Scores (Red/Green), Policy Actions (Purple), Emails (Teal), and IPs (Yellow) inside unstructured syslog payloads.",
                tag: "Syntax Highlighter"
            },
            {
                title: "Attachment Malware & AMP IOC Hunting Center",
                detail: "Tracks scanned attachment filenames, AMP reputation verdicts (MALICIOUS, UNKNOWN, CLEAN), and SHA256 hashes with 1-click VirusTotal lookup.",
                tag: "AMP IOC Hunting"
            },
            {
                title: "SPF / DKIM / DMARC Spoofing & ASA Shun Center",
                detail: "Detects external domain spoofing attempts and failed authentication with a 1-click [Shun Sender IP] button to update Cisco ASA firewalls.",
                tag: "1-Click Shun"
            },
            {
                title: "High-Target Employee / VIP Risk Matrix",
                detail: "Ranks internal employees and recipient inboxes by threat volume received and worst URL reputation score into CRITICAL, HIGH, and MODERATE target tiers.",
                tag: "VIP Matrix"
            },
            {
                title: "Per-Appliance Health & Load Balance",
                detail: "Positioned at the top of the Overview tab: monitors primary and secondary Email Security Appliance (ESA) load distribution and delay queues in real time.",
                tag: "Appliance Load"
            }
        ],
        colors: [
            { name: "🚨 FAKE M365 PORTAL", meaning: "External domain mimicking Microsoft branding (+10.0 Priority Score Boost).", rgb: "#ef4444" },
            { name: "⚠️ OAUTH TOKEN THEFT VECTOR", meaning: "External link to devicelogin or M365 form used to steal auth tokens (+6.0 Priority Score Boost).", rgb: "#f97316" },
            { name: "🟢 DELIVERED", meaning: "Email delivered through gateway to M365 mail system (no recorded post-delivery remediation action).", rgb: "#10b981" },
            { name: "🩵 PURGED BY ETD", meaning: "Post-delivery clawback executed by Cisco Email Threat Defense.", rgb: "#06b6d4" },
            { name: "🟣 QUARANTINED BY ESA", meaning: "Held in Cisco ESA policy quarantine or dropped at edge.", rgb: "#a855f7" },
            { name: "🟨 Exposure Window (Delta Mins)", meaning: "Elapsed minutes between original delivery timestamp and Cisco ETD cloud clawback.", rgb: "#f59e0b" },
            { name: "Deep Red (Score -6.0 to -10.0)", meaning: "Malicious / Critical Block URL score.", rgb: "#ef4444" },
            { name: "Orange (Score -3.0 to -5.9)", meaning: "Risky / Policy Trigger URL scores (aligned 100% to Cisco -3.0 policy trigger).", rgb: "#f97316" }
        ],
        shortcuts: [
            "Click [Weekly Executive Report] to view executive threat statistics and export CSV reports.",
            "Use [Delivered Messages Only] toggle to focus exclusively on un-handled delivered inbox messages.",
            "Click [Shun Sender IP] in the Spoofing Center to push bad senders directly into your Cisco ASA Shun database.",
            "Click [VirusTotal Lookup] on any AMP SHA256 hash to trigger an instant file threat intelligence report."
        ],
        backgroundJobs: [
            "Graylog Syslog Ingestion: Ingests raw ESA syslog events from primary and secondary appliances.",
            "2-Step Batch MID Lookup: Correlates separate syslog lines (URL score, From, To, Subject) in memory."
        ]
    },
    bec: {
        title: "M365 BEC Threat Hunter",
        version: "2.9.0",
        category: "24x7 Active Monitoring, OAuth Token Theft & Fake Login Portal Hunter",
        description: "Standalone command center for hunting Microsoft 365 Business Email Compromise (BEC), OAuth token theft vectors, and fake login portals. Features 24x7 background server-side monitoring, instant email alerts, and an authoritative 14-endpoint Official M365 Auth Registry.",
        capabilities: [
            {
                title: "24x7 Background Daemon & Instant Email Alerting",
                detail: "Runs around the clock every 60 seconds on the server. Evaluates inbound IronPort syslog streams and dispatches immediate HTML alert emails to designated security administrators the second a BEC threat hits the edge.",
                tag: "24x7 Daemon Alerts"
            },
            {
                title: "Official M365 Auth Endpoints Registry & Role Matrix",
                detail: "Authoritative registry of 14 official Entra ID, SSPR, and OAuth authorization endpoints. Evaluates exact auth endpoints (+6.0 boost) and fake/typosquatted login portals (+10.0 boost).",
                tag: "Auth Registry"
            },
            {
                title: "SafeLinks & Security Proxy Unwrapping Engine",
                detail: "Automatically unwraps SafeLinks, Cisco Security Proxy, and AWS Track URLs to expose the true unwrapped destination host and query string.",
                tag: "URL Unwrapper"
            }
        ],
        colors: [
            { name: "🔴 CRITICAL (+10.0 Boost)", meaning: "Fake M365 Login Portal or Typosquatted Auth Endpoint", rgb: "#ef4444" },
            { name: "🟡 HIGH (+6.0 Boost)", meaning: "Abused Official Device-Code or OAuth Authorization Flow", rgb: "#f59e0b" }
        ]
    },
    etd: {
        title: "Cisco Email Threat Defense (ETD) Retrospective Center",
        version: "1.1.0",
        category: "Cloud Post-Delivery Threat Hunting & Remediation",
        description: "Monitor retrospective threat verdicts (Scam, Phishing, Malware), calculate user exposure window deltas, track M365 auto-clawbacks, extract real threat envelope metadata via double-URL decoding, and deep-link directly to Cisco CMD portal incident records.",
        capabilities: [
            {
                title: "2-Pass Envelope Correlation & Double-URL Decoding Engine",
                detail: "Decodes double-URL encoded Cisco CMD parameters inside syslog links to extract the exact original threat sender email, target recipient inbox, original subject line, and original gateway MID.",
                tag: "Envelope Extraction"
            },
            {
                title: "Retrospective Scam, Phish & Malware Verdict Tracking",
                detail: "Collects cloud threat verdicts applied retroactively to messages delivered into user inboxes. Surfaces Message-ID, Subject, Sender, and Recipient.",
                tag: "Retrospective Stream"
            },
            {
                title: "User Exposure Window Delta (Elapsed Mins)",
                detail: "Calculates the exact elapsed minutes between original email arrival and Cisco ETD cloud clawback to identify users who had time to open or click malicious links.",
                tag: "Exposure Delta"
            },
            {
                title: "Direct Cisco CMD Portal Deep Links",
                detail: "Provides 1-click deep links directly to the official Cisco CMD portal incident details (https://portal.cmd.cisco.com/messages?_any=...).",
                tag: "CMD Deep Link"
            },
            {
                title: "1-Click Graylog MID & Message-ID Correlation in New Tab",
                detail: "Instantly opens the IronPort Investigate & Logs tab in a new browser window to inspect the exact gateway ingress logs, connecting IP, and recipient envelope.",
                tag: "MID Trace (New Tab)"
            },
            {
                title: "1-Click Handoff to User Advisory Campaigns",
                detail: "Stage exposed employees directly into the Corporate Breach Notification Center for automated security advisory or credential reset campaigns.",
                tag: "User Advisory"
            }
        ],
        colors: [
            { name: "🟢 PURGED BY ETD", meaning: "Email retroactively clawed back and purged from Microsoft 365 user inbox automatically.", rgb: "#10b981" },
            { name: "🟣 QUARANTINED BY ESA", meaning: "Held in Cisco ESA policy quarantine or dropped at edge.", rgb: "#a855f7" },
            { name: "🔴 PENDING MANUAL REVIEW", meaning: "Retrospective verdict applied but message requires manual SOC inbox review.", rgb: "#ef4444" },
            { name: "🟨 High Exposure Delta (>15 Mins)", meaning: "User had over 15 minutes of exposure before clawback occurred. Recommend security advisory.", rgb: "#f59e0b" }
        ],
        shortcuts: [
            "Click [Export Executive CSV] to generate an audit-ready CSV report of all retrospective threat verdicts.",
            "Click [Trace MID] on any incident to launch full internal syslog thread analysis in a new browser tab.",
            "Click [Open Cisco CMD Portal] for direct deep-link to the official Cisco ETD incident record.",
            "Click [Stage Advisory] on high-exposure incidents to send exposed users directly into the Notification Center."
        ],
        backgroundJobs: [
            "Cisco ETD Service: Outbound polling to Cisco CMD/ETD API & internal Graylog retrospective stream parsing with double-URL decoding.",
            "2-Pass Envelope Correlation: Resolves alert MIDs to original threat gateway MIDs, real senders, target inboxes, and original subjects."
        ]
    },
    netscaler: {
        title: "NetScaler Gateway & ADC Telemetry",
        version: "3.0.0",
        category: "Citrix Gateway Auth, Imprivata RADIUS Correlation, Anomaly Review & Exploit Defense",
        description: "Comprehensive Citrix NetScaler Gateway command center featuring 3rd-party Citrix syslog feed normalization, Imprivata Confirm ID RADIUS correlation, Smart Guardian Login & Abuse Triage, Anomaly Login Review Tracker, Foreign Geo-Access monitoring, unified Exploit & CVE Defense, and 1-click All-Firewalls Perimeter Shun enforcement.",
        docsLink: {
            label: "SOC Guide: Reputation Ledger & 3-Strike System",
            href: "/docs/reputation-ledger-guide.html"
        },
        capabilities: [
            {
                title: "Streamlined 6-Tab Operational Command Center",
                detail: "Organizes Citrix perimeter telemetry into 6 dedicated task-driven tabs: (1) 'Gateway Session Overview', (2) 'Login & Abuse Triage' with Triage Utilities dropdown, (3) 'Anomaly Review' with live pending badge count, (4) 'User & IP Investigator', (5) 'Foreign Geo-Access', and (6) 'Exploit & CVE Defense'.",
                tag: "Task-Driven UX"
            },
            {
                title: "Citrix Anomaly Login Review Tracker & Notification Center Integration",
                detail: "Evaluates verified corporate employee accounts against suspicious connection factors across 5 objective patterns (Foreign Origin, Blacklisted/Untrusted ASN, Failure Bursts Before Success, Multi-User Residential Sprays without anchor history, and Mitigated Blocks). Integrates with Notification Center for 1-Click Sanitized Employee Advisories without exposing raw forensic payloads to users.",
                tag: "Anomaly Tracker"
            },
            {
                title: "Unified Exploit & CVE Defense Hub",
                detail: "Consolidates the CISA KEV CVE-2026-88771/72 Auto-Shun Tracker and Zero-Day & Threat Hunting (Pitboss supervisor crashes, shell command injection, memory overflows, WHIPSHOT/SLAPSHOT post-exploitation implants, Citrix Bleed, and NITRO API abuse) under a single top-level tab with an internal segmented switcher.",
                tag: "Exploit Defense"
            },
            {
                title: "Triage Utilities ▾ Action Bar",
                detail: "Consolidates secondary tools into a clean dropdown menu: 'Scan Typo Candidates (7D)' (identifies valid AD usernames mistyped on remote gateways), 'Search Shunned IPs' (queries active firewalls), 'Shun Confirmation Audit Log' (tracks operator blocks), and 'Export Verdict Matrix CSV' (exports all triage verdicts).",
                tag: "Triage Utilities"
            },
            {
                title: "Imprivata Confirm ID RADIUS Correlation & MFA Timeout Shield",
                detail: "Enriches generic NetScaler 'External authentication server denied access' and 'Failed policy = Imprivata-prod' events with the exact Imprivata RADIUS verdict from Graylog. Smart Guardian automatically protects US IPs where Imprivata verified the user's AD password succeeded and only the Confirm ID smartphone push timed out.",
                tag: "Imprivata RADIUS"
            },
            {
                title: "Cleaned Gateway Session & ICA/HDX Overview Telemetry",
                detail: "Filters out internal NetScaler PPE session-cache polling noise ('SSLVPN Message' 12s SSID timeout checks) to surface true Gateway Session Logins, Logouts, Auth Failures, and actual ICA/HDX Application Launches (ICASTART / ICAEND_CONNSTAT).",
                tag: "Overview Telemetry"
            },
            {
                title: "Active Directory & Residential ISP False-Positive Protection",
                detail: "Cross-references targeted Citrix usernames against Active Directory LDAP and IPLocate ASN/Company type. Automatically protects legitimate corporate users on domestic residential ISPs (Comcast, Verizon, AT&T) or with prior Citrix/VPN login success ('AUTO_PROTECTED') while flagging foreign origins, hosting/VPS ASNs, non-existent AD user probes, and multi-user password sprays ('ABUSIVE_BLOCK').",
                tag: "Smart Guardian"
            },
            {
                title: "1-Click Shun & Guardian Blacklist (All Perimeter Firewalls)",
                detail: "Analyst-driven [Block / Shun IP] action dispatches 'shun <ip>' via SSH across All Perimeter Firewalls (or a selected individual firewall), updates the Shun Database immediately, and adds the IP to the Guardian Do-Not-Unshun Blacklist so background cron jobs never auto-unshun a Citrix attacker.",
                tag: "Perimeter Block"
            },
            {
                title: "Deep User & IP Chronological Investigator",
                detail: "Search by Active Directory username or external IP address (with boolean query support) to reconstruct a chronological timeline of authentication attempts, extracted AD groups, ICA app launches, HTTP requests, and session disconnects.",
                tag: "Investigator"
            },
            {
                title: "Cross-Perimeter Permission Alignment & Session Timeout Recovery",
                detail: "Syncs active tab (?tab=), lookback range (?range=), and sub-views (?subview=) to browser URL parameters. Shared correlation endpoints work across netscaler, firewall, and vpn permissions. Inactivity timeouts seamlessly redirect the analyst right back to their active screen upon re-authenticating.",
                tag: "Session State"
            }
        ],
        colors: [
            { name: "🔴 ABUSIVE — RECOMMEND SHUN", meaning: "External IP triggered high-confidence abuse rules (Foreign IP, Hosting/VPS ASN, Non-Existent AD User probe, or Password Spray) with zero legitimate login history.", rgb: "#ef4444" },
            { name: "amber SUSPICIOUS — WATCH / REVIEW", meaning: "Repeated failures warranting analyst review before shunning.", rgb: "#f59e0b" },
            { name: "🟢 LEGIT USER ISSUE — PROTECTED", meaning: "Valid Active Directory employee on a US residential/mobile ISP or IP with verified Citrix/VPN login success. Protected from shunning.", rgb: "#10b981" },
            { name: "🟣 GUARDIAN BLACKLISTED", meaning: "IP is registered on the Guardian Do-Not-Unshun Blacklist so auto-unshun will never remove its firewall block.", rgb: "#a855f7" },
            { name: "🔵 CITRIX ICA / HDX LAUNCH", meaning: "Active Citrix Virtual Apps and Desktops HDX session launch (ICASTART).", rgb: "#06b6d4" },
            { name: "⚡ ANOMALY: CORPORATE BLOCK", meaning: "Automated perimeter block active on an IP with a verified corporate employee login (flagged in Anomaly Review).", rgb: "#ef4444" }
        ],
        shortcuts: [
            "Use top tabs to navigate between Overview, Triage, Anomaly Review, Investigator, Geo-Access, and Exploit Defense.",
            "In Citrix Login & Abuse Triage, open 'Triage Utilities ▾' for Typo Scanning, Shun Query, Audit Logs, and CSV Export.",
            "In Anomaly Review, click '1-Click Send Advisory' or 'Pivot to Notification Center' to contact impacted corporate users safely.",
            "Use the lookback window selector (1h, 6h, 12h, 24h, 3d, 7d) to adjust timeframes across all tabs.",
            "Click any username or IP in tables to pivot directly into the User & IP Investigator timeline."
        ],
        backgroundJobs: [
            "Graylog Citrix NetScaler Syslog Stream: Ingests and extracts NetScaler AAA syslog feeds (ns_module, ns_action, client_ip, username).",
            "Citrix Login Auto-Shun Engine: Evaluates Guardian protection rules and synchronizes pending login anomalies asynchronously.",
            "CVE-2026 Auto-Shun Engine: Optional toggleable background scanner for critical CVE-2026-88771/72 exploit signatures (manual/paused by default)."
        ]
    },
    "graylog-exporter": {
        title: "Graylog Bulk Results Exporter",
        version: "1.0.0",
        category: "Bulk Data Extraction & Adaptive Elastic Slicing",
        description: "Bypasses Graylog & Elasticsearch 10,000-record query limitations via intelligent adaptive time-bisection slicing, streaming archive packaging, disk space safeguarding, and Excel DDE formula injection sanitization.",
        capabilities: [
            {
                title: "Adaptive Time-Bisection Slicing",
                detail: "Automatically inspects hit counts across the query window. If hits exceed Graylog's 10,000-record window limit, it bisects the window recursively until every slice contains <= 9,800 events.",
                tag: "Bisection Engine"
            },
            {
                title: "Mandatory Pre-Flight Sizing Analysis",
                detail: "Simulates slice counts, estimates total hits, and projects uncompressed and compressed archive sizes against server disk space before triggering execution.",
                tag: "Pre-Flight Guard"
            },
            {
                title: "All-in-One Compressed ZIP & Merged Output",
                detail: "Generates an All-in-One ZIP package containing individual time slices, an export manifest, and a master concatenated dataset for instant ingestion.",
                tag: "Packager"
            },
            {
                title: "Configurable Retention Policy & Audit Logging",
                detail: "Default 24-hour auto-purge retention with options up to 7 days maximum. Extensions beyond 24 hours require mandatory business justification logged in the security audit log.",
                tag: "Retention & Compliance"
            },
            {
                title: "Excel DDE Formula Injection Sanitization",
                detail: "Sanitizes fields starting with '=', '+', '-', or '@' in CSV output to neutralize CSV/Excel Formula Injection attacks when analysts open files in Excel.",
                tag: "Security Sanitizer"
            }
        ],
        colors: [
            { name: "🟦 PLANNING", meaning: "Calculating time slices and pre-flight metadata.", rgb: "#3b82f6" },
            { name: "🟨 RUNNING", meaning: "Actively fetching slices with Graylog concurrency throttling.", rgb: "#eab308" },
            { name: "🟩 COMPLETED", meaning: "Archive generated and ready for download.", rgb: "#10b981" },
            { name: "🟥 EXPIRED", meaning: "Past retention period; storage purged from disk.", rgb: "#ef4444" }
        ],
        shortcuts: [
            "Select cluster and stream or choose 'All Streams' to broaden query scope.",
            "Use field presets (Syslog, Email, Firewall, NetScaler) or enter custom field lists.",
            "Run mandatory Pre-Flight Analysis before clicking Confirm & Launch.",
            "Check 'Export History & Storage Management' to download past exports or purge disk space immediately."
        ]
    },
    "vpn-s2s": {
        title: "Cisco FTD / FMC Site-to-Site VPN Monitor",
        version: "2.0.0",
        category: "Site-to-Site Crypto Telemetry & HA Fleet Operations",
        description: "Enterprise Cisco Site-to-Site VPN management suite combining FMC REST API policy topology with real-time direct SSH data plane interrogation across physical FTD High Availability clusters (CDC-2MC-2130).",
        capabilities: [
            {
                title: "Full Fleet FMC Topology Ingestion",
                detail: "Pulls the complete catalog of 48+ Site-to-Site VPN policies directly from Cisco FMC with pagination expansion and concurrent endpoint enrichment, including peer device names, local/remote subnets, and cryptographic proposals.",
                tag: "FMC Topology"
            },
            {
                title: "1-Click Direct SSH Live Investigation",
                detail: "Clicking 'Investigate' automatically identifies the Active node in the CDC-2MC-2130 HA pair, connects over SSH port 22, and executes 'show crypto ikev2 sa', 'show crypto ipsec sa peer', and 'show route' in real time.",
                tag: "Live SSH Engine"
            },
            {
                title: "High Availability Active/Standby Awareness",
                detail: "Automatically inspects failover states. Commands are dispatched to the Active unit, while the Standby unit is gracefully reported without throwing errors or interrupting operations.",
                tag: "HA Awareness"
            },
            {
                title: "Safe Mode Operational Protection (Default ON)",
                detail: "All Soft Bounces and Hard Re-Keys default to Safe Mode simulation (dry-run). Commands are previewed and logged in the audit trail without touching the physical firewalls until explicitly toggled to LIVE.",
                tag: "Safe Mode"
            },
            {
                title: "Soft Bounce vs. Hard Re-Key Operations",
                detail: "Soft Bounce clears Phase 2 IPsec SAs ('clear crypto ipsec sa peer <ip>') preserving Phase 1. Hard Re-Key tears down the entire IKEv2 security association ('clear crypto ikev2 sa peer <ip>') to force full key re-negotiation.",
                tag: "SA Bounce Engine"
            },
            {
                title: "Expandable Raw Console Terminal Viewer",
                detail: "Embedded interactive console viewer with sub-tabs for All Telemetry, IPsec SAs, IKEv2 SA, and Routing Path. Features keyword line filtering, word wrap toggle, expand to 540px, and isolated scrolling (overscroll-contain).",
                tag: "Terminal Console"
            },
            {
                title: "Instant Caching & Stale-While-Revalidate",
                detail: "Hydrates instantly from localStorage on initial page visit and maintains a 60-second in-memory server cache with single-flight locking to eliminate screen blanking between navigation switches.",
                tag: "Zero-Latency Cache"
            },
            {
                title: "1-Click TAC Incident Report Export",
                detail: "Generates an audit-ready, full Markdown incident report containing tunnel metadata, root cause analysis, FMC remediation checklist, and the full raw Lina CLI diagnostic dump.",
                tag: "TAC Report Export"
            }
        ],
        colors: [
            { name: "🟢 UP (Green Badge)", meaning: "Tunnel is active. Both Phase 1 (IKEv2) and Phase 2 (IPsec) security associations are healthy and processing traffic.", rgb: "#10b981" },
            { name: "🟡 DEGRADED (Amber Badge)", meaning: "Phase 1 is established but Phase 2 is down (e.g. Traffic Selector mismatch), or drop counters are actively incrementing.", rgb: "#f59e0b" },
            { name: "🔴 DOWN (Rose Badge)", meaning: "Tunnel is offline. Peer is unresponsive (DPD timeout), credentials failed (PSK error), or proposal was rejected.", rgb: "#ef4444" },
            { name: "🟢 Safe Mode: ON (Emerald Pill)", meaning: "Safe simulation mode active. Operational clears are dry-run only.", rgb: "#10b981" },
            { name: "🟡 Safe Mode: OFF (Amber Pill)", meaning: "LIVE execution mode active. Operational clears will be dispatched directly to the active firewall CLI.", rgb: "#f59e0b" },
            { name: "🟣 IKEv2 / IPsec Proposals", meaning: "Cryptographic proposal tags displaying active ciphers (AES256-GCM, DH19/20, SHA256).", rgb: "#a855f7" }
        ],
        shortcuts: [
            "Click [Investigate] on any tunnel card to launch instant live SSH CLI interrogation against the active FTD engine.",
            "Use the console sub-tabs ('IPsec SAs', 'IKEv2 SA', 'Routing Path') to isolate specific command outputs.",
            "Toggle the Maximize icon in the terminal console to expand the window to 540px for deep SA inspection.",
            "Type in the terminal filter input (e.g. 'spi', 'encaps', 'drop') to highlight and isolate matching lines.",
            "Click [Soft Bounce] while in Safe Mode to safely preview the exact command syntax before running live.",
            "Click [Export TAC Incident Report] inside the investigation modal to download a full markdown diagnostic report."
        ],
        backgroundJobs: [
            "FMC REST Crawler: Synchronizes 48+ S2S VPN policies, endpoint records, and crypto configurations from Cisco FMC.",
            "Netmiko SSH Runner: Multi-threaded Python engine executing live Lina diagnostic probes and failover state detection over SSH port 22."
        ]
    },
    "account-lockout": {
        title: "Active Directory, Imprivata RADIUS/SSO & Cisco ISE Account Lockout Investigator",
        version: "1.6.0",
        category: "Organization-Wide Lockout Metrics & Multi-Hop Identity Forensics",
        description: "Enterprise lockout intelligence suite combining an Organization-Wide Lockout Metrics Overview with deep single-user multi-hop forensic correlation across Active Directory security logs, Imprivata Confirm ID RADIUS (VPN & Citrix NetScaler) & OneSign Clinical Workstation SSO streams, and Cisco ISE 802.1X Wireless EAP telemetry.",
        capabilities: [
            {
                title: "Imprivata RADIUS & OneSign SSO Multi-Hop Attribution",
                detail: "Unmasks opaque AD lockouts where Event 4740/4625/4776 only records an intermediary domain controller or 'Unknown Caller' by correlating within ±20s against Imprivata RADIUS and SSO log streams in Graylog. Traces the exact RADIUS NAS Client (Citrix NetScaler, StoreFront, or Remote Access VPN gateways) AND hops to the external Client Public IP, Geo/ISP, or clinical workstation hostname/MAC.",
                tag: "Imprivata Multi-Hop"
            },
            {
                title: "Organization-Wide Lockout Metrics & Overview",
                detail: "Lands on a real-time executive dashboard displaying 24h/4h/1h Event 4740 lockout counts, Unique Users Locked, Active Lockout Loops (>=3 lockouts), Top Locked Accounts, Top Calling Devices/Workstations, and an interactive Lockout Velocity Chart. Click any user chip to jump straight into a deep investigation.",
                tag: "Metrics Overview"
            },
            {
                title: "AD Security Log Stream Correlation",
                detail: "Interrogates OG Graylog stream 5d72ac00b209026ab42decf9 for Event 4740 (Lockout), 4625 (Logon Failure), 4771 (Kerberos Pre-Auth Failure), 4776 (NTLM Validation), 4767 (Unlocked), 4723/4724 (Password Change/Reset), 4768/4769 (Kerberos Ticket Failures), and 4648 (Explicit Credentials).",
                tag: "AD Stream 4740+"
            },
            {
                title: "Password Change & Stale Credential Correlation",
                detail: "Automatically detects user self-service password changes (4723) and administrative resets (4724). Calculates the exact minutes elapsed between rotation and subsequent lockout storms, confirming stale cached credentials.",
                tag: "Password Correlation"
            },
            {
                title: "Lockout Loop & Rapid Re-Lock Detection",
                detail: "Correlates Account Unlocked (4767) events with subsequent lockouts (4740). Warns analysts in real time when an account is trapped in a rapid re-lock loop and identifies the administrator who performed the unlock.",
                tag: "Loop Detection"
            },
            {
                title: "Cisco ISE-PSN Wireless EAP Pivot",
                detail: "Detects when the calling computer is an ISE Policy Service Node (ise-psn01 through ise-psn04). Automatically pivots to Cisco ISE wireless telemetry to extract the endpoint MAC, SSID, and AP location.",
                tag: "ISE PSN Pivot"
            },
            {
                title: "Tiered ISE MnT vs. Graylog Query Engine",
                detail: "Smart lookback engine: queries Cisco ISE MnT REST API for events within 24 hours; automatically cascades to OG Graylog ISE 3.0 stream (60ff11b8950aa8572f333457) for historical lockouts older than 24 hours.",
                tag: "Tiered Query Engine"
            },
            {
                title: "Workstation, Kerberos SPN & Process Triage",
                detail: "Parses Windows logon types (Type 10 RDP, Type 3 Share, Type 4/5 Service), targeted Kerberos service names (SPNs from 4769), and calling process names (from 4648 explicit logons) to isolate the root software component.",
                tag: "Service & SPN Triage"
            },
            {
                title: "Executive Root Cause Verdict & Guidance",
                detail: "Synthesizes failure frequency, caller identity, and failure sub-statuses into high-confidence root cause verdicts with concrete operational remediation steps.",
                tag: "Verdict Engine"
            },
            {
                title: "Inline Forensic Event Inspection & CSV Export",
                detail: "Clicking any event in the table expands an inline forensic drawer with structured metadata, calling process, SPN, and raw Windows event log message. 1-click export of filtered or full event streams to CSV (permanently logged in the audit trail under ACCOUNT_LOCKOUT_EXPORT).",
                tag: "Forensic Table"
            }
        ],
        colors: [
            { name: "🔴 Event 4740 (Account Lockout)", meaning: "Active Directory event generated when a user account exceeds bad password thresholds.", rgb: "#ef4444" },
            { name: "🟢 Event 4767 (Account Unlocked)", meaning: "Account was unlocked by Helpdesk, an administrator, or an automated service.", rgb: "#10b981" },
            { name: "🔷 Event 4723 / 4724 (Password Changed / Reset)", meaning: "Account password was changed by the user (4723) or reset by an administrator (4724).", rgb: "#06b6d4" },
            { name: "🟣 Event 4768 / 4769 (Kerberos Ticket Failed)", meaning: "Kerberos TGT or service ticket (TGS) request failed with bad password, locked account, or expired ticket.", rgb: "#a855f7" },
            { name: "🔵 Event 4648 (Explicit Credential Logon)", meaning: "Logon attempted using explicit credentials (runas, scheduled task, or background service).", rgb: "#3b82f6" },
            { name: "🟡 Event 4625 / 4771 / 4776 (Auth Failures)", meaning: "Logon failure, Kerberos pre-authentication failure (0x18), or NTLM validation failure.", rgb: "#f59e0b" },
            { name: "Cyan Chip (Cisco ISE Wireless)", meaning: "Calling device is an ISE-PSN node executing 802.1X EAP wireless authentications.", rgb: "#06b6d4" },
            { name: "Indigo Chip (Workstation / Host)", meaning: "Calling device is a physical laptop, desktop, server, or RDP terminal session.", rgb: "#818cf8" }
        ],
        shortcuts: [
            "Search by standard sAMAccountName (e.g. 'jdoe') or full User Principal Name (e.g. 'jdoe@cooperhealth.edu').",
            "Use the time window buttons (1h, 4h, 12h, 24h, 7d) in the search bar to widen or narrow forensic lookback.",
            "Click on any row in the event stream table to expand full raw Windows security event message inline.",
            "Use the Event ID tabs (4740, 4625, 4771, 4776, 4767, 4723/24, 4768/69, 4648) or column dropdowns to filter down.",
            "Inspect the Password Change Banner to confirm if lockouts started immediately after a password rotation.",
            "Review the Active Lockout Loop Banner before unlocking to verify the offending device has been stopped.",
            "Click [Copy Raw Log] inside an expanded row to copy the full domain controller event directly to your clipboard.",
            "Click [Export CSV] or [Export Filtered] to download correlated investigation events. (All exports are recorded in the system audit trail under ACCOUNT_LOCKOUT_EXPORT)."
        ],
        backgroundJobs: [
            "OG Graylog AD Stream: 5d72ac00b209026ab42decf9 (Active Directory Security Logs).",
            "Cisco ISE MnT REST API: Real-time authentication session cache (last 24 hours).",
            "OG Graylog ISE 3.0 Stream: 60ff11b8950aa8572f333457 (High-volume RADIUS accounting archive > 24 hours)."
        ]
    },
    "meraki": {
        title: "Cisco Meraki Cloud Infrastructure & DHCP Monitor",
        version: "1.0.0",
        category: "Multi-Org MS Switch, MX SD-WAN / DHCP & MR Wireless Telemetry",
        description: "Strictly read-only Cisco Meraki Dashboard API v1 suite spanning Cooper University Health System (905261) and Cape Regional / CRMC (262100). Provides MX WAN uplink health, DHCP pool exhaustion monitoring, MS switchport & CDP/LLDP neighbor inspection, MR wireless failure breakdown, and instant Netcrawl MAC/IP device resolution.",
        capabilities: [
            {
                title: "Multi-Organization Fleet & WAN Uplink Health",
                detail: "Simultaneously queries Cooper University Health System (420 networks, 409 MX appliances, 1 MS switch) and Cape Regional / CRMC (12 networks, 49 MS switches, 88 MR wireless APs, 11 MX appliances). Tracks live online/alerting/offline states and WAN1/WAN2/Cellular failover uplinks.",
                tag: "Multi-Org Fleet"
            },
            {
                title: "MX DHCP Pool Exhaustion & Subnet Utilization",
                detail: "Queries live DHCP lease counters (/devices/{serial}/appliance/dhcp/subnets) across MX security appliances. Calculates used vs. free IP leases, flags CRITICAL (>=90%) and WARNING (>=75%) subnet exhaustion on tight /27 and /24 clinic subnets, and caches scanned pools with a 10-minute TTL.",
                tag: "DHCP Exhaustion"
            },
            {
                title: "MS Switch Faceplate, PoE, L3 SVI & CDP/LLDP Inspector",
                detail: "Renders an interactive 24/48-port switch faceplate for any MS switch (MS225, MS210, MS350, MS425). Displays port status, access/trunk VLANs, Voice VLANs, PoE power draw (Wh), Layer 3 routed SVIs, and live CDP/LLDP upstream/downstream neighbors.",
                tag: "Switch & CDP"
            },
            {
                title: "Instant Netcrawl MAC / IP Resolver (Phase 2 Bridge)",
                detail: "Resolves compact 12-hex MAC addresses (e.g. '683a1eaf84be' from Cisco IOS ARP/MAC tables where SSH is unsupported on Meraki switches), colon MACs, LAN IPs, or serials directly to the exact Meraki hardware model, network, and switchport table.",
                tag: "Crawler Bridge"
            },
            {
                title: "MR Wireless 802.11 Failure Stage Breakdown & Client Finder",
                detail: "Searches wired and wireless clients by IP, MAC, hostname, or username across networks, and breaks down 802.11 wireless connection failures across Association (assoc), Authentication (auth), DHCP (dhcp), and DNS (dns) stages.",
                tag: "Wireless & Clients"
            },
            {
                title: "Strict Read-Only API Guard (HTTP GET Only)",
                detail: "Enforces read-only GET requests at the core transport layer (src/lib/meraki.ts) with token-bucket rate limiting and 429 Retry-After backoff. Explicitly blocks all state-changing methods and action paths (/reboot, /cycle, /blinkLeds).",
                tag: "Read-Only Guard"
            }
        ],
        colors: [
            { name: "🟢 ONLINE / HEALTHY (<75% DHCP)", meaning: "Device is online and reporting normally, or DHCP subnet has ample free IP addresses.", rgb: "#10b981" },
            { name: "🟡 ALERTING / WARNING (75–89% DHCP)", meaning: "Device has a degraded uplink/port warning, or DHCP pool utilization is between 75% and 89%.", rgb: "#f59e0b" },
            { name: "🔴 OFFLINE / CRITICAL (≥90% DHCP)", meaning: "Device is unreachable/offline, or DHCP subnet is >=90% exhausted and at risk of lease starvation.", rgb: "#ef4444" },
            { name: "🔵 CYAN PORT [N] (CDP/LLDP Neighbor)", meaning: "Connected switchport with an active CDP or LLDP infrastructure neighbor discovered.", rgb: "#06b6d4" },
            { name: "🟣 PURPLE [T] / WIRELESS", meaning: "802.1Q Trunk switchport or MR Wireless client session.", rgb: "#a855f7" }
        ],
        shortcuts: [
            "Paste any unverified MAC address from the Network Crawler (e.g. 683a1eaf84be) into the top 'Quick resolve MAC or IP' bar and press Enter.",
            "Click [Inspect Ports & CDP] on any MS switch row to view its live 48-port matrix and upstream Catalyst/Meraki CDP neighbors.",
            "In the DHCP Pool Exhaustion tab, click [Scan Next 35 MXs] or [Auto-Scan Remaining] to progressively index all Cooper clinic MXs without hitting API rate limits.",
            "Click any port tile in the MS Switch Faceplate to isolate that specific port in the table below."
        ],
        backgroundJobs: [
            "Meraki Dashboard API v1 Client: Token-bucket rate-limited (<=7 req/sec) GET client with automatic 429 Retry-After handling and 10-minute DHCP pool caching."
        ]
    },
    "wireless": {
        title: "Enterprise Wireless Monitor",
        version: "1.0.0",
        category: "Multi-Vendor Wireless Fleet & RF Experience",
        description: "Unified wireless monitoring across Cisco WLC, Aruba, and Meraki MR fleets — combining 30-minute client & RF telemetry, AP congestion and gone-dark detection, CDP upstream switchport mapping, and MAC-pinned 30-day wireless experience.",
        capabilities: [
            {
                title: "Multi-Vendor Fleet Visibility (Cisco • Aruba • Meraki)",
                detail: "Color-coded per-vendor KPI breakdowns and controller cards (Cisco in blue, Aruba in orange, Meraki in green) tracking active clients, 30-day unique endpoints, active APs, SSIDs, and site load.",
                tag: "Multi-Vendor"
            },
            {
                title: "AP Congestion, RF Health & Gone-Dark AP Watch",
                detail: "Ranks busiest APs with average client RSSI and weak-client counts (< -72 dBm), and flags APs that were active in the past 7 days but dropped to 0 clients for > 2 hours. Every AP row displays its upstream switch and switchport resolved via CDP.",
                tag: "AP Health"
            },
            {
                title: "Situational Hover & MAC-Pinned Entity Enrichment Drawer",
                detail: "Hover any client IP or MAC for an instant context preview; click to expand the slide-over drawer with Cisco ISE identity & device profile, AP upstream switchport, 30-day RF sparkline (pinned strictly to the endpoint's MAC across DHCP renewals), and 1-click cross-links.",
                tag: "30d RF Experience"
            },
            {
                title: "Live On-Demand RSSI / SNR Probe & Weak Signal Filter",
                detail: "Run a real-time RSSI (dBm) and SNR (dB) probe directly against Cisco, Aruba, or Meraki controllers for any client, or toggle the Weak Signal (< -72 dBm) filter to isolate endpoints experiencing poor coverage.",
                tag: "Live Diagnostics"
            },
            {
                title: "Server-Side Pagination, Audited CSV Export & RBAC",
                detail: "Supports full-fleet pagination without row caps, Excel-safe CSV exports (formula-injection sanitized), dedicated 'wireless' RBAC permission controls, and full audit logging for live probes and bulk exports.",
                tag: "Security & Audit"
            }
        ],
        colors: [
            { name: "🔵 Blue (Cisco Wireless)", meaning: "Cisco AireOS / Catalyst WLC controllers, APs, and clients.", rgb: "#38bdf8" },
            { name: "🟠 Orange (Aruba Wireless)", meaning: "On-premises Aruba wireless controllers, APs, and clients.", rgb: "#fb923c" },
            { name: "🟢 Green (Meraki Wireless)", meaning: "Meraki cloud-managed MR access points and wireless clients.", rgb: "#34d399" },
            { name: "🟢 Strong RF (≥ -65 dBm)", meaning: "Healthy wireless signal strength for clinical and enterprise workloads.", rgb: "#10b981" },
            { name: "🟡 Fair RF (-66 to -72 dBm)", meaning: "Moderate signal strength; monitor for roaming or attenuation.", rgb: "#f59e0b" },
            { name: "🔴 Weak RF (< -72 dBm)", meaning: "Poor signal strength; potential coverage gap, interference, or sticky client.", rgb: "#f43f5e" }
        ],
        shortcuts: [
            "Click any Wireless Controller card to isolate that controller (automatically clears conflicting Site/SSID/AP filters).",
            "Hover any Client IP/MAC for a quick summary, or click it to open the full ISE Identity & 30-Day RF Experience Drawer.",
            "Click any Access Point row in AP Congestion or Gone-Dark AP Watch to inspect its clients or check its upstream switchport.",
            "Click Weak Signal to filter straight to clients below -72 dBm."
        ],
        backgroundJobs: [
            "WLC Wireless IP Sync (Every 30 Minutes): Read-only SNMP & Meraki API sync recording IP, MAC, AP, SSID, real CIDR, and RSSI/SNR with 30-day rolling retention and System Health staleness monitoring."
        ]
    }
};

interface ToolHelpProps {
    toolId: string;
    iconSize?: number;
    triggerStyle?: React.CSSProperties;
}

export function ToolHelp({ toolId, iconSize = 20, triggerStyle }: ToolHelpProps) {
    const [isOpen, setIsOpen] = useState(false);
    const [activeTab, setActiveTab] = useState<"capabilities" | "colors" | "shortcuts">("capabilities");
    const details = helpData[toolId];

    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === "Escape") setIsOpen(false);
        };
        if (isOpen) document.addEventListener("keydown", handleKeyDown);
        return () => document.removeEventListener("keydown", handleKeyDown);
    }, [isOpen]);

    if (!details) return null;

    return (
        <>
            <button
                onClick={(e) => {
                    e.stopPropagation();
                    e.preventDefault();
                    setIsOpen(true);
                }}
                style={triggerStyle}
                className="bg-transparent border-none text-[var(--text-muted)] cursor-pointer p-1.5 rounded-full inline-flex items-center justify-center transition-all duration-200 align-middle help-trigger-btn hover:bg-white/10 hover:text-[var(--text-primary)] hover:scale-105"
                title={`View ${details.title} Tip Sheet`}
            >
                <HelpCircle size={iconSize} />
            </button>

            {isOpen && (
                <div 
                    className="fixed inset-0 bg-black/85 backdrop-blur-md z-[999] flex items-center justify-center p-4 md:p-8"
                    onClick={() => setIsOpen(false)}
                >
                    <div 
                        className="bg-gradient-to-b from-[#1e1e24] to-[#121215] border border-white/15 rounded-2xl w-full max-w-4xl p-6 md:p-8 shadow-[0_25px_60px_-15px_rgba(0,0,0,0.9)] relative animate-[fadeIn_0.2s_ease-out] flex flex-col max-h-[90vh]"
                        onClick={(e) => e.stopPropagation()}
                    >
                        {/* Close Button */}
                        <button
                            onClick={() => setIsOpen(false)}
                            className="absolute top-6 right-6 bg-[var(--bg-surface)] border border-[var(--border-color)] text-[var(--text-secondary)] cursor-pointer p-2 rounded-xl flex items-center justify-center hover:bg-white/10 hover:text-[var(--text-primary)] transition-all shadow-md"
                        >
                            <X size={20} />
                        </button>

                        {/* Modal Header */}
                        <div className="flex items-start gap-4 mb-5 pr-12">
                            <div className="p-3.5 rounded-2xl bg-[var(--accent-primary)]/15 border border-[var(--accent-primary)]/30 text-[var(--accent-primary)] shrink-0 shadow-[0_0_20px_rgba(59,130,246,0.25)]">
                                <Shield size={32} />
                            </div>
                            <div>
                                <div className="flex items-center gap-3 flex-wrap">
                                    <h2 className="m-0 text-2xl font-extrabold text-[var(--text-primary)] tracking-tight">
                                        {details.title}
                                    </h2>
                                    {details.version && (
                                        <span className="text-xs px-2.5 py-0.5 bg-[var(--accent-primary)]/20 text-[var(--accent-primary)] rounded-md border border-[var(--accent-primary)]/30 font-mono font-bold">
                                            v{details.version}
                                        </span>
                                    )}
                                </div>
                                {details.category && (
                                    <p className="text-xs font-bold text-[var(--text-secondary)] mt-1 uppercase tracking-wider">
                                        {details.category}
                                    </p>
                                )}
                            </div>
                        </div>

                        {/* Description Quote Banner */}
                        {details.description && (
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-sm text-[var(--text-primary)] bg-[var(--bg-default)] p-4 rounded-xl border border-[var(--border-color)] mb-5 leading-relaxed font-normal shadow-inner">
                                <p className="m-0 flex-1">{details.description}</p>
                                {details.docsLink && (
                                    <a
                                        href={details.docsLink.href}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="shrink-0 inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-[var(--accent-primary)]/15 hover:bg-[var(--accent-primary)]/25 text-[var(--accent-primary)] border border-[var(--accent-primary)]/30 font-bold text-xs no-underline transition-all"
                                    >
                                        <BookOpen size={15} />
                                        {details.docsLink.label}
                                        <ExternalLink size={13} />
                                    </a>
                                )}
                            </div>
                        )}

                        {/* Modal Navigation Tabs */}
                        <div className="flex border-b border-[var(--border-color)] mb-5 gap-3">
                            <button
                                onClick={() => setActiveTab("capabilities")}
                                className={`px-4 py-3 text-sm font-bold transition-all border-b-2 flex items-center gap-2 ${activeTab === "capabilities" ? "border-[var(--accent-primary)] text-[var(--accent-primary)] bg-[var(--accent-primary)]/5 rounded-t-lg" : "border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]"}`}
                            >
                                <Sparkles size={16} />
                                Capabilities & Uses ({details.capabilities.length})
                            </button>
                            <button
                                onClick={() => setActiveTab("colors")}
                                className={`px-4 py-3 text-sm font-bold transition-all border-b-2 flex items-center gap-2 ${activeTab === "colors" ? "border-[var(--accent-primary)] text-[var(--accent-primary)] bg-[var(--accent-primary)]/5 rounded-t-lg" : "border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]"}`}
                            >
                                <AlertCircle size={16} />
                                Badges & Color Codes ({details.colors.length})
                            </button>
                            {(details.shortcuts || details.backgroundJobs) && (
                                <button
                                    onClick={() => setActiveTab("shortcuts")}
                                    className={`px-4 py-3 text-sm font-bold transition-all border-b-2 flex items-center gap-2 ${activeTab === "shortcuts" ? "border-[var(--accent-primary)] text-[var(--accent-primary)] bg-[var(--accent-primary)]/5 rounded-t-lg" : "border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]"}`}
                                >
                                    <Wrench size={16} />
                                    Pro Tips & Jobs
                                </button>
                            )}
                        </div>

                        {/* Scrollable Tab Content Container */}
                        <div className="flex-1 overflow-y-auto pr-3 custom-scrollbar flex flex-col gap-4">
                            {activeTab === "capabilities" && (
                                <div className="flex flex-col gap-3.5">
                                    {details.capabilities.map((cap, i) => (
                                        <div key={i} className="p-4 rounded-xl bg-[var(--bg-default)] border border-[var(--border-color)] hover:border-[var(--accent-primary)]/40 transition-all flex flex-col gap-1.5 shadow-sm">
                                            <div className="flex items-center justify-between gap-2">
                                                <h4 className="m-0 text-sm font-bold text-[var(--text-primary)] flex items-center gap-2">
                                                    <CheckCircle2 size={16} className="text-[var(--accent-primary)] shrink-0" />
                                                    {cap.title}
                                                </h4>
                                                {cap.tag && (
                                                    <span className="text-[11px] font-mono font-bold px-2 py-0.5 rounded bg-[var(--bg-surface)] text-[var(--text-secondary)] border border-[var(--border-color)]">
                                                        {cap.tag}
                                                    </span>
                                                )}
                                            </div>
                                            <p className="m-0 text-sm text-[var(--text-secondary)] leading-relaxed pl-6">
                                                {cap.detail}
                                            </p>
                                        </div>
                                    ))}
                                </div>
                            )}

                            {activeTab === "colors" && (
                                <div className="flex flex-col gap-3.5">
                                    {details.colors.map((color, i) => (
                                        <div key={i} className="flex items-start gap-4 p-4 rounded-xl bg-[var(--bg-default)] border border-[var(--border-color)] shadow-sm">
                                            <div 
                                                className="w-5 h-5 rounded-full mt-0.5 shrink-0 border border-white/20"
                                                style={{ 
                                                    background: color.rgb,
                                                    boxShadow: `0 0 12px ${color.rgb}`
                                                }} 
                                            />
                                            <div className="flex-1 text-sm">
                                                <div className="font-bold text-[var(--text-primary)] flex items-center justify-between gap-2">
                                                    <span className="text-sm font-bold">{color.name}</span>
                                                    <span className="text-xs font-mono px-2 py-0.5 rounded bg-black/40 text-[var(--text-muted)] border border-white/10">{color.rgb}</span>
                                                </div>
                                                <p className="text-sm text-[var(--text-secondary)] mt-1.5 leading-relaxed">{color.meaning}</p>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            )}

                            {activeTab === "shortcuts" && (
                                <div className="flex flex-col gap-5">
                                    {details.shortcuts && (
                                        <div>
                                            <h4 className="text-xs font-bold text-[var(--text-secondary)] uppercase tracking-wider mb-3 flex items-center gap-2">
                                                <Terminal size={16} className="text-amber-400" />
                                                Pro Tips & Interactive Shortcuts
                                            </h4>
                                            <div className="flex flex-col gap-2.5">
                                                {details.shortcuts.map((sc, i) => (
                                                    <div key={i} className="text-sm text-[var(--text-primary)] p-3.5 rounded-xl bg-[var(--bg-default)] border border-[var(--border-color)] flex items-center gap-3">
                                                        <kbd className="px-2.5 py-1 rounded bg-[var(--bg-surface)] border border-[var(--border-color)] font-mono text-xs text-[var(--accent-primary)] font-bold shrink-0 shadow-sm">
                                                            KEY / CLICK
                                                        </kbd>
                                                        <span className="leading-relaxed">{sc}</span>
                                                    </div>
                                                ))}
                                            </div>
                                        </div>
                                    )}

                                    {details.backgroundJobs && (
                                        <div>
                                            <h4 className="text-xs font-bold text-[var(--text-secondary)] uppercase tracking-wider mb-3 flex items-center gap-2">
                                                <Cpu size={16} className="text-cyan-400" />
                                                Background Services & Ingest Engine
                                            </h4>
                                            <div className="flex flex-col gap-2.5">
                                                {details.backgroundJobs.map((job, i) => (
                                                    <div key={i} className="text-sm text-[var(--text-secondary)] p-3.5 rounded-xl bg-[var(--bg-default)] border border-[var(--border-color)] leading-relaxed">
                                                        {job}
                                                    </div>
                                                ))}
                                            </div>
                                        </div>
                                    )}
                                </div>
                            )}
                        </div>

                        {/* Modal Footer */}
                        <div className="mt-5 pt-4 border-t border-[var(--border-color)] flex justify-between items-center text-xs text-[var(--text-muted)]">
                            <div className="flex items-center gap-2">
                                <Key size={14} className="text-[var(--accent-primary)]" />
                                <span className="font-medium">Role-based Security Utility • Pane-O-Glass</span>
                            </div>
                            <span className="font-mono text-xs font-bold">Press Esc to close</span>
                        </div>
                    </div>
                </div>
            )}
        </>
    );
}

export default ToolHelp;
