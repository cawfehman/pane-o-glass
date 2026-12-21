"""Concurrent BFS network crawler engine."""

from __future__ import annotations
import concurrent.futures
from collections import deque
import logging
import re
import time
from typing import Callable, Dict, List, Optional, Set, Tuple

from netcrawl.crawler.mock_network import MockSSHClient
from netcrawl.crawler.meraki_client import MerakiCrawlerEnricher, derive_meraki_site_info
from netcrawl.crawler.ssh_client import CiscoSSHClient, probe_telnet_service
from netcrawl.models import (
    Device,
    CrawlProfile,
    DeviceRole,
    DeviceStatus,
)
from netcrawl.parsers.ios_parsers import (
    parse_arp_table,
    parse_cdp_neighbors_detail,
    parse_eigrp_neighbors,
    parse_interfaces_description,
    parse_interfaces_detail,
    parse_ip_interface_brief,
    parse_lldp_neighbors_detail,
    parse_mac_address_table,
    parse_routes,
    parse_site_info,
    parse_switchport_or_trunk,
    parse_version,
    parse_vlans,
)

logger = logging.getLogger(__name__)


class NetworkCrawler:
    """Manages concurrent SSH crawling of Cisco IOS devices via CDP/LLDP neighbors."""

    def __init__(
        self,
        seed_devices: List[str],
        username: str = "admin",
        password: str = "cisco",
        secret: str = "",
        key_file: Optional[str] = None,
        port: int = 22,
        fallback_credentials: Optional[List[Dict[str, Any]]] = None,
        max_workers: int = 15,
        ssh_timeout: int = 15,
        use_mock: bool = False,
        crawl_profile: str = "intensive",
        max_hops: Optional[int] = None,
        enable_lldp: bool = False,
        lldp_fallback_on_cdp_fail: bool = True,
        enable_eigrp: bool = True,
        allow_telnet: bool = False,
        hostname_regex: Optional[str] = None,
        excluded_platform_patterns: Optional[List[str]] = None,
        excluded_role_patterns: Optional[List[str]] = None,
        progress_callback: Optional[Callable[[str, str], None]] = None,
        device_overrides: Optional[Dict[str, Any]] = None,
        credential_profiles: Optional[Dict[str, Dict[str, Any]]] = None,
    ):
        self.seed_devices = [s.strip() for s in seed_devices if s.strip()]
        self.username = username
        self.password = password
        self.secret = secret
        self.key_file = key_file
        self.port = port
        self.fallback_credentials = fallback_credentials or []
        self.device_overrides = device_overrides or {}
        self.credential_profiles = credential_profiles or {}
        self.max_workers = max_workers
        self.ssh_timeout = ssh_timeout
        self.use_mock = use_mock
        self.crawl_profile = crawl_profile.lower()
        # Default hop depth is 0 (seed devices only). Hard-capped at 10 to prevent runaway crawls and loop formation.
        if max_hops is not None:
            self.max_hops = max(0, min(int(max_hops), 10))
        else:
            self.max_hops = 0
        self.enable_lldp = enable_lldp
        self.lldp_fallback_on_cdp_fail = lldp_fallback_on_cdp_fail
        self.enable_eigrp = enable_eigrp
        self.allow_telnet = allow_telnet
        self.hostname_regex = hostname_regex
        self.excluded_platform_patterns = excluded_platform_patterns
        self.excluded_role_patterns = excluded_role_patterns
        self.progress_callback = progress_callback

        # Internal state
        self.visited_ips: Set[str] = set()
        self.visited_hosts: Set[str] = set()
        self.queued_targets: Set[str] = set()
        self.discovered_via_map: Dict[str, str] = {} # ip -> discovered_via string
        self.known_hostname_map: Dict[str, str] = {} # ip -> hostname (if pre-known from CDP)
        self.known_platform_map: Dict[str, str] = {} # ip -> platform model (if pre-known from CDP/LLDP)
        self.known_platform_by_host: Dict[str, str] = {} # hostname -> platform model
        self.known_peer_desc_map: Dict[str, str] = {} # ip -> peer connected port description
        self.known_peer_desc_by_host: Dict[str, str] = {} # hostname -> peer connected port description
        self.reseed_points: List[Dict[str, Any]] = [] # devices at boundary with unvisited neighbors at max_hops + 1
        self.unverified_devices: List[Device] = [] # frontier boundary devices beyond hop limit
        self.meraki_enricher = None if self.use_mock else MerakiCrawlerEnricher()

    def _get_all_secrets(self) -> List[str]:
        """Aggregate all primary and fallback credentials to ensure 100% complete log obfuscation."""
        secrets: List[str] = []
        if self.password:
            secrets.append(self.password)
        if self.secret:
            secrets.append(self.secret)
        for fb in self.fallback_credentials:
            p = fb.get("password")
            if p:
                secrets.append(p)
            s = fb.get("secret")
            if s:
                secrets.append(s)
        for prof in self.credential_profiles.values():
            p = prof.get("password")
            if p:
                secrets.append(p)
            s = prof.get("secret")
            if s:
                secrets.append(s)
        return list(set(secrets))

    def _notify(self, level: str, message: str) -> None:
        from netcrawl.audit.sanitizer import mask_sensitive_data
        safe_msg = mask_sensitive_data(message, secret_words=self._get_all_secrets())
        if self.progress_callback:
            self.progress_callback(level, safe_msg)
        logger.info(f"[{level.upper()}] {safe_msg}")

    def _determine_role(self, hostname: str, routes: list, intfs: dict, vlans: list, site_info: Optional[any]) -> DeviceRole:
        """Heuristic to determine if a device is a Router, L3 Switch, or L2 Switch."""
        lower_host = hostname.lower()
        
        # Check site_info role code first
        if site_info and getattr(site_info, "role_code", None):
            code = site_info.role_code.lower()
            if any(k in code for k in ["cr", "rt", "gw", "router"]):
                return DeviceRole.ROUTER
            if any(k in code for k in ["cs", "ds", "l3sw", "ms"]):
                return DeviceRole.L3_SWITCH
            if any(k in code for k in ["as", "swas", "acc", "l2sw"]):
                return DeviceRole.L2_SWITCH

        # Check hostname keywords
        if any(k in lower_host for k in ["-rt", "-cr", "router", "core-rt"]):
            return DeviceRole.ROUTER

        # Check routing table & SVIs
        has_routed_svi = any(intf.is_svi and intf.ip_address for intf in intfs.values())
        has_multiple_routes = len([r for r in routes if r.next_hop != "DIRECTLY_CONNECTED"]) > 1

        if (has_routed_svi and has_multiple_routes) or any(k in lower_host for k in ["-ds", "swds", "dist", "core-sw", "swcs", "nexus", "n9k", "core", "agg"]):
            return DeviceRole.L3_SWITCH
        
        if vlans and not has_multiple_routes:
            return DeviceRole.L2_SWITCH

        if len(routes) > 2 and not vlans:
            return DeviceRole.ROUTER

        return DeviceRole.L2_SWITCH if vlans else DeviceRole.L3_SWITCH

    def _crawl_single_device(self, target_ip: str, current_hop: int = 0) -> Device:
        """Connect to one device, run profile-specific show commands, parse output, and return Device model."""
        discovered_via = self.discovered_via_map.get(target_ip)
        pre_known_name = self.known_hostname_map.get(target_ip)
        pre_known_platform = (
            self.known_platform_map.get(target_ip)
            or self.known_platform_by_host.get(target_ip.lower())
            or (self.known_platform_by_host.get(pre_known_name.lower()) if pre_known_name else None)
        )
        pre_known_desc = (
            self.known_peer_desc_map.get(target_ip)
            or self.known_peer_desc_by_host.get(target_ip.lower())
            or (self.known_peer_desc_by_host.get(pre_known_name.lower()) if pre_known_name else None)
        )

        # If target matches a known Meraki cloud-managed device (by IP, Serial, or compact MAC),
        # query the read-only Meraki Dashboard API v1 directly instead of failing on SSH port 22.
        if not self.use_mock and self.meraki_enricher and self.meraki_enricher.is_enabled:
            meraki_rec = self.meraki_enricher.lookup(target_ip, pre_known_name)
            if meraki_rec:
                final_disc_via = discovered_via
                if pre_known_desc and final_disc_via and pre_known_desc not in final_disc_via:
                    final_disc_via = f"{final_disc_via} [{pre_known_desc}]"
                elif pre_known_desc and not final_disc_via:
                    final_disc_via = f"Peer port desc: [{pre_known_desc}]"
                self._notify(
                    "info",
                    f"Resolved Meraki device {meraki_rec['name']} ({meraki_rec['model']}, {target_ip}) via Meraki Read-Only API."
                )
                return self.meraki_enricher.build_crawler_device(
                    record=meraki_rec,
                    target_ip=target_ip,
                    discovered_via=final_disc_via,
                    current_hop=current_hop,
                )

        # Detect if target is Cisco Nexus (NX-OS)
        device_type = None
        if pre_known_platform and any(k in pre_known_platform.lower() for k in ["nexus", "n9k", "n7k", "n5k", "n3k", "nx-os", "nxos"]):
            device_type = "cisco_nxos"

        # Select client (Mock or real SSH/Telnet)
        canon_host = (pre_known_name or "").split(".")[0].split("(")[0].strip().lower()
        dev_override = (
            self.device_overrides.get(canon_host)
            or self.device_overrides.get(target_ip)
            or (self.device_overrides.get(pre_known_name.lower()) if pre_known_name else None)
        )

        is_crmc = bool(
            (dev_override and (dev_override.get("credentialProfile") or "").startswith("CRMC_"))
            or canon_host.startswith("crm")
            or canon_host.startswith("crmc")
        )

        # Protocol resolution: Device Override > Default SSH
        target_protocol = "ssh"
        target_port = self.port
        if dev_override:
            proto_val = (dev_override.get("protocolOverride") or "").lower()
            if proto_val in ("telnet", "tel"):
                target_protocol = "telnet"
                target_port = int(dev_override.get("portOverride") or 23)
            elif proto_val == "ssh":
                target_protocol = "ssh"
                target_port = int(dev_override.get("portOverride") or 22)

        # Build candidate credential list: [(label, cred_dict), ...]
        # Pinned profile from CrawlerDeviceOverride always goes FIRST to guarantee 1-shot auth
        # with zero wasted sign-in attempts; remaining domain profiles follow only if pinned auth fails.
        creds_to_try = []
        seen_profiles = set()

        def _add_profile(pk: str) -> None:
            if pk and pk not in seen_profiles and pk in self.credential_profiles:
                seen_profiles.add(pk)
                creds_to_try.append((pk, self.credential_profiles[pk]))

        if dev_override and dev_override.get("credentialProfile"):
            # Strip legacy " (Telnet)" suffix so pinned profiles always resolve cleanly
            prof_key = re.sub(r"\s*\(telnet\)\s*$", "", str(dev_override["credentialProfile"]), flags=re.IGNORECASE).strip().upper()
            _add_profile(prof_key)

        domain_profiles = (
            ["CRMC_TACACS", "CRMC_LOCAL", "CRMC_TERTIARY"]
            if is_crmc
            else ["COOPER_TACACS", "COOPER_LOCAL", "COOPER_LOCAL2"]
        )
        for pk in domain_profiles:
            _add_profile(pk)

        # Final fallback to standard CLI/config credentials if profiles not configured
        if not creds_to_try:
            creds_to_try.append(("TACACS", {
                "username": self.username,
                "password": self.password,
                "secret": self.secret,
                "key_file": self.key_file,
                "port": target_port
            }))
            for idx, fb in enumerate(self.fallback_credentials, 1):
                creds_to_try.append((f"Fallback-{idx}", fb))

        client = None
        success = False
        err = None
        auth_time_ms = None
        credential_used = None
        fail_status = DeviceStatus.UNREACHABLE

        if self.use_mock:
            client = MockSSHClient(host=target_ip)
            t_auth_start = time.time()
            success, err = client.connect()
            auth_time_ms = int((time.time() - t_auth_start) * 1000)
            credential_used = "Mock" if success else None
        elif target_protocol == "telnet":
            # Direct Telnet connection (no SSH probe wasted!)
            for prof_label, cred in creds_to_try:
                t_port = int(cred.get("port") or target_port or 23)
                t_client = CiscoSSHClient(
                    host=target_ip,
                    username=cred.get("username", self.username),
                    password=cred.get("password", ""),
                    secret=cred.get("secret", ""),
                    port=t_port,
                    timeout=self.ssh_timeout,
                    device_type="cisco_ios_telnet",
                    protocol="telnet",
                )
                t_start = time.time()
                t_succ, t_err = t_client.connect()
                if t_succ:
                    client = t_client
                    success = True
                    err = None
                    credential_used = f"{prof_label} (Telnet)"
                    auth_time_ms = int((time.time() - t_start) * 1000)
                    break
                else:
                    err = t_err
                    err_l = (t_err or "").lower()
                    if "auth" not in err_l and "password" not in err_l:
                        break
        else:
            # SSH connection
            for prof_label, cred in creds_to_try:
                ssh_port = int(cred.get("port") or target_port or 22)
                s_client = CiscoSSHClient(
                    host=target_ip,
                    username=cred.get("username", self.username),
                    password=cred.get("password", ""),
                    secret=cred.get("secret", ""),
                    key_file=cred.get("key_file", self.key_file),
                    port=ssh_port,
                    timeout=self.ssh_timeout,
                    device_type=device_type,
                )
                t_start = time.time()
                s_succ, s_err = s_client.connect()
                if s_succ:
                    client = s_client
                    success = True
                    err = None
                    credential_used = prof_label
                    auth_time_ms = int((time.time() - t_start) * 1000)
                    break
                else:
                    err = s_err
                    err_l = (s_err or "").lower()
                    if "auth" not in err_l and "password" not in err_l:
                        break

            # Safe Telnet probe if SSH failed on all candidate credentials
            telnet_detected = False
            if not success and not dev_override:
                is_telnet_open, telnet_banner = probe_telnet_service(target_ip, timeout=2.0)
                if is_telnet_open:
                    telnet_detected = True
                    target_protocol = "telnet"
                    if self.allow_telnet:
                        self._notify("warning", f"Device {target_ip}: SSH failed, attempting authorized cleartext Telnet fallback...")
                        for prof_label, cred in creds_to_try:
                            t_client = CiscoSSHClient(
                                host=target_ip,
                                username=cred.get("username", self.username),
                                password=cred.get("password", ""),
                                secret=cred.get("secret", ""),
                                port=23,
                                timeout=self.ssh_timeout,
                                device_type="cisco_ios_telnet",
                                protocol="telnet",
                            )
                            t_start = time.time()
                            t_succ, t_err = t_client.connect()
                            if t_succ:
                                client = t_client
                                success = True
                                err = None
                                credential_used = f"{prof_label} (Telnet)"
                                auth_time_ms = int((time.time() - t_start) * 1000)
                                break
                    else:
                        self._notify("warning", f"Device {target_ip}: SSH failed, but port 23 (Telnet) is listening. Flagged as Telnet (credentials not transmitted).")
                        err = "TELNET_DETECTED_SSH_FAILED: Port 23 (Telnet) is open, but SSH failed/disabled. Cleartext login was skipped for security."

        if not success:
            err_lower = (err or "").lower()
            if "auth" in err_lower or "password" in err_lower:
                fail_status = DeviceStatus.AUTH_FAILED
            elif "timeout" in err_lower or "timed out" in err_lower:
                fail_status = DeviceStatus.TIMEOUT
            else:
                fail_status = DeviceStatus.UNREACHABLE

            if not success:
                from netcrawl.audit.sanitizer import mask_sensitive_data
                clean_err = mask_sensitive_data(err, secret_words=self._get_all_secrets())
                host_label = pre_known_name or f"Unknown-{target_ip}"
                site_info = parse_site_info(host_label, self.hostname_regex)
                final_disc_via = discovered_via
                if pre_known_desc and final_disc_via and pre_known_desc not in final_disc_via:
                    final_disc_via = f"{final_disc_via} [{pre_known_desc}]"
                elif pre_known_desc and not final_disc_via:
                    final_disc_via = f"Peer port desc: [{pre_known_desc}]"

                return Device(
                    hostname=host_label,
                    ip_address=target_ip,
                    platform=pre_known_platform,
                    status=fail_status,
                    failure_reason=clean_err,
                    discovered_via=final_disc_via,
                    credential_used=None,
                    auth_time_ms=auth_time_ms,
                    hop_distance=current_hop,
                    site_info=site_info,
                    protocol=target_protocol,
                    telnet_detected=telnet_detected,
                )

        is_discovery = self.crawl_profile == "discovery"
        is_mapping = self.crawl_profile == "mapping"
        # If intensive: run all diagnostics

        out_version = ""
        out_ip_int = ""
        out_desc = ""
        out_intfs = ""
        out_trunk = ""
        out_routes = ""
        out_vlans = ""
        out_cdp = ""
        out_lldp = ""
        out_arp = ""
        out_mac = ""

        try:
            try:
                client.send_command("terminal length 0")
            except Exception:
                pass
            try:
                client.send_command("terminal width 511")
            except Exception:
                pass

            # 1. Base command: show version (Always run for hostname, platform, OS)
            out_version = client.send_command("show version")

            # 2. CDP Neighbors (Always run for physical adjacency & spidering)
            out_cdp = client.send_command("show cdp neighbors detail")

            # 3. Optional LLDP (Always run on CRMC switches to discover Aruba APs / non-Cisco devices,
            #    or when enable_lldp is True, or as fallback when CDP yields 0 / disabled)
            ver_lower = (out_version or "").lower()
            is_crmc_switch = (
                target_ip.startswith(("10.7.", "10.50.", "10.90."))
                or "crmc" in ver_lower
                or "crm-" in ver_lower
                or "cape" in ver_lower
            )
            should_check_lldp = self.enable_lldp or is_crmc_switch or (
                self.lldp_fallback_on_cdp_fail and (
                    not out_cdp or "%" in out_cdp or "CDP is not enabled" in out_cdp or "Device ID:" not in out_cdp
                )
            )
            if should_check_lldp:
                out_lldp = client.send_command("show lldp neighbors detail")

            # Always run show ip interface brief & show interfaces description to catalog IP assignments and port descriptions
            out_ip_int = client.send_command("show ip interface brief")
            out_desc = client.send_command("show interfaces description")

            # 4. Profile: Mapping & Intensive commands (physical connectivity, VLANs, IP assignments)
            if not is_discovery:
                out_trunk = client.send_command("show interfaces trunk")
                if not out_trunk or "% Invalid input" in out_trunk or "Port" not in out_trunk:
                    out_trunk = client.send_command("show interfaces switchport")

                out_vlans = client.send_command("show vlan brief")
                if not out_vlans or "% Invalid input" in out_vlans:
                    out_vlans = client.send_command("show vlan")

            # 5. Profile: Intensive only commands (packet stats, routing table, ARP, MAC address table)
            if not is_discovery and not is_mapping:
                out_intfs = client.send_command("show interfaces")
                out_routes = client.send_command("show ip route")
                out_arp = client.send_command("show ip arp")
                try:
                    out_mac = client.send_command("show mac address-table dynamic")
                    if not out_mac or "% Invalid input" in out_mac:
                        out_mac = client.send_command("show mac-address-table dynamic")
                except Exception:
                    out_mac = ""

            # 6. EIGRP neighbor discovery (for Layer 3 routed inter-site boundary traversal)
            out_eigrp = ""
            if self.enable_eigrp:
                try:
                    out_eigrp = client.send_command("show ip eigrp neighbors")
                    if not out_eigrp or "%" in out_eigrp:
                        out_eigrp = client.send_command("show ip eigrp vrf * neighbors")
                except Exception:
                    pass

        finally:
            client.disconnect()

        # Parse command outputs
        ver_data = parse_version(out_version)
        hostname = ver_data.get("hostname") or pre_known_name or target_ip
        hostname = hostname.split(".")[0].strip() # remove domain suffix

        # Audit & Archive verbatim command responses
        from netcrawl.audit.logger import get_audit_logger
        audit = get_audit_logger()
        for cmd_name, raw_text in [
            ("show_version", out_version),
            ("show_cdp_neighbors_detail", out_cdp),
            ("show_lldp_neighbors_detail", out_lldp),
            ("show_ip_interface_brief", out_ip_int),
            ("show_interfaces_description", out_desc),
            ("show_interfaces", out_intfs),
            ("show_trunk_or_switchport", out_trunk),
            ("show_ip_route", out_routes),
            ("show_vlan", out_vlans),
            ("show_ip_arp", out_arp),
            ("show_ip_eigrp_neighbors", out_eigrp),
        ]:
            if raw_text:
                audit.archive_command_response(
                    snapshot_id=None,
                    device_hostname=hostname,
                    device_ip=target_ip,
                    command=cmd_name,
                    response_output=raw_text,
                )

        site_info = parse_site_info(hostname, self.hostname_regex)
        interfaces = parse_ip_interface_brief(out_ip_int) if out_ip_int else {}
        if out_desc and "%" not in out_desc:
            interfaces = parse_interfaces_description(out_desc, interfaces)
        if out_intfs:
            interfaces = parse_interfaces_detail(out_intfs, interfaces)
        if out_trunk:
            interfaces = parse_switchport_or_trunk(out_trunk, interfaces)
            
        routes = parse_routes(out_routes) if out_routes else []
        vlans = parse_vlans(out_vlans) if out_vlans else []
        cdp_neighbors = parse_cdp_neighbors_detail(
            out_cdp,
            excluded_platform_patterns=self.excluded_platform_patterns,
            excluded_role_patterns=self.excluded_role_patterns,
        ) if out_cdp else []

        lldp_neighbors = parse_lldp_neighbors_detail(
            out_lldp,
            excluded_platform_patterns=self.excluded_platform_patterns,
            excluded_role_patterns=self.excluded_role_patterns,
        ) if out_lldp else []

        # Merge LLDP-only neighbors (e.g. Aruba APs, non-Cisco switches) into cdp_neighbors
        # so they persist into PostgreSQL CrawlDevice.cdpNeighbors without duplicates
        if lldp_neighbors:
            existing_cdp_keys = {
                ((n.local_interface or "").lower(), (n.destination_host or "").split(".")[0].lower())
                for n in cdp_neighbors
            }
            for ln in lldp_neighbors:
                lk = ((ln.local_interface or "").lower(), (ln.destination_host or "").split(".")[0].lower())
                if lk not in existing_cdp_keys:
                    cdp_neighbors.append(ln)
                    existing_cdp_keys.add(lk)

        eigrp_neighbors = parse_eigrp_neighbors(out_eigrp) if out_eigrp else []
        arp_table = parse_arp_table(out_arp) if out_arp else []
        mac_table = parse_mac_address_table(out_mac) if out_mac else []

        role = self._determine_role(hostname, routes, interfaces, vlans, site_info)

        audit.log(
            event_type="DEVICE_DATA_COLLECTED",
            severity="INFO",
            device_ip=target_ip,
            hostname=hostname,
            details={
                "role": role.value,
                "platform": ver_data.get("platform"),
                "profile": self.crawl_profile,
                "hop_distance": current_hop,
                "credential_used": credential_used,
                "auth_time_ms": auth_time_ms,
                "interfaces_count": len(interfaces),
                "routes_count": len(routes),
                "vlans_count": len(vlans),
                "cdp_count": len(cdp_neighbors),
                "lldp_count": len(lldp_neighbors),
                "eigrp_count": len(eigrp_neighbors),
            },
        )

        is_telnet_session = getattr(client, "protocol", "ssh") == "telnet"
        return Device(
            hostname=hostname,
            ip_address=target_ip,
            platform=ver_data.get("platform"),
            os_version=ver_data.get("os_version"),
            serial_number=ver_data.get("serial_number"),
            role=role,
            status=DeviceStatus.REACHABLE,
            discovered_via=discovered_via,
            credential_used=credential_used,
            auth_time_ms=auth_time_ms,
            hop_distance=current_hop,
            site_info=site_info,
            interfaces=interfaces,
            routes=routes,
            vlans=vlans,
            cdp_neighbors=cdp_neighbors,
            lldp_neighbors=lldp_neighbors,
            eigrp_neighbors=eigrp_neighbors,
            arp_table=arp_table,
            mac_table=mac_table,
            is_legacy_ssh=getattr(client, "is_legacy_ssh", False),
            ssh_kex=getattr(client, "negotiated_kex", None),
            ssh_key=getattr(client, "negotiated_key", None),
            protocol="telnet" if is_telnet_session else "ssh",
            telnet_detected=is_telnet_session,
            requires_ssh_migration=is_telnet_session,
            security_warning="UNENCRYPTED_TELNET: Crawled over unencrypted Telnet (port 23). Recommend migrating device to SSH." if is_telnet_session else None,
        )

    def crawl(self) -> Tuple[List[Device], List[Device]]:
        """
        Execute concurrent network crawl starting from seed IPs and spidering via CDP neighbors.
        Returns (reachable_devices, unreachable_devices).
        """
        start_time = time.time()
        self._notify("info", f"Starting network crawl with seeds: {', '.join(self.seed_devices)}")

        from netcrawl.audit.logger import get_audit_logger
        audit = get_audit_logger()
        audit.log(
            event_type="CRAWL_START",
            severity="INFO",
            details={
                "seed_devices": self.seed_devices,
                "max_workers": self.max_workers,
                "use_mock": self.use_mock,
            },
        )

        reachable_devices: List[Device] = []
        unreachable_devices: List[Device] = []

        # Queue for discovery: entries are (target_ip, current_hop)
        active_futures: Dict[concurrent.futures.Future, Tuple[str, int]] = {}
        pending_targets: deque = deque()

        for seed in self.seed_devices:
            self.queued_targets.add(seed)
            pending_targets.append((seed, 0))

        with concurrent.futures.ThreadPoolExecutor(max_workers=self.max_workers) as executor:
            while pending_targets or active_futures:
                # Submit up to max_workers
                while pending_targets and len(active_futures) < self.max_workers:
                    target_ip, current_hop = pending_targets.popleft()
                    if target_ip in self.visited_ips:
                        continue
                    self.visited_ips.add(target_ip)
                    self._notify("crawl", f"Crawling device at {target_ip} (Hop {current_hop})...")
                    future = executor.submit(self._crawl_single_device, target_ip, current_hop)
                    active_futures[future] = (target_ip, current_hop)

                if not active_futures:
                    break

                # Wait for the next future to complete
                done, _ = concurrent.futures.wait(
                    active_futures.keys(),
                    return_when=concurrent.futures.FIRST_COMPLETED,
                )

                for future in done:
                    target_ip, current_hop = active_futures.pop(future)
                    try:
                        device = future.result()
                    except Exception as exc:
                        logger.error(f"Unexpected error crawling {target_ip}: {exc}", exc_info=True)
                        exc_plat = self.known_platform_map.get(target_ip) or self.known_platform_by_host.get(target_ip.lower())
                        device = Device(
                            hostname=f"Unknown-{target_ip}",
                            ip_address=target_ip,
                            platform=exc_plat,
                            status=DeviceStatus.ERROR,
                            failure_reason=str(exc),
                            discovered_via=self.discovered_via_map.get(target_ip),
                            hop_distance=current_hop,
                        )

                    if device.status == DeviceStatus.REACHABLE:
                        is_meraki_dev = bool(device.platform and "meraki" in device.platform.lower())
                        if is_meraki_dev:
                            canonical_h = device.hostname.strip().lower()
                        else:
                            canonical_h = device.hostname.split(".")[0].split("(")[0].strip().lower()
                        
                        # Check if this switch was already collected under another management/SVI IP
                        existing_dev = next(
                            (
                                d for d in reachable_devices
                                if (
                                    d.hostname.strip().lower()
                                    if (d.platform and "meraki" in d.platform.lower())
                                    else d.hostname.split(".")[0].split("(")[0].strip().lower()
                                ) == canonical_h
                            ),
                            None
                        )
                        if existing_dev:
                            if device.ip_address != existing_dev.ip_address and device.ip_address not in existing_dev.alias_ips:
                                existing_dev.alias_ips.append(device.ip_address)
                            # Register all its interface IPs to visited_ips
                            for intf in device.interfaces.values():
                                if intf.ip_address:
                                    self.visited_ips.add(intf.ip_address)
                            self._notify(
                                "info",
                                f"Merged secondary IP {device.ip_address} into existing switch {existing_dev.hostname}"
                            )
                            continue

                        self.visited_hosts.add(canonical_h)
                        self.visited_hosts.add(device.hostname.lower())

                        # Add all configured interface/SVI IPs to visited_ips immediately
                        for intf in device.interfaces.values():
                            if intf.ip_address:
                                self.visited_ips.add(intf.ip_address)

                        reachable_devices.append(device)
                        self._notify(
                            "success",
                            f"Discovered {device.hostname} ({device.ip_address}) [Hop {current_hop}, {device.role.value}] - "
                            f"{len(device.interfaces)} intfs, {len(device.routes)} routes, "
                            f"{len(device.cdp_neighbors)} CDP, {len(getattr(device, 'lldp_neighbors', []))} LLDP, "
                            f"{len(getattr(device, 'eigrp_neighbors', []))} EIGRP"
                        )

                        # Process neighbors (CDP + LLDP if fallback discovered any)
                        all_neighbors = list(device.cdp_neighbors) + list(getattr(device, "lldp_neighbors", []))

                        if self.max_hops is not None and current_hop >= self.max_hops:
                            # Inspect neighbors to detect unvisited switches beyond the hop limit (e.g. at hop 11 when max_hops=10)
                            unvisited_boundary = []
                            for neighbor in all_neighbors:
                                if neighbor.is_ap:
                                    continue
                                n_ip = neighbor.management_ip
                                n_host_raw = neighbor.destination_host.split(".")[0].strip()
                                n_plat = neighbor.platform
                                if not self.use_mock and self.meraki_enricher and self.meraki_enricher.is_enabled:
                                    m_rec = self.meraki_enricher.lookup(n_ip, n_host_raw)
                                    if m_rec:
                                        if m_rec.get("productType") == "wireless":
                                            continue
                                        n_host_raw = m_rec["name"]
                                        n_ip = m_rec.get("lanIp") or n_ip or f"MERAKI:{m_rec['serial']}"
                                        n_plat = f"Meraki {m_rec.get('model', '')}".strip()
                                if not n_ip:
                                    continue
                                n_host = n_host_raw.lower()
                                if (
                                    n_ip not in self.visited_ips
                                    and n_ip not in self.queued_targets
                                    and n_host not in self.visited_hosts
                                ):
                                    unvisited_boundary.append({
                                        "destination_host": n_host_raw,
                                        "management_ip": n_ip,
                                        "local_interface": neighbor.local_interface,
                                        "remote_interface": neighbor.remote_interface,
                                        "platform": n_plat,
                                    })

                            # Also inspect EIGRP neighbors at boundary if enabled
                            if self.enable_eigrp:
                                for eigrp in getattr(device, "eigrp_neighbors", []):
                                    peer_ip = eigrp.peer_ip
                                    if not peer_ip:
                                        continue
                                    if (
                                        peer_ip not in self.visited_ips
                                        and peer_ip not in self.queued_targets
                                        and not any(
                                            peer_ip == rd.ip_address
                                            or peer_ip in rd.alias_ips
                                            or any(i.ip_address == peer_ip for i in rd.interfaces.values())
                                            for rd in reachable_devices
                                        )
                                    ):
                                        unvisited_boundary.append({
                                            "destination_host": f"EIGRP-Peer-{peer_ip}",
                                            "management_ip": peer_ip,
                                            "local_interface": eigrp.local_interface,
                                            "remote_interface": "unknown",
                                            "platform": "Cisco IOS (EIGRP)",
                                        })

                            if unvisited_boundary:
                                device.is_reseed_frontier = True
                                device.boundary_neighbors = unvisited_boundary
                                self.reseed_points.append({
                                    "hostname": device.hostname,
                                    "ip_address": device.ip_address,
                                    "hop_distance": current_hop,
                                    "boundary_neighbors": unvisited_boundary,
                                })

                                # Register unverified boundary devices in topology so they are drawn in diagram
                                for b_neighbor in unvisited_boundary:
                                    b_host = b_neighbor["destination_host"]
                                    b_ip = b_neighbor["management_ip"]
                                    b_plat = b_neighbor.get("platform") or ""
                                    # Anchor boundary neighbor to its own parsed site/IDF first, preventing it from dancing into discovering device's closet
                                    b_site_info = parse_site_info(b_host, self.hostname_regex)
                                    if not self.use_mock and self.meraki_enricher and self.meraki_enricher.is_enabled:
                                        m_rec = self.meraki_enricher.lookup(b_ip, b_host)
                                        if m_rec:
                                            b_host = m_rec["name"]
                                            b_ip = m_rec.get("lanIp") or b_ip
                                            b_plat = f"Meraki {m_rec.get('model', '')}".strip()
                                            b_site_info = derive_meraki_site_info(
                                                org_id=m_rec["organizationId"],
                                                network_name=m_rec["networkName"],
                                                device_name=b_host,
                                                model=m_rec["model"],
                                            )
                                    if not b_site_info:
                                        b_site_info = device.site_info
                                    if b_host.lower() not in self.visited_hosts and b_ip not in self.visited_ips:
                                        self.visited_hosts.add(b_host.lower())
                                        self.visited_ips.add(b_ip)
                                        b_role = (
                                            DeviceRole.ROUTER
                                            if any(k in b_plat.lower() for k in ["isr", "asr", "router", "cr0"])
                                            else DeviceRole.L2_SWITCH
                                        )
                                        b_intf = device.interfaces.get(b_neighbor['local_interface'])
                                        b_desc = b_intf.description if b_intf else None
                                        b_desc_str = f" [{b_desc}]" if b_desc else ""

                                        unverified_dev = Device(
                                            hostname=b_host,
                                            ip_address=b_ip,
                                            platform=b_plat,
                                            role=b_role,
                                            status=DeviceStatus.UNVERIFIED,
                                            failure_reason=f"Unverified: Hop limit reached ({self.max_hops})",
                                            discovered_via=f"{device.hostname} ({b_neighbor['local_interface']}){b_desc_str}",
                                            hop_distance=current_hop + 1,
                                            site_info=b_site_info,
                                        )
                                        self.unverified_devices.append(unverified_dev)

                                audit.log(
                                    event_type="BOUNDARY_HOP_LIMIT_REACHED",
                                    severity="WARNING",
                                    device_ip=device.ip_address,
                                    hostname=device.hostname,
                                    details={
                                        "current_hop": current_hop,
                                        "max_hops": self.max_hops,
                                        "unvisited_boundary_count": len(unvisited_boundary),
                                        "unvisited_neighbors": unvisited_boundary,
                                        "action": "HALT_EXPANSION_REGISTER_RESEED_POINT",
                                    },
                                )
                                self._notify(
                                    "warning",
                                    f"Boundary reached at Hop {current_hop} for {device.hostname}. "
                                    f"Detected {len(unvisited_boundary)} unvisited neighbor(s) at Hop {current_hop + 1}. "
                                    f"Registered as Unverified frontier boundary switches in topology."
                                )
                            else:
                                self._notify(
                                    "info",
                                    f"Reached max hop depth limit ({self.max_hops}) at {device.hostname}. "
                                    f"Discovered {len(all_neighbors)} neighbors (all already visited or non-switch endpoints)."
                                )
                        else:
                            for neighbor in all_neighbors:
                                # CRITICAL SAFETY CHECK: Skip Access Points and phones!
                                if neighbor.is_ap:
                                    self._notify("debug", f"Skipping Wireless AP or non-switch neighbor '{neighbor.destination_host}'")
                                    audit.log(
                                        event_type="AP_FILTERED",
                                        severity="INFO",
                                        hostname=neighbor.destination_host,
                                        device_ip=neighbor.management_ip,
                                        details={
                                            "platform": neighbor.platform,
                                            "capabilities": neighbor.capabilities,
                                            "discovered_on": f"{device.hostname}:{neighbor.local_interface}",
                                        },
                                    )
                                    continue

                                neighbor_ip = neighbor.management_ip
                                raw_dest_host = neighbor.destination_host.strip()
                                neighbor_host = raw_dest_host.split(".")[0].split("(")[0].strip()
                                neighbor_plat = getattr(neighbor, "platform", None)
                                m_rec = None

                                # Resolve Meraki neighbor by MAC/hostname/IP before queueing for Hop N+1
                                if not self.use_mock and self.meraki_enricher and self.meraki_enricher.is_enabled:
                                    m_rec = self.meraki_enricher.lookup(neighbor_ip, raw_dest_host) or self.meraki_enricher.lookup(neighbor_ip, neighbor_host)
                                    if m_rec:
                                        if m_rec.get("productType") == "wireless":
                                            continue
                                        neighbor_host = m_rec["name"]
                                        neighbor_ip = m_rec.get("lanIp") or neighbor_ip or f"MERAKI:{m_rec['serial']}"
                                        neighbor_plat = f"Meraki {m_rec.get('model', '')}".strip()

                                if not neighbor_ip:
                                    continue

                                # Check if device is explicitly excluded from SSH/Telnet crawl (track-only mode)
                                ov_entry = (
                                    self.device_overrides.get(neighbor_host.lower())
                                    or self.device_overrides.get(raw_dest_host.lower())
                                    or self.device_overrides.get(neighbor_ip)
                                )
                                if ov_entry and ov_entry.get("excludeFromCrawl"):
                                    if neighbor_host.lower() not in self.visited_hosts and neighbor_ip not in self.visited_ips:
                                        self.visited_hosts.add(neighbor_host.lower())
                                        self.visited_ips.add(neighbor_ip)
                                        ex_site_info = parse_site_info(neighbor_host, self.hostname_regex) or device.site_info
                                        ex_intf = device.interfaces.get(neighbor.local_interface)
                                        ex_desc = ex_intf.description if ex_intf else None
                                        ex_desc_str = f" [{ex_desc}]" if ex_desc else ""
                                        ex_plat = neighbor_plat or ""
                                        ex_role = (
                                            DeviceRole.ROUTER
                                            if any(k in ex_plat.lower() for k in ["isr", "asr", "router", "cr0"])
                                            else DeviceRole.L2_SWITCH
                                        )
                                        self.unverified_devices.append(Device(
                                            hostname=neighbor_host,
                                            ip_address=neighbor_ip,
                                            platform=ex_plat,
                                            role=ex_role,
                                            status=DeviceStatus.UNVERIFIED,
                                            failure_reason="Excluded from crawl (tracked only)",
                                            discovered_via=f"{device.hostname} ({neighbor.local_interface} -> {neighbor.remote_interface}){ex_desc_str}",
                                            hop_distance=current_hop + 1,
                                            site_info=ex_site_info,
                                        ))
                                        self._notify("info", f"Skipping SSH/Telnet crawl for excluded device '{neighbor_host}' ({neighbor_ip}) — kept tracked in inventory.")
                                    continue

                                if (
                                    neighbor_ip not in self.visited_ips
                                    and neighbor_ip not in self.queued_targets
                                    and neighbor_host.lower() not in self.visited_hosts
                                ):
                                    self.queued_targets.add(neighbor_ip)
                                    if m_rec and m_rec.get("serial"):
                                        self.queued_targets.add(f"MERAKI:{m_rec['serial']}")
                                    local_intf_obj = device.interfaces.get(neighbor.local_interface)
                                    peer_desc = local_intf_obj.description if local_intf_obj else None
                                    if peer_desc:
                                        self.known_peer_desc_map[neighbor_ip] = peer_desc
                                        self.known_peer_desc_by_host[neighbor_host.lower()] = peer_desc
                                        desc_suffix = f" [{peer_desc}]"
                                    else:
                                        desc_suffix = ""

                                    self.discovered_via_map[neighbor_ip] = (
                                        f"{device.hostname} ({neighbor.local_interface} -> {neighbor.remote_interface}){desc_suffix}"
                                    )
                                    self.known_hostname_map[neighbor_ip] = neighbor_host
                                    if neighbor_plat:
                                        self.known_platform_map[neighbor_ip] = neighbor_plat
                                        self.known_platform_by_host[neighbor_host.lower()] = neighbor_plat
                                    pending_targets.append((neighbor_ip, current_hop + 1))
                                    self._notify(
                                        "spider",
                                        f"Queued neighbor {neighbor_host} ({neighbor_ip}) at Hop {current_hop + 1} via {device.hostname}"
                                    )

                            # EIGRP L3 neighbor traversal with anti-backtracking safeguards
                            if self.enable_eigrp:
                                for eigrp in getattr(device, "eigrp_neighbors", []):
                                    peer_ip = eigrp.peer_ip
                                    if not peer_ip:
                                        continue

                                    # Tier 1 Anti-Backtracking: Check visited_ips and queued_targets
                                    if peer_ip in self.visited_ips or peer_ip in self.queued_targets:
                                        self._notify(
                                            "debug",
                                            f"Skipping EIGRP neighbor {peer_ip} on {device.hostname}:{eigrp.local_interface} (already visited/queued)"
                                        )
                                        continue

                                    # Tier 2 Anti-Backtracking: Check if peer_ip matches any interface/alias of any discovered device
                                    is_known_device_ip = any(
                                        peer_ip == rd.ip_address
                                        or peer_ip in rd.alias_ips
                                        or any(i.ip_address == peer_ip for i in rd.interfaces.values())
                                        for rd in reachable_devices
                                    )
                                    if is_known_device_ip:
                                        self.visited_ips.add(peer_ip)
                                        self._notify(
                                            "debug",
                                            f"Skipping EIGRP neighbor {peer_ip} on {device.hostname}:{eigrp.local_interface} (matches reachable device interface)"
                                        )
                                        continue

                                    self.queued_targets.add(peer_ip)
                                    local_intf_obj = device.interfaces.get(eigrp.local_interface)
                                    peer_desc = local_intf_obj.description if local_intf_obj else None
                                    desc_suffix = f" [{peer_desc}]" if peer_desc else ""

                                    self.discovered_via_map[peer_ip] = (
                                        f"{device.hostname} (EIGRP AS {eigrp.as_number} on {eigrp.local_interface}){desc_suffix}"
                                    )
                                    self.known_hostname_map[peer_ip] = f"EIGRP-Peer-{peer_ip}"
                                    pending_targets.append((peer_ip, current_hop + 1))
                                    self._notify(
                                        "spider",
                                        f"Queued EIGRP L3 neighbor {peer_ip} (AS {eigrp.as_number}) at Hop {current_hop + 1} via {device.hostname}:{eigrp.local_interface}"
                                    )
                                    audit.log(
                                        event_type="EIGRP_NEIGHBOR_QUEUED",
                                        severity="INFO",
                                        device_ip=peer_ip,
                                        hostname=device.hostname,
                                        details={
                                            "discovered_from": device.hostname,
                                            "local_interface": eigrp.local_interface,
                                            "as_number": eigrp.as_number,
                                            "vrf": eigrp.vrf,
                                            "hop": current_hop + 1,
                                        },
                                    )
                    else:
                        unreachable_devices.append(device)
                        audit.log(
                            event_type="DEVICE_UNREACHABLE",
                            severity="WARNING",
                            device_ip=device.ip_address,
                            hostname=device.hostname,
                            details={
                                "failure_reason": device.failure_reason,
                                "discovered_via": device.discovered_via,
                                "status": device.status.value,
                            },
                        )
                        self._notify(
                            "warning",
                            f"FAILED to connect to {device.hostname} ({device.ip_address}): {device.failure_reason}. "
                            f"FLAGGED FOR INVESTIGATION!"
                        )

        elapsed = time.time() - start_time
        audit.log(
            event_type="CRAWL_COMPLETE",
            severity="INFO",
            details={
                "duration_seconds": round(elapsed, 3),
                "reachable_count": len(reachable_devices),
                "unreachable_count": len(unreachable_devices),
                "total_count": len(reachable_devices) + len(unreachable_devices),
            },
        )
        self._notify(
            "info",
            f"Crawl finished in {elapsed:.2f}s: {len(reachable_devices)} reachable, "
            f"{len(unreachable_devices)} unreachable/flagged"
        )
        return reachable_devices, unreachable_devices
