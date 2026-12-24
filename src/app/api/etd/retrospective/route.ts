import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { hasPermission } from "@/app/actions/permissions";
import { CiscoEtdService } from "@/lib/etd";

export async function GET(req: NextRequest) {
    try {
        const session = await auth();
        if (!session?.user) {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }
        const role = (session.user as any)?.role || "USER";
        if (!(await hasPermission(role, "etd", session.user.id))) {
            return NextResponse.json({ error: "Forbidden: ETD Retrospective permission required" }, { status: 403 });
        }

        const { searchParams } = new URL(req.url);
        const rangeSeconds = parseInt(searchParams.get("rangeSeconds") || "86400", 10);

        const etdService = new CiscoEtdService();
        const data = await etdService.getRetrospectiveVerdicts(rangeSeconds);

        return NextResponse.json({
            ...data,
            hasApiConfigured: CiscoEtdService.hasApiCredentials()
        });
    } catch (e: any) {
        console.error("ETD Retrospective Route Error:", e?.message || e);
        return NextResponse.json(
            { error: "Failed to fetch ETD retrospective verdicts", details: e?.message },
            { status: 500 }
        );
    }
}
