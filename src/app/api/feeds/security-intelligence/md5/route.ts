import { NextResponse } from "next/server";
import { getSecurityIntelligenceFeed, getSecurityIntelligenceWhitelistFeed, isSecurityIntelligenceAuthorized } from "../route";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
    try {
        const url = new URL(req.url);
        const feedType = (url.searchParams.get("feed") || url.searchParams.get("type") || "block").toLowerCase();
        const tier = url.searchParams.get("tier") || "all";

        // Validate authorization (fail-closed + timing-safe) before mutating poll setting
        if (!(await isSecurityIntelligenceAuthorized(req, url))) {
            return new NextResponse("Unauthorized: Valid Security Intelligence Key or authenticated session required", { status: 401 });
        }

        const isWhitelist = feedType === "whitelist" || feedType === "do-not-block" || feedType === "allow";

        // Track last poll timestamp for FMC dynamic hold synchronization
        const pollKey = isWhitelist ? "LAST_FMC_SI_WHITELIST_POLL" : "LAST_FMC_SI_POLL";
        await prisma.netscalerCveSetting.upsert({
            where: { key: pollKey },
            update: { value: new Date().toISOString() },
            create: { key: pollKey, value: new Date().toISOString() }
        }).catch(() => {});

        if (isWhitelist) {
            const { md5, metrics } = await getSecurityIntelligenceWhitelistFeed();
            return new NextResponse(md5.trim(), {
                status: 200,
                headers: {
                    "Content-Type": "text/plain; charset=utf-8",
                    "Cache-Control": "public, max-age=60",
                    "X-Total-Entries": String(metrics.total),
                    "X-Feed-Type": "whitelist"
                }
            });
        }

        const { md5, metrics } = await getSecurityIntelligenceFeed(tier);

        return new NextResponse(md5.trim(), {
            status: 200,
            headers: {
                "Content-Type": "text/plain; charset=utf-8",
                "Cache-Control": "public, max-age=60",
                "X-Total-Entries": String(metrics.total),
                "X-Feed-Type": "block"
            }
        });
    } catch (error: any) {
        return new NextResponse("error", { status: 500 });
    }
}
