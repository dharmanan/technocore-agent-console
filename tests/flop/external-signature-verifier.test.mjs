import test from 'node:test';
import assert from 'node:assert/strict';

import { TypeRegistry } from '@polkadot/types/create';
import { Keyring } from '@polkadot/keyring';
import { cryptoWaitReady } from '@polkadot/util-crypto';

import {
  assertExternalSignature
} from '../../lib/flop/v2/external-signature-verifier.mjs';

await cryptoWaitReady();

const registry = new TypeRegistry();

registry.setSignedExtensions([
  'CheckNonZeroSender',
  'CheckSpecVersion',
  'CheckTxVersion',
  'CheckGenesis',
  'CheckMortality',
  'CheckNonce',
  'CheckWeight',
  'ChargeTransactionPayment',
  'CheckMetadataHash'
]);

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

const hash = n => '0x' + n.repeat(64);

function fixture(size) {
  const payload = {
    address: pair.address,
    blockHash: hash('1'),
    blockNumber: '0x00000064',
    era: '0x4502',
    genesisHash: hash('2'),
    nonce: '0x00000001',
    specVersion: '0x000f78f9',
    transactionVersion: '0x00000001',
    tip: '0x0000000000000000',
    signedExtensions: registry.signedExtensions,
    version: 4,
    mode: 0,
    method: '0x' + 'ab'.repeat(size)
  };

  const signature = registry.createType(
    'ExtrinsicPayload',
    payload,
    {version:4}
  ).sign(pair).signature;

  return {payload, signature};
}

for (const size of [2,128,256,512,1024]) {
  const {payload,signature} = fixture(size);

  test(`valid SCALE signature: ${size}`, async () => {
    assert.equal(
      await assertExternalSignature(
        registry,pair.address,payload,signature
      ),
      true
    );
  });

  for (const [name,patch] of [
    ['wallet',{address:other.address}],
    ['call',{method:'0x0304'}],
    ['nonce',{nonce:'0x00000002'}],
    ['genesis',{genesisHash:hash('3')}],
    ['block',{blockHash:hash('4')}],
    ['runtime',{specVersion:'0x000f78fa'}],
    ['tip',{tip:'0x01'}],
    ['version',{version:5}],
    ['extensions',{signedExtensions:[]}]
  ]) {
    test(`rejects changed ${name}: ${size}`, async () => {
      await assert.rejects(
        assertExternalSignature(
          registry,
          pair.address,
          {...payload,...patch},
          signature
        ),
        /INVALID_EXTERNAL_WALLET_SIGNATURE/
      );
    });
  }

  test(`rejects zero signature: ${size}`, async () => {
    await assert.rejects(
      assertExternalSignature(
        registry,
        pair.address,
        payload,
        '0x01'+'00'.repeat(64)
      ),
      /INVALID_EXTERNAL_WALLET_SIGNATURE/
    );
  });
}
