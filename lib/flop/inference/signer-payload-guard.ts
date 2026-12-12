import type { ApiPromise } from "@polkadot/api";
import type {
  SignerPayloadJSON
} from "@polkadot/types/types";

import {
  decodeAddress,
  encodeAddress
} from "@polkadot/util-crypto";

import {
  validateInferenceApproval,
  type InferenceApproval
} from "./inference-approval";

export function assertOpeningSignerPayload(
  api: ApiPromise,
  input: InferenceApproval,
  source: SignerPayloadJSON,
  verifiedCallHex: string
) {
  const approval = validateInferenceApproval(input);
  const payload = structuredClone(source);

  if (
    encodeAddress(
      decodeAddress(payload.address), 42
    ) !== approval.wallet
  ) {
    throw Error("SIGNER_WALLET_MISMATCH");
  }

  if (
    payload.genesisHash.toLowerCase() !==
      approval.genesisHash ||
    api.genesisHash.toHex().toLowerCase() !==
      approval.genesisHash
  ) {
    throw Error("SIGNER_GENESIS_MISMATCH");
  }

  if (
    payload.method.toLowerCase() !==
      verifiedCallHex.toLowerCase()
  ) {
    throw Error("SIGNER_CALL_CHANGED");
  }

  if (
    BigInt(payload.specVersion) !==
      BigInt(api.runtimeVersion.specVersion.toString()) ||
    BigInt(payload.transactionVersion) !==
      BigInt(api.runtimeVersion.transactionVersion.toString())
  ) {
    throw Error("SIGNER_RUNTIME_MISMATCH");
  }

  if (BigInt(payload.tip) !== 0n) {
    throw Error("SIGNER_UNAPPROVED_TIP");
  }

  const assetId = Reflect.get(payload, "assetId");

  if (
    assetId !== undefined &&
    assetId !== null &&
    assetId !== "0x00"
  ) {
    throw Error("SIGNER_UNAPPROVED_FEE_ASSET");
  }

  const mode = Reflect.get(payload, "mode");

  if (
    mode !== undefined &&
    mode !== null &&
    mode !== 0
  ) {
    throw Error("SIGNER_UNSUPPORTED_METADATA_MODE");
  }

  const metadataHash = Reflect.get(payload, "metadataHash");

  if (
    metadataHash !== undefined &&
    metadataHash !== null &&
    metadataHash !== "0x00"
  ) {
    throw Error("SIGNER_UNAPPROVED_METADATA_HASH");
  }


  if (
    JSON.stringify(payload.signedExtensions) !==
    JSON.stringify(api.registry.signedExtensions)
  ) {
    throw Error("SIGNER_EXTENSIONS_MISMATCH");
  }

  if (payload.version !== api.extrinsicVersion) {
    throw Error("SIGNER_EXTRINSIC_VERSION_MISMATCH");
  }

  if (
    typeof payload.era !== "string" ||
    !/^0x[0-9a-fA-F]{4}$/.test(payload.era)
  ) {
    throw Error("SIGNER_MORTAL_ERA_REQUIRED");
  }

  if (
    !/^0x[0-9a-fA-F]{64}$/.test(payload.blockHash)
  ) {
    throw Error("SIGNER_INVALID_BLOCK_HASH");
  }

  return Object.freeze({
    approvalId: approval.approvalId,
    payload: Object.freeze(payload),
    payloadChecksPassed: true as const,
    paymentReady: false as const
  });
}


export async function assertOpeningPayloadFreshness(
  api: ApiPromise,
  input: InferenceApproval,
  source: SignerPayloadJSON,
  verifiedCallHex: string
) {
  const checked = assertOpeningSignerPayload(
    api, input, source, verifiedCallHex
  );

  const payload = checked.payload;

  const [header, finalizedHead, nonce] =
    await Promise.all([
      api.rpc.chain.getHeader(),
      api.rpc.chain.getFinalizedHead(),
      api.rpc.system.accountNextIndex(payload.address)
    ]);

  const currentBlock = BigInt(header.number.toString());
  const payloadBlock = BigInt(payload.blockNumber);

  if (
    payloadBlock > currentBlock ||
    currentBlock - payloadBlock > 64n
  ) {
    throw Error("SIGNER_REFERENCE_BLOCK_INVALID");
  }

  if (BigInt(payload.nonce) !== BigInt(nonce.toString())) {
    throw Error("SIGNER_NONCE_MISMATCH");
  }

  const finalizedHeader =
    await api.rpc.chain.getHeader(finalizedHead);

  if (
    finalizedHeader.hash.toHex() !== finalizedHead.toHex()
  ) {
    throw Error("SIGNER_FINALITY_MISMATCH");
  }

  const era = api.registry.createType(
    "ExtrinsicEra", payload.era
  );

  if (!era.isMortalEra) {
    throw Error("SIGNER_MORTAL_ERA_REQUIRED");
  }

  const mortal = era.asMortalEra;

  const birth = BigInt(
    mortal.birth(Number(payloadBlock))
  );

  const death = BigInt(
    mortal.death(Number(payloadBlock))
  );

  if (
    birth > currentBlock ||
    currentBlock >= death ||
    death - birth > 256n
  ) {
    throw Error("SIGNER_ERA_INVALID");
  }

  const referenceHash =
    await api.rpc.chain.getBlockHash(birth.toString());

  if (
    referenceHash.toHex().toLowerCase() !==
    payload.blockHash.toLowerCase()
  ) {
    throw Error("SIGNER_REFERENCE_HASH_MISMATCH");
  }

  validateInferenceApproval(input);

  return Object.freeze({
    ...checked,
    nonceVerified: true as const,
    eraVerified: true as const,
    referenceHashVerified: true as const,
    checkedAtMs: Date.now(),
    paymentReady: false as const
  });
}
