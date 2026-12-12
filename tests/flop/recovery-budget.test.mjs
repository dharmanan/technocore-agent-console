import test from "node:test";
import assert from "node:assert/strict";

import {
  calculateRecoveryBudget,
} from "../../lib/flop/inference/recovery-budget.ts";

const MAX = (1n << 128n) - 1n;

const fees = {
  expireForceOpenRaw: "100",
  timeoutRaw: "200",
  forceSettleRaw: "300",
  finalizeRaw: "150",
};

test("01 - settlement path combines both fees", () => {
  const result = calculateRecoveryBudget(fees);
  assert.equal(result.settlementPathRaw, "450");
});

test("02 - settlement path selected when highest", () => {
  assert.equal(
    calculateRecoveryBudget(fees).recoveryFeeReserveRaw,
    "450"
  );
});

test("03 - expire path selected when highest", () => {
  assert.equal(
    calculateRecoveryBudget({
      ...fees,
      expireForceOpenRaw: "900",
    }).recoveryFeeReserveRaw,
    "900"
  );
});

test("04 - timeout path selected when highest", () => {
  assert.equal(
    calculateRecoveryBudget({
      ...fees,
      timeoutRaw: "800",
    }).recoveryFeeReserveRaw,
    "800"
  );
});

test("05 - equal recovery paths supported", () => {
  assert.equal(
    calculateRecoveryBudget({
      ...fees,
      expireForceOpenRaw: "450",
      timeoutRaw: "450",
    }).recoveryFeeReserveRaw,
    "450"
  );
});

test("06 - no fixed minimum reserve", () => {
  assert.equal(
    calculateRecoveryBudget({
      expireForceOpenRaw: "1",
      timeoutRaw: "1",
      forceSettleRaw: "1",
      finalizeRaw: "1",
    }).recoveryFeeReserveRaw,
    "2"
  );
});

test("07 - no fixed maximum reserve", () => {
  assert.equal(
    calculateRecoveryBudget({
      ...fees,
      timeoutRaw: (1000n * 10n ** 18n).toString(),
    }).recoveryFeeReserveRaw,
    (1000n * 10n ** 18n).toString()
  );
});

test("08 - zero fee rejected for every field", () => {
  for (const field of Object.keys(fees)) {
    assert.throws(
      () => calculateRecoveryBudget({
        ...fees,
        [field]: "0",
      }),
      /INVALID_RECOVERY_FEE_ESTIMATE/
    );
  }
});

test("09 - negative fee rejected", () => {
  assert.throws(
    () => calculateRecoveryBudget({
      ...fees,
      timeoutRaw: "-1",
    }),
    /INVALID_RAW_AMOUNT/
  );
});

test("10 - decimal fee rejected", () => {
  assert.throws(
    () => calculateRecoveryBudget({
      ...fees,
      finalizeRaw: "0.01",
    }),
    /INVALID_RAW_AMOUNT/
  );
});

test("11 - missing fee rejected", () => {
  assert.throws(
    () => calculateRecoveryBudget({
      ...fees,
      forceSettleRaw: undefined,
    }),
    /INVALID_RAW_AMOUNT/
  );
});

test("12 - individual fee overflow rejected", () => {
  assert.throws(
    () => calculateRecoveryBudget({
      ...fees,
      timeoutRaw: (MAX + 1n).toString(),
    }),
    /AMOUNT_OVERFLOW/
  );
});

test("13 - settlement path overflow rejected", () => {
  assert.throws(
    () => calculateRecoveryBudget({
      ...fees,
      forceSettleRaw: MAX.toString(),
      finalizeRaw: "1",
    }),
    /RECOVERY_BUDGET_OVERFLOW/
  );
});

test("14 - exact u128 boundary accepted", () => {
  assert.equal(
    calculateRecoveryBudget({
      ...fees,
      forceSettleRaw: (MAX - 1n).toString(),
      finalizeRaw: "1",
    }).recoveryFeeReserveRaw,
    MAX.toString()
  );
});

test("15 - recovery always requires fresh quote", () => {
  assert.equal(
    calculateRecoveryBudget(fees).requiresRequote,
    true
  );
});
