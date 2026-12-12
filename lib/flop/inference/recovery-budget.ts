import { parseRawAmount } from "./payment-guard";

const MAX_U128 = (1n << 128n) - 1n;

export type RecoveryFeeEstimates = {
  expireForceOpenRaw: string;
  timeoutRaw: string;
  forceSettleRaw: string;
  finalizeRaw: string;
};

export function calculateRecoveryBudget(
  input: RecoveryFeeEstimates
) {
  const expire = parseRawAmount(input.expireForceOpenRaw);
  const timeout = parseRawAmount(input.timeoutRaw);
  const settle = parseRawAmount(input.forceSettleRaw);
  const finalize = parseRawAmount(input.finalizeRaw);

  if ([expire, timeout, settle, finalize].some(
    fee => fee === 0n
  )) {
    throw new Error("INVALID_RECOVERY_FEE_ESTIMATE");
  }

  const settlementPath = settle + finalize;

  if (settlementPath > MAX_U128) {
    throw new Error("RECOVERY_BUDGET_OVERFLOW");
  }

  const reserve = [expire, timeout, settlementPath]
    .reduce((max, fee) => fee > max ? fee : max, 0n);

  return {
    expireForceOpenRaw: expire.toString(),
    timeoutRaw: timeout.toString(),
    forceSettleRaw: settle.toString(),
    finalizeRaw: finalize.toString(),
    settlementPathRaw: settlementPath.toString(),
    recoveryFeeReserveRaw: reserve.toString(),
    requiresRequote: true,
  };
}
