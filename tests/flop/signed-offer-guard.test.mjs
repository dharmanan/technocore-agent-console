import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {encodeAddress} from "@polkadot/util-crypto";
import {loadVerifiedSdk} from "../../lib/flop/sdk-loader.mjs";
import {
  assertApprovedSignedOffer as check
} from "../../lib/flop/inference/signed-offer-guard.mjs";

const sdk = await loadVerifiedSdk();
const cc = sdk.computeChannel;

const NOW = 1800000000000;
const GENESIS =
  "0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800";

const genesis = Buffer.from(GENESIS.slice(2),"hex");
const bytes = n => new Uint8Array(32).fill(n);
const hex = value => "0x"+Buffer.from(value).toString("hex");
const hash = n => "0x"+n.repeat(64);

const key = cc.SessionKey.fromSeed(bytes(7));

const offer = {
  miner:encodeAddress(key.publicKey,42),
  modelHash:bytes(0xbb),
  precision:1,
  enclaveKey:bytes(0xee),
  minEscrow:500n,
  maxTurns:1,
  maxDuration:600n,
  reattestEvery:1,
  capacityHint:1,
  expiry:2000000n,
  nonce:123n,
};

const sign = (terms,chain=genesis) =>
  cc.signSessionOffer(chain,terms,key);

const messageHash = terms =>
  "0x"+createHash("sha256")
    .update(sdk.sessionOfferMessage(genesis,terms))
    .digest("hex");

const signed = sign(offer);

const approval = {
  approvalId:hash("a"),
  genesisHash:GENESIS,
  wallet:encodeAddress(bytes(1),42),
  miner:offer.miner,
  modelHash:hex(offer.modelHash),
  precision:offer.precision,
  measuredRoot:hash("c"),
  decodePolicyHash:hash("d"),
  enclaveKey:hex(offer.enclaveKey),
  identityHash:hash("f"),
  escrowRaw:"800",
  approvedMaxRaw:"900",
  approvedMultiplierRaw:"50000000000000000000",
  endpoint:"https://miner.example/",
  model:"synthetic-test-model",
  registryModel:"synthetic-registry",
  registryVersion:"1",
  promptHash:hash("9"),
  maxTokens:256,
  maxDurationSeconds:600,
  maxDurationBlocksRaw:"600",
  pricePerGnRaw:"10",
  offerNonceRaw:"123",
  offerMessageHash:messageHash(offer),
  offerExpiryBlockRaw:"2000000",
  pricingExpiresAtMs:NOW+60000,
  approvedAtMs:NOW-1000,
  expiresAtMs:NOW+10000,
};

const network = {
  genesisHash:GENESIS,
  genesisVerified:true,
  syncing:false,
  finalizedHash:hash("1"),
  finalizedBlock:1999900,
  checkedAtMs:NOW-1000,
  specVersion:1014049,
  decimals:18,
};

function clock(t) {
  const original = Date.now;
  Date.now = () => NOW;
  t.after(() => {Date.now = original;});
}

const accepted = [
  ["01 - genuine SDK signature","signatureVerified",true],
  ["02 - offer checks passed","offerChecksPassed",true],
  ["03 - payment remains disabled","paymentReady",false],
  ["04 - nonce usage not falsely verified","nonceUsageVerified",false],
  ["05 - fee profile not falsely verified","feeProfileVerified",false],
  ["06 - remaining offer lifetime","remainingOfferBlocksRaw","100"],
  ["07 - signed escrow floor","minEscrowRaw","500"],
  ["08 - approval message hash","offerMessageHash",approval.offerMessageHash],
];

for (const [name,field,expected] of accepted) {
  test(name,async t => {
    clock(t);
    assert.equal(
      (await check(approval,signed,network))[field],
      expected
    );
  });
}

test("09 - immutable result",async t => {
  clock(t);
  assert.equal(
    Object.isFrozen(await check(approval,signed,network)),
    true
  );
});

