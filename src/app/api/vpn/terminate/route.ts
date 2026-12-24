import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { logAudit } from "@/lib/audit";
import { execFile } from "child_process";
import { promisify } from "util";
import path from "path";
import net from "net";

const execFileAsync = promisify(execFile);
const SAFE_USERNAME_RE = /^[A-Za-z0-9._\\@-]{1,128}$/;
const SAFE_FW_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;

async function resolvePythonCommand(): Promise<string> {
    if (process.env.PYTHON_PATH) return process.env.PYTHON_PATH;
    const candidates = process.platform === "win32" ? ["python", "python3", "py"] : ["python3", "python"];
    for (const cmd of candidates) {
        try {
            await execFileAsync(cmd, ["--version"]);
            return cmd;
        } catch {}
    }
    return process.platform === "win32" ? "python" : "python3";
}

export async function POST(req: NextRequest) {
    try {
        const session = await auth();
        if (!session?.user) {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }

        const role = (session.user as any).role || "USER";
        const normalizedRole = String(role).toUpperCase();
        if (normalizedRole !== "ADMIN" && normalizedRole !== "ANALYST") {
            return NextResponse.json({ error: "Forbidden: Operator role required for session termination." }, { status: 403 });
        }

        const body = await req.json().catch(() => ({}));
        const rawUsername = typeof body.username === "string" ? body.username.trim() : "";
        const rawIp = typeof body.ip === "string" ? body.ip.trim() : "";
        const rawFirewallId = typeof body.firewallId === "string" ? body.firewallId.trim() : "";
        const dryRun = Boolean(body.dryRun);
        const reason = typeof body.reason === "string" ? body.reason.slice(0, 300) : "Manual disconnect requested by analyst";

        const target = rawUsername || rawIp;
        if (!target) {
            return NextResponse.json({ error: "Username or IP address is required to terminate an AnyConnect session." }, { status: 400 });
        }

        if (rawUsername && !SAFE_USERNAME_RE.test(rawUsername)) {
            return NextResponse.json({ error: "Invalid username format." }, { status: 400 });
        }
        if (!rawUsername && net.isIP(rawIp) === 0) {
            return NextResponse.json({ error: "Invalid IP address format." }, { status: 400 });
        }
        if (rawFirewallId && !SAFE_FW_ID_RE.test(rawFirewallId)) {
            return NextResponse.json({ error: "Invalid firewall target identifier." }, { status: 400 });
        }

        const username = rawUsername;
        const ip = rawIp;
        const sessionType = username ? "name" : "ipaddress";
        let targetFirewall = rawFirewallId || "ra";
        // Ensure termination is routed to the Active node of the HA pair
        if (targetFirewall === "fw2") targetFirewall = "fw1";
        if (targetFirewall === "fw4") targetFirewall = "fw3";

        const pythonBin = await resolvePythonCommand();
        const scriptPath = path.join(process.cwd(), "services", "firewall", "ftd_client.py");

        const args = [
            scriptPath,
            "--json",
            "--action", "ra_terminate",
            "--target", targetFirewall,
            "--session-type", sessionType
        ];

        if (username) {
            args.push("--username", username);
        } else {
            args.push("--ip", ip);
        }

        if (!dryRun) {
            args.push("--live");
        }

        const scopedEnv: NodeJS.ProcessEnv = {
            NODE_ENV: process.env.NODE_ENV,
            PATH: process.env.PATH,
            HOME: process.env.HOME,
            USERPROFILE: process.env.USERPROFILE,
            SYSTEMROOT: process.env.SYSTEMROOT,
            PYTHONIOENCODING: "utf-8",
            FIREWALL_CONFIG: process.env.FIREWALL_CONFIG,
            S2S_FIREWALL_CONFIG: process.env.S2S_FIREWALL_CONFIG,
            PANE_O_GLASS_MASTER_KEY_FILE: process.env.PANE_O_GLASS_MASTER_KEY_FILE,
            NETCRAWL_MASTER_KEY_FILE: process.env.NETCRAWL_MASTER_KEY_FILE,
            AUTH_SECRET: process.env.AUTH_SECRET
        };

        const { stdout } = await execFileAsync(pythonBin, args, {
            cwd: process.cwd(),
            timeout: 25000,
            env: scopedEnv
        });

        const parsedOutput = JSON.parse(stdout);

        // Record audit trail
        const forwardedFor = req.headers.get("x-forwarded-for");
        const clientIp = forwardedFor ? forwardedFor.split(',')[0] : 'unknown';
        const auditAction = dryRun ? "VPN_SESSION_TERMINATE_DRY_RUN" : "VPN_SESSION_TERMINATE_LIVE";
        const auditDetails = `${dryRun ? '[SIMULATION] ' : ''}Terminated AnyConnect session for '${target}' (${sessionType}) on gateway '${targetFirewall}'. Reason: ${reason}`;

        await logAudit(auditAction, auditDetails, session.user.id, clientIp).catch((e) => {
            console.error("[VPN-TERMINATE] Audit log error:", e);
        });

        return NextResponse.json({
            success: true,
            dryRun,
            target,
            sessionType,
            firewall: targetFirewall,
            results: parsedOutput
        });

    } catch (err: any) {
        console.error("[VPN-TERMINATE] Error:", err);
        return NextResponse.json({
            success: false,
            error: err.message || "Failed to execute session termination on firewall."
        }, { status: 500 });
    }
}
