import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  createWallet,
  importJson,
  importPrivateKey,
  importRecoveryPhrase,
} from '../../lib/flop/wallet/keystore.ts';

const PASSWORD = 'test-only-password-2026';

test('Create encrypted wallet', async () => {
  const wallet = await createWallet(PASSWORD);

  assert.ok(wallet.address.startsWith('5'));
  assert.equal(wallet.type, 'sr25519');
  assert.equal(wallet.phrase.split(' ').length, 24);
  assert.ok(wallet.keystore.encoded);
  assert.ok(wallet.keystore.encoding.type.includes('scrypt'));
  assert.ok(wallet.keystore.encoding.type.includes('xsalsa20-poly1305'));
});

test('JSON import preserves wallet address', async () => {
  const wallet = await createWallet(PASSWORD);

  const restored = await importJson(
    JSON.stringify(wallet.keystore),
    PASSWORD
  );

  assert.equal(restored.address, wallet.address);
  assert.equal(restored.type, wallet.type);
});

test('Wrong JSON password is rejected', async () => {
  const wallet = await createWallet(PASSWORD);

  await assert.rejects(
    importJson(
      JSON.stringify(wallet.keystore),
      'wrong-password'
    )
  );
});

test('Recovery phrase restores identical address', async () => {
  const wallet = await createWallet(PASSWORD);

  const restored = await importRecoveryPhrase(
    wallet.phrase,
    PASSWORD,
    'sr25519'
  );

  assert.equal(restored.address, wallet.address);
});

for (const type of ['sr25519', 'ed25519']) {
  test(`${type}: private seed and JSON compatibility`, async () => {
    const seed = '0x' + '11'.repeat(32);

    const first = await importPrivateKey(
      seed, PASSWORD, type
    );

    const second = await importPrivateKey(
      seed, 'another-test-password', type
    );

    assert.equal(first.address, second.address);

    const restored = await importJson(
      JSON.stringify(first.keystore),
      PASSWORD
    );

    assert.equal(restored.address, first.address);
    assert.equal(restored.type, type);
  });
}

test('Invalid private key is rejected', async () => {
  await assert.rejects(
    importPrivateKey('0x1234', PASSWORD, 'sr25519')
  );
});

test('Invalid recovery phrase is rejected', async () => {
  await assert.rejects(
    importRecoveryPhrase(
      'invalid recovery words',
      PASSWORD,
      'sr25519'
    )
  );
});

test('Weak password is rejected', async () => {
  await assert.rejects(createWallet('123'));
});

test('Unencrypted JSON is rejected', async () => {
  await assert.rejects(
    importJson(JSON.stringify({
      address: 'invalid',
      encoded: 'invalid',
      encoding: {
        content: ['pkcs8', 'sr25519'],
        type: ['none'],
      },
    }), PASSWORD)
  );
});

test('Tampered encrypted payload is rejected', async () => {
  const wallet = await createWallet(PASSWORD);
  const json = structuredClone(wallet.keystore);

  const bytes = Buffer.from(json.encoded, 'base64');
  bytes[bytes.length - 1] ^= 1;
  json.encoded = bytes.toString('base64');

  await assert.rejects(
    importJson(JSON.stringify(json), PASSWORD)
  );
});

test('Tampered wallet address is rejected', async () => {
  const first = await createWallet(PASSWORD);
  const second = await createWallet(PASSWORD);

  const json = structuredClone(first.keystore);
  json.address = second.address;

  await assert.rejects(
    importJson(JSON.stringify(json), PASSWORD)
  );
});

test('Unsupported crypto type is rejected', async () => {
  const wallet = await createWallet(PASSWORD);
  const json = structuredClone(wallet.keystore);

  json.encoding.content[1] = 'ecdsa';

  await assert.rejects(
    importJson(JSON.stringify(json), PASSWORD)
  );
});

test('Oversized JSON is rejected', async () => {
  await assert.rejects(
    importJson('x'.repeat(65537), PASSWORD)
  );
});

test('Malformed JSON is rejected', async () => {
  await assert.rejects(
    importJson('{invalid-json', PASSWORD)
  );
});

test('Expanded sr25519 private key restores original wallet', async () => {
  const {
    cryptoWaitReady,
    sr25519PairFromSeed,
    encodeAddress,
  } = await import('@polkadot/util-crypto');

  assert.equal(await cryptoWaitReady(), true);

  const seed = new Uint8Array(32).fill(42);
  const pair = sr25519PairFromSeed(seed);

  try {
    const expanded =
      '0x' + Buffer.from(pair.secretKey).toString('hex');

    const restored = await importPrivateKey(
      expanded,
      PASSWORD,
      'sr25519'
    );

    assert.equal(
      restored.address,
      encodeAddress(pair.publicKey, 42)
    );

    const reopened = await importJson(
      JSON.stringify(restored.keystore),
      PASSWORD
    );

    assert.equal(reopened.address, restored.address);
  } finally {
    seed.fill(0);
    pair.secretKey.fill(0);
  }
});

test('Expanded key is not accepted as ed25519 seed', async () => {
  await assert.rejects(
    importPrivateKey(
      '0x' + '11'.repeat(64),
      PASSWORD,
      'ed25519'
    ),
    /INVALID_PRIVATE_KEY/
  );
});

test('Exported private key restores original wallet', async () => {
  const { exportPrivateKey } = await import(
    '../../lib/flop/wallet/keystore.ts'
  );

  const wallet = await createWallet(PASSWORD);
  const exported = await exportPrivateKey(wallet, PASSWORD);

  assert.match(exported.privateKey, /^0x[0-9a-f]{128}$/);
  assert.equal(exported.format, 'sr25519-expanded-64');

  const restored = await importPrivateKey(
    exported.privateKey,
    'new-test-password-2026',
    'sr25519'
  );

  assert.equal(restored.address, wallet.address);
});

test('Wrong password prevents private key export', async () => {
  const { exportPrivateKey } = await import(
    '../../lib/flop/wallet/keystore.ts'
  );

  const wallet = await createWallet(PASSWORD);

  await assert.rejects(
    exportPrivateKey(wallet, 'wrong-password')
  );
});

test('Mismatched address prevents private key export', async () => {
  const { exportPrivateKey } = await import(
    '../../lib/flop/wallet/keystore.ts'
  );

  const wallet = await createWallet(PASSWORD);
  const other = await createWallet(PASSWORD);

  await assert.rejects(
    exportPrivateKey({
      ...wallet,
      address: other.address,
    }, PASSWORD)
  );
});

test('Unsupported ed25519 export is rejected', async () => {
  const { exportPrivateKey } = await import(
    '../../lib/flop/wallet/keystore.ts'
  );

  const wallet = await importPrivateKey(
    '0x' + '11'.repeat(32),
    PASSWORD,
    'ed25519'
  );

  await assert.rejects(
    exportPrivateKey(wallet, PASSWORD),
    /UNSUPPORTED_EXPORT_TYPE/
  );
});
