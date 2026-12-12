import test from "node:test";
import assert from "node:assert/strict";
import { encodeAddress } from "@polkadot/util-crypto";
import {
  validateInferenceApproval as check,
} from "../../lib/flop/inference/inference-approval.ts";

const NOW = 1800000000000;
const hash = n => "0x"+n.repeat(64);
const wallet = new Uint8Array(32).fill(1);
const miner = new Uint8Array(32).fill(2);

const base = {
  approvalId: hash("a"),
  genesisHash: "0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800",
  wallet: encodeAddress(wallet,42),
  miner: encodeAddress(miner,42),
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

test("01 - valid approval", () => {
  assert.deepEqual(check(base,NOW),base);
});

test("02 - immutable approval", () => {
  const result = check(base,NOW);
  assert.equal(Object.isFrozen(result),true);
  assert.throws(() => {result.escrowRaw="999";},TypeError);
});

test("03 - independent approval copy", () => {
  const input = {...base};
  const result = check(input,NOW);
  input.escrowRaw="999";
  assert.equal(result.escrowRaw,"800");
});

test("04 - wallet address normalized", () => {
  assert.equal(check({
    ...base,wallet:encodeAddress(wallet,0)
  },NOW).wallet,base.wallet);
});

test("05 - miner address normalized", () => {
  assert.equal(check({
    ...base,miner:encodeAddress(miner,2)
  },NOW).miner,base.miner);
});

test("06 - uppercase hash normalized", () => {
  assert.equal(check({
    ...base,modelHash:"0x"+"B".repeat(64)
  },NOW).modelHash,base.modelHash);
});

const rejected = [
  ["07 - wrong genesis",{genesisHash:hash("1")},"APPROVAL_WRONG_CHAIN"],
  ["08 - malformed genesis",{genesisHash:"0x12"},"INVALID_APPROVAL_HASH"],
  ["09 - invalid approval ID",{approvalId:"abc"},"INVALID_APPROVAL_HASH"],
  ["10 - invalid model hash",{modelHash:"0x12"},"INVALID_APPROVAL_HASH"],
  ["11 - invalid measured root",{measuredRoot:""},"INVALID_APPROVAL_HASH"],
  ["12 - invalid decode policy",{decodePolicyHash:null},"INVALID_APPROVAL_HASH"],
  ["13 - invalid enclave key",{enclaveKey:"abc"},"INVALID_APPROVAL_HASH"],
  ["14 - invalid identity hash",{identityHash:undefined},"INVALID_APPROVAL_HASH"],
  ["15 - negative precision",{precision:-1},"INVALID_APPROVAL_PRECISION"],
  ["16 - unknown precision",{precision:6},"INVALID_APPROVAL_PRECISION"],
  ["17 - fractional precision",{precision:1.5},"INVALID_APPROVAL_PRECISION"],
  ["18 - expired approval",{expiresAtMs:NOW},"APPROVAL_EXPIRED_OR_INVALID"],
  ["19 - future approval",{approvedAtMs:NOW+1},"APPROVAL_EXPIRED_OR_INVALID"],
  ["20 - invalid approval time",{approvedAtMs:0},"APPROVAL_EXPIRED_OR_INVALID"],
  ["21 - missing expiration",{expiresAtMs:undefined},"APPROVAL_EXPIRED_OR_INVALID"],
  ["22 - zero escrow",{escrowRaw:"0"},"INVALID_APPROVAL_BUDGET"],
  ["23 - zero budget",{approvedMaxRaw:"0"},"INVALID_APPROVAL_BUDGET"],
  ["24 - budget equals escrow",{approvedMaxRaw:"800"},"INVALID_APPROVAL_BUDGET"],
  ["25 - budget below escrow",{approvedMaxRaw:"799"},"INVALID_APPROVAL_BUDGET"],
  ["26 - zero multiplier",{approvedMultiplierRaw:"0"},"INVALID_APPROVED_FEE_LIMIT"],
  ["27 - invalid raw amount",{escrowRaw:"1.5"},"INVALID_RAW_AMOUNT"],
  ["28 - budget overflow",{approvedMaxRaw:(1n<<128n).toString()},"AMOUNT_OVERFLOW"],
];

for (const [name,patch,error] of rejected) {
  test(name, () => {
    assert.throws(
      () => check({...base,...patch},NOW),
      new RegExp(error)
    );
  });
}

test("29 - invalid wallet rejected", () => {
  assert.throws(() => check({...base,wallet:"invalid"},NOW));
});

test("30 - invalid miner rejected", () => {
  assert.throws(() => check({...base,miner:"invalid"},NOW));
});


test("31 - HTTPS endpoint accepted", () => {
  assert.equal(check(base,NOW).endpoint,"https://miner.example/");
});

test("32 - endpoint normalized", () => {
  assert.equal(check({
    ...base,endpoint:"https://miner.example"
  },NOW).endpoint,base.endpoint);
});

const extendedRejected = [
  ["33 - HTTP endpoint",{endpoint:"http://miner.example/"},"INVALID_APPROVAL_ENDPOINT"],
  ["34 - endpoint credentials",{endpoint:"https://user:pass@miner.example/"},"INVALID_APPROVAL_ENDPOINT"],
  ["35 - endpoint query",{endpoint:"https://miner.example/?a=1"},"INVALID_APPROVAL_ENDPOINT"],
  ["36 - endpoint fragment",{endpoint:"https://miner.example/#a"},"INVALID_APPROVAL_ENDPOINT"],
  ["37 - endpoint whitespace",{endpoint:" https://miner.example/"},"INVALID_APPROVAL_ENDPOINT"],
  ["38 - empty model",{model:""},"INVALID_APPROVAL_IDENTIFIER"],
  ["39 - missing registry model",{registryModel:undefined},"INVALID_APPROVAL_IDENTIFIER"],
  ["40 - empty registry version",{registryVersion:""},"INVALID_APPROVAL_IDENTIFIER"],
  ["41 - model control character",{model:"model\u0000name"},"INVALID_APPROVAL_IDENTIFIER"],
  ["42 - registry newline",{registryModel:"model\nname"},"INVALID_APPROVAL_IDENTIFIER"],
  ["43 - DEL character",{registryVersion:"v\u007f1"},"INVALID_APPROVAL_IDENTIFIER"],
  ["44 - oversized identifier",{model:"a".repeat(257)},"INVALID_APPROVAL_IDENTIFIER"],
  ["45 - identifier whitespace",{model:" model "},"INVALID_APPROVAL_IDENTIFIER"],
  ["46 - malformed prompt hash",{promptHash:"0x12"},"INVALID_APPROVAL_HASH"],
  ["47 - missing prompt hash",{promptHash:undefined},"INVALID_APPROVAL_HASH"],
  ["48 - zero tokens",{maxTokens:0},"INVALID_APPROVAL_LIMIT"],
  ["49 - fractional tokens",{maxTokens:1.5},"INVALID_APPROVAL_LIMIT"],
  ["50 - unsafe tokens",{maxTokens:Number.MAX_SAFE_INTEGER+1},"INVALID_APPROVAL_LIMIT"],
  ["51 - zero duration seconds",{maxDurationSeconds:0},"INVALID_APPROVAL_LIMIT"],
  ["52 - negative duration seconds",{maxDurationSeconds:-1},"INVALID_APPROVAL_LIMIT"],
  ["53 - zero duration blocks",{maxDurationBlocksRaw:"0"},"INVALID_APPROVAL_U64"],
  ["54 - duration overflow",{maxDurationBlocksRaw:(1n<<64n).toString()},"INVALID_APPROVAL_U64"],
  ["55 - zero price",{pricePerGnRaw:"0"},"INVALID_APPROVAL_PRICE"],
  ["56 - invalid price",{pricePerGnRaw:"1.5"},"INVALID_RAW_AMOUNT"],
  ["57 - zero offer expiry",{offerExpiryBlockRaw:"0"},"INVALID_APPROVAL_U64"],
  ["58 - offer expiry overflow",{offerExpiryBlockRaw:(1n<<64n).toString()},"INVALID_APPROVAL_U64"],
  ["59 - expired pricing",{pricingExpiresAtMs:NOW},"APPROVAL_PRICING_EXPIRED_OR_INVALID"],
  ["60 - approval exceeds pricing validity",{pricingExpiresAtMs:NOW+1},"APPROVAL_PRICING_EXPIRED_OR_INVALID"],
];

for (const [name,patch,error] of extendedRejected) {
  test(name, () => {
    assert.throws(
      () => check({...base,...patch},NOW),
      new RegExp(error)
    );
  });
}
