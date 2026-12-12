import type { ApiPromise } from "@polkadot/api";

import {
  validateInferenceApproval,
  type InferenceApproval
} from "./inference-approval";

import {
  assertSignedOpenCryptography
} from "./signed-open-call";

import {
  saveRecovery,
  readRecovery
} from "./recovery-storage";

export async function prepareSignedOpenRecovery(
  api: ApiPromise,
  input: InferenceApproval,
  callHex: string,
  signed: Parameters<typeof assertSignedOpenCryptography>[3],
  password: string
) {
  const approval = validateInferenceApproval(input);

  const checked = await assertSignedOpenCryptography(
    api,
    approval,
    callHex,
    signed
  );

  const [health, finalizedHead, bestHeader] =
    await Promise.all([
      api.rpc.system.health(),
      api.rpc.chain.getFinalizedHead(),
      api.rpc.chain.getHeader()
    ]);

  if (health.isSyncing.isFalse !== true) {
    throw Error("OPEN_CHAIN_SYNCING");
  }

  const finalizedHeader =
    await api.rpc.chain.getHeader(finalizedHead);

  if (
    finalizedHeader.hash.toHex() !== finalizedHead.toHex()
  ) {
    throw Error("OPEN_FINALITY_MISMATCH");
  }

  const finalizedBlock =
    BigInt(finalizedHeader.number.toString());

  const bestBlock =
    BigInt(bestHeader.number.toString());

  if (bestBlock < finalizedBlock) {
    throw Error("OPEN_CHAIN_HEIGHT_MISMATCH");
  }

  const expiry = BigInt(approval.offerExpiryBlockRaw);

  if (expiry <= bestBlock + 75n) {
    throw Error("OPEN_OFFER_EXPIRED_OR_TOO_CLOSE");
  }

  const at = await api.at(finalizedHead);
  const bestAt = await api.at(bestHeader.hash);
  const nonce = BigInt(approval.offerNonceRaw);

  const [finalizedUsage, bestUsage] = await Promise.all([
    at.query.computeChannel.usedOfferNonces(
      approval.miner, nonce
    ),
    bestAt.query.computeChannel.usedOfferNonces(
      approval.miner, nonce
    )
  ]);

  if (
    !("isSome" in finalizedUsage) ||
    finalizedUsage.isSome !== false ||
    !("isSome" in bestUsage) ||
    bestUsage.isSome !== false
  ) {
    throw Error("OPEN_OFFER_NONCE_USED_OR_UNVERIFIED");
  }

  validateInferenceApproval(approval);

  const record = {
    version: 2,
    nonceVerifiedAtBlock: bestBlock.toString(),
    finalizedHash: finalizedHead.toHex(),
    via: "offer",
    stage: "prepared",
    approvalId: approval.approvalId,
    genesisHash: approval.genesisHash,
    wallet: approval.wallet,
    miner: approval.miner,
    channelId: checked.channelId,
    agentKey: checked.agentKey,
    model: approval.model,
    modelHash: approval.modelHash,
    measuredRoot: approval.measuredRoot,
    decodePolicyHash: approval.decodePolicyHash,
    enclaveKey: approval.enclaveKey,
    precision: approval.precision,
    endpoint: approval.endpoint,
    nonce: approval.offerNonceRaw,
    offerMessageHash: approval.offerMessageHash,
    escrowRaw: approval.escrowRaw,
    maxDurationBlocksRaw: approval.maxDurationBlocksRaw,
    approvedMaxRaw: approval.approvedMaxRaw,
    approvedMultiplierRaw: approval.approvedMultiplierRaw,
    approvalSnapshot: approval,
    callHex: checked.callHex,
    createdAtMs: Date.now()
  };

  await saveRecovery(
    approval.wallet,
    checked.channelId,
    "prepared",
    password,
    record
  );

  const stored = await readRecovery(
    approval.wallet,
    checked.channelId,
    "prepared",
    password
  );

  if (
    JSON.stringify(stored) !== JSON.stringify(record)
  ) {
    throw Error("PREPARED_RECOVERY_READBACK_MISMATCH");
  }

  return Object.freeze({
    ...checked,
    nonceUsageVerified: true as const,
    nonceVerifiedAtBlock: bestBlock.toString(),
    recoveryPersisted: true as const,
    paymentReady: false as const
  });
}
