import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const { assertPricing } = createRequire(import.meta.url)('../../lib/flop/v2/operator-pricing.cjs');
const now = Date.now();
const candidate = {endpoint:'https://m1.flop.outcrop.vc', miner:'miner', model:'model', modelHash:'0x'+'a'.repeat(64)};
const row = {...candidate, minerAddress:'miner', operator:'Outcrop', ready:true, offerAvailable:true, capacity_fits:true, free_slots:1, minEscrowFlop:'2'};
const feed = {network:'flop-testnet', operator:'Outcrop', updatedAt:new Date(now).toISOString(), minAdmissibleFlop:'2', feeMultiplier:'1', miners:[row]};
const input = {feed, candidate, budget:2n*10n**18n, signedMinimum:2n*10n**18n, chainMultiplier:10n**18n, quoteOnly:true, now};
test('current Outcrop quote validates capacity and remains payment disabled', () => {
  assert.equal(assertPricing(input).paymentReady, false);
  for (const patch of [{ready:false}, {offerAvailable:false}, {capacity_fits:false}, {free_slots:0}, {free_slots:1.5}]) {
    assert.throws(() => assertPricing({...input, feed:{...feed, miners:[{...row,...patch}]}}), /offer or capacity unavailable/);
  }
});
test('Outcrop quote binds model identity and detects minimum mismatch', () => {
  assert.throws(() => assertPricing({...input, feed:{...feed, miners:[{...row, model:'other'}]}}), /identity mismatch/);
  assert.equal(assertPricing({...input, signedMinimum:1n*10n**18n}).priceMismatch, true);
  assert.throws(() => assertPricing({...input, now:now+60001}), /stale/);
});
