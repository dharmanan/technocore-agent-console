import test from "node:test";
import assert from "node:assert/strict";
import { encodeAddress } from "@polkadot/util-crypto";

import {
  saveRecovery,
  readRecovery,
  listRecoveryChannels,
} from "../../lib/flop/inference/recovery-storage.ts";

const records = new Map();
const locks = new Map();

globalThis.window = {
  localStorage: {
    get length() { return records.size; },
    key: i => [...records.keys()][i] ?? null,
    getItem: k => records.get(k) ?? null,
    setItem: (k, v) => records.set(k, String(v)),
    removeItem: k => records.delete(k),
  },
};

Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: {
    locks: {
      async request(key, callback) {
        const previous = locks.get(key) ?? Promise.resolve();

        const operation = previous
          .catch(() => {})
          .then(callback);

        locks.set(key, operation);

        try {
          return await operation;
        } finally {
          if (locks.get(key) === operation) {
            locks.delete(key);
          }
        }
      }
    }
  }
});

const walletA = encodeAddress(new Uint8Array(32).fill(1), 42);
const walletB = encodeAddress(new Uint8Array(32).fill(2), 42);

const channelA = "0x" + "ab".repeat(32);
const channelB = "0x" + "cd".repeat(32);
const channelC = "0x" + "ef".repeat(32);

const password = "test-only-password-2026";

const intent = {
  sessionSeed: "0x" + "12".repeat(32),
  channelId: channelA,
  escrow: "500000000000000000",
};

const receipt = {
  channelId: channelA,
  verified: true,
  amount: "450000000000000000",
};

test("01 - absent recovery returns null", async () => {
  assert.equal(
    await readRecovery(walletA, channelA, "prepared", password),
    null
  );
});

test("02 - prepared recovery persisted", async () => {
  await saveRecovery(
    walletA, channelA, "prepared", password, intent
  );

  assert.deepEqual(
    await readRecovery(walletA, channelA, "prepared", password),
    intent
  );
});

test("03 - session seed not stored in plaintext", () => {
  assert.equal(
    [...records.values()].some(v => v.includes(intent.sessionSeed)),
    false
  );
});

test("04 - prepared record cannot be overwritten", async () => {
  await assert.rejects(
    saveRecovery(walletA, channelA, "prepared", password, {}),
    /RECOVERY_ALREADY_EXISTS/
  );
});

test("05 - verified requires prepared", async () => {
  await assert.rejects(
    saveRecovery(walletA, channelB, "verified", password, receipt),
    /PREPARED_RECOVERY_MISSING/
  );
});

test("06 - verified record persisted separately", async () => {
  await saveRecovery(
    walletA, channelA, "verified", password, receipt
  );

  assert.deepEqual(
    await readRecovery(walletA, channelA, "verified", password),
    receipt
  );

  assert.deepEqual(
    await readRecovery(walletA, channelA, "prepared", password),
    intent
  );
});

test("07 - verified record cannot be overwritten", async () => {
  await assert.rejects(
    saveRecovery(walletA, channelA, "verified", password, {}),
    /RECOVERY_ALREADY_EXISTS/
  );
});

test("08 - wallet isolation", async () => {
  assert.equal(
    await readRecovery(walletB, channelA, "prepared", password),
    null
  );

  assert.deepEqual(listRecoveryChannels(walletB), []);
});

test("09 - wrong password rejected", async () => {
  await assert.rejects(
    readRecovery(walletA, channelA, "prepared", "wrong-password")
  );
});

test("10 - channel listing deduplicates stages", () => {
  assert.deepEqual(listRecoveryChannels(walletA), [channelA]);
});

test("11 - invalid channel rejected", async () => {
  await assert.rejects(
    readRecovery(walletA, "invalid", "prepared", password),
    /INVALID_CHANNEL_ID/
  );
});

test("12 - concurrent writes cannot overwrite", async () => {
  const results = await Promise.allSettled([
    saveRecovery(walletA, channelB, "prepared", password, { n: 1 }),
    saveRecovery(walletA, channelB, "prepared", password, { n: 2 }),
  ]);

  assert.equal(
    results.filter(r => r.status === "fulfilled").length, 1
  );

  assert.equal(
    results.filter(r => r.status === "rejected").length, 1
  );
});

