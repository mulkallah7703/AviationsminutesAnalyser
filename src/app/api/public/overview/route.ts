import { NextResponse } from "next/server";
import { loadPublicOverview, parsePublicOverviewPeriod } from "@/lib/overview/public";

export const dynamic = "force-dynamic";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "*",
  "Cache-Control": "public, max-age=60",
};

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS });
}

export async function GET(request: Request) {
  const period = parsePublicOverviewPeriod(new URL(request.url).searchParams.get("period"));
  try {
    const overview = loadPublicOverview(period);
    if (!overview) {
      return NextResponse.json(
        { error: "Overview totals are unavailable." },
        { status: 503, headers: { ...CORS, "Cache-Control": "no-store" } },
      );
    }
    return NextResponse.json(overview, { headers: CORS });
  } catch (error) {
    console.error("[public-overview]", error instanceof Error ? error.message : error);
    return NextResponse.json(
      { error: "Overview totals are unavailable." },
      { status: 503, headers: { ...CORS, "Cache-Control": "no-store" } },
    );
  }
}
