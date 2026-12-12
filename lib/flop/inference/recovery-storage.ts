import {
  encryptRecovery,
  decryptRecovery,
  type EncryptedRecovery,
} from "./recovery-crypto";

import {
  decodeAddress,
  encodeAddress,
} from "@polkadot/util-crypto";
import type { ApiPromise } from "@polkadot/api";
import { verifyChannelVoucher } from "./browser-chain";

const GENESIS =
  "0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800";

const PREFIX = "technocore.flop.testnet.inference.v1.";

type Stage = "prepared" | "verified" | "terminal" | "voucher";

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
    if (stage === "terminal" && await readRecovery(address, channelId, "verified", password) === null) {
      throw new Error("VERIFIED_RECOVERY_MISSING");
    }
    if (stage === "voucher" && await readRecovery(address, channelId, "terminal", password) === null) {
      throw new Error("TERMINAL_RECOVERY_MISSING");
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
      /^(0x[0-9a-f]{64})\.(prepared|verified|terminal|voucher)$/
    );

    if (match) channels.add(match[1]);
  }

  return [...channels].sort();
}

// A missing channel or unavailable finality remains unresolved. Only an
// authenticated prepared record and a finalized Closed state lift the block.
export async function assertNoUnresolvedRecovery(api: ApiPromise, address: string, password: string): Promise<void> {
  const wallet = normalize(address);
  const channels = listRecoveryChannels(wallet);
  if (channels.length === 0) return;
  if (api.genesisHash.toHex().toLowerCase() !== GENESIS) throw Error("RECOVERY_CHAIN_MISMATCH");
  const [health, head] = await Promise.all([api.rpc.system.health(), api.rpc.chain.getFinalizedHead()]);
  if (health.isSyncing.isFalse !== true) throw Error("RECOVERY_CHAIN_UNAVAILABLE");
  const [header, at] = await Promise.all([api.rpc.chain.getHeader(head), api.at(head)]);
  if (header.hash.toHex().toLowerCase() !== head.toHex().toLowerCase()) throw Error("RECOVERY_FINALITY_MISMATCH");
  for (const channel of channels) {
    const prepared = await readRecovery(wallet, channel, "prepared", password) as Record<string, unknown> | null;
    if (!prepared || prepared.wallet !== wallet || prepared.channelId !== channel || prepared.genesisHash !== GENESIS) {
      throw Error("RECOVERY_RECORD_UNVERIFIED");
    }
    const raw = await at.query.computeChannel.channels(channel) as unknown as {
      isSome?: boolean; unwrap?: () => { state?: { type?: string } };
    };
    if (raw?.isSome !== true || typeof raw.unwrap !== "function" || raw.unwrap().state?.type !== "Closed") {
      throw Error("EXISTING_CHANNEL_REQUIRES_REVIEW");
    }
  }
}

