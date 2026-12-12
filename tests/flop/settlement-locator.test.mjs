import test from 'node:test';
import assert from 'node:assert/strict';

import {
  locateFinalizedSettlement
} from '../../lib/flop/inference/browser-chain.ts';

const genesis =
  '0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800';

const tx = '0x' + 'ab'.repeat(32);
const other = '0x' + 'cd'.repeat(32);

const hashAt = n =>
  '0x' + n.toString(16).padStart(64,'0');

const codec = value => ({
  toHex: () => value,
  toString: () => value
});

function fixture() {
  const state = {
    finalized: 500010,
    target: 500005,
    syncing: false,
    duplicate: false,
    corrupt: false,
    queried: []
  };

  const api = {
    genesisHash: codec(genesis),
    rpc: {
      system: {
        health: async () => ({
          isSyncing: {isFalse: !state.syncing}
        })
      },
      chain: {
        getFinalizedHead: async () =>
          codec(hashAt(state.finalized)),

        getHeader: async () => ({
          hash: codec(hashAt(state.finalized)),
          number: state.finalized
        }),

        getBlockHash: async n => {
          state.queried.push(n);
          return codec(hashAt(n));
        },

        getBlock: async hash => {
          const n = Number(BigInt(hash.toHex()));

          const hashes = n === state.target
            ? state.duplicate ? [tx,tx] : [tx]
            : [other];

          return {
            block: {
              header: {
                hash,
                number: state.corrupt ? n+1 : n
              },
              extrinsics: hashes.map(h => ({
                hash: codec(h)
              }))
            }
          };
        }
      }
    }
  };

  return {api,state};
}

test('locates exact transaction in finalized range', async () => {
  const {api,state}=fixture();
  const result=await locateFinalizedSettlement(
    api,tx,'500000'
  );

  assert.equal(result.found,true);
  assert.equal(result.blockNumber,500005);
  assert.equal(result.blockHash,hashAt(500005));
  assert.equal(state.queried.length,6);
});

test('never searches beyond finalized head', async () => {
  const {api,state}=fixture();

  const result=await locateFinalizedSettlement(
    api,tx,'500011'
  );

  assert.equal(result.found,false);
  assert.equal(result.reason,'not_finalized');
  assert.equal(state.queried.length,0);
});

test('missing transaction is not verified', async () => {
  const {api,state}=fixture();
  state.target=-1;

  const result=await locateFinalizedSettlement(
    api,tx,'500000'
  );

  assert.equal(result.found,false);
  assert.equal(result.reason,'transaction_not_found');
});

test('search is capped at 128 blocks', async () => {
  const {api,state}=fixture();

  state.finalized=501000;
  state.target=-1;

  const result=await locateFinalizedSettlement(
    api,tx,'500000'
  );

  assert.equal(result.found,false);
  assert.equal(result.reason,'search_limit');
  assert.equal(state.queried.length,128);
});

test('rejects inconsistent block metadata', async () => {
  const {api,state}=fixture();
  state.corrupt=true;

  await assert.rejects(
    locateFinalizedSettlement(api,tx,'500000'),
    /SETTLEMENT_BLOCK_MISMATCH/
  );
});

test('rejects ambiguous transaction matches', async () => {
  const {api,state}=fixture();
  state.duplicate=true;

  await assert.rejects(
    locateFinalizedSettlement(api,tx,'500000'),
    /AMBIGUOUS_SETTLEMENT_TRANSACTION/
  );
});

test('rejects syncing chain', async () => {
  const {api,state}=fixture();
  state.syncing=true;

  await assert.rejects(
    locateFinalizedSettlement(api,tx,'500000'),
    /RECOVERY_CHAIN_UNAVAILABLE/
  );
});

test('rejects wrong genesis and malformed input', async () => {
  const {api}=fixture();

  await assert.rejects(
    locateFinalizedSettlement(api,'0x00','500000'),
    /INVALID_SETTLEMENT_SEARCH/
  );

  await assert.rejects(
    locateFinalizedSettlement(api,tx,'-1'),
    /INVALID_SETTLEMENT_SEARCH/
  );

  api.genesisHash=codec(other);

  await assert.rejects(
    locateFinalizedSettlement(api,tx,'500000'),
    /INVALID_SETTLEMENT_SEARCH/
  );
});
