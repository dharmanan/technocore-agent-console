import { hexToU8a, u8aToHex } from "@polkadot/util";
import {
  ready,
  verify,
  sessionOfferMessage,
  offerAcceptanceMessage,
  channelIdV1,
  toExtrinsicSessionOffer
} from "./browser-sdk-crypto";

import type { ApiPromise } from "@polkadot/api";
import { decodeAddress, encodeAddress } from "@polkadot/util-crypto";
import {
  validateInferenceApproval,
  type InferenceApproval
} from "./inference-approval";

export function assertSignedOpenCall(
  api: ApiPromise,
  input: InferenceApproval,
  callHex: string,
  expectedOfferHex: string,
  expectedMinerSignature: string
) {
  const approval = validateInferenceApproval(input);

  if (
    api.genesisHash.toHex().toLowerCase() !==
    approval.genesisHash
  ) {
    throw Error("OPEN_CHAIN_MISMATCH");
  }

  if (!/^0x(?:[0-9a-fA-F]{2}){1,100000}$/.test(callHex)) {
    throw Error("INVALID_OPEN_CALL");
  }

  const call = api.registry.createType("Call", callHex);

  if (call.toHex().toLowerCase() !== callHex.toLowerCase()) {
    throw Error("OPEN_CALL_ENCODING_MISMATCH");
  }

  if (
    call.section !== "computeChannel" ||
    call.method !== "openChannelWithProfiledOffer" ||
    call.args.length !== 9
  ) {
    throw Error("UNAPPROVED_OPEN_METHOD");
  }

  const [
    offer,
    minerSignature,
    measuredRoot,
    decodePolicyHash,
    agentKey,
    escrow,
    agentSignature,
    settlementClass,
    feeProfile
  ] = call.args;

  if (
    offer.toHex().toLowerCase() !==
      expectedOfferHex.toLowerCase() ||
    minerSignature.toHex().toLowerCase() !==
      expectedMinerSignature.toLowerCase()
  ) {
    throw Error("SIGNED_OFFER_CHANGED");
  }

  if (
    measuredRoot.toHex().toLowerCase() !==
      approval.measuredRoot ||
    decodePolicyHash.toHex().toLowerCase() !==
      approval.decodePolicyHash
  ) {
    throw Error("OPEN_MODEL_IDENTITY_MISMATCH");
  }

  if (escrow.toString() !== approval.escrowRaw) {
    throw Error("OPEN_ESCROW_MISMATCH");
  }

  if (settlementClass.toString() !== "Standard") {
    throw Error("OPEN_SETTLEMENT_CLASS_MISMATCH");
  }

  if (feeProfile.toString() !== "1") {
    throw Error("OPEN_FEE_PROFILE_MISMATCH");
  }

  const key = agentKey.toHex().toLowerCase();

  if (
    !/^0x[0-9a-f]{64}$/.test(key) ||
    /^0x0{64}$/.test(key)
  ) {
    throw Error("INVALID_AGENT_KEY");
  }

  const acceptance = agentSignature.toHex();

  if (
    !/^0x[0-9a-fA-F]{128}$/.test(acceptance) ||
    /^0x0{128}$/i.test(acceptance)
  ) {
    throw Error("INVALID_AGENT_SIGNATURE");
  }

  return Object.freeze({
    approvalId: approval.approvalId,
    wallet: encodeAddress(
      decodeAddress(approval.wallet), 42
    ),
    miner: approval.miner,
    callHex: callHex.toLowerCase(),
    agentKey: key,
    escrowRaw: escrow.toString(),
    feeProfile: 1,
    callChecksPassed: true as const,
    paymentReady: false as const
  });
}


export async function assertSignedOpenCryptography(
  api: ApiPromise,
  input: InferenceApproval,
  callHex: string,
  signed: {
    offer: Parameters<typeof sessionOfferMessage>[1];
    minerSignature: Uint8Array;
  }
) {
  const approval = validateInferenceApproval(input);
  const pinned = structuredClone(signed);
  const offer = pinned.offer;

  await ready();

  const genesis = hexToU8a(approval.genesisHash);
  const miner = decodeAddress(approval.miner);

  if (
    encodeAddress(decodeAddress(offer.miner), 42) !== approval.miner ||
    u8aToHex(offer.modelHash) !== approval.modelHash ||
    u8aToHex(offer.enclaveKey) !== approval.enclaveKey ||
    offer.precision !== approval.precision ||
    offer.nonce.toString() !== approval.offerNonceRaw ||
    offer.expiry.toString() !== approval.offerExpiryBlockRaw ||
    offer.maxDuration.toString() !== approval.maxDurationBlocksRaw ||
    offer.minEscrow <= 0n ||
    offer.minEscrow > BigInt(approval.escrowRaw) ||
    offer.feeProfile !== 1 ||
    offer.forward !== undefined ||
    offer.maxTurns < 1 ||
    offer.reattestEvery !== 1
  ) {
    throw Error("APPROVED_OFFER_TERMS_MISMATCH");
  }

  const message = sessionOfferMessage(genesis, offer);

  if (!verify(miner, message, pinned.minerSignature)) {
    throw Error("MINER_SIGNATURE_INVALID");
  }

  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256", new Uint8Array(message)
  );

  if (
    u8aToHex(new Uint8Array(digest)) !==
    approval.offerMessageHash
  ) {
    throw Error("APPROVED_OFFER_HASH_MISMATCH");
  }

  const expectedOffer = api.registry.createType(
    "PalletComputeChannelStandingOffer",
    toExtrinsicSessionOffer(offer)
  );

  const checked = assertSignedOpenCall(
    api,
    approval,
    callHex,
    expectedOffer.toHex(),
    u8aToHex(pinned.minerSignature)
  );

  const call = api.registry.createType(
    "Call", checked.callHex
  );

  const agentKey = hexToU8a(checked.agentKey);

  const acceptance = offerAcceptanceMessage(
    genesis,
    {
      agent: approval.wallet,
      offer,
      measuredRoot: hexToU8a(approval.measuredRoot),
      decodePolicyHash: hexToU8a(approval.decodePolicyHash),
      agentKey,
      escrow: BigInt(approval.escrowRaw),
      settlementClass: "Standard"
    }
  );

  if (!verify(
    agentKey,
    acceptance,
    hexToU8a(call.args[6].toHex())
  )) {
    throw Error("AGENT_ACCEPTANCE_SIGNATURE_INVALID");
  }

  const channelId = u8aToHex(channelIdV1(
    genesis,
    decodeAddress(approval.wallet),
    miner,
    offer.nonce
  ));

  validateInferenceApproval(approval);

  return Object.freeze({
    ...checked,
    genesisHash: approval.genesisHash,
    modelHash: approval.modelHash,
    measuredRoot: approval.measuredRoot,
    decodePolicyHash: approval.decodePolicyHash,
    precision: approval.precision,
    maxDuration: approval.maxDurationBlocksRaw,
    channelId,
    minerSignatureVerified: true as const,
    agentSignatureVerified: true as const,
    offerMessageHash: approval.offerMessageHash,
    paymentReady: false as const
  });
}
