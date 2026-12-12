import test from "node:test";
import assert from "node:assert/strict";
import { encodeAddress } from "@polkadot/util-crypto";
import { assertApprovedForceOpen as check } from "../../lib/flop/inference/force-open-guard.ts";

const NOW = 1800000000000;
const hash = n => "0x"+n.repeat(64);
const bytes = n => new Uint8Array(32).fill(n);
const address = n => encodeAddress(bytes(n),42);
const DURATION = 600n;

const approval = {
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
  approvedMultiplierRaw: "1000000000000000000",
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

const sla = {
  max_turns: 1,
  max_duration: DURATION,
  reattest_every: 1,
};

const args = [
  approval.miner,
  bytes(0xbb),
  bytes(0xcc),
  bytes(0xdd),
  1,
  bytes(0xaa),
  sla,
  800n,
  123n,
];

const run = (a=args,d=DURATION,m="forceOpen",p=approval) =>
  check(p,m,a,d,NOW);

test("01 - approved force-open accepted", () => {
  const result = run();
  assert.equal(result.openChecksPassed,true);
  assert.equal(result.escrowRaw,"800");
  assert.equal(result.nonce,"123");
});

test("02 - payment remains disabled", () => {
  assert.equal(run().paymentReady,false);
});

test("03 - immutable result", () => {
  assert.equal(Object.isFrozen(run()),true);
});

test("04 - agent key captured", () => {
  assert.equal(run().agentKey,hash("a"));
});

test("05 - alternate SS58 prefix accepted", () => {
  const a = [...args];
  a[0] = encodeAddress(bytes(2),0);
  assert.equal(run(a).miner,approval.miner);
});

test("06 - offer method rejected", () => {
  assert.throws(
    () => run(args,DURATION,"openChannelWithOffer"),
    /UNAPPROVED_OPEN_METHOD/
  );
});

test("07 - missing argument rejected", () => {
  assert.throws(
    () => run(args.slice(0,8)),
    /UNAPPROVED_OPEN_METHOD/
  );
});

test("08 - extra argument rejected", () => {
  assert.throws(
    () => run([...args,1]),
    /UNAPPROVED_OPEN_METHOD/
  );
});

const rejected = [
  ["09 - changed miner",0,address(3),"OPEN_MINER_MISMATCH"],
  ["10 - changed model",1,bytes(1),"OPEN_MODEL_MISMATCH"],
  ["11 - changed measured root",2,bytes(1),"OPEN_MODEL_MISMATCH"],
  ["12 - changed decode policy",3,bytes(1),"OPEN_MODEL_MISMATCH"],
  ["13 - changed precision",4,2,"OPEN_MODEL_MISMATCH"],
  ["14 - short model hash",1,new Uint8Array(31),"INVALID_OPEN_BYTES"],
  ["15 - short agent key",5,new Uint8Array(31),"INVALID_OPEN_BYTES"],
  ["16 - string agent key",5,hash("a"),"INVALID_OPEN_BYTES"],
  ["17 - increased escrow",7,801n,"OPEN_ESCROW_MISMATCH"],
  ["18 - reduced escrow",7,799n,"OPEN_ESCROW_MISMATCH"],
  ["19 - string escrow",7,"800","OPEN_ESCROW_MISMATCH"],
  ["20 - negative nonce",8,-1n,"INVALID_OPEN_NONCE"],
  ["21 - nonce overflow",8,1n<<64n,"INVALID_OPEN_NONCE"],
  ["22 - numeric nonce",8,123,"INVALID_OPEN_NONCE"],
  ["23 - extra turn",6,{...sla,max_turns:2},"OPEN_SLA_MISMATCH"],
  ["24 - changed reattestation",6,{...sla,reattest_every:0},"OPEN_SLA_MISMATCH"],
  ["25 - changed duration",6,{...sla,max_duration:601n},"OPEN_SLA_MISMATCH"],
  ["26 - extra SLA field",6,{...sla,extra:1},"OPEN_SLA_MISMATCH"],
  ["27 - missing SLA",6,null,"INVALID_OPEN_SLA"],
];

for (const [name,index,value,error] of rejected) {
  test(name, () => {
    const a = [...args];
    a[index] = value;
    assert.throws(() => run(a),new RegExp(error));
  });
}

test("28 - zero approved duration rejected", () => {
  assert.throws(
    () => run(args,0n),
    /INVALID_APPROVED_DURATION/
  );
});

test("29 - duration overflow rejected", () => {
  assert.throws(
    () => run(args,1n<<64n),
    /INVALID_APPROVED_DURATION/
  );
});

test("30 - expired approval rejected", () => {
  assert.throws(
    () => run(args,DURATION,"forceOpen",{
      ...approval,expiresAtMs:NOW
    }),
    /APPROVAL_EXPIRED_OR_INVALID/
  );
});

test("31 - substituted approved duration rejected", () => {
  const a = [...args];
  a[6] = {...sla,max_duration:601n};
  assert.throws(
    () => run(a,601n),
    /OPEN_APPROVED_DURATION_MISMATCH/
  );
});

test("32 - reduced approved duration rejected", () => {
  const a = [...args];
  a[6] = {...sla,max_duration:599n};
  assert.throws(
    () => run(a,599n),
    /OPEN_APPROVED_DURATION_MISMATCH/
  );
});
