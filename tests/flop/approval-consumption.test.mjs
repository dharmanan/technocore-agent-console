import test from "node:test";
import assert from "node:assert/strict";
import { encodeAddress } from "@polkadot/util-crypto";
import { consumeInferenceApproval as consume } from "../../lib/flop/inference/approval-consumption.ts";

const NOW = 1800000000000;
const hash = n => "0x"+n.repeat(64);
const address = n => encodeAddress(new Uint8Array(32).fill(n),42);

const base = {
  approvalId: hash("a"),
  genesisHash: "0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800",
  wallet: address(1),
  miner: address(2),
  modelHash: hash("b"),
  precision: 1,
  measuredRoot: hash("c"),
  decodePolicyHash: hash("d"),
  enclaveKey: hash("e"),
  identityHash: hash("f"),
  escrowRaw: "800",
  approvedMaxRaw: "900",
  approvedMultiplierRaw: "50000000000000000000",
  endpoint: "https://miner.example/",
  model: "synthetic-test-model",
  registryModel: "synthetic-registry",
  registryVersion: "1",
  promptHash: hash("9"),
  maxTokens: 256,
  maxDurationSeconds: 600,
  maxDurationBlocksRaw: "600",
  pricePerGnRaw: "10",
  offerNonceRaw: "123",
  offerMessageHash: hash("8"),
  offerExpiryBlockRaw: "2000000",
  pricingExpiresAtMs: 1800000060000,
  approvedAtMs: NOW-1000,
  expiresAtMs: NOW+10000,
};

function setup(t) {
  const data = new Map();
  const storage = {
    getItem: k => data.get(k) ?? null,
    setItem: (k,v) => data.set(k,v),
  };
  const queues = new Map();

  const locks = {
    request(key,fn) {
      const next = (queues.get(key) ?? Promise.resolve()).then(fn);
      queues.set(key,next.catch(() => {}));
      return next;
    }
  };

  const originals = ["window","navigator"].map(k =>
    [k,Object.getOwnPropertyDescriptor(globalThis,k)]
  );

  Object.defineProperty(globalThis,"window",{
    configurable:true,value:{localStorage:storage}
  });

  Object.defineProperty(globalThis,"navigator",{
    configurable:true,value:{locks}
  });

  const originalNow = Date.now;
  Date.now = () => NOW;

  t.after(() => {
    Date.now = originalNow;
    for (const [k,d] of originals) {
      if (d) Object.defineProperty(globalThis,k,d);
      else delete globalThis[k];
    }
  });

  return {data,storage,locks};
}

test("01 - valid approval consumed",async t => {
  const {data} = setup(t);
  const result = await consume(base);
  assert.equal(result.approvalId,base.approvalId);
  assert.equal(data.size,1);
});

test("02 - consumed approval immutable",async t => {
  setup(t);
  assert.equal(Object.isFrozen(await consume(base)),true);
});

test("03 - repeated approval rejected",async t => {
  setup(t);
  await consume(base);
  await assert.rejects(consume(base),/APPROVAL_ALREADY_CONSUMED/);
});

test("04 - concurrent approval consumed once",async t => {
  setup(t);
  const results = await Promise.allSettled([
    consume(base),consume(base),consume(base)
  ]);
  assert.equal(results.filter(r=>r.status==="fulfilled").length,1);
  assert.equal(results.filter(r=>r.status==="rejected").length,2);
});

test("05 - distinct approvals accepted",async t => {
  const {data} = setup(t);
  await consume(base);
  await consume({...base,approvalId:hash("1")});
  assert.equal(data.size,2);
});

test("06 - missing locks rejected",async t => {
  setup(t);
  Object.defineProperty(globalThis,"navigator",{
    configurable:true,value:{}
  });
  await assert.rejects(consume(base),/APPROVAL_LOCK_UNAVAILABLE/);
});

test("07 - storage write failure rejected",async t => {
  const {storage} = setup(t);
  storage.setItem = () => {throw new Error("WRITE_FAILED");};
  await assert.rejects(consume(base),/WRITE_FAILED/);
});

test("08 - missing persistence rejected",async t => {
  const {storage} = setup(t);
  storage.setItem = () => {};
  await assert.rejects(consume(base),/APPROVAL_PERSISTENCE_FAILED/);
});

test("09 - storage read failure rejected",async t => {
  const {storage} = setup(t);
  storage.getItem = () => {throw new Error("READ_FAILED");};
  await assert.rejects(consume(base),/READ_FAILED/);
});

test("10 - expired approval rejected",async t => {
  const {data} = setup(t);
  await assert.rejects(
    consume({...base,expiresAtMs:NOW}),
    /APPROVAL_EXPIRED_OR_INVALID/
  );
  assert.equal(data.size,0);
});

test("11 - expiry while waiting for lock rejected",async t => {
  const {locks,data} = setup(t);
  locks.request = async (_,fn) => {
    Date.now = () => NOW+20000;
    return fn();
  };
  await assert.rejects(consume(base),/APPROVAL_EXPIRED_OR_INVALID/);
  assert.equal(data.size,0);
});

test("12 - changed budget cannot reuse approval",async t => {
  setup(t);
  await consume(base);
  await assert.rejects(
    consume({...base,approvedMaxRaw:"999"}),
    /APPROVAL_ALREADY_CONSUMED/
  );
});

test("13 - changed miner cannot reuse approval",async t => {
  setup(t);
  await consume(base);
  await assert.rejects(
    consume({...base,miner:address(3)}),
    /APPROVAL_ALREADY_CONSUMED/
  );
});

test("14 - invalid chain leaves no consumption record",async t => {
  const {data} = setup(t);
  await assert.rejects(
    consume({...base,genesisHash:hash("1")}),
    /APPROVAL_WRONG_CHAIN/
  );
  assert.equal(data.size,0);
});

test("15 - lock failure rejected",async t => {
  const {locks,data} = setup(t);
  locks.request = async () => {throw new Error("LOCK_FAILED");};
  await assert.rejects(consume(base),/LOCK_FAILED/);
  assert.equal(data.size,0);
});
