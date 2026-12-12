import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  canRotateNonce,
  nextClaimNonce,
} from '../../lib/flop/faucet/nonce-policy.ts';

const NOW = 1797012000000;

const claim = {
  priorUncertainty: false,
  status: 'retry_later',
  nonce: '1797011805483',
  retryAt: NOW - 1000,
  txHash: null,
  receipt: null,
  reason: 'faucet_busy',
  upstreamStatus: 503,
  queue: null,
};

test('Definitive origin busy permits rotation', () => {
  assert.equal(canRotateNonce(claim, NOW), true);
});

test('Edge busy preserves existing nonce', () => {
  assert.equal(canRotateNonce({
    ...claim,
    queue: 'busy',
  }, NOW), false);
});

test('Legacy record without queue metadata preserves nonce', () => {
  assert.equal(canRotateNonce({
    ...claim,
    queue: undefined,
  }, NOW), false);
});

test('Active cooldown prevents rotation', () => {
  assert.equal(canRotateNonce({
    ...claim,
    retryAt: NOW + 30000,
  }, NOW), false);
});

test('Unknown outcome prevents rotation', () => {
  assert.equal(canRotateNonce({
    ...claim,
    status: 'unknown',
  }, NOW), false);
});

test('Daily cap preserves nonce', () => {
  assert.equal(canRotateNonce({
    ...claim,
    reason: 'daily_cap',
    upstreamStatus: 429,
  }, NOW), false);
});

test('Pending receipt prevents rotation', () => {
  assert.equal(canRotateNonce({
    ...claim,
    status: 'pending',
    receipt: '0x' + 'ab'.repeat(16),
  }, NOW), false);
});

test('Busy status read cannot authorize rotation', () => {
  assert.equal(canRotateNonce({
    ...claim,
    receipt: '0x' + 'ab'.repeat(16),
  }, NOW), false);
});

test('Definitive transfer failure permits rotation', () => {
  assert.equal(canRotateNonce({
    ...claim,
    status: 'refused',
    upstreamStatus: 502,
    reason: 'transfer_failed',
    receipt: '0x' + 'ab'.repeat(16),
  }, NOW), true);
});

test('Known transaction hash prevents rotation', () => {
  assert.equal(canRotateNonce({
    ...claim,
    txHash: '0x' + 'cd'.repeat(32),
  }, NOW), false);
});

test('Accepted claim prevents rotation', () => {
  assert.equal(canRotateNonce({
    ...claim,
    status: 'accepted',
  }, NOW), false);
});

test('New nonce uses current clock when higher', () => {
  assert.equal(
    nextClaimNonce(claim.nonce, NOW),
    String(NOW)
  );
});

test('Clock regression cannot decrease nonce', () => {
  assert.equal(
    nextClaimNonce('1797012000000', NOW - 100000),
    '1797012000001'
  );
});

test('Equal clock still produces a higher nonce', () => {
  assert.equal(
    nextClaimNonce(String(NOW), NOW),
    String(NOW + 1)
  );
});

test('Malformed previous nonce is rejected', () => {
  assert.throws(
    () => nextClaimNonce('000123', NOW),
    /INVALID_NONCE/
  );
});

test('Nonce overflow is rejected', () => {
  assert.throws(
    () => nextClaimNonce('9999999999999999999', NOW),
    /NONCE_RANGE_EXHAUSTED/
  );
});


test('Legacy uncertainty metadata blocks rotation', () => {
  assert.equal(canRotateNonce({
    ...claim,
    priorUncertainty: undefined,
  }, NOW), false);
});

test('Previous uncertainty blocks origin busy rotation', () => {
  assert.equal(canRotateNonce({
    ...claim,
    priorUncertainty: true,
  }, NOW), false);
});

test('Previous uncertainty blocks transfer failure rotation', () => {
  assert.equal(canRotateNonce({
    ...claim,
    priorUncertainty: true,
    status: 'refused',
    upstreamStatus: 502,
    reason: 'transfer_failed',
    receipt: '0x' + 'ab'.repeat(16),
  }, NOW), false);
});
