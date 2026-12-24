import { NextRequest, NextResponse } from "next/server";
import net from "net";
import { auth } from "@/lib/auth";
import { hasPermission } from "@/app/actions/permissions";
import { pingHost } from "@/lib/vpn-ping-service";

export async function POST(req: NextRequest) {
    try {
        const session = await auth();
        if (!session?.user) {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }
        const role = (session.user as any)?.role || "USER";
        const canVpn = (await hasPermission(role, "vpn", session.user.id)) || (await hasPermission(role, "vpn-s2s", session.user.id));
        if (!canVpn) {
            return NextResponse.json({ error: "Forbidden: VPN permission required to run firewall pings." }, { status: 403 });
        }

        const body = await req.json().catch(() => ({}));
        const target = typeof body.target === "string" ? body.target.trim() : "";
        const label = typeof body.label === "string" ? body.label.trim().slice(0, 120) : target;
        const type = body.type === "s2s_tunnel" ? "s2s_tunnel" : "ra_client";

        if (!target) {
            return NextResponse.json({ error: "Target IP is required" }, { status: 400 });
        }

        if (net.isIP(target) === 0) {
            return NextResponse.json({ error: "Invalid target: must be a valid IPv4 or IPv6 address" }, { status: 400 });
        }

        const gatewayId = typeof body.gatewayId === "string" && /^[A-Za-z0-9._-]{1,64}$/.test(body.gatewayId.trim())
            ? body.gatewayId.trim()
            : undefined;

        const sample = await pingHost(target, label, type, 3, 1200, gatewayId);

        return NextResponse.json({
            success: true,
            sample
        });
    } catch (err: any) {
        return NextResponse.json({ error: err.message || "Ping failed" }, { status: 500 });
    }
}