const rejected = [
  ["10 - different miner",{miner:encodeAddress(bytes(2),42)},"OFFER_MINER_MISMATCH"],
  ["11 - changed model",{modelHash:bytes(2)},"OFFER_MODEL_MISMATCH"],
  ["12 - changed precision",{precision:2},"OFFER_MODEL_MISMATCH"],
  ["13 - changed enclave",{enclaveKey:bytes(2)},"OFFER_ENCLAVE_MISMATCH"],
  ["14 - changed nonce",{nonce:124n},"OFFER_NONCE_MISMATCH"],
  ["15 - changed expiry",{expiry:2000001n},"OFFER_EXPIRY_MISMATCH"],
  ["16 - excessive minimum escrow",{minEscrow:801n},"OFFER_ESCROW_INSUFFICIENT"],
  ["17 - zero minimum escrow",{minEscrow:0n},"OFFER_ESCROW_INSUFFICIENT"],
  ["18 - insufficient duration",{maxDuration:599n},"OFFER_DURATION_INSUFFICIENT"],
  ["19 - zero turns",{maxTurns:0},"OFFER_INVALID_SLA"],
  ["20 - changed reattestation",{reattestEvery:2},"OFFER_INVALID_SLA"],
  ["21 - forward terms rejected",{forward:{}},"OFFER_SPOT_TERMS_REQUIRED"],
];

for (const [name,patch,error] of rejected) {
  test(name,async t => {
    clock(t);
    await assert.rejects(
      check(
        approval,
        {...signed,offer:{...offer,...patch}},
        network
      ),
      new RegExp(error)
    );
  });
}

test("22 - malformed signature",async t => {
  clock(t);
  await assert.rejects(
    check(
      approval,
      {...signed,minerSignature:new Uint8Array(63)},
      network
    ),
    /OFFER_INVALID_SIGNATURE/
  );
});

test("23 - corrupted signature",async t => {
  clock(t);
  const bad = structuredClone(signed);
  bad.minerSignature[0] ^= 1;

  await assert.rejects(
    check(approval,bad,network),
    /OFFER_SIGNATURE_REJECTED/
  );
});

test("24 - signature from wrong genesis",async t => {
  clock(t);
  await assert.rejects(
    check(approval,sign(offer,bytes(9)),network),
    /OFFER_SIGNATURE_REJECTED/
  );
});

test("25 - valid signature but changed terms",async t => {
  clock(t);
  const changed = sign({...offer,minEscrow:501n});

  await assert.rejects(
    check(approval,changed,network),
    /OFFER_MESSAGE_HASH_MISMATCH/
  );
});

test("26 - expired offer at finalized block",async t => {
  clock(t);
  await assert.rejects(
    check(approval,signed,{
      ...network,finalizedBlock:2000000
    }),
    /OFFER_EXPIRED/
  );
});

test("27 - syncing RPC rejected",async t => {
  clock(t);
  await assert.rejects(
    check(approval,signed,{
      ...network,syncing:true
    }),
    /PAYMENT_RPC_SYNCING_OR_UNKNOWN/
  );
});

test("28 - stale network rejected",async t => {
  clock(t);
  await assert.rejects(
    check(approval,signed,{
      ...network,checkedAtMs:NOW-15000
    }),
    /PAYMENT_SNAPSHOT_STALE/
  );
});

test("29 - expired approval rejected",async t => {
  clock(t);
  await assert.rejects(
    check({...approval,expiresAtMs:NOW},signed,network),
    /APPROVAL_EXPIRED_OR_INVALID/
  );
});

test("30 - asynchronous mutation isolated",async t => {
  clock(t);

  const source = structuredClone(signed);
  const snapshot = structuredClone(network);
  const consent = {...approval};

  const pending = check(consent,source,snapshot);

  source.offer.minEscrow = 999999n;
  source.offer.enclaveKey[0] ^= 1;
  source.minerSignature[0] ^= 1;
  snapshot.finalizedBlock = 2000001;
  consent.escrowRaw = "999999";

  const result = await pending;

  assert.equal(result.signatureVerified,true);
  assert.equal(result.minEscrowRaw,"500");
  assert.equal(result.remainingOfferBlocksRaw,"100");
});
