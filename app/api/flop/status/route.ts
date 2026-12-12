import { NextResponse } from "next/server";
import { getNetworkStatus } from "../../../../lib/flop/rpc-health";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const result = await getNetworkStatus();
  return NextResponse.json(result, {
    headers: { "Cache-Control": "no-store" },
  });
}
