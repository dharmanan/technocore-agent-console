import test from 'node:test';
import assert from 'node:assert/strict';
import { Keyring } from '@polkadot/keyring';
import { cryptoWaitReady } from '@polkadot/util-crypto';

import { signatureFixture } from './extrinsic-signature-fixture.mjs';

import {
  createExternalSignerBridge
} from '../../lib/flop/v2/external-signer-bridge.mjs';

await cryptoWaitReady();

const ring = new Keyring({
  type:'sr25519',
  ss58Format:42
});

const pair = ring.addFromSeed(
  new Uint8Array(32).fill(77)
);

const other = ring.addFromSeed(
  new Uint8Array(32).fill(78)
);

test('bridge rejects invalid signatures and releases only one valid signature', async () => {
  const bridge = createExternalSignerBridge(pair.address);

  const fixture = signatureFixture(
    pair.address,
    '0x'+'ab'.repeat(512)
  );

  const waiting = bridge.signer.signer.signPayload(
    fixture.payload,
    fixture.registry
  );

  const request = bridge.getRequest();

  await assert.rejects(
    bridge.submitSignature(
      request.requestId,
      '0x01'+'00'.repeat(64)
    ),
    /INVALID_EXTERNAL_WALLET_SIGNATURE/
  );

  await assert.rejects(
    bridge.submitSignature(
      request.requestId,
      fixture.sign(other)
    ),
    /INVALID_EXTERNAL_WALLET_SIGNATURE/
  );

  assert.equal(
    bridge.getRequest().requestId,
    request.requestId
  );

  const signature = fixture.sign(pair);

  const results = await Promise.allSettled([
    bridge.submitSignature(
      request.requestId,signature
    ),
    bridge.submitSignature(
      request.requestId,signature
    )
  ]);

  assert.equal(
    results.filter(r=>r.status==='fulfilled').length,
    1
  );

  assert.equal(
    results.filter(r=>r.status==='rejected').length,
    1
  );

  assert.equal((await waiting).signature,signature);
  assert.equal(bridge.getRequest(),null);

  await assert.rejects(
    bridge.submitSignature(
      request.requestId,signature
    ),
    /SIGNATURE_REQUEST_INVALID/
  );
});

test('bridge refuses payload without trusted registry', async () => {
  const bridge = createExternalSignerBridge(pair.address);
  const fixture = signatureFixture(pair.address);

  await assert.rejects(
    bridge.signer.signer.signPayload(fixture.payload),
    /SIGNATURE_REQUEST_NOT_ALLOWED/
  );
});
