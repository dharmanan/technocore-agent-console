import { parseRawAmount } from "./payment-guard";

export type ChainBalanceInput = {
  freeRaw: string;
  reservedRaw: string;
  frozenRaw: string;
  existentialDepositRaw: string;
};

export function calculateSpendableBalance(
  input: ChainBalanceInput
) {
  const free = parseRawAmount(input.freeRaw);
  const reserved = parseRawAmount(input.reservedRaw);
  const frozen = parseRawAmount(input.frozenRaw);
  const deposit = parseRawAmount(input.existentialDepositRaw);

  const frozenRestriction =
    frozen > reserved ? frozen - reserved : 0n;

  const minimumRemaining =
    frozenRestriction > deposit
      ? frozenRestriction
      : deposit;

  const available =
    free > minimumRemaining
      ? free - minimumRemaining
      : 0n;

  return {
    freeRaw: free.toString(),
    reservedRaw: reserved.toString(),
    frozenRaw: frozen.toString(),
    existentialDepositRaw: deposit.toString(),
    frozenRestrictionRaw: frozenRestriction.toString(),
    spendableRaw: free.toString(),
    minimumRemainingRaw: minimumRemaining.toString(),
    availableForPaymentRaw: available.toString(),
  };
}
