import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const { assertPricing } = createRequire(import.meta.url)('../../lib/flop/v2/operator-pricing.cjs');
const now = Date.now();
const candidate = {endpoint:'https://m1.flop.outcrop.vc', miner:'miner', model:'model', modelHash:'0x'+'a'.repeat(64)};
const row = {...candidate, minerAddress:'miner', operator:'Outcrop', ready:true, workerReady:true, offerAvailable:true, capacity_fits:true, free_slots:1, minEscrowFlop:'2'};
const feed = {network:'flop-testnet', operator:'Outcrop', updatedAt:new Date(now).toISOString(), minAdmissibleFlop:'2', feeMultiplier:'1', miners:[row]};
const input = {feed, candidate, budget:2n*10n**18n, signedMinimum:2n*10n**18n, chainMultiplier:10n**18n, quoteOnly:true, now};
test('Outcrop quote preserves prices when capacity is unavailable', () => {
  assert.equal(assertPricing(input).paymentReady, false);
  assert.equal(assertPricing(input).advertisedCapacity, true);
  for (const patch of [
    {ready:false},
    {workerReady:false},
    {offerAvailable:false},
    {capacity_fits:false},
    {free_slots:0},
    {free_slots:1.5}
  ]) {
    const result = assertPricing({
      ...input,
      feed:{...feed, miners:[{...row,...patch}]}
    });
    assert.equal(result.advertisedCapacity, false);
    assert.equal(result.paymentReady, false);
    assert.equal(result.minimum, String(input.signedMinimum));
  }
});
test('Outcrop quote binds model identity and detects minimum mismatch', () => {
  assert.throws(() => assertPricing({...input, feed:{...feed, miners:[{...row, model:'other'}]}}), /identity mismatch/);
  assert.equal(assertPricing({...input, signedMinimum:1n*10n**18n}).priceMismatch, true);
  assert.throws(() => assertPricing({...input, now:now+60001}), /stale/);
});


const payment = {...input, quoteOnly:false};

test('current Outcrop payment policy accepts valid current schema', () => {
  const result = assertPricing(payment);
  assert.equal(result.economicStatus, 'operator-checked');
  assert.equal(result.mode, 'operator-ready');
});

test('Outcrop accepts live minimum within approved escrow', () => {
  const result = assertPricing({
    ...payment,
    signedMinimum: 10n**18n
  });
  assert.equal(result.minimum, String(2n*10n**18n));
});

test('Outcrop rejects an increased minimum beyond approval', () => {
  assert.throws(() => assertPricing({
    ...payment,
    feed:{...feed, minAdmissibleFlop:'3'}
  }), /approved budget/);
});

for (const [name, patch] of [
  ['unready miner', {ready:false}],
  ['unready worker', {workerReady:false}],
  ['missing worker state', {workerReady:undefined}],
  ['paused gas', {gasPaused:true}],
  ['offer-only mode', {offerOnly:true}],
  ['pause reason', {pauseReason:'paused'}],
  ['missing offer', {offerAvailable:false}],
  ['missing capacity', {capacity_fits:undefined}],
  ['no capacity', {capacity_fits:false}],
  ['zero slots', {free_slots:0}],
  ['fractional slots', {free_slots:1.5}],
  ['missing slots', {free_slots:undefined}],
  ['zero reported balance', {freeFlop:'0'}],
  ['insufficient reported gas', {
    availableGasFlop:'1',
    requiredGasFlop:'2'
  }]
]) {
  test('Outcrop payment rejects '+name, () => {
    assert.throws(() => assertPricing({
      ...payment,
      feed:{...feed, miners:[{...row,...patch}]}
    }));
  });
}

test('Outcrop payment rejects multiplier above pricing snapshot', () => {
  assert.throws(() => assertPricing({
    ...payment,
    chainMultiplier:2n*10n**18n
  }), /multiplier above/);
});

test('Outcrop payment rejects stale pricing', () => {
  assert.throws(() => assertPricing({
    ...payment,
    now:now+60001
  }), /stale/);
});
