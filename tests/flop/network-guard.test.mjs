import test from "node:test";
import assert from "node:assert/strict";

import {
  assertPaymentNetwork as check,
  PAYMENT_SNAPSHOT_MAX_AGE_MS as MAX_AGE,
} from "../../lib/flop/inference/network-guard.ts";

const NOW = 1800000000000;

const base = {
  genesisHash: "0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800",
  genesisVerified: true,
  syncing: false,
  finalizedHash: "0x" + "ab".repeat(32),
  finalizedBlock: 1294199,
  checkedAtMs: NOW,
  specVersion: 1014049,
  decimals: 18,
};

test("01 - valid network accepted", () => {
  assert.equal(check(base,NOW).networkChecksPassed,true);
});

const rejected = [
  ["02 - wrong genesis",{genesisHash:"0x1234"},"GENESIS_UNVERIFIED"],
  ["03 - unverified genesis",{genesisVerified:false},"GENESIS_UNVERIFIED"],
  ["04 - missing verification",{genesisVerified:undefined},"GENESIS_UNVERIFIED"],
  ["05 - syncing node",{syncing:true},"RPC_SYNCING_OR_UNKNOWN"],
  ["06 - unknown syncing",{syncing:undefined},"RPC_SYNCING_OR_UNKNOWN"],
  ["07 - null syncing",{syncing:null},"RPC_SYNCING_OR_UNKNOWN"],
  ["08 - incorrect decimals",{decimals:12},"INVALID_DECIMALS"],
  ["09 - zero runtime",{specVersion:0},"INVALID_RUNTIME"],
  ["10 - invalid runtime",{specVersion:1.5},"INVALID_RUNTIME"],
  ["11 - malformed hash",{finalizedHash:"0x1234"},"INVALID_FINALITY"],
  ["12 - missing hash",{finalizedHash:undefined},"INVALID_FINALITY"],
  ["13 - zero block",{finalizedBlock:0},"INVALID_FINALITY"],
  ["14 - negative block",{finalizedBlock:-1},"INVALID_FINALITY"],
  ["15 - fractional block",{finalizedBlock:1.5},"INVALID_FINALITY"],
  ["16 - unsafe block",{finalizedBlock:Number.MAX_SAFE_INTEGER+1},"INVALID_FINALITY"],
  ["17 - stale snapshot",{checkedAtMs:NOW-MAX_AGE},"SNAPSHOT_STALE"],
  ["18 - future timestamp",{checkedAtMs:NOW+1},"SNAPSHOT_STALE"],
  ["19 - missing timestamp",{checkedAtMs:undefined},"SNAPSHOT_STALE"],
  ["20 - invalid timestamp",{checkedAtMs:NaN},"SNAPSHOT_STALE"],
];

for (const [name,patch,error] of rejected) {
  test(name, () => {
    assert.throws(
      () => check({...base,...patch},NOW),
      new RegExp("PAYMENT_"+error)
    );
  });
}

test("21 - fresh snapshot boundary accepted", () => {
  assert.equal(
    check({...base,checkedAtMs:NOW-MAX_AGE+1},NOW)
      .networkChecksPassed,true
  );
});

test("22 - finalized regression rejected", () => {
  assert.throws(
    () => check({...base,finalizedBlock:base.finalizedBlock-1},NOW,base),
    /PAYMENT_FINALITY_REGRESSION/
  );
});

test("23 - conflicting finalized hash rejected", () => {
  assert.throws(
    () => check({...base,finalizedHash:"0x"+"cd".repeat(32)},NOW,base),
    /PAYMENT_FINALITY_CONFLICT/
  );
});

test("24 - runtime change rejected", () => {
  assert.throws(
    () => check({...base,specVersion:1014050},NOW,base),
    /PAYMENT_RUNTIME_CHANGED/
  );
});

test("25 - forward finality accepted", () => {
  assert.equal(
    check({
      ...base,
      finalizedBlock:base.finalizedBlock+1,
      finalizedHash:"0x"+"ef".repeat(32)
    },NOW,base).networkChecksPassed,true
  );
});
