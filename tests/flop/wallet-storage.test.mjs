import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  createWallet,
  importJson,
} from '../../lib/flop/wallet/keystore.ts';

import {
  loadWallet,
  saveWallet,
  forgetWallet,
} from '../../lib/flop/wallet/storage.ts';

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

test('Empty storage returns no wallet', () => {
  storage.clear();
  assert.equal(loadWallet(), null);
});

test('Encrypted wallet can be saved and loaded', () => {
  storage.clear();
  saveWallet(wallet);

  const restored = loadWallet();

  assert.equal(restored.address, wallet.address);
  assert.equal(restored.keystore.encoded, wallet.keystore.encoded);
});

test('Recovery phrase and password are not stored', () => {
  storage.clear();

  saveWallet({
    ...wallet,
    password: PASSWORD,
    privateKey: 'test-secret-key',
  });

  const raw = [...storage.values()].join('');

  assert.ok(!raw.includes(wallet.phrase));
  assert.ok(!raw.includes(PASSWORD));
  assert.ok(!raw.includes('test-secret-key'));
  assert.ok(!raw.includes('"phrase"'));
  assert.ok(!raw.includes('"privateKey"'));
});

test('Stored keystore remains decryptable', async () => {
  storage.clear();
  saveWallet(wallet);

  const stored = loadWallet();

  const restored = await importJson(
    JSON.stringify(stored.keystore),
    PASSWORD
  );

  assert.equal(restored.address, wallet.address);
});

test('Existing wallet cannot be overwritten', () => {
  storage.clear();
  saveWallet(wallet);

  assert.throws(
    () => saveWallet(wallet),
    /WALLET_ALREADY_EXISTS/
  );
});

test('Wrong address prevents wallet removal', () => {
  storage.clear();
  saveWallet(wallet);

  assert.throws(
    () => forgetWallet('wrong-address'),
    /WALLET_MISMATCH/
  );

  assert.equal(loadWallet().address, wallet.address);
});

test('Correct address allows wallet removal', () => {
  storage.clear();
  saveWallet(wallet);
  forgetWallet(wallet.address);

  assert.equal(loadWallet(), null);
});

test('Damaged storage is rejected', () => {
  storage.clear();
  storage.set(
    'technocore.flop.testnet.wallet.v1',
    '{"address":"invalid"}'
  );

  assert.throws(() => loadWallet());
});
