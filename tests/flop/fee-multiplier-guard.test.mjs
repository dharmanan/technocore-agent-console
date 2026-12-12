import test from "node:test";
import assert from "node:assert/strict";

import {
  assertFeeMultiplier as check,
} from "../../lib/flop/inference/fee-multiplier-guard.ts";

const UNIT = 10n ** 18n;
const MAX = (1n << 128n) - 1n;
const raw = n => (BigInt(n) * UNIT).toString();

const base = {
  currentMultiplierRaw: raw(1),
  sdkMaximumRaw: raw(50),
  approvedMaximumRaw: raw(10),
};

const accepted = [
  ["01 - valid multiplier", {}, raw(10)],
  ["02 - user maximum selected", {approvedMaximumRaw:raw(5)}, raw(5)],
  ["03 - SDK maximum selected", {approvedMaximumRaw:raw(100)}, raw(50)],
  ["04 - exact user boundary", {currentMultiplierRaw:raw(10)}, raw(10)],
  ["05 - exact SDK boundary", {currentMultiplierRaw:raw(50),approvedMaximumRaw:raw(100)}, raw(50)],
  ["06 - dynamic SDK maximum", {sdkMaximumRaw:raw(5000),approvedMaximumRaw:raw(1000)}, raw(1000)],
  ["07 - equal maximums", {sdkMaximumRaw:raw(10)}, raw(10)],
  ["08 - fractional multiplier", {currentMultiplierRaw:"1009414387599760170"}, raw(10)],
];

for (const [name,patch,expected] of accepted) {
  test(name, () => {
    const result = check({...base,...patch});
    assert.equal(result.effectiveMaximumRaw,expected);
    assert.equal(result.multiplierChecksPassed,true);
  });
}

const rejected = [
  ["09 - user limit exceeded",{currentMultiplierRaw:raw(11)},"FEE_MULTIPLIER_LIMIT_EXCEEDED"],
  ["10 - SDK limit exceeded",{currentMultiplierRaw:raw(51),approvedMaximumRaw:raw(100)},"FEE_MULTIPLIER_LIMIT_EXCEEDED"],
  ["11 - one raw unit above limit",{currentMultiplierRaw:(10n*UNIT+1n).toString()},"FEE_MULTIPLIER_LIMIT_EXCEEDED"],
  ["12 - zero current",{currentMultiplierRaw:"0"},"INVALID_FEE_MULTIPLIER"],
  ["13 - zero SDK maximum",{sdkMaximumRaw:"0"},"INVALID_FEE_MULTIPLIER"],
  ["14 - zero approval",{approvedMaximumRaw:"0"},"INVALID_FEE_MULTIPLIER"],
  ["15 - missing current",{currentMultiplierRaw:undefined},"INVALID_RAW_AMOUNT"],
  ["16 - missing SDK maximum",{sdkMaximumRaw:undefined},"INVALID_RAW_AMOUNT"],
  ["17 - missing approval",{approvedMaximumRaw:undefined},"INVALID_RAW_AMOUNT"],
  ["18 - negative multiplier",{currentMultiplierRaw:"-1"},"INVALID_RAW_AMOUNT"],
  ["19 - floating point rejected",{currentMultiplierRaw:"1.25"},"INVALID_RAW_AMOUNT"],
  ["20 - u128 overflow",{currentMultiplierRaw:(MAX+1n).toString()},"AMOUNT_OVERFLOW"],
];

for (const [name,patch,error] of rejected) {
  test(name, () => {
    assert.throws(
      () => check({...base,...patch}),
      new RegExp(error)
    );
  });
}
