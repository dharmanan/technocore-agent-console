import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeAddress, cryptoWaitReady } from '@polkadot/util-crypto';
import { Keyring } from '@polkadot/keyring';
import { signatureFixture } from './extrinsic-signature-fixture.mjs';

await cryptoWaitReady();
import { createSession, requireSession, discardUnsignedSession } from '../../lib/flop/v2/session-registry.mjs';
const wallet = n => encodeAddress(new Uint8Array(32).fill(n), 42);

test('sessions are isolated, authenticated and unsigned sessions can be discarded', () => {
  const first = createSession(wallet(11));
  const second = createSession(wallet(12));
  assert.throws(() => requireSession(first.credentials.id, second.credentials.token), /SESSION_ACCESS_DENIED/);
  assert.equal(requireSession(first.credentials.id, first.credentials.token).wallet, wallet(11));
  assert.throws(() => createSession(wallet(11)), /WALLET_SESSION_ALREADY_EXISTS/);
  discardUnsignedSession(first.credentials.id, first.credentials.token);
  assert.throws(() => requireSession(first.credentials.id, first.credentials.token), /SESSION_ACCESS_DENIED/);
  discardUnsignedSession(second.credentials.id, second.credentials.token);
});

test('bridge releases at most one signature and prevents silent session deletion', async () => {
  const pair = new Keyring({type:'sr25519',ss58Format:42})
    .addFromSeed(new Uint8Array(32).fill(13));
  const fixture = signatureFixture(pair.address,'0x0102');
  const {session, credentials} = createSession(pair.address);
  const promise = session.bridge.signer.signer.signPayload(
    fixture.payload,fixture.registry
  );
  const request = session.bridge.getRequest();
  const signature = fixture.sign(pair);
  await assert.rejects(
    session.bridge.submitSignature('wrong',signature),
    /SIGNATURE_REQUEST_INVALID/
  );
  await assert.rejects(
    session.bridge.submitSignature(
      request.requestId,'0x01'+'00'.repeat(64)
    ),
    /INVALID_EXTERNAL_WALLET_SIGNATURE/
  );
  assert.equal(session.signatureReleased,false);
  await session.bridge.submitSignature(request.requestId,signature);
  assert.equal(session.signatureReleased,true);
  assert.equal((await promise).signature,signature);
  await assert.rejects(
    session.bridge.submitSignature(request.requestId,signature),
    /SIGNATURE_REQUEST_INVALID/
  );
  await assert.rejects(session.bridge.signer.signer.signPayload({}), /SIGNATURE_REQUEST_NOT_ALLOWED/);
  assert.throws(() => discardUnsignedSession(credentials.id, credentials.token), /SESSION_REQUIRES_RECONCILIATION/);
});

test('expired unsigned sessions release capacity', () => {
  const original = Date.now;
  let now = original();
  Date.now = () => now;
  try {
    const {credentials} = createSession(wallet(14));
    now += 600000;
    assert.throws(() => requireSession(credentials.id, credentials.token), /SESSION_ACCESS_DENIED/);
    const replacement = createSession(wallet(14));
    discardUnsignedSession(replacement.credentials.id, replacement.credentials.token);
  } finally { Date.now = original; }
});

test('synthetic browser signature crosses bridge once and verifies against the synthetic wallet', async () => {
  const { Keyring } = await import('@polkadot/keyring');
  const { cryptoWaitReady, signatureVerify } = await import('@polkadot/util-crypto');
  const { u8aToHex } = await import('@polkadot/util');
  await cryptoWaitReady();
  const pair = new Keyring({type:'sr25519',ss58Format:42}).addFromSeed(new Uint8Array(32).fill(77));
  const {session,credentials}=createSession(pair.address);
  const bytes=new TextEncoder().encode('synthetic-only signing payload');
  const fixture=signatureFixture(pair.address);
  const waiting=session.bridge.signer.signer.signPayload(
    fixture.payload,fixture.registry
  );
  const request=session.bridge.getRequest();
  const signature='0x01'+u8aToHex(pair.sign(bytes)).slice(2);
  assert.equal(signatureVerify(bytes,signature,pair.address).isValid,true);
  assert.equal(signatureVerify(new TextEncoder().encode('changed'),signature,pair.address).isValid,false);
  await assert.rejects(
    session.bridge.submitSignature(request.requestId,signature),
    /INVALID_EXTERNAL_WALLET_SIGNATURE/
  );
  assert.equal(session.signatureReleased,false);
  const openingSignature=fixture.sign(pair);
  await session.bridge.submitSignature(
    request.requestId,openingSignature
  );
  assert.equal((await waiting).signature,openingSignature);
  assert.throws(()=>discardUnsignedSession(credentials.id,credentials.token),/SESSION_REQUIRES_RECONCILIATION/);
});
