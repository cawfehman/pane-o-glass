import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { hasPermission } from "@/app/actions/permissions";
import { fetchIseSession } from "@/lib/ise";
import { fetchWlcClientTelemetry } from "@/lib/wlc";
import { computeWirelessExperience, getApUpstreamSwitchMap, lookupApUpstream } from "@/lib/crawler/ap-switch-map";
import { logAudit } from "@/lib/audit";

export const dynamic = "force-dynamic";

function normalizeMac(raw?: string | null): string | null {
    if (!raw) return null;
    const hex = String(raw).replace(/[^a-fA-F0-9]/g, "").toLowerCase();
    if (hex.length !== 12) return null;
    return hex.match(/.{1,2}/g)!.join(":");
}

export async function GET(request: NextRequest) {
    try {
        const session = await auth();
        const role = (session?.user as any)?.role || "USER";
        const userId = session?.user?.id;
        if (!session?.user) {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }

        const [canCrawler, canWireless, canIse, canMeraki] = await Promise.all([
            hasPermission(role, "crawler", userId),
            hasPermission(role, "wireless", userId),
            hasPermission(role, "ise", userId),
            hasPermission(role, "meraki", userId)
        ]);
        if (!canCrawler && !canWireless && !canIse && !canMeraki) {
            return NextResponse.json({ error: "Forbidden" }, { status: 403 });
        }

        const { searchParams } = new URL(request.url);
        const rawIp = searchParams.get("ip")?.trim() || null;
        const rawMac = searchParams.get("mac")?.trim() || null;
        const rawAp = searchParams.get("ap")?.trim() || null;
        const includeIse = searchParams.get("includeIse") === "1" && canIse;
        const includeLiveRf = searchParams.get("includeLiveRf") === "1" && (canWireless || canIse || canCrawler);

        if (!rawIp && !rawMac && !rawAp) {
            return NextResponse.json({ error: "Provide ip, mac, or ap parameter" }, { status: 400 });
        }

        const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
        let canonicalMac = normalizeMac(rawMac);
        let sharedIpMacs: string[] = [];

        // If only IP was given, resolve the most recent canonical MAC for that IP
        // AND detect if multiple distinct MACs used this IP in the last 30d (DHCP churn warning)
        if (!canonicalMac && rawIp) {
            const recentForIp = await prisma.crawlerIpSighting.findMany({
                where: { ipAddress: rawIp, seenAt: { gte: thirtyDaysAgo } },
                orderBy: { seenAt: "desc" },
                take: 40,
                select: { macAddress: true }
            }).catch(() => []);

            const macSet = new Set<string>();
            for (const r of recentForIp) {
                const m = normalizeMac(r.macAddress);
                if (m) {
                    if (!canonicalMac) canonicalMac = m;
                    macSet.add(m);
                }
            }
            sharedIpMacs = Array.from(macSet);
        }

        // Fetch 30-day sightings strictly pinned to canonicalMac (guaranteed same physical endpoint!)
        // or fallback to rawIp if no MAC exists (e.g. SVI or VPN)
        const [sightings, apSwitchMap] = await Promise.all([
            (canonicalMac || rawIp)
                ? prisma.crawlerIpSighting.findMany({
                    where: {
                        seenAt: { gte: thirtyDaysAgo },
                        ...(canonicalMac
                            ? { macAddress: { equals: canonicalMac, mode: "insensitive" } }
                            : { ipAddress: rawIp! })
                    },
                    orderBy: { seenAt: "desc" },
                    take: 150,
                    select: {
                        seenAt: true,
                        ipAddress: true,
                        macAddress: true,
                        recordType: true,
                        subnetCidr: true,
                        vlanId: true,
                        vlanDescription: true,
                        gatewaySwitch: true,
                        gatewayInterface: true,
                        accessSwitch: true,
                        accessPort: true,
                        site: true,
                        idf: true,
                        rssi: true,
                        snr: true,
                        snapshotId: true,
                        snapshotNumber: true
                    }
                }).catch(() => [])
                : Promise.resolve([]),
            getApUpstreamSwitchMap(prisma)
        ]);

        const latest = sightings[0] || null;
        const wirelessRows = sightings.filter(s => s.recordType === "WIRELESS");
        const wiredRows = sightings.filter(s => s.recordType === "ARP" || s.recordType === "SVI" || s.recordType === "INTERFACE");
        const wirelessExperience = computeWirelessExperience(canonicalMac, wirelessRows);

        const activeApName = rawAp || (wirelessRows[0]?.accessSwitch ?? null);
        const apUpstream = lookupApUpstream(apSwitchMap, activeApName);

        // Optional live ISE identity & device profile (only when drawer expands, never on hover)
        let iseContext: any = null;
        if (includeIse && (canonicalMac || rawIp)) {
            try {
                const iseQuery = canonicalMac || rawIp!;
                const iseRes = await Promise.race([
                    fetchIseSession(iseQuery),
                    new Promise<null>(resolve => setTimeout(() => resolve(null), 4500))
                ]);
                const first = iseRes?.found && Array.isArray(iseRes.sessions) ? iseRes.sessions[0] : null;
                if (first) {
                    iseContext = {
                        found: true,
                        userName: first.user_name || null,
                        endpointProfile: first.endpoint_profile || null,
                        hardwareManufacturer: first.hardware_manufacturer || null,
                        hardwareModel: first.hardware_model || null,
                        osVersion: first.os_version || null,
                        deviceType: first.device_type || null,
                        authStatus: first.status !== false ? "PASSED" : "FAILED",
                        nasIdentifier: first.nas_identifier || null,
                        vlan: first.vlan || null,
                        ssid: first.wlan_ssid || null,
                        tlsVersion: first.tls_version || null,
                        tlsCipher: first.tls_cipher || null,
                        eapTunnel: first.eap_tunnel || null,
                        isLegacyTls: Boolean(first.is_legacy_tls),
                        failureReason: first.failure_reason || null
                    };
                } else {
                    iseContext = { found: false };
                }
            } catch {
                iseContext = { found: false };
            }
        }

        // Optional live SNMP / Meraki RF probe
        let liveRf: any = null;
        if (includeLiveRf && canonicalMac) {
            try {
                liveRf = await fetchWlcClientTelemetry(canonicalMac);
                logAudit(
                    "ENTITY_LIVE_PROBE",
                    `Live RF probe from Entity Drawer for MAC ${canonicalMac} (${liveRf?.found ? `${liveRf.wlcName}, RSSI ${liveRf.rssi ?? "—"} dBm` : "not associated"})`,
                    userId
                ).catch(() => {});
            } catch {
                liveRf = { found: false };
            }
        }

        return NextResponse.json({
            query: { ip: rawIp, mac: rawMac, ap: rawAp },
            canonicalMac,
            sharedIpWarning: sharedIpMacs.length > 1 ? sharedIpMacs : null,
            latest: latest ? {
                ipAddress: latest.ipAddress,
                macAddress: latest.macAddress,
                recordType: latest.recordType,
                subnetCidr: latest.subnetCidr,
                vlanId: latest.vlanId,
                vlanDescription: latest.vlanDescription,
                gatewaySwitch: latest.gatewaySwitch,
                gatewayInterface: latest.gatewayInterface,
                accessSwitch: latest.accessSwitch,
                accessPort: latest.accessPort,
                site: latest.site,
                idf: latest.idf,
                rssi: latest.rssi,
                snr: latest.snr,
                seenAt: latest.seenAt.toISOString(),
                snapshotId: latest.snapshotId,
                snapshotNumber: latest.snapshotNumber
            } : null,
            wiredAttachment: wiredRows[0] ? {
                switchHostname: wiredRows[0].accessSwitch,
                switchPort: wiredRows[0].accessPort,
                site: wiredRows[0].site,
                idf: wiredRows[0].idf,
                seenAt: wiredRows[0].seenAt.toISOString()
            } : null,
            apUpstream,
            wirelessExperience,
            ise: iseContext,
            liveRf
        });
    } catch (err: any) {
        console.error("[ENTITY-ENRICHMENT] Error:", err);
        return NextResponse.json({ error: err.message || "Failed to load entity context" }, { status: 500 });
    }
}
