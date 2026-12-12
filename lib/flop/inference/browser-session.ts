"use client";

import { withUnlockedWallet, type WalletRecord } from "../wallet/keystore";
import { prepareBrowserOpeningSignature } from "./browser-opening-signer";
import type { InferenceApproval } from "./inference-approval";
import type { SignerPayloadJSON } from "@polkadot/types/types";
import { assertApprovedRequest } from "./request-guard";
import { readRecovery, saveRecovery } from "./recovery-storage";
import {
  withBrowserChain,
  locateFinalizedSettlement,
  verifyChannelVoucher
} from "./browser-chain";
import { hexToU8a, u8aToHex } from "@polkadot/util";
import { ready, verifyEnclaveLeaf, verifyReceipt, encodeChatTurnEnvelope, blake2_256, turnEvidenceHash, reconstructLeafVersioned, merkleRootFromPath, decodeTextTurnOutput } from "./browser-sdk-crypto";

type Credentials = Readonly<{ id: string; token: string }>;
const path = "/api/flop/inference/session";

// Validate independently in the browser before persisting or acknowledging a
// single-turn receipt. The server's assertion alone is not a payment proof.
export async function assertEvidenceCryptography(approval: InferenceApproval, plan: Record<string, unknown>, prompt: string, prepared: Record<string, unknown>, evidence: any) {
  const bytes = (value: unknown, length?: number) => {
    if (typeof value !== "string" || !/^0x(?:[0-9a-f]{2})*$/i.test(value) || value.length > 2097154 || (length !== undefined && value.length !== 2 + length * 2)) throw Error("INVALID_EVIDENCE_BYTES");
    return hexToU8a(value);
  };
  const number = (value: unknown) => {
    if (typeof value !== "string" || !/^(0|[1-9][0-9]{0,38})$/.test(value)) throw Error("INVALID_EVIDENCE_AMOUNT");
    const result = BigInt(value);
    if (result >= (1n << 128n)) throw Error("INVALID_EVIDENCE_AMOUNT");
    return result;
  };
  const r = evidence?.receipt, c = evidence?.claim;
  if (!r || !c || r.turnIndex !== 0 || !Array.isArray(c.verifiedTurns) || c.verifiedTurns.length !== 1 ||
      r.decodePolicyHash !== approval.decodePolicyHash || c.claimedMeasuredRoot !== approval.measuredRoot ||
      c.channelId !== prepared.channelId || evidence.channel !== prepared.channelId || typeof prepared.agentKey !== "string") throw Error("EVIDENCE_IDENTITY_MISMATCH");
  const channel = bytes(c.channelId, 32), hIn = bytes(r.hIn, 32), hOut = bytes(r.hOut, 32), output = bytes(r.output);
  const gn = number(r.gN), aggregate = number(c.aggregateGn), payable = number(c.payable);
  if (aggregate !== gn || payable > BigInt(approval.escrowRaw)) throw Error("EVIDENCE_AMOUNT_MISMATCH");
  const inputMatches = ["flop.chat-turn.v1", "flop.chat-turn.v2"].some(version => {
    try {
      const input = encodeChatTurnEnvelope({ version: version as "flop.chat-turn.v1" | "flop.chat-turn.v2", model: approval.model,
        messages: [{ role: "user", content: prompt }], max_tokens: approval.maxTokens });
      return u8aToHex(blake2_256(input)) === u8aToHex(hIn);
    } catch { return false; }
  });
  if (!inputMatches) throw Error("EVIDENCE_PROMPT_MISMATCH");
  const providerFields = [r.promptTokens, r.completionTokens, r.finishReason, r.modelIdentity];
  let expectedOutput = blake2_256(output);
  if (providerFields.some(value => value !== undefined && value !== null)) {
    if (providerFields.some(value => value === undefined || value === null) || typeof r.finishReason !== "string") throw Error("EVIDENCE_MODEL_MISMATCH");
    const m = r.modelIdentity, expected = plan.modelIdentity as Record<string, unknown> | undefined;
    if (!expected || m.requestedSlug !== approval.model || m.registryModel !== approval.registryModel || m.registryVersion !== approval.registryVersion ||
        m.modelHash !== approval.modelHash || m.measuredRoot !== approval.measuredRoot || m.decodePolicyHash !== approval.decodePolicyHash ||
        m.precision !== approval.precision || m.backendModelName !== expected.backendModelName) throw Error("EVIDENCE_MODEL_MISMATCH");
    expectedOutput = turnEvidenceHash(output, number(r.promptTokens), number(r.completionTokens), r.finishReason, {
      ...m, modelHash: bytes(m.modelHash, 32), measuredRoot: bytes(m.measuredRoot, 32), decodePolicyHash: bytes(m.decodePolicyHash, 32),
    });
  }
  if (u8aToHex(expectedOutput) !== u8aToHex(hOut) || new TextDecoder("utf-8", { fatal: true }).decode(decodeTextTurnOutput(output)) !== evidence.reply) throw Error("EVIDENCE_OUTPUT_MISMATCH");
  const version = r.leafVersion as Parameters<typeof verifyEnclaveLeaf>[1];
  const policy = bytes(r.decodePolicyHash, 32), ids = r.hIds == null ? undefined : bytes(r.hIds, 32), toploc = r.toplocCommitmentHash == null ? undefined : bytes(r.toplocCommitmentHash, 32);
  const received = number(r.minerRecvMs), completed = number(r.minerDoneMs), latency = number(r.latencyMs);
  await ready();
  if (!verifyEnclaveLeaf(bytes(approval.enclaveKey, 32), version, channel, 0, hIn, hOut, gn, policy, received, completed, latency, bytes(r.enclaveSig, 64), ids, toploc)) throw Error("EVIDENCE_ENCLAVE_SIGNATURE_INVALID");
  const leaf = reconstructLeafVersioned(version, channel, 0, hIn, hOut, gn, policy, ids ?? new Uint8Array(32), toploc ?? new Uint8Array(32), received, completed, latency);
  const turn = c.verifiedTurns[0];
  const zeroHash = "0x" + "00".repeat(32);
  if (!turn || turn.turnIndex !== 0 || turn.leafVersion !== r.leafVersion || turn.hIn !== r.hIn || turn.hOut !== r.hOut ||
      turn.gN !== r.gN || turn.enclaveSig !== r.enclaveSig || turn.decodePolicyHash !== r.decodePolicyHash ||
      (turn.hIds ?? zeroHash) !== (r.hIds ?? zeroHash) || (turn.toplocCommitmentHash ?? zeroHash) !== (r.toplocCommitmentHash ?? zeroHash) ||
      turn.minerRecvMs !== r.minerRecvMs || turn.minerDoneMs !== r.minerDoneMs || turn.latencyMs !== r.latencyMs ||
      !Array.isArray(turn.merklePath) || turn.merklePath.length > 64) throw Error("EVIDENCE_CLAIM_MISMATCH");
  const path = turn.merklePath.map((item: unknown) => {
    if (!Array.isArray(item) || item.length !== 2 || typeof item[1] !== "boolean") throw Error("INVALID_EVIDENCE_PATH");
    return [bytes(item[0], 32), item[1]] as [Uint8Array, boolean];
  });
  const root = bytes(c.finalRoot, 32);
  if (u8aToHex(merkleRootFromPath(leaf, path)) !== u8aToHex(root) || r.runningRoot !== c.finalRoot ||
      !verifyReceipt(bytes(prepared.agentKey, 32), channel, root, aggregate, payable, bytes(c.agentReceiptSig, 64))) throw Error("EVIDENCE_CLAIM_SIGNATURE_INVALID");
}

