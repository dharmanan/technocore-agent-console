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
  formatFlop,
} from "../../../../../lib/flop/fee-policy.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Result = Record<string, unknown>;

const cache = new Map<
  string,
  { data: Result; expiresAt: number }
>();

const pending = new Map<string, Promise<Result>>();

const CACHE_MS = 30000;
const MAX_CACHE_ENTRIES = 100;
let nextAttemptAt = 0;

function reply(data: Result, status = 200) {
  return NextResponse.json(data, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

async function readBalance(address: string): Promise<Result> {
  const network = await getNetworkStatus();

  if (
    network.status !== "online" ||
    network.genesisVerified !== true ||
    network.stale !== false
  ) {
    return {
      status: "rpc_unavailable",
      rpcStatus: network.status,
      retryInSeconds: network.retryInSeconds,
      chainVerified: false,
    };
  }

  return withFeeApi(network, async api => {
    if (api.registry.chainDecimals[0] !== 18) {
      throw new Error("Unexpected chain decimals");
    }

    const hash = String(network.finalizedHash);
    const at = await api.at(hash);

    const account = await at.query.system.account(address);

    const data = account.toJSON() as unknown as {
      nonce: string | number;
      data: {
        free: string | number;
        reserved: string | number;
        frozen: string | number;
      };
    };

    function amount(value: unknown): bigint {
      if (
        typeof value !== "string" &&
        typeof value !== "number"
      ) {
        throw new Error("Invalid balance field");
      }

      if (
        typeof value === "number" &&
        !Number.isSafeInteger(value)
      ) {
        throw new Error("Unsafe balance value");
      }

      const raw = BigInt(value);

      if (raw < 0n) {
        throw new Error("Negative balance");
      }

      return raw;
    }

    const free = amount(data.data.free);
    const reserved = amount(data.data.reserved);
    const frozen = amount(data.data.frozen);

    const ed = amount(
      at.consts.balances.existentialDeposit.toString()
    );

    const floor = frozen > ed ? frozen : ed;
    const spendable = free > floor ? free - floor : 0n;

    return {
      status: "available",
      address,
      currency: "FLOP",
      freeRaw: free.toString(),
      reservedRaw: reserved.toString(),
      frozenRaw: frozen.toString(),
      existentialDepositRaw: ed.toString(),
      balanceFloorRaw: floor.toString(),
      spendableRaw: spendable.toString(),
      spendableFlop: formatFlop(spendable),
      freeFlop: formatFlop(free),
      reservedFlop: formatFlop(reserved),
      frozenFlop: formatFlop(frozen),
      totalFlop: formatFlop(free + reserved),
      finalizedBlock: network.finalizedBlock,
      finalizedHash: hash,
      checkedAt: new Date().toISOString(),
      chainVerified: true,
      stale: false,
    };
  });
}

export async function GET(request: Request) {
  let address: string;

  try {
    const value = new URL(request.url)
      .searchParams.get("address");

    if (!value || value.length > 128) {
      throw new Error("Invalid address");
    }

    const key = decodeAddress(value);

    if (key.length !== 32) {
      throw new Error("Invalid address");
    }

    address = encodeAddress(key, 42);
  } catch {
    return reply({ status: "invalid_address" }, 400);
  }

  const cached = cache.get(address);

  if (cached && Date.now() < cached.expiresAt) {
    return reply(cached.data);
  }

  const existing = pending.get(address);

  if (existing) {
    const data = await existing;
    return reply(data, data.status === "available" ? 200 : 503);
  }

  if (pending.size >= 1 || Date.now() < nextAttemptAt) {
    return reply({
      status: "balance_cooldown",
      retryInSeconds: Math.max(
        5,
        Math.ceil((nextAttemptAt - Date.now()) / 1000)
      ),
    }, 429);
  }

  const task = readBalance(address)
    .then(data => {
      if (data.status === "available") {
        if (cache.size >= MAX_CACHE_ENTRIES) {
          const oldest = cache.keys().next().value;
          if (oldest !== undefined) cache.delete(oldest);
        }

        cache.set(address, {
          data,
          expiresAt: Date.now() + CACHE_MS,
        });
      }

      return data;
    })
    .catch(() => {
      nextAttemptAt = Date.now() + 60000;

      return {
        status: "balance_unavailable",
        retryInSeconds: 60,
        chainVerified: false,
      };
    })
    .finally(() => {
      pending.delete(address);
      nextAttemptAt = Math.max(
        nextAttemptAt,
        Date.now() + 5000
      );
    });

  pending.set(address, task);

  const data = await task;

  return reply(
    data,
    data.status === "available" ? 200 : 503
  );
}
