import test from "node:test";
import assert from "node:assert/strict";
import { decodeAddress, encodeAddress } from "@polkadot/util-crypto";
import { hexToU8a, u8aToHex } from "@polkadot/util";
import { loadVerifiedSdk } from "../../lib/flop/sdk-loader.mjs";
import { assertPreparedIntent as check } from "../../lib/flop/inference/prepared-intent-guard.ts";

const sdk = await loadVerifiedSdk();
const crypto = sdk.computeChannel;

const hash = n => "0x"+n.repeat(64);
const address = n => encodeAddress(new Uint8Array(32).fill(n),42);

const genesis = "0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800";

const seed = hash("1");
const agentKey = u8aToHex(
  crypto.SessionKey.fromSeed(hexToU8a(seed)).publicKey
);

const open = Object.freeze({
  approvalId:hash("a"),
  genesisHash:genesis,
  wallet:address(1),
  miner:address(2),
  model:"synthetic-test-model",
  registryModel:"synthetic-registry",
  registryVersion:"1",
  modelHash:hash("b"),
  measuredRoot:hash("c"),
  decodePolicyHash:hash("d"),
  precision:1,
  agentKey,
  escrowRaw:"800",
  nonce:"123",
  maxDuration:"600",
  maxTurns:1,
  reattestEvery:1,
  openChecksPassed:true,
  paymentReady:false,
});

const channelId = u8aToHex(crypto.channelIdV1(
  hexToU8a(genesis),
  decodeAddress(open.wallet),
  decodeAddress(open.miner),
  123n
));

const base = {
  version:1,
  genesisHash:genesis,
  agent:open.wallet,
  miner:open.miner,
  model:"synthetic-test-model",
  registryModel:"synthetic-registry",
  registryVersion:"1",
  channelId,
  sessionSeed:seed,
  nonce:"123",
  escrow:"800",
  maxDuration:"600",
  modelHash:open.modelHash,
  measuredRoot:open.measuredRoot,
  decodePolicyHash:open.decodePolicyHash,
  precision:1,
};

test("01 - valid prepared intent accepted", () => {
  const result = check(base,open,crypto);
  assert.equal(result.preparedChecksPassed,true);
  assert.equal(result.channelId,channelId);
});

test("02 - payment remains disabled", () => {
  assert.equal(check(base,open,crypto).paymentReady,false);
});

test("03 - result immutable", () => {
  assert.equal(Object.isFrozen(check(base,open,crypto)),true);
});

test("04 - seed excluded from result", () => {
  const result = check(base,open,crypto);
  assert.equal("sessionSeed" in result,false);
  assert.equal(JSON.stringify(result).includes(seed),false);
});

test("05 - alternate wallet prefix accepted", () => {
  const result = check({
    ...base,agent:encodeAddress(decodeAddress(base.agent),0)
  },open,crypto);
  assert.equal(result.wallet,open.wallet);
});

const rejected = [
  ["06 - wrong version",{version:2},"INVALID_PREPARED_VERSION"],
  ["07 - wrong genesis",{genesisHash:hash("2")},"PREPARED_ACCOUNT_OR_CHAIN_MISMATCH"],
  ["08 - changed wallet",{agent:address(3)},"PREPARED_ACCOUNT_OR_CHAIN_MISMATCH"],
  ["09 - changed miner",{miner:address(3)},"PREPARED_ACCOUNT_OR_CHAIN_MISMATCH"],
  ["10 - changed model",{modelHash:hash("2")},"PREPARED_MODEL_MISMATCH"],
  ["11 - changed measured root",{measuredRoot:hash("2")},"PREPARED_MODEL_MISMATCH"],
  ["12 - changed decode policy",{decodePolicyHash:hash("2")},"PREPARED_MODEL_MISMATCH"],
  ["13 - changed precision",{precision:2},"PREPARED_MODEL_MISMATCH"],
  ["14 - changed escrow",{escrow:"801"},"PREPARED_OPEN_MISMATCH"],
  ["15 - changed nonce",{nonce:"124"},"PREPARED_OPEN_MISMATCH"],
  ["16 - changed duration",{maxDuration:"601"},"PREPARED_OPEN_MISMATCH"],
  ["17 - changed seed",{sessionSeed:hash("2")},"PREPARED_SESSION_KEY_MISMATCH"],
  ["18 - malformed seed",{sessionSeed:"0x12"},"INVALID_PREPARED_HASH"],
  ["19 - missing seed",{sessionSeed:undefined},"INVALID_PREPARED_HASH"],
  ["20 - changed channel ID",{channelId:hash("2")},"PREPARED_CHANNEL_ID_MISMATCH"],
  ["21 - malformed channel ID",{channelId:"0x12"},"INVALID_PREPARED_HASH"],
  ["22 - noncanonical escrow",{escrow:"0800"},"PREPARED_OPEN_MISMATCH"],
];

for (const [name,patch,error] of rejected) {
  test(name, () => {
    assert.throws(
      () => check({...base,...patch},open,crypto),
      new RegExp(error)
    );
  });
}

test("23 - mismatched opening agent key rejected", () => {
  assert.throws(
    () => check(base,{...open,agentKey:hash("3")},crypto),
    /PREPARED_SESSION_KEY_MISMATCH/
  );
});

test("24 - approval identity preserved", () => {
  assert.equal(
    check(base,open,crypto).approvalId,open.approvalId
  );
});

test("25 - cryptographic failure blocks validation", () => {
  const broken = {
    ...crypto,
    channelIdV1() {throw new Error("CRYPTO_FAILED");}
  };
  assert.throws(
    () => check(base,open,broken),
    /CRYPTO_FAILED/
  );
});

test("26 - approved model preserved", () => {
  const result = check(base,open,crypto);
  assert.equal(result.model,open.model);
  assert.equal(result.registryModel,open.registryModel);
  assert.equal(result.registryVersion,open.registryVersion);
});

const registryRejected = [
  ["27 - changed model",{model:"other-model"}],
  ["28 - changed registry model",{registryModel:"other-registry"}],
  ["29 - changed registry version",{registryVersion:"2"}],
  ["30 - missing model",{model:undefined}],
  ["31 - missing registry version",{registryVersion:undefined}],
];

for (const [name,patch] of registryRejected) {
  test(name, () => {
    assert.throws(
      () => check({...base,...patch},open,crypto),
      /PREPARED_REGISTRY_IDENTITY_MISMATCH/
    );
  });
}

test("32 - missing approved registry rejected", () => {
  assert.throws(
    () => check(
      base,
      {...open,registryModel:undefined},
      crypto
    ),
    /PREPARED_REGISTRY_IDENTITY_MISMATCH/
  );
});
