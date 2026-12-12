import type { ApiPromise } from "@polkadot/api";

import {
  validateInferenceApproval,
  type InferenceApproval
} from "./inference-approval";

import {
  assertApprovedFeeLimit
} from "./fee-multiplier-guard";

import {
  checkPaymentBudget,
  parseRawAmount
} from "./payment-guard";

export async function assertSignedOpenBudget(
  api: ApiPromise,
  input: InferenceApproval,
  callHex: string
) {
  const approval = validateInferenceApproval(input);

  if (
    api.genesisHash.toHex().toLowerCase() !==
    approval.genesisHash
  ) {
    throw Error("PAYMENT_CHAIN_MISMATCH");
  }

  const call = api.registry.createType("Call", callHex);

  if (
    call.section !== "computeChannel" ||
    call.method !== "openChannelWithProfiledOffer" ||
    call.args.length !== 9 ||
    call.args[5].toString() !== approval.escrowRaw ||
    call.args[8].toString() !== "1"
  ) {
    throw Error("PAYMENT_CALL_MISMATCH");
  }

  const maximum = assertApprovedFeeLimit(
    approval.approvedMultiplierRaw
  );

  const tx = api.tx(call);

  const [
    health,
    account,
    multiplier,
    fee
  ] = await Promise.all([
    api.rpc.system.health(),
    api.query.system.account(approval.wallet),
    api.query.transactionPayment.nextFeeMultiplier(),
    tx.paymentInfo(approval.wallet, { tip: 0 })
  ]);

  if (health.isSyncing.isFalse !== true) {
    throw Error("PAYMENT_CHAIN_SYNCING");
  }

  const current = parseRawAmount(
    multiplier.toString()
  );

  if (current === 0n || current > maximum) {
    throw Error("FEE_MULTIPLIER_LIMIT_EXCEEDED");
  }

  function readField(value: unknown, name: string): unknown {
    if (
      typeof value !== "object" ||
      value === null ||
      !(name in value)
    ) {
      throw Error("PAYMENT_ACCOUNT_FIELD_MISSING:" + name);
    }

    return Reflect.get(value, name);
  }

  const data = readField(account, "data");

  const free = parseRawAmount(
    String(readField(data, "free"))
  );

  const frozen = parseRawAmount(
    String(readField(data, "frozen"))
  );

  const deposit = parseRawAmount(
    api.consts.balances.existentialDeposit.toString()
  );

  const minimumRemaining =
    frozen > deposit ? frozen : deposit;

  const openingFee = parseRawAmount(
    fee.partialFee.toString()
  );

  if (openingFee === 0n) {
    throw Error("OPENING_FEE_UNVERIFIED");
  }

  const budget = checkPaymentBudget({
    spendableRaw: free.toString(),
    escrowRaw: approval.escrowRaw,
    openingFeeRaw: openingFee.toString(),
    recoveryFeeReserveRaw: "0",
    minimumRemainingRaw: minimumRemaining.toString(),
    approvedMaxRaw: approval.approvedMaxRaw
  });

  const latestMultiplier = parseRawAmount(
    (
      await api.query.transactionPayment
        .nextFeeMultiplier()
    ).toString()
  );

  if (latestMultiplier !== current) {
    throw Error("PAYMENT_MULTIPLIER_CHANGED");
  }

  validateInferenceApproval(approval);

  return Object.freeze({
    ...budget,
    approvalId: approval.approvalId,
    currentMultiplierRaw: current.toString(),
    approvedMultiplierRaw: maximum.toString(),
    checkedAtMs: Date.now(),
    budgetChecksPassed: true as const,
    paymentReady: false as const
  });
}
