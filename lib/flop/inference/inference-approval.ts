import { assertApprovedFeeLimit } from "./fee-multiplier-guard";
import { decodeAddress, encodeAddress } from "@polkadot/util-crypto";
import { parseRawAmount } from "./payment-guard";

const GENESIS =
  "0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800";

export type InferenceApproval = {
  approvalId: string;
  genesisHash: string;
  wallet: string;
  miner: string;
  modelHash: string;
  precision: number;
  measuredRoot: string;
  decodePolicyHash: string;
  enclaveKey: string;
  identityHash: string;
  escrowRaw: string;
  approvedMaxRaw: string;
  approvedMultiplierRaw: string;
  endpoint: string;
  model: string;
  registryModel: string;
  registryVersion: string;
  promptHash: string;
  maxTokens: number;
  maxDurationSeconds: number;
  maxDurationBlocksRaw: string;
  pricePerGnRaw: string;
  offerNonceRaw: string;
  offerMessageHash: string;
  offerExpiryBlockRaw: string;
  pricingExpiresAtMs: number;
  approvedAtMs: number;
  expiresAtMs: number;
};

function offerNonce(value: unknown): string {
  const n = parseRawAmount(value);

  if (n > (1n << 64n) - 1n) {
    throw new Error("INVALID_APPROVAL_OFFER_NONCE");
  }

  return n.toString();
}

function positiveU64(value: unknown): string {
  const n = parseRawAmount(value);
  if (n === 0n || n > (1n << 64n) - 1n) {
    throw new Error("INVALID_APPROVAL_U64");
  }
  return n.toString();
}

function positiveInteger(value: number): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error("INVALID_APPROVAL_LIMIT");
  }
  return value;
}

function identifier(value: string): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > 256 ||
    value.trim() !== value ||
    /[\x00-\x1f\x7f]/.test(value)
  ) {
    throw new Error("INVALID_APPROVAL_IDENTIFIER");
  }
  return value;
}

function endpoint(value: string): string {
  if (typeof value !== "string" || value.trim() !== value) {
    throw new Error("INVALID_APPROVAL_ENDPOINT");
  }

  const url = new URL(value);

  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.hash ||
    url.search
  ) {
    throw new Error("INVALID_APPROVAL_ENDPOINT");
  }

  return url.href;
}

function account(value: string): string {
  const bytes = decodeAddress(value);

  if (bytes.length !== 32) {
    throw new Error("INVALID_APPROVAL_ACCOUNT");
  }

  return encodeAddress(bytes, 42);
}

function hash(value: string): string {
  if (
    typeof value !== "string" ||
    !/^0x[0-9a-fA-F]{64}$/.test(value)
  ) {
    throw new Error("INVALID_APPROVAL_HASH");
  }

  return value.toLowerCase();
}

export function validateInferenceApproval(
  input: InferenceApproval,
  now = Date.now()
): Readonly<InferenceApproval> {
  if (hash(input.genesisHash) !== GENESIS) {
    throw new Error("APPROVAL_WRONG_CHAIN");
  }

  if (
    !Number.isInteger(input.precision) ||
    input.precision < 0 ||
    input.precision > 5
  ) {
    throw new Error("INVALID_APPROVAL_PRECISION");
  }

  if (
    !Number.isSafeInteger(now) ||
    !Number.isSafeInteger(input.approvedAtMs) ||
    !Number.isSafeInteger(input.expiresAtMs) ||
    input.approvedAtMs <= 0 ||
    input.approvedAtMs > now ||
    input.expiresAtMs <= now
  ) {
    throw new Error("APPROVAL_EXPIRED_OR_INVALID");
  }

  const escrow = parseRawAmount(input.escrowRaw);
  const maximum = parseRawAmount(input.approvedMaxRaw);
  const multiplier = assertApprovedFeeLimit(input.approvedMultiplierRaw);

  if (
    escrow === 0n ||
    maximum <= escrow ||
    multiplier === 0n
  ) {
    throw new Error("INVALID_APPROVAL_BUDGET");
  }

  const price = parseRawAmount(input.pricePerGnRaw);

  if (price === 0n) {
    throw new Error("INVALID_APPROVAL_PRICE");
  }

  if (
    !Number.isSafeInteger(input.pricingExpiresAtMs) ||
    input.pricingExpiresAtMs <= now ||
    input.expiresAtMs > input.pricingExpiresAtMs
  ) {
    throw new Error("APPROVAL_PRICING_EXPIRED_OR_INVALID");
  }

  return Object.freeze({
    approvalId: hash(input.approvalId),
    genesisHash: GENESIS,
    wallet: account(input.wallet),
    miner: account(input.miner),
    modelHash: hash(input.modelHash),
    precision: input.precision,
    measuredRoot: hash(input.measuredRoot),
    decodePolicyHash: hash(input.decodePolicyHash),
    enclaveKey: hash(input.enclaveKey),
    identityHash: hash(input.identityHash),
    escrowRaw: escrow.toString(),
    approvedMaxRaw: maximum.toString(),
    approvedMultiplierRaw: multiplier.toString(),
    endpoint: endpoint(input.endpoint),
    model: identifier(input.model),
    registryModel: identifier(input.registryModel),
    registryVersion: identifier(input.registryVersion),
    promptHash: hash(input.promptHash),
    maxTokens: positiveInteger(input.maxTokens),
    maxDurationSeconds: positiveInteger(input.maxDurationSeconds),
    maxDurationBlocksRaw: positiveU64(input.maxDurationBlocksRaw),
    pricePerGnRaw: price.toString(),
    offerNonceRaw: offerNonce(input.offerNonceRaw),
    offerMessageHash: hash(input.offerMessageHash),
    offerExpiryBlockRaw: positiveU64(input.offerExpiryBlockRaw),
    pricingExpiresAtMs: input.pricingExpiresAtMs,
    approvedAtMs: input.approvedAtMs,
    expiresAtMs: input.expiresAtMs,
  });
}
