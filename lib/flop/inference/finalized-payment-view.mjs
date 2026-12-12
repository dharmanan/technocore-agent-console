import {
  assertPaymentNetwork
} from "./network-guard.ts";

const GENESIS =
  "0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800";

export async function readFinalizedPaymentView(
  api,
  previous
) {
  const checkedAtMs = Date.now();

  const previousSnapshot = previous === undefined
    ? undefined
    : structuredClone(previous);

  const genesisHash =
    api.genesisHash.toHex().toLowerCase();

  if (genesisHash !== GENESIS) {
    throw new Error("PAYMENT_GENESIS_UNVERIFIED");
  }

  const [health, head] = await Promise.all([
    api.rpc.system.health(),
    api.rpc.chain.getFinalizedHead(),
  ]);

  if (health.isSyncing?.isFalse !== true) {
    throw new Error("PAYMENT_RPC_SYNCING_OR_UNKNOWN");
  }

  const finalizedHash =
    head.toHex().toLowerCase();

  if (!/^0x[0-9a-f]{64}$/.test(finalizedHash)) {
    throw new Error("PAYMENT_INVALID_FINALITY");
  }

  const [header, runtime, at] = await Promise.all([
    api.rpc.chain.getHeader(finalizedHash),
    api.rpc.state.getRuntimeVersion(finalizedHash),
    api.at(finalizedHash),
  ]);

  if (
    header.hash.toHex().toLowerCase() !==
    finalizedHash
  ) {
    throw new Error("PAYMENT_HEADER_HASH_MISMATCH");
  }

  const finalizedBlock =
    Number(header.number.toString());

  const specVersion =
    Number(runtime.specVersion.toString());

  const decimals =
    api.registry.chainDecimals;

  if (
    !Array.isArray(decimals) ||
    decimals.length !== 1 ||
    decimals[0] !== 18
  ) {
    throw new Error("PAYMENT_INVALID_DECIMALS");
  }

  if (
    Number(at.runtimeVersion.specVersion.toString()) !==
    specVersion
  ) {
    throw new Error("PAYMENT_VIEW_RUNTIME_MISMATCH");
  }

  const finalHealth =
    await api.rpc.system.health();

  if (finalHealth.isSyncing?.isFalse !== true) {
    throw new Error("PAYMENT_RPC_SYNCING_OR_UNKNOWN");
  }

  const snapshot = Object.freeze({
    genesisHash,
    genesisVerified: true,
    syncing: false,
    finalizedHash,
    finalizedBlock,
    checkedAtMs,
    specVersion,
    decimals: decimals[0],
  });

  assertPaymentNetwork(
    snapshot,
    Date.now(),
    previousSnapshot
  );

  return Object.freeze({
    snapshot,
    at,
    paymentReady: false,
  });
}
