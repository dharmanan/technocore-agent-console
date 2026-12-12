const MAX_U128 = (1n << 128n) - 1n;

export function parseRawAmount(value: unknown): bigint {
  if (
    typeof value !== "string" ||
    !/^(0|[1-9][0-9]{0,38})$/.test(value)
  ) {
    throw new Error("INVALID_RAW_AMOUNT");
  }

  const amount = BigInt(value);

  if (amount > MAX_U128) {
    throw new Error("AMOUNT_OVERFLOW");
  }

  return amount;
}

export type PaymentBudget = {
  spendableRaw: string;
  escrowRaw: string;
  openingFeeRaw: string;
  recoveryFeeReserveRaw: string;
  minimumRemainingRaw: string;
  approvedMaxRaw: string;
};

export function checkPaymentBudget(input: PaymentBudget) {
  const spendable = parseRawAmount(input.spendableRaw);
  const escrow = parseRawAmount(input.escrowRaw);
  const openingFee = parseRawAmount(input.openingFeeRaw);

  const recoveryReserve =
    parseRawAmount(input.recoveryFeeReserveRaw);

  const minimumRemaining =
    parseRawAmount(input.minimumRemainingRaw);

  const approvedMax =
    parseRawAmount(input.approvedMaxRaw);

  if (escrow === 0n) {
    throw new Error("ZERO_ESCROW");
  }

  if (approvedMax === 0n) {
    throw new Error("PAYMENT_APPROVAL_REQUIRED");
  }

  const total = escrow + openingFee + recoveryReserve;

  if (
    total > MAX_U128 ||
    total + minimumRemaining > MAX_U128
  ) {
    throw new Error("BUDGET_OVERFLOW");
  }

  if (total > approvedMax) {
    throw new Error("APPROVED_BUDGET_EXCEEDED");
  }

  if (spendable < total + minimumRemaining) {
    throw new Error("INSUFFICIENT_SPENDABLE_BALANCE");
  }

  return {
    spendableRaw: spendable.toString(),
    escrowRaw: escrow.toString(),
    openingFeeRaw: openingFee.toString(),
    recoveryFeeReserveRaw: recoveryReserve.toString(),
    minimumRemainingRaw: minimumRemaining.toString(),
    totalReservedRaw: total.toString(),
    remainingRaw: (spendable - total).toString(),
    approvedMaxRaw: approvedMax.toString(),
  };
}