test("13 - missing Web Locks fails closed", async () => {
  const previous = navigator.locks;
  navigator.locks = undefined;

  try {
    await assert.rejects(
      saveRecovery(walletA, channelC, "prepared", password, intent),
      /RECOVERY_LOCK_UNAVAILABLE/
    );
  } finally {
    navigator.locks = previous;
  }
});

test("14 - storage quota failure blocks persistence", async () => {
  const previous = window.localStorage.setItem;

  window.localStorage.setItem = () => {
    throw new Error("QUOTA_EXCEEDED");
  };

  try {
    await assert.rejects(
      saveRecovery(walletA, channelC, "prepared", password, intent),
      /QUOTA_EXCEEDED/
    );
  } finally {
    window.localStorage.setItem = previous;
  }

  assert.equal(
    await readRecovery(walletA, channelC, "prepared", password),
    null
  );
});

test("15 - copied ciphertext rejected across stages", async () => {
  const key = [...records.keys()].find(
    k => k.includes(channelB) && k.endsWith(".prepared")
  );

  const target = key.replace(/\.prepared$/, ".verified");

  records.set(target, records.get(key));

  try {
    await assert.rejects(
      readRecovery(walletA, channelB, "verified", password)
    );
  } finally {
    records.delete(target);
  }
});

test('only a finalized closed channel stops blocking new payments', async () => {
  const { assertNoUnresolvedRecovery } = await import('../../lib/flop/inference/recovery-storage.ts');
  const wallet=encodeAddress(new Uint8Array(32).fill(9),42), channel='0x'+'99'.repeat(32);
  const genesis='0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800';
  const head='0x'+'88'.repeat(32); let state='Open'; let missing=false; let syncing=false;
  await saveRecovery(wallet,channel,'prepared',password,{wallet,channelId:channel,genesisHash:genesis});
  const api={genesisHash:{toHex:()=>genesis},rpc:{system:{health:async()=>({isSyncing:{isFalse:!syncing}})},chain:{getFinalizedHead:async()=>({toHex:()=>head}),getHeader:async()=>({hash:{toHex:()=>head}})}},at:async()=>({query:{computeChannel:{channels:async()=>missing?{isSome:false}:{isSome:true,unwrap:()=>({state:{type:state}})}}}})};
  await assert.rejects(assertNoUnresolvedRecovery(api,wallet,password),/EXISTING_CHANNEL_REQUIRES_REVIEW/);
  missing=true;await assert.rejects(assertNoUnresolvedRecovery(api,wallet,password),/EXISTING_CHANNEL_REQUIRES_REVIEW/);
  missing=false;state='Closed';syncing=true;await assert.rejects(assertNoUnresolvedRecovery(api,wallet,password),/RECOVERY_CHAIN_UNAVAILABLE/);
  syncing=false;await assert.doesNotReject(assertNoUnresolvedRecovery(api,wallet,password));
  await assert.rejects(assertNoUnresolvedRecovery(api,wallet,'wrong-password'));
});