export async function inspectRecoveryHistory(api: ApiPromise, address: string, password: string) {
  const wallet = normalize(address);
  const channels = listRecoveryChannels(wallet);
  if (channels.length > 100) throw Error("RECOVERY_HISTORY_TOO_LARGE");
  if (api.genesisHash.toHex().toLowerCase() !== GENESIS) throw Error("RECOVERY_CHAIN_MISMATCH");
  const [health, head] = await Promise.all([api.rpc.system.health(), api.rpc.chain.getFinalizedHead()]);
  if (health.isSyncing.isFalse !== true) throw Error("RECOVERY_CHAIN_UNAVAILABLE");
  const [header, at] = await Promise.all([api.rpc.chain.getHeader(head), api.at(head)]);
  if (header.hash.toHex().toLowerCase() !== head.toHex().toLowerCase()) throw Error("RECOVERY_FINALITY_MISMATCH");
  const records = [];
  for (const channelId of channels) {
    const prepared = await readRecovery(wallet, channelId, "prepared", password) as Record<string, unknown> | null;
    if (!prepared || prepared.wallet !== wallet || prepared.channelId !== channelId || prepared.genesisHash !== GENESIS) throw Error("RECOVERY_RECORD_UNVERIFIED");
    const evidence = await readRecovery(wallet, channelId, "verified", password) as Record<string, unknown> | null;
    if (evidence && (evidence.channel !== channelId || evidence.wallet !== wallet)) throw Error("VERIFIED_RECOVERY_MISMATCH");
    const terminal = await readRecovery(wallet, channelId, "terminal", password) as Record<string, unknown> | null;
    if (terminal && (terminal.channel !== channelId || terminal.wallet !== wallet)) throw Error("TERMINAL_RECOVERY_MISMATCH");
    const voucher = await readRecovery(wallet, channelId, "voucher", password) as Record<string, unknown> | null;
    let voucherVerified = false;
    if (voucher && terminal && voucher.channelId === channelId && voucher.txHash === terminal.settleTx &&
        typeof voucher.txHash === "string" && typeof voucher.blockNumber === "number") {
      try {
        const check = await verifyChannelVoucher(api, wallet, channelId, voucher.txHash, voucher.blockNumber);
        voucherVerified = check.verified === true && check.amountRaw === voucher.amountRaw;
      } catch { voucherVerified = false; }
    }
    const raw = await at.query.computeChannel.channels(channelId) as unknown as { isSome?: boolean; unwrap?: () => { state?: { type?: string } } };
    const state = raw?.isSome === true && typeof raw.unwrap === "function" ? raw.unwrap().state?.type : undefined;
    records.push({ channelId, state: typeof state === "string" ? state : "Unknown", receiptSaved: evidence !== null,
      settlementReported: terminal !== null, settleTx: typeof terminal?.settleTx === "string" ? terminal.settleTx : null, voucherVerified,
      finalizedBlock: header.number.toString(), paymentReady: false as const });
  }
  return records;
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

  // Serialize all recovery approvals for the same channel.
  const channelLock = PREFIX + wallet + "." + channel +
    ".recovery-lock";

  return navigator.locks.request(channelLock, async () => {
    if (await readRecovery(
      wallet, channel, "prepared", password
    ) === null) {
      throw new Error("PREPARED_RECOVERY_MISSING");
    }

    // A different approval ID must not bypass an unresolved
    // reservation for the same exact transaction call.
    const spendingPrefix = PREFIX + wallet + "." +
      channel + ".spending.";

    for (let i = 0; i < window.localStorage.length; i++) {
      const otherKey = window.localStorage.key(i);

      if (
        !otherKey ||
        otherKey === key ||
        !otherKey.startsWith(spendingPrefix)
      ) continue;

      const otherId = otherKey.slice(spendingPrefix.length);

      if (!/^[0-9a-f]{32,64}$/.test(otherId)) {
        throw Error("RECOVERY_APPROVAL_INVALID");
      }

      const raw = window.localStorage.getItem(otherKey);

      if (!raw || raw.length > 2100000) {
        throw Error("RECOVERY_RESERVATION_UNVERIFIED");
      }

      const otherAad = [
        "technocore-recovery-spending/v1",
        GENESIS, wallet, channel, otherId
      ].join("|");

      const previousApproval = await decryptRecovery(
        JSON.parse(raw) as EncryptedRecovery,
        password,
        otherAad
      ) as Record<string, unknown>;

      if (
        previousApproval.version !== 2 ||
        previousApproval.wallet !== wallet ||
        previousApproval.channel !== channel ||
        previousApproval.approvalId !== otherId ||
        !Array.isArray(previousApproval.reservations)
      ) {
        throw Error("RECOVERY_RESERVATION_UNVERIFIED");
      }

      for (const reservation of previousApproval.reservations) {
        if (
          !reservation ||
          typeof reservation.callHex !== "string"
        ) {
          throw Error("RECOVERY_RESERVATION_UNVERIFIED");
        }

        if (reservation.callHex === callHex) {
          throw Error("RECOVERY_PREVIOUS_SUBMISSION_UNRESOLVED");
        }
      }
    }

    // Every transaction under one approval consumes its shared cap. An
    // uncertain submission remains reserved and cannot be submitted twice.
    const previous = window.localStorage.getItem(key);
    let reservations: { callHex: string; feeRaw: string }[] = [];
    if (previous !== null) {
      if (previous.length > 2100000) throw new Error("RECOVERY_RECORD_TOO_LARGE");
      const old = await decryptRecovery(JSON.parse(previous) as EncryptedRecovery, password, aad) as Record<string, unknown>;
      if (old.version !== 2 || old.wallet !== wallet || old.channel !== channel ||
          old.approvalId !== approvalId || old.approvedCapRaw !== cap.toString() || !Array.isArray(old.reservations) || old.reservations.length >= 100) {
        throw new Error("RECOVERY_APPROVAL_INVALID");
      }
      reservations = old.reservations as { callHex: string; feeRaw: string }[];
    }
    let total = 0n;
    for (const item of reservations) {
      if (!item || typeof item.callHex !== "string" || !/^0x(?:[0-9a-f]{2}){1,100000}$/.test(item.callHex)) {
        throw new Error("RECOVERY_APPROVAL_INVALID");
      }
      if (item.callHex === callHex) throw new Error("RECOVERY_APPROVAL_ALREADY_USED");
      total += parseAmount(item.feeRaw);
      if (total > cap) throw new Error("RECOVERY_APPROVAL_INVALID");
    }
    if (total + fee > cap) throw new Error("RECOVERY_APPROVAL_REQUIRED");
    const record = {
      version: 2,
      wallet,
      channel,
      approvalId,
      approvedCapRaw: cap.toString(),
      reservedFeeRaw: (total + fee).toString(),
      reservations: [...reservations, { callHex, feeRaw: fee.toString() }],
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


export async function saveRecoveryOutcome(
  address: string,
  channelId: string,
  approvalId: string,
  callHex: string,
  password: string,
  outcome: {
    action: "timeout" | "finalize" | "forceSettle";
    txHash: string;
    finalized: boolean;
    fromBlockRaw?: string;
  }
): Promise<void> {
  const wallet = normalize(address);
  const channel = validateChannel(channelId);

  if (
    !/^[0-9a-f]{32,64}$/.test(approvalId) ||
    !/^0x(?:[0-9a-f]{2}){1,100000}$/.test(callHex) ||
    !/^0x[0-9a-f]{64}$/i.test(outcome.txHash) ||
    typeof outcome.finalized !== "boolean" ||
    (outcome.fromBlockRaw !== undefined &&
      (!/^(0|[1-9][0-9]{0,15})$/.test(outcome.fromBlockRaw) ||
       !Number.isSafeInteger(Number(outcome.fromBlockRaw)))) ||
    !["timeout", "finalize", "forceSettle"].includes(outcome.action)
  ) {
    throw Error("INVALID_RECOVERY_OUTCOME");
  }

  if (!navigator.locks) {
    throw Error("RECOVERY_LOCK_UNAVAILABLE");
  }

  const prefix = PREFIX + wallet + "." + channel;
  const key = prefix + ".spending." + approvalId;

  const aad = [
    "technocore-recovery-spending/v1",
    GENESIS, wallet, channel, approvalId
  ].join("|");

  await navigator.locks.request(
    prefix + ".recovery-lock",
    async () => {
      const raw = window.localStorage.getItem(key);

      if (!raw || raw.length > 2100000) {
        throw Error("RECOVERY_RESERVATION_UNVERIFIED");
      }

      const record = await decryptRecovery(
        JSON.parse(raw) as EncryptedRecovery,
        password,
        aad
      ) as Record<string, unknown>;

      if (
        record.version !== 2 ||
        record.wallet !== wallet ||
        record.channel !== channel ||
        record.approvalId !== approvalId ||
        !Array.isArray(record.reservations)
      ) {
        throw Error("RECOVERY_RESERVATION_UNVERIFIED");
      }

      const matches = record.reservations.filter(
        item => item.callHex === callHex
      );

      if (matches.length !== 1) {
        throw Error("RECOVERY_RESERVATION_UNVERIFIED");
      }

      const reservation = matches[0];

      const nextOutcome = {
        action: outcome.action,
        txHash: outcome.txHash.toLowerCase(),
        finalized: outcome.finalized,
        fromBlockRaw: outcome.fromBlockRaw ??
          reservation.outcome?.fromBlockRaw ?? null
      };

      if (reservation.outcome) {
        const previous = reservation.outcome;

        if (
          previous.action !== nextOutcome.action ||
          previous.txHash !== nextOutcome.txHash ||
          (previous.fromBlockRaw != null &&
           previous.fromBlockRaw !== nextOutcome.fromBlockRaw) ||
          typeof previous.finalized !== "boolean"
        ) {
          throw Error("RECOVERY_OUTCOME_CONFLICT");
        }

        // Never downgrade a finalized outcome.
        if (previous.finalized || !nextOutcome.finalized) {
          return;
        }
      }

      reservation.outcome = nextOutcome;

      const encrypted = await encryptRecovery(
        record, password, aad
      );

      const serialized = JSON.stringify(encrypted);

      window.localStorage.setItem(key, serialized);

      if (window.localStorage.getItem(key) !== serialized) {
        throw Error("RECOVERY_PERSISTENCE_FAILED");
      }

      const restored = await decryptRecovery(
        encrypted, password, aad
      );

      if (JSON.stringify(restored) !== JSON.stringify(record)) {
        throw Error("RECOVERY_READBACK_FAILED");
      }
    }
  );
}


export async function listRecoverySubmissions(
  address: string,
  channelId: string,
  password: string
) {
  const wallet = normalize(address);
  const channel = validateChannel(channelId);

  const prefix = PREFIX + wallet + "." + channel;
  const spendingPrefix = prefix + ".spending.";

  if (!navigator.locks) {
    throw Error("RECOVERY_LOCK_UNAVAILABLE");
  }

  return navigator.locks.request(
    prefix + ".recovery-lock",
    async () => {
      const submissions: {
        approvalId: string;
        callHex: string;
        feeRaw: string;
        action: string | null;
        txHash: string | null;
        finalized: boolean;
        fromBlockRaw: string | null;
      }[] = [];

      for (let i = 0; i < window.localStorage.length; i++) {
        const key = window.localStorage.key(i);

        if (!key || !key.startsWith(spendingPrefix)) {
          continue;
        }

        const approvalId = key.slice(spendingPrefix.length);

        if (!/^[0-9a-f]{32,64}$/.test(approvalId)) {
          throw Error("RECOVERY_APPROVAL_INVALID");
        }

        const raw = window.localStorage.getItem(key);

        if (!raw || raw.length > 2100000) {
          throw Error("RECOVERY_RESERVATION_UNVERIFIED");
        }

        const aad = [
          "technocore-recovery-spending/v1",
          GENESIS, wallet, channel, approvalId
        ].join("|");

        const record = await decryptRecovery(
          JSON.parse(raw) as EncryptedRecovery,
          password,
          aad
        ) as Record<string, unknown>;

        if (
          record.version !== 2 ||
          record.wallet !== wallet ||
          record.channel !== channel ||
          record.approvalId !== approvalId ||
          !Array.isArray(record.reservations) ||
          record.reservations.length > 100
        ) {
          throw Error("RECOVERY_RESERVATION_UNVERIFIED");
        }

        for (const item of record.reservations) {
          if (
            !item ||
            typeof item.callHex !== "string" ||
            !/^0x(?:[0-9a-f]{2}){1,100000}$/.test(item.callHex) ||
            typeof item.feeRaw !== "string" ||
            !/^[1-9][0-9]{0,38}$/.test(item.feeRaw) ||
            BigInt(item.feeRaw) >= (1n << 128n)
          ) {
            throw Error("RECOVERY_RESERVATION_UNVERIFIED");
          }

          const outcome = item.outcome;

          if (
            outcome &&
            (
              !["timeout", "finalize", "forceSettle"].includes(
                outcome.action
              ) ||
              typeof outcome.txHash !== "string" ||
              !/^0x[0-9a-f]{64}$/.test(outcome.txHash) ||
              typeof outcome.finalized !== "boolean"
            )
          ) {
            throw Error("RECOVERY_OUTCOME_INVALID");
          }

          submissions.push({
            approvalId,
            callHex: item.callHex,
            feeRaw: item.feeRaw,
            action: outcome?.action ?? null,
            txHash: outcome?.txHash ?? null,
            finalized: outcome?.finalized === true,
            fromBlockRaw: outcome?.fromBlockRaw ?? null
          });
        }

        if (submissions.length > 1000) {
          throw Error("RECOVERY_HISTORY_TOO_LARGE");
        }
      }

      return submissions;
    }
  );
}


export async function reconcileSavedRecovery(
  api: ApiPromise,
  address: string,
  channelId: string,
  password: string
) {
  const { reconcileRecoverySubmission } =
    await import("./browser-chain");

  const submissions = await listRecoverySubmissions(
    address, channelId, password
  );

  const results = [];

  for (const submission of submissions) {
    if (
      !submission.txHash ||
      !submission.action ||
      !submission.fromBlockRaw
    ) {
      results.push({
        ...submission,
        chainVerified: false,
        reason: "submission_metadata_missing"
      });
      continue;
    }

    try {
      const result = await reconcileRecoverySubmission(
        api,
        address,
        channelId,
        submission,
        submission.fromBlockRaw
      );

      if (result.verified) {
        await saveRecoveryOutcome(
          address,
          channelId,
          submission.approvalId,
          submission.callHex,
          password,
          {
            action: submission.action as
              "timeout" | "finalize" | "forceSettle",
            txHash: submission.txHash,
            finalized: true,
            fromBlockRaw: submission.fromBlockRaw
          }
        );
      }

      results.push({
        ...submission,
        finalized: result.verified ||
          submission.finalized,
        chainVerified: result.verified,
        reason: result.verified
          ? null
          : result.reason
      });
    } catch {
      results.push({
        ...submission,
        chainVerified: false,
        reason: "reconciliation_unavailable"
      });
    }
  }

  return results;
}
