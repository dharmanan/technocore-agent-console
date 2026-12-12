import { NextResponse } from "next/server";

import {
  readClaimStatus,
} from "../../../../../../lib/flop/faucet/transport";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

let busy = false;
let nextAttemptAt = 0;

function reply(
  data: Record<string, unknown>,
  status = 200
) {
  return NextResponse.json(data, {
    status,
    headers: {
      "Cache-Control": "no-store, private",
      "Referrer-Policy": "no-referrer",
    },
  });
}

export async function GET(request: Request) {
  const authorization =
    request.headers.get("authorization") ?? "";

  const match = /^Bearer (0x[0-9a-f]{32})$/
    .exec(authorization);

  if (!match) {
    return reply({
      status: "invalid_receipt",
      finalizedVerified: false,
    }, 400);
  }

  const fetchSite =
    request.headers.get("sec-fetch-site");

  if (fetchSite && fetchSite !== "same-origin") {
    return reply({
      status: "invalid_origin",
      finalizedVerified: false,
    }, 403);
  }

  if (busy || Date.now() < nextAttemptAt) {
    return reply({
      status: "status_cooldown",
      outcome: "unknown",
      retryInSeconds: Math.max(
        3,
        Math.ceil((nextAttemptAt - Date.now()) / 1000)
      ),
      finalizedVerified: false,
    }, 429);
  }

  busy = true;

  try {
    const result = await readClaimStatus(match[1]);

    nextAttemptAt = Date.now() + Math.max(
      3,
      Math.min(
        result.retryInSeconds,
        Math.floor(
          (Number.MAX_SAFE_INTEGER - Date.now()) / 1000
        )
      )
    ) * 1000;

    return reply({
      ...result,
      status: "claim_status",
      finalizedVerified: false,
    });
  } catch {
    nextAttemptAt = Date.now() + 60000;

    return reply({
      status: "status_unavailable",
      outcome: "unknown",
      retryInSeconds: 60,
      finalizedVerified: false,
    }, 503);
  } finally {
    busy = false;
  }
}
