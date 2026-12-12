import test from "node:test";
import assert from "node:assert/strict";
import {loadVerifiedSdk} from "../../lib/flop/sdk-loader.mjs";
import {
  estimateInferenceSession as check
} from "../../lib/flop/inference/session-quote.mjs";

const sdk = await loadVerifiedSdk();
const cc = sdk.computeChannel;
const arch = cc.LLAMA3_8B;

const archHash = a =>
  "0x"+Buffer.from(cc.meteringArchHash(a)).toString("hex");

const [p,g] = cc.KAT_LLAMA3_8B_SESSION[0];

const base = {
  arch,
  expectedArchHash:archHash(arch),
  promptTokens:Number(p),
  maxTokens:Number(g),
  pricePerGnRaw:"10",
  basePerTurnRaw:"100",
  capGflopsRaw:"1000000",
  blockTimeMsRaw:"6000",
  maxDurationBlocksRaw:"600",
  minEscrowRaw:"1",
};

const expected = [2060n,5166n,11436n];

for (let i=0;i<3;i++) {
  test(`0${i+1} - SDK KAT vector ${i+1}`,async () => {
    const [prompt,completion] = cc.KAT_LLAMA3_8B_SESSION[i];

    const result = await check({
      ...base,
      promptTokens:Number(prompt),
      maxTokens:Number(completion),
    });

    assert.equal(
      BigInt(result.estimatedGnRaw),
      expected[i]
    );
  });
}

test("04 - exact work cost",async () => {
  assert.equal(
    (await check(base)).estimatedWorkCostRaw,
    "20600"
  );
});

test("05 - exact tariff",async () => {
  assert.equal(
    (await check(base)).estimatedTariffRaw,
    "20700"
  );
});

test("06 - escrow covers tariff",async () => {
  assert.equal(
    (await check(base)).estimatedEscrowRaw,
    "20700"
  );
});

test("07 - signed offer minimum respected",async () => {
  assert.equal(
    (await check({
      ...base,minEscrowRaw:"50000"
    })).estimatedEscrowRaw,
    "50000"
  );
});

test("08 - cooperative cost equals escrow",async () => {
  const r = await check(base);
  assert.equal(r.cooperativeCostRaw,r.estimatedEscrowRaw);
});

test("09 - single channel",async () => {
  assert.equal((await check(base)).channels,1);
});

test("10 - immutable result",async () => {
  assert.equal(Object.isFrozen(await check(base)),true);
});

test("11 - payment remains disabled",async () => {
  assert.equal((await check(base)).paymentReady,false);
});

test("12 - estimate only",async () => {
  assert.equal((await check(base)).estimateOnly,true);
});

test("13 - no false chain verification",async () => {
  assert.equal((await check(base)).chainVerified,false);
});

test("14 - no false metering proof",async () => {
  assert.equal(
    (await check(base)).meteringProofVerified,
    false
  );
});

test("15 - no false token bound",async () => {
  assert.equal(
    (await check(base)).tokenUpperBoundVerified,
    false
  );
});

const rejected = [
  ["16 - zero price",{pricePerGnRaw:"0"},"INVALID_SESSION_QUOTE_INPUT"],
  ["17 - zero cap",{capGflopsRaw:"0"},"INVALID_SESSION_QUOTE_INPUT"],
  ["18 - zero block time",{blockTimeMsRaw:"0"},"INVALID_SESSION_QUOTE_INPUT"],
  ["19 - zero duration",{maxDurationBlocksRaw:"0"},"INVALID_SESSION_QUOTE_INPUT"],
  ["20 - zero escrow floor",{minEscrowRaw:"0"},"INVALID_SESSION_QUOTE_INPUT"],
  ["21 - zero prompt tokens",{promptTokens:0},"INVALID_SESSION_TOKEN_COUNTS"],
  ["22 - zero completion tokens",{maxTokens:0},"INVALID_SESSION_TOKEN_COUNTS"],
  ["23 - fractional tokens",{maxTokens:1.5},"INVALID_SESSION_TOKEN_COUNTS"],
  ["24 - unsafe token count",{maxTokens:Number.MAX_SAFE_INTEGER+1},"INVALID_SESSION_TOKEN_COUNTS"],
  ["25 - changed architecture hash",{expectedArchHash:"0x"+"f".repeat(64)},"SESSION_ARCH_HASH_MISMATCH"],
  ["26 - malformed architecture hash",{expectedArchHash:"0x12"},"SESSION_ARCH_HASH_MISMATCH"],
  ["27 - insufficient settlement duration",{maxDurationBlocksRaw:"1"},"SESSION_ESTIMATE_INSUFFICIENT"],
];

for (const [name,patch,error] of rejected) {
  test(name,async () => {
    await assert.rejects(
      check({...base,...patch}),
      new RegExp(error)
    );
  });
}

test("28 - calibration capacity insufficient",async () => {
  await assert.rejects(
    check({
      ...base,
      capGflopsRaw:"1",
      maxDurationBlocksRaw:"10"
    }),
    /one channel settles at most/
  );
});

test("29 - u128 tariff overflow rejected",async () => {
  await assert.rejects(
    check({
      ...base,
      pricePerGnRaw:((1n<<128n)-1n).toString()
    })
  );
});

test("30 - asynchronous input mutation isolated",async () => {
  const source = structuredClone(base);
  const pending = check(source);

  source.promptTokens = 999999;
  source.maxTokens = 999999;
  source.arch.nLayer = 1n;
  source.expectedArchHash = "0x"+"f".repeat(64);
  source.pricePerGnRaw = "999999";

  const result = await pending;

  assert.equal(result.estimatedGnRaw,"2060");
  assert.equal(result.estimatedTariffRaw,"20700");
  assert.equal(result.archHash,base.expectedArchHash);
  assert.equal(result.promptTokens,base.promptTokens);
  assert.equal(result.maxTokens,base.maxTokens);
});
