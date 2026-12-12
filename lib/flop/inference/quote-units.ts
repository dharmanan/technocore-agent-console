import { parseRawAmount } from "./payment-guard";

const SCALE = 10n ** 18n;
const MAX_U64 = (1n << 64n) - 1n;

export function rawPriceToFlopDecimal(
  priceRaw: string
): string {
  const price = parseRawAmount(priceRaw);

  if (price <= 0n) {
    throw new Error("INVALID_QUOTE_PRICE");
  }

  const whole = price / SCALE;
  const fractional = (price % SCALE)
    .toString()
    .padStart(18, "0")
    .replace(/0+$/, "");

  return fractional.length === 0
    ? whole.toString()
    : whole.toString() + "." + fractional;
}

export function durationToBlocks(
  seconds: number,
  blockTimeMsRaw: string
): bigint {
  if (
    !Number.isSafeInteger(seconds) ||
    seconds <= 0
  ) {
    throw new Error("INVALID_QUOTE_DURATION");
  }

  const blockTimeMs = parseRawAmount(
    blockTimeMsRaw
  );

  if (
    blockTimeMs <= 0n ||
    blockTimeMs > MAX_U64
  ) {
    throw new Error("INVALID_QUOTE_BLOCK_TIME");
  }

  const duration =
    (BigInt(seconds) * 1000n + blockTimeMs - 1n)
    / blockTimeMs;

  if (
    duration <= 0n ||
    duration > MAX_U64
  ) {
    throw new Error("QUOTE_DURATION_OVERFLOW");
  }

  return duration;
}

export function assertQuoteDuration(
  seconds: number,
  blockTimeMsRaw: string,
  approvedBlocksRaw: string
) {
  const duration = durationToBlocks(
    seconds,
    blockTimeMsRaw
  );

  const approved = parseRawAmount(
    approvedBlocksRaw
  );

  if (duration !== approved) {
    throw new Error("QUOTE_DURATION_MISMATCH");
  }

  return Object.freeze({
    seconds,
    blockTimeMsRaw,
    durationBlocksRaw: duration.toString(),
    durationChecksPassed: true as const,
    paymentReady: false as const,
  });
}
