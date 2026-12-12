import { createHash } from "node:crypto";
import {
  decodeAddress,
  encodeAddress
} from "@polkadot/util-crypto";
import { loadVerifiedSdk } from "../sdk-loader.mjs";
import {
  validateInferenceApproval
} from "./inference-approval.ts";
import {
  assertPaymentNetwork
} from "./network-guard.ts";

function hex32(value) {
  if (
    !(value instanceof Uint8Array) ||
    value.length !== 32
  ) {
    throw new Error("OFFER_INVALID_BYTES");
  }

  return "0x" + Buffer.from(value).toString("hex");
}

export async function assertApprovedSignedOffer(
  source,
  signedSource,
  networkSource
) {
  const approval = validateInferenceApproval(source);
  const signed = structuredClone(signedSource);
  const network = structuredClone(networkSource);

  assertPaymentNetwork(network);

  const sdk = await loadVerifiedSdk();

  if (
    typeof sdk.sessionOfferMessage !== "function" ||
    typeof sdk.verify !== "function"
  ) {
    throw new Error("OFFER_SDK_UNAVAILABLE");
  }

  const offer = signed?.offer;

  if (!offer || offer.forward !== undefined) {
    throw new Error("OFFER_SPOT_TERMS_REQUIRED");
  }

  const miner = decodeAddress(offer.miner);

  if (
    miner.length !== 32 ||
    encodeAddress(miner,42) !== approval.miner
  ) {
    throw new Error("OFFER_MINER_MISMATCH");
  }

  if (
    hex32(offer.modelHash) !== approval.modelHash ||
    offer.precision !== approval.precision
  ) {
    throw new Error("OFFER_MODEL_MISMATCH");
  }

  if (hex32(offer.enclaveKey) !== approval.enclaveKey) {
    throw new Error("OFFER_ENCLAVE_MISMATCH");
  }

  if (
    typeof offer.nonce !== "bigint" ||
    offer.nonce.toString() !== approval.offerNonceRaw
  ) {
    throw new Error("OFFER_NONCE_MISMATCH");
  }

  if (
    typeof offer.expiry !== "bigint" ||
    offer.expiry.toString() !== approval.offerExpiryBlockRaw
  ) {
    throw new Error("OFFER_EXPIRY_MISMATCH");
  }

  if (offer.expiry <= BigInt(network.finalizedBlock)) {
    throw new Error("OFFER_EXPIRED");
  }

  if (
    typeof offer.minEscrow !== "bigint" ||
    offer.minEscrow <= 0n ||
    offer.minEscrow > BigInt(approval.escrowRaw)
  ) {
    throw new Error("OFFER_ESCROW_INSUFFICIENT");
  }

  if (
    typeof offer.maxDuration !== "bigint" ||
    offer.maxDuration < BigInt(approval.maxDurationBlocksRaw)
  ) {
    throw new Error("OFFER_DURATION_INSUFFICIENT");
  }

  if (
    !Number.isSafeInteger(offer.maxTurns) ||
    offer.maxTurns < 1 ||
    offer.reattestEvery !== 1
  ) {
    throw new Error("OFFER_INVALID_SLA");
  }

  if (
    !(signed.minerSignature instanceof Uint8Array) ||
    signed.minerSignature.length !== 64
  ) {
    throw new Error("OFFER_INVALID_SIGNATURE");
  }

  const genesis = Buffer.from(
    approval.genesisHash.slice(2),
    "hex"
  );

  const message = sdk.sessionOfferMessage(genesis,offer);

  if (
    sdk.verify(
      miner,
      message,
      signed.minerSignature
    ) !== true
  ) {
    throw new Error("OFFER_SIGNATURE_REJECTED");
  }

  const messageHash = "0x" + createHash("sha256")
    .update(message)
    .digest("hex");

  if (messageHash !== approval.offerMessageHash) {
    throw new Error("OFFER_MESSAGE_HASH_MISMATCH");
  }

  validateInferenceApproval(approval);
  assertPaymentNetwork(network);

  return Object.freeze({
    approvalId: approval.approvalId,
    miner: approval.miner,
    modelHash: approval.modelHash,
    enclaveKey: approval.enclaveKey,
    offerNonceRaw: approval.offerNonceRaw,
    offerMessageHash: messageHash,
    offerExpiryBlockRaw: offer.expiry.toString(),
    minEscrowRaw: offer.minEscrow.toString(),
    maxDurationBlocksRaw: offer.maxDuration.toString(),
    remainingOfferBlocksRaw: (
      offer.expiry - BigInt(network.finalizedBlock)
    ).toString(),
    finalizedHash: network.finalizedHash,
    finalizedBlock: network.finalizedBlock,
    signatureVerified: true,
    offerChecksPassed: true,
    nonceUsageVerified: false,
    feeProfileVerified: false,
    paymentReady: false,
  });
}
