import { canRotateNonce } from "./nonce-policy";
import { decodeAddress, encodeAddress } from "@polkadot/util-crypto";

const PREFIX = "technocore.flop.testnet.claim.v1.";

export type SignedClaim = {
  address: string;
  nonce: string;
  signature: string;
};

export type ClaimRecord = SignedClaim & {
  createdAt: string;
  status:
    | "prepared"
    | "pending"
    | "unknown"
    | "retry_later"
    | "accepted"
    | "refused";
  attempts: number;
  retryAt: number;
  txHash: string | null;
  reason?: string | null;
  priorUncertainty?: boolean;
  receipt?: string | null;
  queue?: "busy" | null;
  reportedAmount?: number | null;
  reportedTransferStatus?: "included" | "finalized" | null;
  upstreamStatus?: number | null;
};

function normalizeAddress(address: string): string {
  const bytes = decodeAddress(address);

  if (bytes.length !== 32) {
    throw new Error("INVALID_ADDRESS");
  }

  return encodeAddress(bytes, 42);
}

function key(address: string): string {
  return PREFIX + normalizeAddress(address);
}

function valid(record: ClaimRecord): boolean {
  return (
    !!record &&
    typeof record.address === "string" &&
    /^(0|[1-9][0-9]{0,18})$/.test(record.nonce) &&
    /^0x[0-9a-fA-F]{128}$/.test(record.signature) &&
    Number.isFinite(Date.parse(record.createdAt)) &&
    [
      "prepared",
      "pending",
      "unknown",
      "retry_later",
      "accepted",
      "refused",
    ].includes(record.status) &&
    Number.isSafeInteger(record.attempts) &&
    record.attempts >= 0 &&
    Number.isSafeInteger(record.retryAt) &&
    record.retryAt >= 0 &&
    (
      record.priorUncertainty === undefined ||
      typeof record.priorUncertainty === "boolean"
    ) &&
    (
      record.receipt === undefined ||
      record.receipt === null ||
      (
        typeof record.receipt === "string" &&
        /^0x[0-9a-f]{32}$/.test(record.receipt)
      )
    ) &&
    (
      record.status !== "pending" ||
      typeof record.receipt === "string"
    ) &&
    (
      record.queue === undefined ||
      record.queue === null ||
      record.queue === "busy"
    ) &&
    (
      record.reportedAmount === undefined ||
      record.reportedAmount === null ||
      (
        Number.isSafeInteger(record.reportedAmount) &&
        record.reportedAmount > 0
      )
    ) &&
    (
      record.reportedTransferStatus === undefined ||
      record.reportedTransferStatus === null ||
      record.reportedTransferStatus === "included" ||
      record.reportedTransferStatus === "finalized"
    ) &&
    (
      record.reason === undefined ||
      record.reason === null ||
      (
        typeof record.reason === "string" &&
        /^[a-z0-9_]{1,80}$/.test(record.reason)
      )
    ) &&
    (
      record.upstreamStatus === undefined ||
      record.upstreamStatus === null ||
      (
        Number.isInteger(record.upstreamStatus) &&
        record.upstreamStatus >= 100 &&
        record.upstreamStatus <= 599
      )
    ) &&
    (
      record.txHash === null ||
      /^0x[0-9a-fA-F]{64}$/.test(record.txHash)
    )
  );
}

export function loadClaim(
  address: string
): ClaimRecord | null {
  const normalized = normalizeAddress(address);
  const raw = window.localStorage.getItem(key(normalized));

  if (!raw) return null;

  if (raw.length > 8192) {
    throw new Error("INVALID_CLAIM_RECORD");
  }

  const record = JSON.parse(raw) as ClaimRecord;

  if (!valid(record) || record.address !== normalized) {
    throw new Error("INVALID_CLAIM_RECORD");
  }

  return record;
}

export function saveNewClaim(
  claim: SignedClaim
): ClaimRecord {
  const address = normalizeAddress(claim.address);

  if (loadClaim(address)) {
    throw new Error("CLAIM_ALREADY_EXISTS");
  }

  const record: ClaimRecord = {
    address,
    nonce: claim.nonce,
    signature: claim.signature,
    createdAt: new Date().toISOString(),
    status: "prepared",
    attempts: 0,
    retryAt: 0,
    txHash: null,
  };

  if (!valid(record)) {
    throw new Error("INVALID_CLAIM_RECORD");
  }

  window.localStorage.setItem(
    key(address),
    JSON.stringify(record)
  );

  return record;
}

