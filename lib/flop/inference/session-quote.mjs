import { loadVerifiedSdk } from "../sdk-loader.mjs";
import { rawPriceToFlopDecimal } from "./quote-units.ts";
import { parseRawAmount } from "./payment-guard.ts";

export async function estimateInferenceSession(source) {
  if (
    !source ||
    typeof source !== "object" ||
    Array.isArray(source)
  ) {
    throw new Error("INVALID_SESSION_QUOTE_SOURCE");
  }

  const input = structuredClone(source);

  const priceRaw = parseRawAmount(input.pricePerGnRaw);
  const baseRaw = parseRawAmount(input.basePerTurnRaw);
  const cap = parseRawAmount(input.capGflopsRaw);
  const blockMs = parseRawAmount(input.blockTimeMsRaw);
  const duration = parseRawAmount(input.maxDurationBlocksRaw);
  const minimum = parseRawAmount(input.minEscrowRaw);

  if (
    priceRaw <= 0n ||
    cap <= 0n ||
    blockMs <= 0n ||
    duration <= 0n ||
    minimum <= 0n
  ) {
    throw new Error("INVALID_SESSION_QUOTE_INPUT");
  }

  if (
    !Number.isSafeInteger(input.promptTokens) ||
    input.promptTokens <= 0 ||
    !Number.isSafeInteger(input.maxTokens) ||
    input.maxTokens <= 0
  ) {
    throw new Error("INVALID_SESSION_TOKEN_COUNTS");
  }

  const sdk = await loadVerifiedSdk();
  const cc = sdk.computeChannel;

  if (
    typeof cc?.estimateSession !== "function" ||
    typeof cc?.meteringArchHash !== "function" ||
    typeof cc?.meteringIsUnverified !== "function"
  ) {
    throw new Error("SESSION_ESTIMATE_SDK_UNAVAILABLE");
  }

  const actualArchHash =
    "0x" + Buffer.from(
      cc.meteringArchHash(input.arch)
    ).toString("hex");

  if (
    !/^0x[0-9a-f]{64}$/.test(input.expectedArchHash) ||
    actualArchHash !== input.expectedArchHash
  ) {
    throw new Error("SESSION_ARCH_HASH_MISMATCH");
  }

  const estimate = cc.estimateSession({
    arch: input.arch,
    turns: [{
      contextTokens: BigInt(input.promptTokens),
      generatedTokens: BigInt(input.maxTokens),
    }],
    capGflopsPerSec: cap,
    flopPerGn: rawPriceToFlopDecimal(
      priceRaw.toString()
    ),
    blockTimeMs: blockMs,
    basePerTurnRaw: baseRaw,
    maxSettlementTurns: 1,
    maxDurationBlocks: duration,
    minEscrowRaw: minimum,
  });

  if (
    estimate.channels.length !== 1 ||
    estimate.turns.length !== 1 ||
    estimate.channels[0].turnCount !== 1
  ) {
    throw new Error("SESSION_MULTI_CHANNEL_REJECTED");
  }

  const gn = parseRawAmount(estimate.totalGn.toString());
  const escrow = parseRawAmount(estimate.escrowRaw.toString());
  const cost = parseRawAmount(estimate.costRaw.toString());
  const minBlocks = parseRawAmount(estimate.minBlocks.toString());

  const tariff = parseRawAmount(
    (baseRaw + priceRaw * gn).toString()
  );

  if (
    gn <= 0n ||
    escrow < minimum ||
    escrow < tariff ||
    minBlocks <= 0n ||
    minBlocks >= duration
  ) {
    throw new Error("SESSION_ESTIMATE_INSUFFICIENT");
  }

  return Object.freeze({
    archHash: actualArchHash,
    promptTokens: input.promptTokens,
    maxTokens: input.maxTokens,
    pricePerGnRaw: priceRaw.toString(),
    basePerTurnRaw: baseRaw.toString(),
    estimatedGnRaw: gn.toString(),
    estimatedWorkCostRaw: cost.toString(),
    estimatedTariffRaw: tariff.toString(),
    estimatedEscrowRaw: escrow.toString(),
    cooperativeCostRaw: escrow.toString(),
    minBlocksRaw: minBlocks.toString(),
    minSecondsRaw: estimate.minSeconds.toString(),
    channels: 1,
    unverifiedMeteringFamily:
      cc.meteringIsUnverified(input.arch),
    meteringProofVerified: false,
    tokenUpperBoundVerified: false,
    chainVerified: false,
    estimateOnly: true,
    paymentReady: false,
  });
}
