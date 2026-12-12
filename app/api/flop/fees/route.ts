import { NextResponse } from "next/server";
import { loadVerifiedSdk } from "../../../../lib/flop/sdk-loader.mjs";
import { getNetworkStatus } from "../../../../lib/flop/rpc-health";
import { withFeeApi } from "../../../../lib/flop/fee-rpc.mjs";
import {
  formatFlop,
  MIN_BALANCE_RESERVE,
  FOLLOWUP_FLOOR,
  SETTLEMENT_ALLOWANCE,
} from "../../../../lib/flop/fee-policy.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type FeeSnapshot = {
  timeoutRaw: string;
  finalizeRaw: string;
  multiplierRaw: string;
  maxMultiplierRaw: string;
  feeGuardStatus: "blocked" | "within_limit";
  runtimeSpec: string;
  finalizedBlock: string;
  estimatedAt: string;
};

let cached: FeeSnapshot | null = null;
let pending: Promise<FeeSnapshot> | null = null;

async function readFees(): Promise<FeeSnapshot> {
  const network = await getNetworkStatus();

  if (
    network.status !== "online" ||
    network.genesisVerified !== true ||
    network.stale !== false
  ) {
    throw Error("RPC unavailable");
  }

  return withFeeApi(network, async api => {
    const sender = "0x" + "01".repeat(32);
    const channel = "0x" + "00".repeat(32);

    const [timeout, finalize, multiplier] =
      await Promise.all([
        api.tx.computeChannel.timeout(channel)
          .paymentInfo(sender),
        api.tx.computeChannel.finalize(channel)
          .paymentInfo(sender),
        api.query.transactionPayment.nextFeeMultiplier()
      ]);

    const timeoutRaw = timeout.partialFee.toString();
    const finalizeRaw = finalize.partialFee.toString();
    const multiplierRaw = multiplier.toString();

    if (![timeoutRaw, finalizeRaw, multiplierRaw]
      .every(v => /^[1-9][0-9]*$/.test(v))) {
      throw Error("Invalid fee estimate");
    }

    const runtimeSpec =
      api.runtimeVersion.specVersion.toNumber();

    const sdk = await loadVerifiedSdk();

    const maximum =
      sdk.defaultMaxFeeMultiplierRaw(runtimeSpec);

    return {
      timeoutRaw,
      finalizeRaw,
      multiplierRaw,
      maxMultiplierRaw: String(maximum),
      feeGuardStatus: BigInt(multiplierRaw) > maximum
        ? "blocked" : "within_limit",
      runtimeSpec: String(runtimeSpec),
      finalizedBlock: String(network.finalizedBlock),
      estimatedAt: new Date().toISOString()
    };
  });
}

async function getFees() {
  if (cached &&
      Date.now() - Date.parse(cached.estimatedAt) < 30000) {
    return cached;
  }

  if (!pending) {
    pending = readFees()
      .then(value => {
        cached = value;
        return value;
      })
      .finally(() => {
        pending = null;
      });
  }

  return pending;
}

export async function GET() {
  const fees = await getFees().catch(error => {
    console.warn(
      "[FLOP NETWORK FEES]",
      error instanceof Error
        ? error.message : "Unknown fee error"
    );
    return null;
  });

  const recovery = fees
    ? (
        BigInt(fees.timeoutRaw) > BigInt(fees.finalizeRaw)
          ? BigInt(fees.timeoutRaw)
          : BigInt(fees.finalizeRaw)
      )
    : null;

  const followup = recovery === null
    ? null : recovery + SETTLEMENT_ALLOWANCE;

  const reserve = followup === null
    ? null
    : followup > FOLLOWUP_FLOOR
      ? followup : FOLLOWUP_FLOOR;

  return NextResponse.json({
    status: fees ? "partial_network_estimate" : "unavailable",
    network: "FLOP Testnet",
    currency: "FLOP",

    estimates: {
      transfer: null,
      openChannel: null,
      settlement: null,
      timeout: fees
        ? formatFlop(BigInt(fees.timeoutRaw)) : null,
      finalize: fees
        ? formatFlop(BigInt(fees.finalizeRaw)) : null,
    },

    policy: {
      minimumBalanceReserveFlop: formatFlop(MIN_BALANCE_RESERVE),
      minimumFollowupReserveFlop: formatFlop(FOLLOWUP_FLOOR),
      settlementAllowanceFlop: formatFlop(SETTLEMENT_ALLOWANCE),
      recoveryRule: "max_timeout_finalize",
      source: "agent_guide_v2",
      isNetworkQuote: false,
    },

    feeSnapshot: fees,
    followupReserveRaw: reserve?.toString() ?? null,
    followupReserveFlop: reserve === null
      ? null : formatFlop(reserve),
    chainVerified: fees !== null,
    completeQuote: false,
    paymentReady: false,
    checkedAt: new Date().toISOString(),
  }, {
    headers: {
      "Cache-Control": "no-store",
    },
  });
}
