import test from 'node:test';
import assert from 'node:assert/strict';
import { assertFeeMultiplier, assertApprovedFeeLimit } from '../../lib/flop/inference/fee-multiplier-guard.ts';
const unit = 10n ** 18n;
const raw = n => (BigInt(n) * unit).toString();
const base = { currentMultiplierRaw: raw(1), sdkMaximumRaw: raw(50), approvedMaximumRaw: raw(50) };
test('default 50x and optional 60x are the only approval limits', () => {
  assert.equal(assertApprovedFeeLimit(raw(50)), 50n * unit);
  assert.equal(assertApprovedFeeLimit(raw(60)), 60n * unit);
  for (const limit of [0, 10, 49, 51, 61, 100]) assert.throws(() => assertApprovedFeeLimit(raw(limit)), /INVALID_APPROVED_FEE_LIMIT/);
});
test('both approved and SDK ceilings are enforced', () => {
  assert.equal(assertFeeMultiplier({...base, currentMultiplierRaw: raw(50)}).effectiveMaximumRaw, raw(50));
  assert.throws(() => assertFeeMultiplier({...base, currentMultiplierRaw: raw(51)}), /FEE_MULTIPLIER_LIMIT_EXCEEDED/);
  assert.equal(assertFeeMultiplier({...base, currentMultiplierRaw: raw(60), sdkMaximumRaw: raw(60), approvedMaximumRaw: raw(60)}).effectiveMaximumRaw, raw(60));
  assert.throws(() => assertFeeMultiplier({...base, currentMultiplierRaw: raw(51), approvedMaximumRaw: raw(60)}), /FEE_MULTIPLIER_LIMIT_EXCEEDED/);
  assert.throws(() => assertFeeMultiplier({...base, currentMultiplierRaw: (60n * unit + 1n).toString(), sdkMaximumRaw: raw(100), approvedMaximumRaw: raw(60)}), /FEE_MULTIPLIER_LIMIT_EXCEEDED/);
});
test('invalid multiplier values fail closed', () => {
  for (const patch of [{currentMultiplierRaw:'0'}, {sdkMaximumRaw:'0'}]) assert.throws(() => assertFeeMultiplier({...base,...patch}), /INVALID_FEE_MULTIPLIER/);
  for (const value of [undefined, '-1', '1.25']) assert.throws(() => assertFeeMultiplier({...base,currentMultiplierRaw:value}), /INVALID_RAW_AMOUNT/);
  assert.throws(() => assertFeeMultiplier({...base,currentMultiplierRaw:(1n << 128n).toString()}), /AMOUNT_OVERFLOW/);
});
test('exact 60x limit, fractional current value and smaller SDK ceiling', () => {
  assert.equal(assertFeeMultiplier({...base, currentMultiplierRaw: '1009414387599760170'}).currentMultiplierRaw, '1009414387599760170');
  assert.equal(assertFeeMultiplier({...base, sdkMaximumRaw: raw(10)}).effectiveMaximumRaw, raw(10));
  assert.throws(() => assertFeeMultiplier({...base, currentMultiplierRaw:(50n*unit+1n).toString()}), /FEE_MULTIPLIER_LIMIT_EXCEEDED/);
  for (const field of ['currentMultiplierRaw','sdkMaximumRaw','approvedMaximumRaw']) {
    assert.throws(() => assertFeeMultiplier({...base,[field]:undefined}), /INVALID_RAW_AMOUNT/);
  }
});
