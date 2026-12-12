import { loadListingCosts } from "../../../../lib/flop/listing-cost.mjs";
import { NextResponse } from "next/server";
import { createInventoryCache } from "../../../../lib/flop/inventory-cache";
import { loadInventory } from "../../../../lib/flop/inventory.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

import { getNetworkStatus } from "../../../../lib/flop/rpc-health";

const { getInventory } = createInventoryCache(
  async () => {
    const network = await getNetworkStatus();
    return loadInventory(network);
  },
  loadListingCosts
);

export async function GET(request: Request) {
  const activeSearch =
    new URL(request.url).searchParams.get("search") === "active";

  const data = await getInventory(activeSearch);

  return NextResponse.json(data, {
    headers: { "Cache-Control": "no-store" },
  });
}
