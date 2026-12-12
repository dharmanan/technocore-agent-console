import { decodeAddress, encodeAddress } from "@polkadot/util-crypto";
import { u8aToHex } from "@polkadot/util";
import {
  validateInferenceApproval,
  type InferenceApproval,
} from "./inference-approval";

const MAX_U64 = (1n << 64n) - 1n;

function hex32(value: unknown): string {
  if (!(value instanceof Uint8Array) || value.length !== 32) {
    throw new Error("INVALID_OPEN_BYTES");
  }

  return u8aToHex(value);
}

export function assertApprovedForceOpen(
  input: InferenceApproval,
  method: string,
  args: readonly unknown[],
  approvedDuration: bigint,
  now = Date.now()
) {
  // Force-open is never permitted for the web payment flow.
  if (method === "forceOpen") {
    throw new Error("FORCE_OPEN_DISABLED");
  }
  const approval = validateInferenceApproval(input, now);

  if (method !== "forceOpen" || args.length !== 9) {
    throw new Error("UNAPPROVED_OPEN_METHOD");
  }

  const [
    miner, modelHash, measuredRoot, decodePolicyHash,
    precision, agentKey, sla, escrow, nonce,
  ] = args;

  if (
    typeof miner !== "string" ||
    encodeAddress(decodeAddress(miner), 42) !== approval.miner
  ) {
    throw new Error("OPEN_MINER_MISMATCH");
  }

  if (
    hex32(modelHash) !== approval.modelHash ||
    hex32(measuredRoot) !== approval.measuredRoot ||
    hex32(decodePolicyHash) !== approval.decodePolicyHash ||
    precision !== approval.precision
  ) {
    throw new Error("OPEN_MODEL_MISMATCH");
  }

  if (
    typeof escrow !== "bigint" ||
    escrow.toString() !== approval.escrowRaw
  ) {
    throw new Error("OPEN_ESCROW_MISMATCH");
  }

  if (
    typeof nonce !== "bigint" ||
    nonce < 0n ||
    nonce > MAX_U64
  ) {
    throw new Error("INVALID_OPEN_NONCE");
  }

  if (
    typeof approvedDuration !== "bigint" ||
    approvedDuration <= 0n ||
    approvedDuration > MAX_U64
  ) {
    throw new Error("INVALID_APPROVED_DURATION");
  }

  if (
    approvedDuration.toString() !== approval.maxDurationBlocksRaw
  ) {
    throw new Error("OPEN_APPROVED_DURATION_MISMATCH");
  }

  if (!sla || typeof sla !== "object" || Array.isArray(sla)) {
    throw new Error("INVALID_OPEN_SLA");
  }

  const limits = sla as Record<string, unknown>;

  if (
    Object.keys(limits).length !== 3 ||
    limits.max_turns !== 1 ||
    limits.reattest_every !== 1 ||
    limits.max_duration !== approvedDuration
  ) {
    throw new Error("OPEN_SLA_MISMATCH");
  }

  return Object.freeze({
    approvalId: approval.approvalId,
    genesisHash: approval.genesisHash,
    wallet: approval.wallet,
    miner: approval.miner,
    model: approval.model,
    registryModel: approval.registryModel,
    registryVersion: approval.registryVersion,
    modelHash: approval.modelHash,
    measuredRoot: approval.measuredRoot,
    decodePolicyHash: approval.decodePolicyHash,
    precision: approval.precision,
    agentKey: hex32(agentKey),
    escrowRaw: escrow.toString(),
    nonce: nonce.toString(),
    maxDuration: approvedDuration.toString(),
    maxTurns: 1,
    reattestEvery: 1,
    openChecksPassed: true as const,
    paymentReady: false as const,
  });
}
