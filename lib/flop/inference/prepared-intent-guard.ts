import { decodeAddress, encodeAddress } from "@polkadot/util-crypto";
import { hexToU8a, u8aToHex } from "@polkadot/util";
import type { assertApprovedForceOpen } from "./force-open-guard";

type ApprovedOpen = ReturnType<typeof assertApprovedForceOpen>;

export type PreparedIntent = {
  version: number;
  genesisHash: string;
  agent: string;
  miner: string;
  model: string;
  registryModel: string;
  registryVersion: string;
  channelId: string;
  sessionSeed: string;
  nonce: string;
  escrow: string;
  maxDuration: string;
  modelHash: string;
  measuredRoot: string;
  decodePolicyHash: string;
  precision: number;
};

export type IntentCrypto = {
  channelIdV1(
    genesis: Uint8Array,
    agent: Uint8Array,
    miner: Uint8Array,
    nonce: bigint
  ): Uint8Array;
  SessionKey: {
    fromSeed(seed: Uint8Array): {
      publicKey: Uint8Array;
    };
  };
};

function hash(value: unknown): string {
  if (
    typeof value !== "string" ||
    !/^0x[0-9a-fA-F]{64}$/.test(value)
  ) {
    throw new Error("INVALID_PREPARED_HASH");
  }

  return value.toLowerCase();
}

function account(value: string): string {
  const bytes = decodeAddress(value);

  if (bytes.length !== 32) {
    throw new Error("INVALID_PREPARED_ACCOUNT");
  }

  return encodeAddress(bytes, 42);
}

export function assertPreparedIntent(
  intent: PreparedIntent,
  open: ApprovedOpen,
  crypto: IntentCrypto
) {
  if (intent.version !== 1) {
    throw new Error("INVALID_PREPARED_VERSION");
  }

  if (
    hash(intent.genesisHash) !== open.genesisHash ||
    account(intent.agent) !== open.wallet ||
    account(intent.miner) !== open.miner
  ) {
    throw new Error("PREPARED_ACCOUNT_OR_CHAIN_MISMATCH");
  }

  if (
    hash(intent.modelHash) !== open.modelHash ||
    hash(intent.measuredRoot) !== open.measuredRoot ||
    hash(intent.decodePolicyHash) !== open.decodePolicyHash ||
    intent.precision !== open.precision
  ) {
    throw new Error("PREPARED_MODEL_MISMATCH");
  }

  if (
    intent.escrow !== open.escrowRaw ||
    intent.nonce !== open.nonce ||
    intent.maxDuration !== open.maxDuration
  ) {
    throw new Error("PREPARED_OPEN_MISMATCH");
  }

  if (
    typeof open.model !== "string" ||
    typeof open.registryModel !== "string" ||
    typeof open.registryVersion !== "string" ||
    intent.model !== open.model ||
    intent.registryModel !== open.registryModel ||
    intent.registryVersion !== open.registryVersion
  ) {
    throw new Error("PREPARED_REGISTRY_IDENTITY_MISMATCH");
  }

  const seed = hexToU8a(hash(intent.sessionSeed));

  try {
    const key = crypto.SessionKey.fromSeed(seed);

    if (u8aToHex(key.publicKey) !== open.agentKey) {
      throw new Error("PREPARED_SESSION_KEY_MISMATCH");
    }
  } finally {
    seed.fill(0);
  }

  const expectedId = u8aToHex(
    crypto.channelIdV1(
      hexToU8a(open.genesisHash),
      decodeAddress(open.wallet),
      decodeAddress(open.miner),
      BigInt(open.nonce)
    )
  );

  if (hash(intent.channelId) !== expectedId) {
    throw new Error("PREPARED_CHANNEL_ID_MISMATCH");
  }

  return Object.freeze({
    approvalId: open.approvalId,
    channelId: expectedId,
    genesisHash: open.genesisHash,
    wallet: open.wallet,
    miner: open.miner,
    model: open.model,
    registryModel: open.registryModel,
    registryVersion: open.registryVersion,
    modelHash: open.modelHash,
    agentKey: open.agentKey,
    nonce: open.nonce,
    escrowRaw: open.escrowRaw,
    maxDuration: open.maxDuration,
    preparedChecksPassed: true as const,
    paymentReady: false as const,
  });
}
