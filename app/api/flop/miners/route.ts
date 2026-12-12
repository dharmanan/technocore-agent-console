import { NextResponse } from "next/server";
import { discoverMiners } from "../../../../lib/flop/discovery.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const result = await discoverMiners();

    return NextResponse.json(result, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    console.error("[FLOP miner discovery]", error);
    return NextResponse.json({
      status: "unavailable",
      paymentReady: false,
      error: "Miner discovery unavailable",
      checkedAt: new Date().toISOString(),
    }, {
      headers: { "Cache-Control": "no-store" },
    });
  }
}
