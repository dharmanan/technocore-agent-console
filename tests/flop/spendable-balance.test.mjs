import test from "node:test";
import assert from "node:assert/strict";
import { calculateSpendableBalance as calc } from "../../lib/flop/inference/spendable-balance.ts";
import { checkPaymentBudget } from "../../lib/flop/inference/payment-guard.ts";

const MAX = (1n << 128n) - 1n;

const base = {
  freeRaw: "1000",
  reservedRaw: "100",
  frozenRaw: "200",
  existentialDepositRaw: "10",
};

const cases = [
  ["01 - frozen restriction", {}, "frozenRestrictionRaw", "100"],
  ["02 - frozen exceeds deposit", {}, "minimumRemainingRaw", "100"],
  ["03 - deposit exceeds frozen", {existentialDepositRaw:"150"}, "availableForPaymentRaw", "850"],
  ["04 - reserved offsets frozen", {reservedRaw:"300"}, "availableForPaymentRaw", "990"],
  ["05 - reserved not spendable", {reservedRaw:"5000",frozenRaw:"0"}, "spendableRaw", "1000"],
  ["06 - no frozen or reserved", {reservedRaw:"0",frozenRaw:"0"}, "availableForPaymentRaw", "990"],
  ["07 - dynamic deposit", {frozenRaw:"0",existentialDepositRaw:"1"}, "availableForPaymentRaw", "999"],
  ["08 - zero deposit", {frozenRaw:"0",existentialDepositRaw:"0"}, "availableForPaymentRaw", "1000"],
  ["09 - zero free balance", {freeRaw:"0"}, "availableForPaymentRaw", "0"],
  ["10 - restriction exceeds free", {frozenRaw:"5000"}, "availableForPaymentRaw", "0"],
  ["11 - exact minimum boundary", {freeRaw:"100"}, "availableForPaymentRaw", "0"],
  ["12 - u128 maximum", {freeRaw:MAX.toString()}, "availableForPaymentRaw", (MAX-100n).toString()],
];

for (const [name, patch, field, expected] of cases) {
  test(name, () => {
    assert.equal(calc({...base,...patch})[field], expected);
  });
}

test("13 - negative fields rejected", () => {
  for (const field of Object.keys(base)) {
    assert.throws(() => calc({...base,[field]:"-1"}), /INVALID_RAW_AMOUNT/);
  }
});

test("14 - decimal rejected", () => {
  assert.throws(() => calc({...base,freeRaw:"1.25"}), /INVALID_RAW_AMOUNT/);
});

test("15 - missing fields rejected", () => {
  for (const field of Object.keys(base)) {
    assert.throws(() => calc({...base,[field]:undefined}), /INVALID_RAW_AMOUNT/);
  }
});

test("16 - numeric input rejected", () => {
  assert.throws(() => calc({...base,freeRaw:1000}), /INVALID_RAW_AMOUNT/);
});

test("17 - overflow rejected", () => {
  assert.throws(() => calc({...base,freeRaw:(MAX+1n).toString()}), /AMOUNT_OVERFLOW/);
});

const balance = calc(base);

const budget = {
  spendableRaw: balance.spendableRaw,
  minimumRemainingRaw: balance.minimumRemainingRaw,
  escrowRaw: "800",
  openingFeeRaw: "50",
  recoveryFeeReserveRaw: "50",
  approvedMaxRaw: "900",
};

test("18 - no double reserve deduction", () => {
  const result = checkPaymentBudget(budget);
  assert.equal(result.totalReservedRaw, "900");
  assert.equal(result.remainingRaw, "100");
});

test("19 - insufficient balance rejected", () => {
  assert.throws(() => checkPaymentBudget({
    ...budget,escrowRaw:"801",approvedMaxRaw:"901"
  }), /INSUFFICIENT_SPENDABLE_BALANCE/);
});

test("20 - approval limit enforced", () => {
  assert.throws(() => checkPaymentBudget({
    ...budget,approvedMaxRaw:"899"
  }), /APPROVED_BUDGET_EXCEEDED/);
});
