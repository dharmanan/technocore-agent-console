import {
  assertPaymentNetwork,
  type PaymentNetworkSnapshot,
} from "./network-guard";

import {
  assertFeeMultiplier,
  type FeeMultiplierInput,
} from "./fee-multiplier-guard";

import {
  calculateSpendableBalance,
  type ChainBalanceInput,
} from "./spendable-balance";

import {
  checkPaymentBudget,
  parseRawAmount,
} from "./payment-guard";

export type PaymentPreflightInput = {
  network: PaymentNetworkSnapshot;
  multiplier: FeeMultiplierInput;
  balance: ChainBalanceInput;
  escrowRaw: string;
  openingFeeRaw: string;
  approvedMaxRaw: string;
};

export function checkPaymentPreflight(
  input: PaymentPreflightInput,
  now = Date.now(),
  previous?: PaymentNetworkSnapshot
) {
  const network = assertPaymentNetwork(
    input.network, now, previous
  );

  const multiplier = assertFeeMultiplier(
    input.multiplier
  );

  const balance = calculateSpendableBalance(
    input.balance
  );

  if (parseRawAmount(input.openingFeeRaw) === 0n) {
    throw new Error("INVALID_OPENING_FEE_ESTIMATE");
  }

  const budget = checkPaymentBudget({
    spendableRaw: balance.spendableRaw,
    minimumRemainingRaw: balance.minimumRemainingRaw,
    escrowRaw: input.escrowRaw,
    openingFeeRaw: input.openingFeeRaw,
    // Recovery is a conditional expense requiring its
    // own authorization, not a mandatory opening cost.
    recoveryFeeReserveRaw: "0",
    approvedMaxRaw: input.approvedMaxRaw,
  });

  return {
    network,
    multiplier,
    balance,
    recoveryRequiresSeparateApproval: true as const,
    budget,
    preflightChecksPassed: true as const,
    requiresFreshQuote: true as const,
    paymentReady: false as const,
    submitted: false as const,
  };
}
