import { parseRawAmount } from "./payment-guard";

export const DEFAULT_FEE_LIMIT_RAW =
  50n * 10n ** 18n;

export const MAX_APPROVABLE_FEE_LIMIT_RAW =
  60n * 10n ** 18n;

export function assertApprovedFeeLimit(raw: string): bigint {
  const value = parseRawAmount(raw);

  if (
    value !== DEFAULT_FEE_LIMIT_RAW &&
    value !== MAX_APPROVABLE_FEE_LIMIT_RAW
  ) {
    throw new Error("INVALID_APPROVED_FEE_LIMIT");
  }

  return value;
}

export type FeeMultiplierInput = {
  currentMultiplierRaw: string;
  sdkMaximumRaw: string;
  approvedMaximumRaw: string;
};

export function assertFeeMultiplier(
  input: FeeMultiplierInput
) {
  const current = parseRawAmount(
    input.currentMultiplierRaw
  );

  const sdkMaximum = parseRawAmount(
    input.sdkMaximumRaw
  );

  const approvedMaximum = assertApprovedFeeLimit(
    input.approvedMaximumRaw
  );

  if (
    current === 0n ||
    sdkMaximum === 0n ||
    approvedMaximum === 0n
  ) {
    throw new Error("INVALID_FEE_MULTIPLIER");
  }

  const effectiveMaximum =
    sdkMaximum < approvedMaximum
      ? sdkMaximum
      : approvedMaximum;

  if (current > effectiveMaximum) {
    throw new Error("FEE_MULTIPLIER_LIMIT_EXCEEDED");
  }

  return {
    currentMultiplierRaw: current.toString(),
    sdkMaximumRaw: sdkMaximum.toString(),
    approvedMaximumRaw: approvedMaximum.toString(),
    effectiveMaximumRaw: effectiveMaximum.toString(),
    multiplierChecksPassed: true as const,
  };
}