export function updateClaim(
  address: string,
  nonce: string,
  update: Pick<
    ClaimRecord,
    "status" | "attempts" | "retryAt" | "txHash" | "reason" | "upstreamStatus"
    | "receipt" | "queue"
    | "reportedAmount" | "reportedTransferStatus"
    | "priorUncertainty"
  >
): ClaimRecord {
  const current = loadClaim(address);

  if (!current || current.nonce !== nonce) {
    throw new Error("CLAIM_MISMATCH");
  }

  if (
    update.attempts < current.attempts ||
    (
      current.receipt != null &&
      update.receipt !== undefined &&
      current.receipt !== update.receipt
    ) ||
    (current.txHash !== null &&
      current.txHash !== update.txHash)
  ) {
    throw new Error("INVALID_CLAIM_UPDATE");
  }

  const record: ClaimRecord = {
    ...current,
    status: update.status,
    priorUncertainty:
      current.priorUncertainty === true ||
      update.priorUncertainty === true,
    attempts: update.attempts,
    retryAt: update.retryAt,
    txHash: update.txHash,
    reason:
      update.reason === undefined
        ? current.reason
        : update.reason,
    receipt: update.receipt ?? current.receipt ?? null,
    queue:
      Object.prototype.hasOwnProperty.call(update, "queue")
        ? update.queue
        : current.queue,
    reportedAmount:
      update.reportedAmount ?? current.reportedAmount ?? null,
    reportedTransferStatus:
      update.reportedTransferStatus ??
      current.reportedTransferStatus ?? null,
    upstreamStatus:
      update.upstreamStatus === undefined
        ? current.upstreamStatus
        : update.upstreamStatus,
  };

  if (!valid(record)) {
    throw new Error("INVALID_CLAIM_RECORD");
  }

  window.localStorage.setItem(
    key(address),
    JSON.stringify(record)
  );

  return record;
}



function archiveFailedClaim(claim: ClaimRecord): void {
  const archiveKey =
    "technocore.flop.testnet.claim.archive.v1." +
    claim.address + "." + claim.nonce;

  const archived = {
    address: claim.address,
    nonce: claim.nonce,
    createdAt: claim.createdAt,
    archivedAt: new Date().toISOString(),
    status: claim.status,
    attempts: claim.attempts,
    retryAt: claim.retryAt,
    reason: claim.reason ?? null,
    upstreamStatus: claim.upstreamStatus ?? null,
    queue: claim.queue ?? null,
    txHash: claim.txHash,
    priorUncertainty: claim.priorUncertainty,
  };

  if (window.localStorage.getItem(archiveKey) === null) {
    window.localStorage.setItem(
      archiveKey,
      JSON.stringify(archived)
    );
  }
}

export function replaceFailedClaim(
  previousNonce: string,
  signed: SignedClaim
): ClaimRecord {
  const address = normalizeAddress(signed.address);
  const current = loadClaim(address);

  if (
    !current ||
    current.nonce !== previousNonce ||
    !canRotateNonce(current)
  ) {
    throw new Error("NONCE_ROTATION_NOT_ALLOWED");
  }

  if (
    !/^(0|[1-9][0-9]{0,18})$/.test(signed.nonce) ||
    BigInt(signed.nonce) <= BigInt(current.nonce)
  ) {
    throw new Error("NONCE_NOT_INCREASING");
  }

  const record: ClaimRecord = {
    address,
    nonce: signed.nonce,
    signature: signed.signature,
    createdAt: new Date().toISOString(),
    status: "prepared",
    attempts: 0,
    retryAt: 0,
    txHash: null,
    receipt: null,
    queue: null,
    reason: null,
    upstreamStatus: null,
    reportedAmount: null,
    reportedTransferStatus: null,
  };

  if (!valid(record)) {
    throw new Error("INVALID_CLAIM_RECORD");
  }

  archiveFailedClaim(current);

  window.localStorage.setItem(
    key(address),
    JSON.stringify(record)
  );

  return record;
}
