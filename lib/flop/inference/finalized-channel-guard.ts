import { decodeAddress, encodeAddress } from "@polkadot/util-crypto";
import { u8aToHex } from "@polkadot/util";
import { parseRawAmount } from "./payment-guard";
import type { InferenceApproval } from "./inference-approval";
import type { assertSignedOpenCryptography } from "./signed-open-call";

type ApprovedOpen = Awaited<ReturnType<typeof assertSignedOpenCryptography>>;

export type FinalizedChannel = {
  state: string;
  miner: string;
  agentKey: Uint8Array;
  enclaveKey: Uint8Array;
  modelHash: Uint8Array;
  measuredRoot: Uint8Array;
  decodePolicyHash: Uint8Array;
  precision: number;
  escrow: bigint;
  openedAt: bigint;
  maxDuration: bigint;
  pricePerGn: bigint;
};

function hex32(value: Uint8Array): string {
  if (!(value instanceof Uint8Array) || value.length !== 32) {
    throw new Error("INVALID_CHANNEL_BYTES");
  }
  return u8aToHex(value);
}

export function assertFinalizedChannel(
  approval: Readonly<InferenceApproval>,
  open: ApprovedOpen,
  channel: FinalizedChannel,
  finalizedBlock: bigint,
  approvedPricePerGnRaw: string
) {
  if (open.minerSignatureVerified !== true || open.agentSignatureVerified !== true) {
    throw new Error("CHANNEL_OPEN_UNVERIFIED");
  }
  if (
    approval.approvalId !== open.approvalId ||
    approval.genesisHash !== open.genesisHash ||
    approval.wallet !== open.wallet ||
    approval.miner !== open.miner ||
    approval.modelHash !== open.modelHash ||
    approval.measuredRoot !== open.measuredRoot ||
    approval.decodePolicyHash !== open.decodePolicyHash ||
    approval.precision !== open.precision ||
    approval.escrowRaw !== open.escrowRaw
  ) {
    throw new Error("CHANNEL_APPROVAL_MISMATCH");
  }

  if (channel.state !== "Open") {
    throw new Error("CHANNEL_NOT_OPEN");
  }

  if (
    encodeAddress(decodeAddress(channel.miner), 42) !== open.miner ||
    hex32(channel.agentKey) !== open.agentKey
  ) {
    throw new Error("CHANNEL_ACCOUNT_MISMATCH");
  }

  if (hex32(channel.enclaveKey) !== approval.enclaveKey) {
    throw new Error("CHANNEL_ENCLAVE_MISMATCH");
  }

  if (
    hex32(channel.modelHash) !== open.modelHash ||
    hex32(channel.measuredRoot) !== open.measuredRoot ||
    hex32(channel.decodePolicyHash) !== open.decodePolicyHash ||
    channel.precision !== open.precision
  ) {
    throw new Error("CHANNEL_MODEL_MISMATCH");
  }

  if (channel.escrow !== BigInt(open.escrowRaw)) {
    throw new Error("CHANNEL_ESCROW_MISMATCH");
  }

  if (
    channel.maxDuration <= 0n ||
    channel.maxDuration !== BigInt(open.maxDuration)
  ) {
    throw new Error("CHANNEL_DURATION_MISMATCH");
  }

  if (
    typeof finalizedBlock !== "bigint" ||
    typeof channel.openedAt !== "bigint" ||
    channel.openedAt <= 0n ||
    finalizedBlock < channel.openedAt ||
    finalizedBlock >= channel.openedAt + channel.maxDuration
  ) {
    throw new Error("CHANNEL_LIFETIME_INVALID");
  }

  if (open.maxDuration !== approval.maxDurationBlocksRaw) {
    throw new Error("CHANNEL_APPROVED_DURATION_MISMATCH");
  }

  if (approvedPricePerGnRaw !== approval.pricePerGnRaw) {
    throw new Error("CHANNEL_APPROVED_PRICE_MISMATCH");
  }

  const approvedPrice = parseRawAmount(approvedPricePerGnRaw);

  if (
    approvedPrice === 0n ||
    typeof channel.pricePerGn !== "bigint" ||
    channel.pricePerGn !== approvedPrice
  ) {
    throw new Error("CHANNEL_PRICE_MISMATCH");
  }

  return Object.freeze({
    approvalId: open.approvalId,
    miner: open.miner,
    enclaveKey: approval.enclaveKey,
    agentKey: open.agentKey,
    escrowRaw: channel.escrow.toString(),
    pricePerGnRaw: channel.pricePerGn.toString(),
    finalizedBlock: finalizedBlock.toString(),
    remainingBlocks: (
      channel.openedAt + channel.maxDuration - finalizedBlock
    ).toString(),
    channelChecksPassed: true as const,
    paymentReady: false as const,
  });
}
