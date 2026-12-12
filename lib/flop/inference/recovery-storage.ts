import {
  encryptRecovery,
  decryptRecovery,
  type EncryptedRecovery,
} from "./recovery-crypto";

import {
  decodeAddress,
  encodeAddress,
} from "@polkadot/util-crypto";

const GENESIS =
  "0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800";

const PREFIX = "technocore.flop.testnet.inference.v1.";

type Stage = "prepared" | "verified";

function normalize(address: string): string {
  const bytes = decodeAddress(address);

  if (bytes.length !== 32) {
    throw new Error("INVALID_ADDRESS");
  }

  return encodeAddress(bytes, 42);
}

function validateChannel(channelId: string): string {
  if (!/^0x[0-9a-fA-F]{64}$/.test(channelId)) {
    throw new Error("INVALID_CHANNEL_ID");
  }

  return channelId.toLowerCase();
}

function recordKey(
  address: string,
  channelId: string,
  stage: Stage
): string {
  return PREFIX +
    normalize(address) + "." +
    validateChannel(channelId) + "." +
    stage;
}

function context(
  address: string,
  channelId: string,
  stage: Stage
): string {
  return [
    "technocore-inference/v1",
    GENESIS,
    normalize(address),
    validateChannel(channelId),
    stage
  ].join("|");
}

export async function readRecovery(
  address: string,
  channelId: string,
  stage: Stage,
  password: string
): Promise<unknown | null> {
  const key = recordKey(address, channelId, stage);
  const raw = window.localStorage.getItem(key);

  if (raw === null) return null;

  if (raw.length > 2100000) {
    throw new Error("RECOVERY_RECORD_TOO_LARGE");
  }

  const encrypted = JSON.parse(raw) as EncryptedRecovery;

  return decryptRecovery(
    encrypted,
    password,
    context(address, channelId, stage)
  );
}

export async function saveRecovery(
  address: string,
  channelId: string,
  stage: Stage,
  password: string,
  value: unknown
): Promise<void> {
  const key = recordKey(address, channelId, stage);

  if (!navigator.locks) {
    throw new Error("RECOVERY_LOCK_UNAVAILABLE");
  }

  await navigator.locks.request(key, async () => {
    if (window.localStorage.getItem(key) !== null) {
      throw new Error("RECOVERY_ALREADY_EXISTS");
    }

    if (
      stage === "verified" &&
      await readRecovery(
        address,
        channelId,
        "prepared",
        password
      ) === null
    ) {
      throw new Error("PREPARED_RECOVERY_MISSING");
    }

    const encrypted = await encryptRecovery(
      value,
      password,
      context(address, channelId, stage)
    );

    const serialized = JSON.stringify(encrypted);

    window.localStorage.setItem(key, serialized);

    if (window.localStorage.getItem(key) !== serialized) {
      throw new Error("RECOVERY_PERSISTENCE_FAILED");
    }

    await readRecovery(
      address, channelId, stage, password
    );
  });
}

export function listRecoveryChannels(
  address: string
): string[] {
  const prefix = PREFIX + normalize(address) + ".";
  const channels = new Set<string>();

  for (let i = 0; i < window.localStorage.length; i++) {
    const key = window.localStorage.key(i);

    if (!key || !key.startsWith(prefix)) continue;

    const suffix = key.slice(prefix.length);

    const match = suffix.match(
      /^(0x[0-9a-f]{64})\.(prepared|verified)$/
    );

    if (match) channels.add(match[1]);
  }

  return [...channels].sort();
}


export async function reserveRecoveryFee(
  address: string,
  channelId: string,
  approvalId: string,
  approvedCapRaw: string,
  feeRaw: string,
  callHex: string,
  password: string
): Promise<string> {
  const wallet = normalize(address);
  const channel = validateChannel(channelId);

  if (!/^[0-9a-f]{32,64}$/.test(approvalId)) {
    throw new Error("INVALID_RECOVERY_APPROVAL");
  }

  const parseAmount = (raw: string): bigint => {
    if (!/^(0|[1-9][0-9]{0,38})$/.test(raw)) {
      throw new Error("INVALID_RECOVERY_AMOUNT");
    }
    const amount = BigInt(raw);
    if (amount > (1n << 128n) - 1n) {
      throw new Error("RECOVERY_AMOUNT_OVERFLOW");
    }
    return amount;
  };

  const cap = parseAmount(approvedCapRaw);
  const fee = parseAmount(feeRaw);

  if (cap === 0n || fee === 0n || fee > cap) {
    throw new Error("RECOVERY_APPROVAL_REQUIRED");
  }

  if (!/^0x(?:[0-9a-f]{2}){1,100000}$/.test(callHex)) {
    throw new Error("INVALID_RECOVERY_CALL");
  }

  if (!navigator.locks) {
    throw new Error("RECOVERY_LOCK_UNAVAILABLE");
  }

  const key = PREFIX + wallet + "." + channel +
    ".spending." + approvalId;

  const aad = [
    "technocore-recovery-spending/v1",
    GENESIS, wallet, channel, approvalId
  ].join("|");

  return navigator.locks.request(key, async () => {
    if (await readRecovery(
      wallet, channel, "prepared", password
    ) === null) {
      throw new Error("PREPARED_RECOVERY_MISSING");
    }

    // Each authorization permits one exact recovery
    // transaction. Uncertain submissions remain reserved.
    if (window.localStorage.getItem(key) !== null) {
      throw new Error("RECOVERY_APPROVAL_ALREADY_USED");
    }

    const record = {
      version: 1,
      wallet,
      channel,
      approvalId,
      approvedCapRaw: cap.toString(),
      reservedFeeRaw: fee.toString(),
      callHex,
      status: "reserved",
      createdAt: Date.now()
    };

    const encrypted = await encryptRecovery(
      record, password, aad
    );

    const serialized = JSON.stringify(encrypted);

    window.localStorage.setItem(key, serialized);

    if (window.localStorage.getItem(key) !== serialized) {
      throw new Error("RECOVERY_PERSISTENCE_FAILED");
    }

    const restored = await decryptRecovery(
      encrypted, password, aad
    );

    if (JSON.stringify(restored) !== JSON.stringify(record)) {
      throw new Error("RECOVERY_READBACK_FAILED");
    }

    return key;
  });
}
