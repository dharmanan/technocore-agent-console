import { NextResponse } from "next/server";
import { decodeAddress, encodeAddress } from "@polkadot/util-crypto";
import { getNetworkStatus } from "../../../../../lib/flop/rpc-health";
import { withFeeApi } from "../../../../../lib/flop/fee-rpc.mjs";
import { quoteTransfer } from "../../../../../lib/flop/fee-policy.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

let pending = false;
let nextQuoteAt = 0;

function reply(data: Record<string, unknown>, status = 200) {
  return NextResponse.json(data, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

function account(value: unknown): string {
  if (typeof value !== "string" || value.length > 128) {
    throw new Error("Invalid account");
  }

  const key = decodeAddress(value);

  if (key.length !== 32) {
    throw new Error("Invalid account length");
  }

  return encodeAddress(key, 42);
}

export async function POST(request: Request) {
  let sender: string;
  let recipient: string;
  let amountRaw: bigint;

  try {
    const body = await request.text();

    if (body.length > 2048) {
      throw new Error("Invalid request size");
    }

    const data = JSON.parse(body);

    sender = account(data.sender);
    recipient = account(data.recipient);

    if (sender === recipient) {
      throw new Error("Identical accounts");
    }

    if (
      typeof data.amountFlop !== "string" ||
      !/^\d{1,12}(\.\d{1,18})?$/.test(data.amountFlop)
    ) {
      throw new Error("Invalid amount");
    }

    const [whole, fraction = ""] = data.amountFlop.split(".");

    amountRaw =
      BigInt(whole) * 10n ** 18n +
      BigInt(fraction.padEnd(18, "0"));

    if (amountRaw <= 0n) {
      throw new Error("Invalid amount");
    }

  } catch {
    return reply({
      status: "invalid_request",
      submitted: false,
      paymentReady: false,
    }, 400);
  }

  if (pending || Date.now() < nextQuoteAt) {
    return reply({
      status: "quote_cooldown",
      retryInSeconds: Math.max(
        5,
        Math.ceil((nextQuoteAt - Date.now()) / 1000)
      ),
      submitted: false,
      paymentReady: false,
    }, 429);
  }

  pending = true;

  try {
    const network = await getNetworkStatus();

    if (
      network.status !== "online" ||
      network.genesisVerified !== true ||
      network.stale !== false
    ) {
      return reply({
        status: "rpc_unavailable",
        rpcStatus: network.status,
        retryInSeconds: network.retryInSeconds,
        submitted: false,
        paymentReady: false,
      }, 503);
    }

    const quote = await withFeeApi(
      network,
      api => quoteTransfer(api, sender, recipient, amountRaw)
    );

    nextQuoteAt = Date.now() + 15000;

    return reply({
      status: "estimated",
      sender,
      recipient,
      ...quote,
      chainVerified: true,
      paymentReady: false,
    });

  } catch {
    nextQuoteAt = Date.now() + 60000;

    return reply({
      status: "quote_unavailable",
      retryInSeconds: 60,
      submitted: false,
      paymentReady: false,
    }, 503);

  } finally {
    pending = false;
  }
}
