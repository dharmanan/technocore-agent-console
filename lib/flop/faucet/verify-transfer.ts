import type { ApiPromise } from "@polkadot/api";
import type { Vec } from "@polkadot/types-codec";
import type { EventRecord } from "@polkadot/types/interfaces";


import {
  decodeAddress,
  encodeAddress,
} from "@polkadot/util-crypto";

const GENESIS =
  "0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800";

type TransferInput = {
  address: string;
  signer: string;
  txHash: string;
  blockNumber: number;
};

function normalize(address: string): string {
  const key = decodeAddress(address);

  if (key.length !== 32) {
    throw new Error("INVALID_ADDRESS");
  }

  return encodeAddress(key, 42);
}

export async function verifyFinalizedTransfer(
  api: ApiPromise,
  input: TransferInput
) {
  if (api.genesisHash.toHex().toLowerCase() !== GENESIS) {
    throw new Error("GENESIS_MISMATCH");
  }

  if (api.registry.chainDecimals[0] !== 18) {
    throw new Error("INVALID_CHAIN_DECIMALS");
  }

  const recipient = normalize(input.address);
  const sender = normalize(input.signer);
  const txHash = input.txHash.toLowerCase();
  const number = input.blockNumber;

  if (!/^0x[0-9a-f]{64}$/.test(txHash)) {
    throw new Error("INVALID_TRANSACTION_HASH");
  }

  if (!Number.isSafeInteger(number) || number < 0) {
    throw new Error("INVALID_BLOCK_NUMBER");
  }

  const finalizedHash =
    await api.rpc.chain.getFinalizedHead();

  const finalizedHeader =
    await api.rpc.chain.getHeader(finalizedHash);

  const finalizedBlock =
    finalizedHeader.number.toNumber();

  if (number > finalizedBlock) {
    return {
      status: "not_finalized",
      finalizedVerified: false,
    } as const;
  }

  const canonicalFinalized =
    await api.rpc.chain.getBlockHash(finalizedBlock);

  if (
    canonicalFinalized.toHex() !== finalizedHash.toHex()
  ) {
    throw new Error("FINALIZED_CHAIN_MISMATCH");
  }

  const blockHash =
    await api.rpc.chain.getBlockHash(number);

  const signedBlock =
    await api.rpc.chain.getBlock(blockHash);

  if (
    signedBlock.block.header.number.toNumber() !== number ||
    signedBlock.block.header.hash.toHex() !== blockHash.toHex()
  ) {
    throw new Error("BLOCK_MISMATCH");
  }

  const matching = signedBlock.block.extrinsics
    .map((extrinsic, index) => ({ extrinsic, index }))
    .filter(({ extrinsic }) =>
      extrinsic.hash.toHex().toLowerCase() === txHash
    );

  if (matching.length !== 1) {
    return {
      status: "transaction_not_found_in_block",
      finalizedVerified: false,
    } as const;
  }

  const { index, extrinsic } = matching[0];

  if (
    !extrinsic.isSigned ||
    normalize(extrinsic.signer.toString()) !== sender
  ) {
    return {
      status: "signer_mismatch",
      finalizedVerified: false,
    } as const;
  }

  const at = await api.at(blockHash);
  const records = await at.query.system.events() as Vec<EventRecord>;

  if (!Array.isArray(records)) {
    throw new Error("INVALID_EVENT_RECORDS");
  }

  const events = Array.from(records).filter(record =>
    record.phase.isApplyExtrinsic &&
    record.phase.asApplyExtrinsic.toNumber() === index
  );

  const successful = events.filter(record =>
    record.event.section === "system" &&
    record.event.method === "ExtrinsicSuccess"
  );

  const failed = events.some(record =>
    record.event.section === "system" &&
    record.event.method === "ExtrinsicFailed"
  );

  if (successful.length !== 1 || failed) {
    return {
      status: "extrinsic_not_successful",
      finalizedVerified: false,
    } as const;
  }

  const transfers = events.filter(record =>
    record.event.section === "balances" &&
    record.event.method === "Transfer" &&
    record.event.data.length === 3 &&
    normalize(record.event.data[0].toString()) === sender &&
    normalize(record.event.data[1].toString()) === recipient
  );

  if (transfers.length !== 1) {
    return {
      status: "transfer_not_verified",
      finalizedVerified: false,
    } as const;
  }

  const amountRaw = BigInt(
    transfers[0].event.data[2].toString()
  );

  if (amountRaw <= 0n) {
    throw new Error("INVALID_TRANSFER_AMOUNT");
  }

  const currentHash =
    await api.rpc.chain.getBlockHash(number);

  const currentFinalized =
    await api.rpc.chain.getBlockHash(finalizedBlock);

  if (
    currentHash.toHex() !== blockHash.toHex() ||
    currentFinalized.toHex() !== finalizedHash.toHex()
  ) {
    throw new Error("CANONICAL_CHAIN_CHANGED");
  }

  return {
    status: "transfer_finalized",
    finalizedVerified: true,
    claimNonceVerified: false,
    address: recipient,
    signer: sender,
    txHash,
    amountRaw: amountRaw.toString(),
    blockNumber: number,
    blockHash: blockHash.toHex(),
    extrinsicIndex: index,
    finalizedBlock,
    checkedAt: new Date().toISOString(),
  } as const;
}