async function post(body: Record<string, unknown>, credentials?: Credentials) {
  const response = await fetch(path, {
    method: "POST", cache: "no-store", credentials: "same-origin",
    headers: { "Content-Type": "application/json", ...(credentials ? {
      "X-Flop-Session-Id": credentials.id,
      "X-Flop-Session-Token": credentials.token,
    } : {}) },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw Error("SESSION_UNAVAILABLE");
  return response.json();
}

// The password stays in the browser and only signs a domain-separated proof.
export async function authorizeBrowserSession(wallet: WalletRecord, password: string): Promise<Credentials> {
  const challenge = await post({ action: "challenge", wallet: wallet.address });
  if (challenge.status !== "challenge" || challenge.wallet !== wallet.address ||
      typeof challenge.id !== "string" || !/^[0-9a-f]{64}$/.test(challenge.id) ||
      !Number.isSafeInteger(challenge.expiresAt) || challenge.expiresAt <= Date.now() ||
      challenge.expiresAt > Date.now() + 60000 ||
      challenge.message !== `technocore-inference-session-v1\n${wallet.address}\n${challenge.id}\n${challenge.expiresAt}`) {
    throw Error("INVALID_SESSION_CHALLENGE");
  }
  const signature = await withUnlockedWallet(wallet, password, async pair => {
    const message = new TextEncoder().encode(challenge.message);
    const signed = pair.sign(message);
    if (signed.length !== 64 || !pair.verify(message, signed, pair.publicKey)) throw Error("INVALID_WALLET_PROOF");
    return "0x01" + Array.from(signed, byte => byte.toString(16).padStart(2, "0")).join("");
  });
  const created = await post({ action: "authorize", id: challenge.id, signature });
  if (created.status !== "created" || typeof created.id !== "string" ||
      typeof created.token !== "string" || !/^[0-9a-f]{64}$/.test(created.token) ||
      created.paymentReady !== false) throw Error("INVALID_SESSION_RESPONSE");
  return Object.freeze({ id: created.id, token: created.token });
}

// prepareBrowserOpeningSignature verifies the exact call and persists encrypted
// recovery before producing the one-time opening signature.
export async function signBrowserSessionRequest(
  credentials: Credentials,
  approval: InferenceApproval,
  signedOffer: Parameters<typeof prepareBrowserOpeningSignature>[2],
  password: string,
  wallet: WalletRecord,
) {
  const response = await fetch(path, { cache: "no-store", credentials: "same-origin", headers: {
    "X-Flop-Session-Id": credentials.id, "X-Flop-Session-Token": credentials.token,
  } });
  if (!response.ok) throw Error("SESSION_UNAVAILABLE");
  const state = await response.json();
  const request = state.signatureRequest;
  if (state.wallet !== wallet.address || state.signatureReleased !== false || !request ||
      typeof request.requestId !== "string" || !Number.isSafeInteger(request.expiresAt) ||
      request.expiresAt <= Date.now() || !request.payload) throw Error("INVALID_SIGNATURE_REQUEST");
  const result = await prepareBrowserOpeningSignature(approval, request.payload as SignerPayloadJSON, signedOffer, password, wallet);
  if (!result.recoveryPersisted || !result.approvalConsumed) throw Error("RECOVERY_OR_APPROVAL_MISSING");
  const sent = await post({ action: "signature", requestId: request.requestId, signature: result.signature }, credentials);
  if (sent.status !== "signature_received" || sent.paymentReady !== false) throw Error("SIGNATURE_DELIVERY_FAILED");
  return result;
}

export async function runBrowserInferenceSession(input: {
  approval: InferenceApproval;
  plan: Record<string, unknown>;
  signedOffer: Parameters<typeof prepareBrowserOpeningSignature>[2];
  prompt: string;
  password: string;
  wallet: WalletRecord;
}) {
  const { approval, plan, signedOffer, prompt, password, wallet } = input;
  await assertApprovedRequest(approval, {
    endpoint: approval.endpoint, model: approval.model, prompt,
    maxTokens: approval.maxTokens, maxDurationSeconds: approval.maxDurationSeconds,
    maxFlop: BigInt(approval.escrowRaw), maxFeeMultiplierRaw: BigInt(approval.approvedMultiplierRaw), via: "offer",
  });
  const credentials = await authorizeBrowserSession(wallet, password);
  try {
  const started = await post({ action: "start", approval, plan, prompt }, credentials);
  if (started.status !== "running") throw Error("SESSION_START_FAILED");
  let signed = false;
  let channelId: string | undefined;
  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) {
    const response = await fetch(path, { cache: "no-store", credentials: "same-origin", headers: {
      "X-Flop-Session-Id": credentials.id, "X-Flop-Session-Token": credentials.token,
    } });
    if (!response.ok) throw Error("SESSION_UNAVAILABLE");
    const state = await response.json();
    if (state.status === "verified" && typeof state.result?.reply === "string" &&
        typeof state.result?.channel === "string") {
      if (!channelId || state.result.channel !== channelId ||
          typeof state.result.settleTx !== "string" || !/^0x[0-9a-f]{64}$/i.test(state.result.settleTx) ||
          !state.result.settlement || state.result.voucherVerified !== false) throw Error("SETTLEMENT_RESULT_UNVERIFIED");
      const verified = await readRecovery(wallet.address, channelId, "verified", password) as Record<string, unknown> | null;
      if (!verified || verified.channel !== channelId || verified.reply !== state.result.reply) throw Error("VERIFIED_RECOVERY_MISMATCH");
      const terminal = { channel: channelId, wallet: wallet.address, settleTx: state.result.settleTx,
        settlement: state.result.settlement, chainVerified: false, voucherVerified: false };
      const previous = await readRecovery(wallet.address, channelId, "terminal", password);
      if (previous === null) await saveRecovery(wallet.address, channelId, "terminal", password, terminal);
      else if (JSON.stringify(previous) !== JSON.stringify(terminal)) throw Error("TERMINAL_RECOVERY_MISMATCH");
      // A server-reported settlement is not proof of on-chain payment.
      // Keep verified inference output even if chain reconciliation fails.
      let chainVerified = false;
      let voucherVerified = false;
      let voucherAmountRaw: string | null = null;
      let settlementBlock: number | null = null;

      if (
        typeof state.result.settlementScanFrom === "string" &&
        /^(0|[1-9][0-9]{0,15})$/.test(
          state.result.settlementScanFrom
        )
      ) {
        try {
          const verifiedChannel = channelId;
          const result = await withBrowserChain(async api => {
            const location = await locateFinalizedSettlement(
              api,
              state.result.settleTx,
              state.result.settlementScanFrom
            );

            if (!location.found) return null;

            const voucher = await verifyChannelVoucher(
              api,
              wallet.address,
              verifiedChannel,
              state.result.settleTx,
              location.blockNumber
            );

            return { location, voucher };
          });

          if (result) {
            settlementBlock = result.location.blockNumber;

            chainVerified =
              "chainVerified" in result.voucher &&
              result.voucher.chainVerified === true;

            if (result.voucher.verified) {
              const previousVoucher = await readRecovery(
                wallet.address, channelId, "voucher", password
              );

              if (previousVoucher === null) {
                await saveRecovery(
                  wallet.address,
                  channelId,
                  "voucher",
                  password,
                  result.voucher
                );
              } else {
                const saved = previousVoucher as Record<string, unknown>;

                if (
                  saved.channelId !== result.voucher.channelId ||
                  saved.txHash !== result.voucher.txHash ||
                  saved.blockNumber !== result.voucher.blockNumber ||
                  saved.amountRaw !== result.voucher.amountRaw
                ) {
                  throw Error("VOUCHER_RECOVERY_MISMATCH");
                }
              }

              chainVerified = true;
              voucherVerified = true;
              voucherAmountRaw = result.voucher.amountRaw;
            }
          }
        } catch {
          // Preserve encrypted evidence and fail closed.
          // History/recovery may reconcile the transaction later.
        }
      }

      return {
        ...state.result,
        reply: state.result.reply as string,
        channel: state.result.channel as string,
        chainVerified,
        voucherVerified,
        voucherAmountRaw,
        settlementBlock
      };
    }
    if (state.status === "failed") throw Error("SESSION_FAILED");
    if (state.signatureRequest && !signed) {
      signed = true;
      const opening = await signBrowserSessionRequest(credentials, approval, signedOffer, password, wallet);
      channelId = opening.channelId;
    }
    if (state.evidenceRequest) {
      const { requestId, evidence } = state.evidenceRequest;
      try {
      if (!signed || typeof channelId !== "string" || typeof requestId !== "string" ||
          !evidence || evidence.channel !== channelId || evidence.wallet !== approval.wallet ||
          evidence.miner !== approval.miner || evidence.model !== approval.model ||
          evidence.modelHash !== approval.modelHash || evidence.escrowRaw !== approval.escrowRaw ||
          evidence.fingerprint !== plan.fingerprint || evidence.claim?.channelId !== channelId ||
          !evidence.receipt || !evidence.claim) throw Error("VERIFIED_EVIDENCE_MISMATCH");
      const prepared = await readRecovery(wallet.address, channelId, "prepared", password) as Record<string, unknown> | null;
      if (!prepared || prepared.approvalId !== approval.approvalId || prepared.channelId !== channelId) {
        throw Error("PREPARED_RECOVERY_MISMATCH");
      }
      await assertEvidenceCryptography(approval, plan, prompt, prepared, evidence);
      const existing = await readRecovery(wallet.address, channelId, "verified", password);
      const encryptedEvidence = { ...evidence, prompt, modelIdentity: plan.modelIdentity };
      if (existing === null) await saveRecovery(wallet.address, channelId, "verified", password, encryptedEvidence);
      else if (JSON.stringify(existing) !== JSON.stringify(encryptedEvidence)) throw Error("VERIFIED_RECOVERY_MISMATCH");
      const saved = await post({ action: "evidence_saved", requestId }, credentials);
      if (saved.status !== "evidence_acknowledged") throw Error("VERIFIED_RECOVERY_ACK_FAILED");
      } catch (error) {
        if (typeof requestId === "string") {
          try { await post({ action: "evidence_rejected", requestId }, credentials); } catch { /* Timeout remains fail-closed. */ }
        }
        throw error;
      }
    }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw Error("SESSION_REQUIRES_RECONCILIATION");
  } finally {
    // The server only deletes a session when no opening signature escaped.
    try {
      await fetch(path, { method: "DELETE", cache: "no-store", credentials: "same-origin", headers: {
        "X-Flop-Session-Id": credentials.id, "X-Flop-Session-Token": credentials.token,
      } });
    } catch { /* A submitted opening must remain available for reconciliation. */ }
  }
}
