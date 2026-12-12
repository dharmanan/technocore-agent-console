const GENESIS =
  "0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800";

export const PAYMENT_SNAPSHOT_MAX_AGE_MS = 15000;

export type PaymentNetworkSnapshot = {
  genesisHash: string;
  genesisVerified: boolean;
  syncing: boolean;
  finalizedHash: string;
  finalizedBlock: number;
  checkedAtMs: number;
  specVersion: number;
  decimals: number;
};

export function assertPaymentNetwork(
  snapshot: PaymentNetworkSnapshot,
  now = Date.now(),
  previous?: PaymentNetworkSnapshot
) {
  if (
    snapshot.genesisVerified !== true ||
    snapshot.genesisHash !== GENESIS
  ) {
    throw new Error("PAYMENT_GENESIS_UNVERIFIED");
  }

  if (snapshot.syncing !== false) {
    throw new Error("PAYMENT_RPC_SYNCING_OR_UNKNOWN");
  }

  if (snapshot.decimals !== 18) {
    throw new Error("PAYMENT_INVALID_DECIMALS");
  }

  if (
    !Number.isSafeInteger(snapshot.specVersion) ||
    snapshot.specVersion <= 0
  ) {
    throw new Error("PAYMENT_INVALID_RUNTIME");
  }

  if (
    typeof snapshot.finalizedHash !== "string" ||
    !/^0x[0-9a-f]{64}$/.test(snapshot.finalizedHash) ||
    !Number.isSafeInteger(snapshot.finalizedBlock) ||
    snapshot.finalizedBlock <= 0
  ) {
    throw new Error("PAYMENT_INVALID_FINALITY");
  }

  const age = now - snapshot.checkedAtMs;

  if (
    !Number.isSafeInteger(now) ||
    !Number.isSafeInteger(snapshot.checkedAtMs) ||
    age < 0 ||
    age >= PAYMENT_SNAPSHOT_MAX_AGE_MS
  ) {
    throw new Error("PAYMENT_SNAPSHOT_STALE");
  }

  if (previous) {
    if (snapshot.finalizedBlock < previous.finalizedBlock) {
      throw new Error("PAYMENT_FINALITY_REGRESSION");
    }

    if (
      snapshot.finalizedBlock === previous.finalizedBlock &&
      snapshot.finalizedHash !== previous.finalizedHash
    ) {
      throw new Error("PAYMENT_FINALITY_CONFLICT");
    }

    if (snapshot.specVersion !== previous.specVersion) {
      throw new Error("PAYMENT_RUNTIME_CHANGED");
    }
  }

  return {
    ...snapshot,
    networkChecksPassed: true as const,
  };
}
