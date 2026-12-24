import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { hasPermission } from "@/app/actions/permissions";
import { logAudit } from "@/lib/audit";
import {
    getFmcFleetOverview,
    runFtdOperationalCommand,
    runFtdPacketTracer,
    queryFmcGraylogStream,
    queryFtdIpsEvents
} from "@/lib/fmc-monitor";

export const dynamic = "force-dynamic";

const WINDOW_SECONDS: Record<string, number> = {
    "15m": 15 * 60,
    "1h": 60 * 60,
    "24h": 24 * 60 * 60
};

export async function GET(request: NextRequest) {
    try {
        const session = await auth();
        const role = (session?.user as any)?.role || "USER";
        const userId = session?.user?.id;
        if (!session?.user) {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }
        if (!(await hasPermission(role, "cisco-ftd", userId))) {
            return NextResponse.json({ error: "Forbidden: Cisco FTD Monitor permission required" }, { status: 403 });
        }

        const { searchParams } = new URL(request.url);
        const tab = (searchParams.get("tab") || "fleet").toLowerCase();
        const forceRefresh = searchParams.get("refresh") === "1";

        if (tab === "ips") {
            const windowKey = WINDOW_SECONDS[searchParams.get("window") || "24h"] ? (searchParams.get("window") || "24h") : "24h";
            const q = (searchParams.get("q") || "").trim();
            const isExport = searchParams.get("export") === "1";
            const res = await queryFtdIpsEvents(WINDOW_SECONDS[windowKey], q, 300);
            if (isExport) {
                logAudit("CISCO_FTD_IPS_EXPORT", `Exported FTD/FMC IPS events (${windowKey}): ${res.rows.length} events`, userId).catch(() => {});
            }
            return NextResponse.json({ tab: "ips", window: windowKey, ...res });
        }

        if (tab === "logs") {
            const streamParam = (searchParams.get("stream") || "audit").toLowerCase();
            const streamKey = (streamParam === "kel3140" || streamParam === "wdc4110" ? streamParam : "audit") as "audit" | "kel3140" | "wdc4110";
            const windowKey = WINDOW_SECONDS[searchParams.get("window") || "24h"] ? (searchParams.get("window") || "24h") : "24h";
            const q = (searchParams.get("q") || "").trim();
            const res = await queryFmcGraylogStream(streamKey, WINDOW_SECONDS[windowKey], q, 400);
            return NextResponse.json({ tab: "logs", stream: streamKey, window: windowKey, ...res });
        }

        const fleet = await getFmcFleetOverview(forceRefresh);
        if (!fleet) {
            return NextResponse.json({ configured: false, tab: "fleet", warning: "FMC credentials (FMC_URL, FMC_USER, FMC_PASSWORD) are not configured." });
        }

        return NextResponse.json({ ...fleet, tab: "fleet" });
    } catch (err: any) {
        console.error("[CISCO-FTD GET] Error:", err);
        return NextResponse.json({ error: err.message || "Failed to query Cisco FMC" }, { status: 500 });
    }
}

export async function POST(request: NextRequest) {
    try {
        const session = await auth();
        const role = (session?.user as any)?.role || "USER";
        const userId = session?.user?.id;
        if (!session?.user) {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }
        if (!(await hasPermission(role, "cisco-ftd", userId))) {
            return NextResponse.json({ error: "Forbidden: Cisco FTD Monitor permission required" }, { status: 403 });
        }

        const body = await request.json();
        const action = String(body?.action || "").toLowerCase();

        if (action === "packet-tracer") {
            const result = await runFtdPacketTracer({
                deviceId: String(body?.deviceId || ""),
                inputInterface: String(body?.inputInterface || ""),
                protocol: body?.protocol === "udp" ? "udp" : body?.protocol === "icmp" ? "icmp" : "tcp",
                srcIp: String(body?.srcIp || ""),
                srcPort: body?.srcPort ? Number(body.srcPort) : undefined,
                dstIp: String(body?.dstIp || ""),
                dstPort: body?.dstPort ? Number(body.dstPort) : undefined
            });

            await logAudit(
                "CISCO_FTD_PACKET_TRACER",
                `Ran FTD packet-tracer on ${body?.deviceName || body?.deviceId}: ${result.command} -> ${result.action}`,
                userId
            ).catch(() => {});

            return NextResponse.json({ ok: true, ...result });
        }

        if (action === "opcmd") {
            const deviceId = String(body?.deviceId || "");
            const command = String(body?.command || "show interface");
            const parameters = String(body?.parameters || "ip brief");
            const output = await runFtdOperationalCommand(deviceId, command, parameters);

            await logAudit(
                "CISCO_FTD_OPCMD",
                `Ran FTD read-only command "${command} ${parameters}" on ${body?.deviceName || deviceId}`,
                userId
            ).catch(() => {});

            return NextResponse.json({ ok: true, command: `${command} ${parameters}`.trim(), output });
        }

        return NextResponse.json({ error: "Unknown action (expected packet-tracer or opcmd)" }, { status: 400 });
    } catch (err: any) {
        console.error("[CISCO-FTD POST] Error:", err);
        return NextResponse.json({ error: err.message || "Operational command failed" }, { status: 400 });
    }
}
