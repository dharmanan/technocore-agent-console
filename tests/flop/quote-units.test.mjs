import test from "node:test";
import assert from "node:assert/strict";
import {
  rawPriceToFlopDecimal as price,
  durationToBlocks as blocks,
  assertQuoteDuration as check,
} from "../../lib/flop/inference/quote-units.ts";

const MAX_U128 = (1n<<128n)-1n;
const MAX_U64 = (1n<<64n)-1n;

const prices = [
  ["01 - one atom","1","0.000000000000000001"],
  ["02 - ten atoms","10","0.00000000000000001"],
  ["03 - one FLOP","1000000000000000000","1"],
  ["04 - fractional FLOP","1500000000000000000","1.5"],
  ["05 - below one FLOP","999999999999999999","0.999999999999999999"],
  ["06 - above one FLOP","1000000000000000001","1.000000000000000001"],
  ["07 - maximum u128",MAX_U128.toString(),
    "340282366920938463463.374607431768211455"],
];

for (const [name,raw,expected] of prices) {
  test(name,() => assert.equal(price(raw),expected));
}

test("08 - zero price rejected",() => {
  assert.throws(() => price("0"),/INVALID_QUOTE_PRICE/);
});

const badPrices = [
  ["09 - negative price","-1"],
  ["10 - fractional raw price","1.5"],
  ["11 - scientific notation","1e18"],
  ["12 - numeric input",100],
  ["13 - u128 overflow",(MAX_U128+1n).toString()],
];

for (const [name,value] of badPrices) {
  test(name,() => assert.throws(() => price(value)));
}

const durations = [
  ["14 - exact block conversion",600,"6000",100n],
  ["15 - fractional block rounds up",601,"6000",101n],
  ["16 - minimum one block",1,"6000",1n],
  ["17 - one second block time",600,"1000",600n],
  ["18 - fractional second block time",3,"2500",2n],
  ["19 - one millisecond blocks",1,"1",1000n],
];

for (const [name,seconds,ms,expected] of durations) {
  test(name,() => assert.equal(blocks(seconds,ms),expected));
}

const badDurations = [
  ["20 - zero duration",0,"6000","INVALID_QUOTE_DURATION"],
  ["21 - negative duration",-1,"6000","INVALID_QUOTE_DURATION"],
  ["22 - fractional duration",1.5,"6000","INVALID_QUOTE_DURATION"],
  ["23 - unsafe duration",Number.MAX_SAFE_INTEGER+1,"6000","INVALID_QUOTE_DURATION"],
  ["24 - zero block time",600,"0","INVALID_QUOTE_BLOCK_TIME"],
  ["25 - block time overflow",600,(MAX_U64+1n).toString(),"INVALID_QUOTE_BLOCK_TIME"],
];

for (const [name,seconds,ms,error] of badDurations) {
  test(name,() => {
    assert.throws(
      () => blocks(seconds,ms),
      new RegExp(error)
    );
  });
}

test("26 - approved duration accepted",() => {
  const result = check(600,"6000","100");
  assert.equal(result.durationChecksPassed,true);
  assert.equal(result.durationBlocksRaw,"100");
});

test("27 - increased approved blocks rejected",() => {
  assert.throws(
    () => check(600,"6000","101"),
    /QUOTE_DURATION_MISMATCH/
  );
});

test("28 - reduced approved blocks rejected",() => {
  assert.throws(
    () => check(600,"6000","99"),
    /QUOTE_DURATION_MISMATCH/
  );
});

test("29 - payment remains disabled",() => {
  assert.equal(check(600,"6000","100").paymentReady,false);
});

test("30 - immutable duration result",() => {
  assert.equal(
    Object.isFrozen(check(600,"6000","100")),
    true
  );
});
