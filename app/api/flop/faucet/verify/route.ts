import { NextResponse } from "next/server";

import {
  decodeAddress,
  encodeAddress,
} from "@polkadot/util-crypto";

import {
  getNetworkStatus,
} from "../../../../../lib/flop/rpc-health";

import {
  withFeeApi,
} from "../../../../../lib/flop/fee-rpc.mjs";

import {
  verifyFinalizedTransfer,
} from "../../../../../lib/flop/faucet/verify-transfer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const GENESIS =
  "0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800";

let busy = false;
let nextAttemptAt = 0;

function reply(
  data: Record<string, unknown>,
  status = 200
) {
  return NextResponse.json(data, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

export async function GET(request: Request) {
  let address: string;
  let txHash: string;
  let blockNumber: number;

  try {
    const params = new URL(request.url).searchParams;

    const rawAddress = params.get("address") ?? "";
    txHash = (params.get("txHash") ?? "").toLowerCase();

    const rawBlock = params.get("block") ?? "";

    if (
      rawAddress.length > 128 ||
      !/^0x[0-9a-f]{64}$/.test(txHash) ||
      !/^(0|[1-9][0-9]{0,9})$/.test(rawBlock)
    ) {
      throw new Error("INVALID_INPUT");
    }

    const key = decodeAddress(rawAddress);

    if (key.length !== 32) {
      throw new Error("INVALID_ADDRESS");
    }

    address = encodeAddress(key, 42);
    blockNumber = Number(rawBlock);

    if (!Number.isSafeInteger(blockNumber)) {
      throw new Error("INVALID_BLOCK");
    }
  } catch {
    return reply({
      status: "invalid_input",
      finalizedVerified: false,
    }, 400);
  }

  if (busy || Date.now() < nextAttemptAt) {
    return reply({
      status: "verification_cooldown",
      finalizedVerified: false,
      retryInSeconds: Math.max(
        5,
        Math.ceil((nextAttemptAt - Date.now()) / 1000)
      ),
    }, 429);
  }

  busy = true;

  try {
    const network = await getNetworkStatus();

    if (
      network.status !== "online" ||
      network.genesisVerified !== true ||
      network.stale !== false
    ) {
      nextAttemptAt = Date.now() + 60000;

      return reply({
        status: "rpc_unavailable",
        finalizedVerified: false,
        retryInSeconds: network.retryInSeconds,
      }, 503);
    }

    if (blockNumber > Number(network.finalizedBlock)) {
      return reply({
        status: "not_finalized",
        finalizedVerified: false,
      });
    }

    const response = await fetch(
      "https://faucet.flop.network/limits",
      {
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(8000),
      }
    );

    if (!response.ok) {
      throw new Error("FAUCET_POLICY_UNAVAILABLE");
    }

    const policy = await response.json();

    if (
      policy.network !== "testnet" ||
      policy.claimService?.genesisHash !== GENESIS ||
      policy.stale !== false ||
      typeof policy.faucet?.signer !== "string" ||
      policy.faucet.signer.length > 128
    ) {
      throw new Error("FAUCET_IDENTITY_UNVERIFIED");
    }

    const signerKey = decodeAddress(policy.faucet.signer);

    if (signerKey.length !== 32) {
      throw new Error("INVALID_FAUCET_SIGNER");
    }

    const signer = encodeAddress(signerKey, 42);

    const result = await withFeeApi(
      network,
      api => verifyFinalizedTransfer(api, {
        address,
        signer,
        txHash,
        blockNumber,
      })
    );

    return reply(result);
  } catch (error) {
    console.error(
      "[FLOP faucet verification]",
      error instanceof Error ? error.message : "Unknown error"
    );

    nextAttemptAt = Date.now() + 60000;

    return reply({
      status: "verification_unavailable",
      finalizedVerified: false,
      retryInSeconds: 60,
    }, 503);
  } finally {
    busy = false;

    nextAttemptAt = Math.max(
      nextAttemptAt,
      Date.now() + 15000
    );
  }
}
