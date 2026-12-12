import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { encodeAddress } from "@polkadot/util-crypto";
import {
  hashInferencePrompt as hashPrompt,
  assertApprovedRequest as check,
} from "../../lib/flop/inference/request-guard.ts";

const hash = n => "0x"+n.repeat(64);
const address = n => encodeAddress(new Uint8Array(32).fill(n),42);
const PROMPT = "Synthetic inference test";
const NOW = 1800000000000;

const expectedHash = prompt =>
  "0x"+createHash("sha256").update(prompt,"utf8").digest("hex");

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
  endpoint:"https://miner.example/",
  model:"synthetic-test-model",
  registryModel:"synthetic-registry",
  registryVersion:"1",
  promptHash:expectedHash(PROMPT),
  maxTokens:256,
  maxDurationSeconds:600,
  maxDurationBlocksRaw:"600",
  pricePerGnRaw:"10",
  offerNonceRaw: "123",
  offerMessageHash: hash("8"),
  offerExpiryBlockRaw:"2000000",
  pricingExpiresAtMs:NOW+60000,
  approvedAtMs:NOW-1000,
  expiresAtMs:NOW+10000,
};

const request = {
  endpoint:approval.endpoint,
  model:approval.model,
  prompt:PROMPT,
  maxTokens:256,
  maxDurationSeconds:600,
  maxFlop:800n,
  maxFeeMultiplierRaw: 50n * 10n ** 18n,
  via:"offer",
};

function clock(t) {
  const original = Date.now;
  Date.now = () => NOW;
  t.after(() => {Date.now = original;});
}

test("01 - approved request accepted",async t => {
  clock(t);
  assert.equal(
    (await check(approval,request)).requestChecksPassed,true
  );
});

test("02 - payment remains disabled",async t => {
  clock(t);
  assert.equal((await check(approval,request)).paymentReady,false);
});

test("03 - immutable result",async t => {
  clock(t);
  assert.equal(Object.isFrozen(await check(approval,request)),true);
});

test("04 - prompt excluded from result",async t => {
  clock(t);
  const result = await check(approval,request);
  assert.equal("prompt" in result,false);
  assert.equal(JSON.stringify(result).includes(PROMPT),false);
});

test("05 - independent SHA256 comparison",async () => {
  assert.equal(await hashPrompt(PROMPT),expectedHash(PROMPT));
});

test("06 - Unicode prompt hash",async () => {
  const text = "Türkçe inference testi";
  assert.equal(await hashPrompt(text),expectedHash(text));
});

test("07 - whitespace changes hash",async () => {
  assert.notEqual(await hashPrompt(PROMPT+" "),await hashPrompt(PROMPT));
});

const rejected = [
  ["08 - changed endpoint",{endpoint:"https://other.example/"},"REQUEST_ENDPOINT_MISMATCH"],
  ["09 - changed endpoint path",{endpoint:"https://miner.example/other"},"REQUEST_ENDPOINT_MISMATCH"],
  ["10 - changed model",{model:"other-model"},"REQUEST_MODEL_MISMATCH"],
  ["11 - increased tokens",{maxTokens:257},"REQUEST_TOKEN_LIMIT_MISMATCH"],
  ["12 - reduced tokens",{maxTokens:255},"REQUEST_TOKEN_LIMIT_MISMATCH"],
  ["13 - increased duration",{maxDurationSeconds:601},"REQUEST_DURATION_MISMATCH"],
  ["14 - reduced duration",{maxDurationSeconds:599},"REQUEST_DURATION_MISMATCH"],
  ["15 - increased escrow",{maxFlop:801n},"REQUEST_ESCROW_MISMATCH"],
  ["16 - reduced escrow",{maxFlop:799n},"REQUEST_ESCROW_MISMATCH"],
  ["17 - string escrow",{maxFlop:"800"},"REQUEST_ESCROW_MISMATCH"],
  ["18 - automatic method",{via:"auto"},"REQUEST_METHOD_MISMATCH"],
  ["19 - force method",{via:"force"},"REQUEST_METHOD_MISMATCH"],
  ["20 - changed prompt",{prompt:"Other prompt"},"REQUEST_PROMPT_MISMATCH"],
  ["21 - changed whitespace",{prompt:PROMPT+" "},"REQUEST_PROMPT_MISMATCH"],
  ["22 - empty prompt",{prompt:""},"INVALID_INFERENCE_PROMPT"],
  ["23 - whitespace only prompt",{prompt:"   "},"INVALID_INFERENCE_PROMPT"],
];

for (const [name,patch,error] of rejected) {
  test(name,async t => {
    clock(t);
    await assert.rejects(
      check(approval,{...request,...patch}),
      new RegExp(error)
    );
  });
}

test("24 - expired approval rejected",async t => {
  clock(t);
  await assert.rejects(
    check({...approval,expiresAtMs:NOW},request),
    /APPROVAL_EXPIRED_OR_INVALID/
  );
});

test("25 - expiry during hashing rejected",async t => {
  clock(t);
  let calls = 0;
  Date.now = () => ++calls === 1 ? NOW : NOW+20000;
  await assert.rejects(
    check(approval,request),
    /APPROVAL_EXPIRED_OR_INVALID/
  );
});
