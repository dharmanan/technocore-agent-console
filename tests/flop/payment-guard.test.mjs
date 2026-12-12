import test from "node:test";
import assert from "node:assert/strict";

import {
  parseRawAmount,
  checkPaymentBudget,
} from "../../lib/flop/inference/payment-guard.ts";

const UNIT = 10n ** 18n;
const MAX = (1n << 128n) - 1n;

const budget = {
  spendableRaw: UNIT.toString(),
  escrowRaw: (UNIT * 6n / 10n).toString(),
  openingFeeRaw: (UNIT / 50n).toString(),
  recoveryFeeReserveRaw: (UNIT * 3n / 100n).toString(),
  minimumRemainingRaw: (UNIT / 100n).toString(),
  approvedMaxRaw: (UNIT * 7n / 10n).toString(),
};

test("01 - valid starter budget", () => {
  const result = checkPaymentBudget(budget);

  assert.equal(
    result.totalReservedRaw,
    (UNIT * 65n / 100n).toString()
  );

  assert.equal(
    result.remainingRaw,
    (UNIT * 35n / 100n).toString()
  );
});

test("02 - no fixed 0.80 FLOP ceiling", () => {
  const result = checkPaymentBudget({
    ...budget,
    escrowRaw: (UNIT * 9n / 10n).toString(),
    approvedMaxRaw: UNIT.toString(),
  });

  assert.ok(BigInt(result.totalReservedRaw) > UNIT * 8n / 10n);
});

test("03 - expensive miner with sufficient balance", () => {
  const result = checkPaymentBudget({
    ...budget,
    spendableRaw: (100n * UNIT).toString(),
    escrowRaw: (25n * UNIT).toString(),
    approvedMaxRaw: (30n * UNIT).toString(),
  });

  assert.equal(
    result.escrowRaw,
    (25n * UNIT).toString()
  );
});

test("04 - large wallet balance supported", () => {
  assert.doesNotThrow(() => checkPaymentBudget({
    ...budget,
    spendableRaw: (10000n * UNIT).toString(),
    escrowRaw: (5000n * UNIT).toString(),
    approvedMaxRaw: (6000n * UNIT).toString(),
  }));
});

test("05 - user approved limit enforced", () => {
  assert.throws(() => checkPaymentBudget({
    ...budget,
    approvedMaxRaw: budget.escrowRaw,
  }), /APPROVED_BUDGET_EXCEEDED/);
});

test("06 - insufficient balance rejected", () => {
  assert.throws(() => checkPaymentBudget({
    ...budget,
    spendableRaw: budget.escrowRaw,
  }), /INSUFFICIENT_SPENDABLE_BALANCE/);
});

test("07 - dynamic minimum balance enforced", () => {
  assert.throws(() => checkPaymentBudget({
    ...budget,
    minimumRemainingRaw: UNIT.toString(),
  }), /INSUFFICIENT_SPENDABLE_BALANCE/);
});

test("08 - no fixed minimum balance imposed", () => {
  assert.doesNotThrow(() => checkPaymentBudget({
    ...budget,
    minimumRemainingRaw: "1",
  }));
});

test("09 - exact balance boundary accepted", () => {
  assert.doesNotThrow(() => checkPaymentBudget({
    ...budget,
    spendableRaw: (UNIT * 66n / 100n).toString(),
  }));
});

test("10 - one raw unit below required balance rejected", () => {
  assert.throws(() => checkPaymentBudget({
    ...budget,
    spendableRaw: (UNIT * 66n / 100n - 1n).toString(),
  }), /INSUFFICIENT_SPENDABLE_BALANCE/);
});

test("11 - zero escrow rejected", () => {
  assert.throws(() => checkPaymentBudget({
    ...budget,
    escrowRaw: "0",
  }), /ZERO_ESCROW/);
});

test("12 - missing payment approval rejected", () => {
  assert.throws(() => checkPaymentBudget({
    ...budget,
    approvedMaxRaw: "0",
  }), /PAYMENT_APPROVAL_REQUIRED/);
});

test("13 - negative amount rejected", () => {
  assert.throws(() => parseRawAmount("-1"), /INVALID_RAW_AMOUNT/);
});

test("14 - decimal string rejected", () => {
  assert.throws(() => parseRawAmount("0.5"), /INVALID_RAW_AMOUNT/);
});

test("15 - scientific notation rejected", () => {
  assert.throws(() => parseRawAmount("1e18"), /INVALID_RAW_AMOUNT/);
});

test("16 - number instead of string rejected", () => {
  assert.throws(() => parseRawAmount(100), /INVALID_RAW_AMOUNT/);
});

test("17 - maximum u128 accepted", () => {
  assert.equal(parseRawAmount(MAX.toString()), MAX);
});

test("18 - amount overflow rejected", () => {
  assert.throws(
    () => parseRawAmount((MAX + 1n).toString()),
    /AMOUNT_OVERFLOW/
  );
});

test("19 - total budget overflow rejected", () => {
  assert.throws(() => checkPaymentBudget({
    ...budget,
    spendableRaw: MAX.toString(),
    escrowRaw: MAX.toString(),
    approvedMaxRaw: MAX.toString(),
  }), /BUDGET_OVERFLOW/);
});

test("20 - exact user approved budget accepted", () => {
  assert.doesNotThrow(() => checkPaymentBudget({
    ...budget,
    approvedMaxRaw: (UNIT * 65n / 100n).toString(),
  }));
});
