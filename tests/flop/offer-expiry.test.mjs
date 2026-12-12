import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  evaluateOfferExpiry,
} from '../../lib/flop/offer-expiry.ts';

const NOW = 1797020000000;

function network(overrides = {}) {
  return {
    status: 'online',
    genesisVerified: true,
    stale: false,
    finalizedBlock: 1300000,
    verifiedAt: new Date(NOW - 5000).toISOString(),
    ...overrides,
  };
}

test('Future expiry is valid at finalized block', () => {
  assert.equal(
    evaluateOfferExpiry('1305000', network(), NOW),
    'valid_at_finalized_block'
  );
});

test('Past expiry is expired', () => {
  assert.equal(
    evaluateOfferExpiry('1299999', network(), NOW),
    'expired'
  );
});

test('Equal block is conservatively expired', () => {
  assert.equal(
    evaluateOfferExpiry('1300000', network(), NOW),
    'expired'
  );
});

test('Next block is valid at finalized block', () => {
  assert.equal(
    evaluateOfferExpiry('1300001', network(), NOW),
    'valid_at_finalized_block'
  );
});

test('Missing RPC data is unverified', () => {
  assert.equal(
    evaluateOfferExpiry('1305000', null, NOW),
    'unverified'
  );
});

test('RPC rate limit is unverified', () => {
  assert.equal(
    evaluateOfferExpiry(
      '1305000',
      network({ status: 'rate_limited' }),
      NOW
    ),
    'unverified'
  );
});

test('Unavailable RPC is unverified', () => {
  assert.equal(
    evaluateOfferExpiry(
      '1305000',
      network({ status: 'unavailable' }),
      NOW
    ),
    'unverified'
  );
});

test('Unverified genesis cannot validate offers', () => {
  assert.equal(
    evaluateOfferExpiry(
      '1305000',
      network({ genesisVerified: false }),
      NOW
    ),
    'unverified'
  );
});

test('Stale RPC snapshot cannot validate offers', () => {
  assert.equal(
    evaluateOfferExpiry(
      '1305000',
      network({ stale: true }),
      NOW
    ),
    'unverified'
  );
});

test('RPC age boundary is enforced', () => {
  for (const age of [30000, 30001, 600000]) {
    assert.equal(
      evaluateOfferExpiry(
        '1305000',
        network({
          verifiedAt: new Date(NOW - age).toISOString(),
        }),
        NOW
      ),
      'unverified'
    );
  }
});

test('RPC snapshot younger than boundary is accepted', () => {
  assert.equal(
    evaluateOfferExpiry(
      '1305000',
      network({
        verifiedAt: new Date(NOW - 29999).toISOString(),
      }),
      NOW
    ),
    'valid_at_finalized_block'
  );
});

test('Future RPC timestamp is rejected', () => {
  assert.equal(
    evaluateOfferExpiry(
      '1305000',
      network({
        verifiedAt: new Date(NOW + 1000).toISOString(),
      }),
      NOW
    ),
    'unverified'
  );
});

test('Malformed RPC timestamp is rejected', () => {
  assert.equal(
    evaluateOfferExpiry(
      '1305000',
      network({ verifiedAt: 'invalid' }),
      NOW
    ),
    'unverified'
  );
});

test('Invalid finalized block heights are rejected', () => {
  for (const block of [
    -1, 1.5, NaN, Infinity, null,
    '1300000', Number.MAX_SAFE_INTEGER + 1,
  ]) {
    assert.equal(
      evaluateOfferExpiry(
        '1305000',
        network({ finalizedBlock: block }),
        NOW
      ),
      'unverified'
    );
  }
});

test('Malformed expiry values are rejected', () => {
  for (const expiry of [
    null, undefined, 1305000, '', '-1',
    '1.5', '1e9', '0x100', 'abc', '0',
    '18446744073709551616',
    '999999999999999999999',
  ]) {
    assert.equal(
      evaluateOfferExpiry(expiry, network(), NOW),
      'invalid'
    );
  }
});

test('Maximum unsigned 64 bit expiry is supported', () => {
  assert.equal(
    evaluateOfferExpiry(
      '18446744073709551615',
      network(),
      NOW
    ),
    'valid_at_finalized_block'
  );
});
