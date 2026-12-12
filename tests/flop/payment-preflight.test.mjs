import test from "node:test";
import assert from "node:assert/strict";
import { checkPaymentPreflight as check } from "../../lib/flop/inference/payment-preflight.ts";

const NOW = 1800000000000;
const UNIT = 10n ** 18n;

const base = {
  network: {
    genesisHash: "0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800",
    genesisVerified: true,
    syncing: false,
    finalizedHash: "0x"+"ab".repeat(32),
    finalizedBlock: 1294199,
    checkedAtMs: NOW,
    specVersion: 1014049,
    decimals: 18,
  },
  multiplier: {
    currentMultiplierRaw: UNIT.toString(),
    sdkMaximumRaw: (50n*UNIT).toString(),
    approvedMaximumRaw: (10n*UNIT).toString(),
  },
  balance: {
    freeRaw: "1000",
    reservedRaw: "0",
    frozenRaw: "0",
    existentialDepositRaw: "10",
  },
  recoveryFees: {
    expireForceOpenRaw: "10",
    timeoutRaw: "20",
    forceSettleRaw: "30",
    finalizeRaw: "20",
  },
  escrowRaw: "800",
  openingFeeRaw: "20",
  approvedMaxRaw: "900",
};

test("01 - complete preflight accepted", () => {
  const result = check(base,NOW);
  assert.equal(result.preflightChecksPassed,true);
  assert.equal(result.budget.totalReservedRaw,"870");
  assert.equal(result.budget.remainingRaw,"130");
});

test("02 - preflight never authorizes payment", () => {
  assert.equal(check(base,NOW).paymentReady,false);
});

test("03 - preflight never submits", () => {
  assert.equal(check(base,NOW).submitted,false);
});

test("04 - fresh quote always required", () => {
  assert.equal(check(base,NOW).requiresFreshQuote,true);
});

const rejected = [
  ["05 - wrong genesis","network",{genesisHash:"0x1234"},"GENESIS_UNVERIFIED"],
  ["06 - syncing RPC","network",{syncing:true},"RPC_SYNCING_OR_UNKNOWN"],
  ["07 - stale snapshot","network",{checkedAtMs:NOW-15000},"SNAPSHOT_STALE"],
  ["08 - invalid decimals","network",{decimals:12},"INVALID_DECIMALS"],
  ["09 - missing multiplier","multiplier",{currentMultiplierRaw:undefined},"INVALID_RAW_AMOUNT"],
  ["10 - multiplier exceeds approval","multiplier",{currentMultiplierRaw:(11n*UNIT).toString()},"FEE_MULTIPLIER_LIMIT_EXCEEDED"],
  ["11 - invalid balance","balance",{freeRaw:"-1"},"INVALID_RAW_AMOUNT"],
  ["12 - frozen balance restriction","balance",{frozenRaw:"500"},"INSUFFICIENT_SPENDABLE_BALANCE"],
  ["13 - insufficient free balance","balance",{freeRaw:"850"},"INSUFFICIENT_SPENDABLE_BALANCE"],
  ["14 - missing recovery fee","recoveryFees",{forceSettleRaw:undefined},"INVALID_RAW_AMOUNT"],
  ["15 - zero recovery fee","recoveryFees",{finalizeRaw:"0"},"INVALID_RECOVERY_FEE_ESTIMATE"],
];

for (const [name,section,patch,error] of rejected) {
  test(name, () => {
    assert.throws(() => check({
      ...base,[section]:{...base[section],...patch}
    },NOW),new RegExp(error));
  });
}

const topLevel = [
  ["16 - zero opening fee",{openingFeeRaw:"0"},"INVALID_OPENING_FEE_ESTIMATE"],
  ["17 - zero escrow",{escrowRaw:"0"},"ZERO_ESCROW"],
  ["18 - missing approval",{approvedMaxRaw:"0"},"PAYMENT_APPROVAL_REQUIRED"],
  ["19 - approved budget exceeded",{approvedMaxRaw:"869"},"APPROVED_BUDGET_EXCEEDED"],
];

for (const [name,patch,error] of topLevel) {
  test(name, () => {
    assert.throws(() => check({...base,...patch},NOW),new RegExp(error));
  });
}

test("20 - exact approved budget accepted", () => {
  assert.equal(
    check({...base,approvedMaxRaw:"870"},NOW)
      .budget.totalReservedRaw,"870"
  );
});

test("21 - exact minimum balance preserved", () => {
  const result = check({
    ...base,balance:{...base.balance,freeRaw:"880"}
  },NOW);
  assert.equal(result.budget.remainingRaw,"10");
});

test("22 - no fixed FLOP spending ceiling", () => {
  const result = check({
    ...base,
    balance:{...base.balance,freeRaw:(100n*UNIT).toString()},
    escrowRaw:(25n*UNIT).toString(),
    approvedMaxRaw:(30n*UNIT).toString(),
  },NOW);
  assert.equal(result.budget.escrowRaw,(25n*UNIT).toString());
});

test("23 - finalized regression rejected", () => {
  assert.throws(() => check({
    ...base,
    network:{...base.network,finalizedBlock:1294198}
  },NOW,base.network),/PAYMENT_FINALITY_REGRESSION/);
});

test("24 - runtime change rejected", () => {
  assert.throws(() => check({
    ...base,
    network:{...base.network,specVersion:1014050}
  },NOW,base.network),/PAYMENT_RUNTIME_CHANGED/);
});

test("25 - conflicting finalized hash rejected", () => {
  assert.throws(() => check({
    ...base,
    network:{...base.network,finalizedHash:"0x"+"cd".repeat(32)}
  },NOW,base.network),/PAYMENT_FINALITY_CONFLICT/);
});
