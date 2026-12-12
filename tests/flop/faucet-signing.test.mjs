import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  createWallet,
  signFaucetClaim,
} from '../../lib/flop/wallet/keystore.ts';

import {
  signatureVerify,
} from '@polkadot/util-crypto';

const PASSWORD = 'test-only-password-2026';

const GENESIS =
  '0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800';

const wallet = await createWallet(PASSWORD);
const nonce = '1796954817849';

function message(address, value) {
  return new TextEncoder().encode(
    ['flop-faucet-agent/v1', GENESIS, address, value].join('|')
  );
}

test('Faucet claim signature is valid', async () => {
  const claim = await signFaucetClaim(
    wallet, PASSWORD, nonce
  );

  assert.equal(claim.address, wallet.address);
  assert.equal(claim.nonce, nonce);
  assert.match(claim.signature, /^0x[0-9a-f]{128}$/);

  assert.equal(
    signatureVerify(
      message(claim.address, claim.nonce),
      claim.signature,
      claim.address
    ).isValid,
    true
  );
});

test('Signature cannot authorize a different nonce', async () => {
  const claim = await signFaucetClaim(
    wallet, PASSWORD, nonce
  );

  assert.equal(
    signatureVerify(
      message(claim.address, '1796954817850'),
      claim.signature,
      claim.address
    ).isValid,
    false
  );
});

test('Signature cannot authorize another wallet', async () => {
  const claim = await signFaucetClaim(
    wallet, PASSWORD, nonce
  );

  const other = await createWallet(PASSWORD);

  assert.equal(
    signatureVerify(
      message(other.address, nonce),
      claim.signature,
      other.address
    ).isValid,
    false
  );
});

test('Wrong password prevents faucet signing', async () => {
  await assert.rejects(
    signFaucetClaim(wallet, 'wrong-password', nonce)
  );
});

test('Malformed nonces are rejected', async () => {
  for (const value of [
    '', '-1', '01', '1.5', '1e10',
    '12345678901234567890'
  ]) {
    await assert.rejects(
      signFaucetClaim(wallet, PASSWORD, value),
      /INVALID_NONCE/
    );
  }
});

test('Signed payload contains no private credentials', async () => {
  const claim = await signFaucetClaim(
    wallet, PASSWORD, nonce
  );

  assert.deepEqual(
    Object.keys(claim).sort(),
    ['address', 'nonce', 'signature']
  );

  const serialized = JSON.stringify(claim);

  assert.ok(!serialized.includes(PASSWORD));
  assert.ok(!serialized.includes(wallet.phrase));
});
