import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  createWallet,
  signFaucetClaim,
} from '../../lib/flop/wallet/keystore.ts';

import {
  loadClaim,
  saveNewClaim,
  updateClaim,
} from '../../lib/flop/faucet/storage.ts';

const PASSWORD = 'test-only-password-2026';
const storage = new Map();

globalThis.window = {
  localStorage: {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: key => storage.delete(key),
  },
};

const wallet = await createWallet(PASSWORD);
const claim = await signFaucetClaim(
  wallet, PASSWORD, '1796954817849'
);

test('Empty storage returns no claim', () => {
  storage.clear();
  assert.equal(loadClaim(wallet.address), null);
});

test('Signed claim is preserved', () => {
  storage.clear();
  saveNewClaim(claim);

  const saved = loadClaim(wallet.address);

  assert.equal(saved.nonce, claim.nonce);
  assert.equal(saved.signature, claim.signature);
  assert.equal(saved.status, 'prepared');
  assert.equal(saved.attempts, 0);
});

test('Existing claim prevents a new nonce', () => {
  storage.clear();
  saveNewClaim(claim);

  assert.throws(
    () => saveNewClaim({
      ...claim,
      nonce: '1796954817850',
    }),
    /CLAIM_ALREADY_EXISTS/
  );
});

test('HTTP 503 retry preserves nonce and signature', () => {
  storage.clear();
  saveNewClaim(claim);

  const retryAt = Date.now() + 30000;

  updateClaim(wallet.address, claim.nonce, {
    status: 'retry_later',
    attempts: 1,
    retryAt,
    txHash: null,
  });

  const saved = loadClaim(wallet.address);

  assert.equal(saved.nonce, claim.nonce);
  assert.equal(saved.signature, claim.signature);
  assert.equal(saved.retryAt, retryAt);
  assert.equal(saved.attempts, 1);
});

test('Wrong nonce prevents claim modification', () => {
  storage.clear();
  saveNewClaim(claim);

  assert.throws(
    () => updateClaim(wallet.address, '999', {
      status: 'unknown',
      attempts: 1,
      retryAt: 0,
      txHash: null,
    }),
    /CLAIM_MISMATCH/
  );
});

test('Attempt counter cannot move backwards', () => {
  storage.clear();
  saveNewClaim(claim);

  updateClaim(wallet.address, claim.nonce, {
    status: 'unknown',
    attempts: 2,
    retryAt: 0,
    txHash: null,
  });

  assert.throws(
    () => updateClaim(wallet.address, claim.nonce, {
      status: 'unknown',
      attempts: 1,
      retryAt: 0,
      txHash: null,
    }),
    /INVALID_CLAIM_UPDATE/
  );
});

test('Known transaction hash cannot be replaced', () => {
  storage.clear();
  saveNewClaim(claim);

  const hash = '0x' + 'ab'.repeat(32);

  updateClaim(wallet.address, claim.nonce, {
    status: 'accepted',
    attempts: 1,
    retryAt: 0,
    txHash: hash,
  });

  assert.throws(
    () => updateClaim(wallet.address, claim.nonce, {
      status: 'accepted',
      attempts: 2,
      retryAt: 0,
      txHash: '0x' + 'cd'.repeat(32),
    }),
    /INVALID_CLAIM_UPDATE/
  );

  assert.equal(loadClaim(wallet.address).txHash, hash);
});

test('Different wallets have independent claims', async () => {
  storage.clear();
  saveNewClaim(claim);

  const other = await createWallet(PASSWORD);

  assert.equal(loadClaim(other.address), null);

  const otherClaim = await signFaucetClaim(
    other, PASSWORD, '1796954817850'
  );

  saveNewClaim(otherClaim);

  assert.equal(loadClaim(wallet.address).nonce, claim.nonce);
  assert.equal(loadClaim(other.address).nonce, otherClaim.nonce);
});

test('Private credentials are not persisted', () => {
  storage.clear();

  saveNewClaim({
    ...claim,
    password: PASSWORD,
    phrase: wallet.phrase,
    privateKey: 'test-secret-key',
  });

  const raw = [...storage.values()].join('');

  assert.ok(!raw.includes(PASSWORD));
  assert.ok(!raw.includes(wallet.phrase));
  assert.ok(!raw.includes('test-secret-key'));
});

test('Damaged claim record is rejected', () => {
  storage.clear();
  saveNewClaim(claim);

  const key = [...storage.keys()][0];
  storage.set(key, '{"status":"invalid"}');

  assert.throws(
    () => loadClaim(wallet.address),
    /INVALID_CLAIM_RECORD/
  );
});
