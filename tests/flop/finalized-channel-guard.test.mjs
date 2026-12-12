import test from "node:test";
import assert from "node:assert/strict";
import { encodeAddress } from "@polkadot/util-crypto";
import { assertFinalizedChannel as check } from "../../lib/flop/inference/finalized-channel-guard.ts";

const hash = n => "0x"+n.repeat(64);
const bytes = n => new Uint8Array(32).fill(n);
const address = n => encodeAddress(bytes(n),42);

const approval = {
  approvalId:hash("a"),
  genesisHash:"0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800",
  wallet:address(1),
  miner:address(2),
  modelHash:hash("b"),
  measuredRoot:hash("c"),
  decodePolicyHash:hash("d"),
  enclaveKey:hash("e"),
  identityHash:hash("f"),
  precision:1,
  escrowRaw:"800",
  approvedMaxRaw:"900",
  approvedMultiplierRaw:"50000000000000000000",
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
  approvedAtMs:1800000000000,
  expiresAtMs:1800000010000,
};

const open = {
  ...approval,
  agentKey:hash("a"),
  nonce:"123",
  maxDuration:"600",
  maxTurns:1,
  reattestEvery:1,
  openChecksPassed:true,
  minerSignatureVerified:true,
  agentSignatureVerified:true,
  paymentReady:false,
};

test("unverified signed opening is rejected", () => {
  assert.throws(() => check(approval, {...open, minerSignatureVerified:false}, channel, 1100n, "10"), /CHANNEL_OPEN_UNVERIFIED/);
  assert.throws(() => check(approval, {...open, agentSignatureVerified:false}, channel, 1100n, "10"), /CHANNEL_OPEN_UNVERIFIED/);
});

const channel = {
  state:"Open",
  miner:approval.miner,
  agentKey:bytes(0xaa),
  enclaveKey:bytes(0xee),
  modelHash:bytes(0xbb),
  measuredRoot:bytes(0xcc),
  decodePolicyHash:bytes(0xdd),
  precision:1,
  escrow:800n,
  openedAt:1000n,
  maxDuration:600n,
  pricePerGn:10n,
};

const run = (c=channel,b=1100n,p="10",a=approval,o=open) =>
  check(a,o,c,b,p);

test("01 - valid finalized channel", () => {
  assert.equal(run().channelChecksPassed,true);
  assert.equal(run().remainingBlocks,"500");
});

test("02 - payment remains disabled", () => {
  assert.equal(run().paymentReady,false);
});

test("03 - immutable result", () => {
  assert.equal(Object.isFrozen(run()),true);
});

test("04 - alternate miner prefix accepted", () => {
  assert.equal(run({
    ...channel,miner:encodeAddress(bytes(2),0)
  }).miner,approval.miner);
});

const rejected = [
  ["05 - pending acknowledgement",{state:"PendingAck"},"CHANNEL_NOT_OPEN"],
  ["06 - closed channel",{state:"Closed"},"CHANNEL_NOT_OPEN"],
  ["07 - changed miner",{miner:address(3)},"CHANNEL_ACCOUNT_MISMATCH"],
  ["08 - changed agent key",{agentKey:bytes(1)},"CHANNEL_ACCOUNT_MISMATCH"],
  ["09 - changed enclave",{enclaveKey:bytes(1)},"CHANNEL_ENCLAVE_MISMATCH"],
  ["10 - malformed enclave",{enclaveKey:new Uint8Array(31)},"INVALID_CHANNEL_BYTES"],
  ["11 - changed model",{modelHash:bytes(1)},"CHANNEL_MODEL_MISMATCH"],
  ["12 - changed root",{measuredRoot:bytes(1)},"CHANNEL_MODEL_MISMATCH"],
  ["13 - changed policy",{decodePolicyHash:bytes(1)},"CHANNEL_MODEL_MISMATCH"],
  ["14 - changed precision",{precision:2},"CHANNEL_MODEL_MISMATCH"],
  ["15 - increased escrow",{escrow:801n},"CHANNEL_ESCROW_MISMATCH"],
  ["16 - reduced escrow",{escrow:799n},"CHANNEL_ESCROW_MISMATCH"],
  ["17 - increased duration",{maxDuration:601n},"CHANNEL_DURATION_MISMATCH"],
  ["18 - zero duration",{maxDuration:0n},"CHANNEL_DURATION_MISMATCH"],
  ["19 - invalid opening block",{openedAt:0n},"CHANNEL_LIFETIME_INVALID"],
  ["20 - future opening block",{openedAt:1101n},"CHANNEL_LIFETIME_INVALID"],
  ["21 - increased price",{pricePerGn:11n},"CHANNEL_PRICE_MISMATCH"],
  ["22 - reduced price",{pricePerGn:9n},"CHANNEL_PRICE_MISMATCH"],
  ["23 - zero price",{pricePerGn:0n},"CHANNEL_PRICE_MISMATCH"],
];

for (const [name,patch,error] of rejected) {
  test(name, () => {
    assert.throws(
      () => run({...channel,...patch}),
      new RegExp(error)
    );
  });
}

test("24 - expired channel rejected", () => {
  assert.throws(
    () => run(channel,1600n),
    /CHANNEL_LIFETIME_INVALID/
  );
});

test("25 - final usable block accepted", () => {
  assert.equal(run(channel,1599n).remainingBlocks,"1");
});

test("26 - zero approved price rejected", () => {
  assert.throws(
    () => run(channel,1100n,"0"),
    /CHANNEL_APPROVED_PRICE_MISMATCH/
  );
});

test("27 - invalid approved price rejected", () => {
  assert.throws(
    () => run(channel,1100n,"1.5"),
    /CHANNEL_APPROVED_PRICE_MISMATCH/
  );
});

test("28 - different approval rejected", () => {
  assert.throws(
    () => run(channel,1100n,"10",{
      ...approval,approvalId:hash("1")
    }),
    /CHANNEL_APPROVAL_MISMATCH/
  );
});

test("29 - changed approved wallet rejected", () => {
  assert.throws(
    () => run(channel,1100n,"10",{
      ...approval,wallet:address(3)
    }),
    /CHANNEL_APPROVAL_MISMATCH/
  );
});

test("30 - changed approved escrow rejected", () => {
  assert.throws(
    () => run(channel,1100n,"10",{
      ...approval,escrowRaw:"801"
    }),
    /CHANNEL_APPROVAL_MISMATCH/
  );
});

test("31 - substituted approved price rejected", () => {
  assert.throws(
    () => run({...channel,pricePerGn:11n},1100n,"11"),
    /CHANNEL_APPROVED_PRICE_MISMATCH/
  );
});

test("32 - substituted approved duration rejected", () => {
  assert.throws(
    () => run(
      {...channel,maxDuration:601n},
      1100n,"10",approval,
      {...open,maxDuration:"601"}
    ),
    /CHANNEL_APPROVED_DURATION_MISMATCH/
  );
});