test('recovery fees share one approval cap and uncertain calls cannot repeat', async () => {
  const { reserveRecoveryFee } = await import('../../lib/flop/inference/recovery-storage.ts');
  const wallet=encodeAddress(new Uint8Array(32).fill(10),42), channel='0x'+'77'.repeat(32), id='a'.repeat(32);
  await saveRecovery(wallet,channel,'prepared',password,{wallet,channelId:channel});
  await reserveRecoveryFee(wallet,channel,id,'100','40','0x0102',password);
  await assert.rejects(reserveRecoveryFee(wallet,channel,id,'100','40','0x0102',password),/RECOVERY_APPROVAL_ALREADY_USED/);
  const results=await Promise.allSettled([
    reserveRecoveryFee(wallet,channel,id,'100','40','0x0103',password),
    reserveRecoveryFee(wallet,channel,id,'100','40','0x0104',password),
  ]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.match(String(results.find(r=>r.status==='rejected').reason),/RECOVERY_APPROVAL_REQUIRED/);
  await assert.rejects(reserveRecoveryFee(wallet,channel,id,'200','1','0x0105',password),/RECOVERY_APPROVAL_INVALID/);
  assert.equal([...records.values()].some(v=>v.includes('0x0102')),false);
});

test('recovery history reports only decrypted records and finalized status', async () => {
  const { inspectRecoveryHistory }=await import('../../lib/flop/inference/recovery-storage.ts');
  const wallet=encodeAddress(new Uint8Array(32).fill(11),42),channel='0x'+'55'.repeat(32),genesis='0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800',head='0x'+'33'.repeat(32);
  await saveRecovery(wallet,channel,'prepared',password,{wallet,channelId:channel,genesisHash:genesis});
  await saveRecovery(wallet,channel,'verified',password,{wallet,channel,receipt:{synthetic:true}});
  const api={genesisHash:{toHex:()=>genesis},rpc:{system:{health:async()=>({isSyncing:{isFalse:true}})},chain:{getFinalizedHead:async()=>({toHex:()=>head}),getHeader:async()=>({hash:{toHex:()=>head},number:123})}},at:async()=>({query:{computeChannel:{channels:async()=>({isSome:true,unwrap:()=>({state:{type:'Closed'}})})}}})};
  const records=await inspectRecoveryHistory(api,wallet,password);
  assert.deepEqual(records,[{channelId:channel,state:'Closed',receiptSaved:true,settlementReported:false,settleTx:null,voucherVerified:false,finalizedBlock:'123',paymentReady:false}]);
  await assert.rejects(inspectRecoveryHistory(api,wallet,'wrong-password'));
});

test('saved voucher is rechecked against finalized chain events before reporting verified', async () => {
  const { inspectRecoveryHistory }=await import('../../lib/flop/inference/recovery-storage.ts');
  const wallet=encodeAddress(new Uint8Array(32).fill(12),42),channel='0x'+'44'.repeat(32),genesis='0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800',head='0x'+'33'.repeat(32),tx='0x'+'22'.repeat(32),instrument='0x9eeb574d95c5fec6786b691f65a4b78ca519c5241883113a15418f44f7f076ee';
  await saveRecovery(wallet,channel,'prepared',password,{wallet,channelId:channel,genesisHash:genesis});
  await saveRecovery(wallet,channel,'verified',password,{wallet,channel});
  await saveRecovery(wallet,channel,'terminal',password,{wallet,channel,settleTx:tx});
  await saveRecovery(wallet,channel,'voucher',password,{verified:true,channelId:channel,txHash:tx,blockNumber:500001,amountRaw:'12'});
  let units='12';
  const event=(section,method,data)=>({phase:{isApplyExtrinsic:true,asApplyExtrinsic:{toNumber:()=>0}},event:{section,method,data:{toHuman:()=>data}}});
  const api={genesisHash:{toHex:()=>genesis},rpc:{system:{health:async()=>({isSyncing:{isFalse:true}})},chain:{getFinalizedHead:async()=>({toHex:()=>head}),getHeader:async()=>({hash:{toHex:()=>head},number:500001}),getBlockHash:async()=>({toHex:()=>head}),getBlock:async()=>({block:{extrinsics:[{hash:{toHex:()=>tx},method:{section:'computeChannel',method:'settle'}}]}})}},at:async()=>({query:{computeChannel:{channels:async()=>({isSome:true,unwrap:()=>({agent:wallet,state:{type:'Closed'}})})},system:{events:async()=>[event('system','ExtrinsicSuccess',{}),event('computeChannel','Settled',{channelId:channel}),event('assets','Issued',{owner:wallet,assetId:instrument,amount:'12'}),event('ledger','Issued',{beneficiary:wallet,instrument,units})]}}})};
  assert.equal((await inspectRecoveryHistory(api,wallet,password))[0].voucherVerified,true);
  units='13';
  assert.equal((await inspectRecoveryHistory(api,wallet,password))[0].voucherVerified,false);
});
