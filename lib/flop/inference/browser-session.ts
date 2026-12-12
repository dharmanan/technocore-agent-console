"use client";

import { withUnlockedWallet, type WalletRecord } from "../wallet/keystore";
import { prepareBrowserOpeningSignature } from "./browser-opening-signer";
import type { InferenceApproval } from "./inference-approval";
import type { SignerPayloadJSON } from "@polkadot/types/types";
import { assertApprovedRequest } from "./request-guard";

type Credentials = Readonly<{ id: string; token: string }>;
const path = "/api/flop/inference/session";
let testSigner: typeof prepareBrowserOpeningSignature | undefined;

export function setBrowserSignerForTests(signer?: typeof prepareBrowserOpeningSignature) {
  if (process.env.NODE_ENV !== "test") throw Error("TEST_ADAPTERS_DISABLED");
  testSigner = signer;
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
  const signer = process.env.NODE_ENV === "test" && testSigner ? testSigner : prepareBrowserOpeningSignature;
  const result = await signer(approval, request.payload as SignerPayloadJSON, signedOffer, password, wallet);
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
  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) {
    const response = await fetch(path, { cache: "no-store", credentials: "same-origin", headers: {
      "X-Flop-Session-Id": credentials.id, "X-Flop-Session-Token": credentials.token,
    } });
    if (!response.ok) throw Error("SESSION_UNAVAILABLE");
    const state = await response.json();
    if (state.status === "verified" && typeof state.result?.reply === "string" &&
        typeof state.result?.channel === "string") return state.result as { reply: string; channel: string };
    if (state.status === "failed") throw Error("SESSION_FAILED");
    if (state.signatureRequest && !signed) {
      signed = true;
      await signBrowserSessionRequest(credentials, approval, signedOffer, password, wallet);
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
