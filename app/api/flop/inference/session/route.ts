import { createWalletChallenge, createSessionWithProof, requireSession, discardUnsignedSession, startSession, acknowledgeEvidence, rejectEvidence } from "../../../../../lib/flop/v2/session-registry.mjs";
import { validateInferenceApproval, type InferenceApproval } from "../../../../../lib/flop/inference/inference-approval";
import { assertApprovedRequest } from "../../../../../lib/flop/inference/request-guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function response(body: Record<string, unknown>, status = 200) {
  return Response.json({ ...body, paymentReady: false }, {
    status,
    headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
  });
}

function sameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  if (origin !== null) return origin === new URL(request.url).origin;
  return request.method === "GET" &&
    request.headers.get("sec-fetch-site") === "same-origin";
}

async function readBody(request: Request): Promise<Record<string, unknown>> {
  if (!sameOrigin(request) || !/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "")) {
    throw Error("INVALID_REQUEST");
  }
  const reader = request.body?.getReader();
  if (!reader) throw Error("INVALID_REQUEST");
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 65536) {
      await reader.cancel();
      throw Error("INVALID_REQUEST");
    }
    chunks.push(value);
  }
  const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
  const body: unknown = JSON.parse(text);
  if (!body || typeof body !== "object" || Array.isArray(body)) throw Error("INVALID_REQUEST");
  return body as Record<string, unknown>;
}

export async function POST(request: Request) {
  try {
    const body = await readBody(request);
    // Wallet ownership and durable multi-instance state are prerequisites for
    // publishing sessions. Until then an anonymous caller could reserve any
    // wallet or exhaust the process-wide session limit.
    if (process.env.NODE_ENV !== "test" &&
        !(process.env.FLOP_TESTNET_ACCEPTANCE === "1" && process.env.VERCEL !== "1")) {
      return response({ status: "session_disabled" }, 503);
    }
    if (body.action === "challenge" && Object.keys(body).length === 2 && typeof body.wallet === "string" && body.wallet.length <= 128) {
      return response({ status: "challenge", ...createWalletChallenge(body.wallet) });
    }
    if (body.action === "signature" && Object.keys(body).length === 3 && typeof body.requestId === "string" && typeof body.signature === "string") {
      const session = requireSession(request.headers.get("x-flop-session-id") ?? "", request.headers.get("x-flop-session-token") ?? "");
      await session.bridge.submitSignature(body.requestId, body.signature);
      return response({ status: "signature_received" });
    }
    if (body.action === "evidence_saved" && Object.keys(body).length === 2 && typeof body.requestId === "string") {
      const session = requireSession(request.headers.get("x-flop-session-id") ?? "", request.headers.get("x-flop-session-token") ?? "");
      acknowledgeEvidence(session, body.requestId);
      return response({ status: "evidence_acknowledged" });
    }
    if (body.action === "evidence_rejected" && Object.keys(body).length === 2 && typeof body.requestId === "string") {
      const session = requireSession(request.headers.get("x-flop-session-id") ?? "", request.headers.get("x-flop-session-token") ?? "");
      rejectEvidence(session, body.requestId);
      return response({ status: "evidence_rejected" });
    }
    if (body.action === "start" && Object.keys(body).length === 4 && typeof body.prompt === "string" && body.prompt.length <= 16000 && body.plan && typeof body.plan === "object" && body.approval && typeof body.approval === "object") {
      const session = requireSession(request.headers.get("x-flop-session-id") ?? "", request.headers.get("x-flop-session-token") ?? "");
      const approval = validateInferenceApproval(body.approval as InferenceApproval);
      const plan = body.plan as Record<string, unknown>;
      if (approval.maxTokens !== 64 || session.wallet !== approval.wallet || plan.miner !== approval.miner || plan.model !== approval.model ||
          plan.modelHash !== approval.modelHash || plan.enclaveKey !== approval.enclaveKey ||
          plan.identityHash !== approval.identityHash || plan.precision !== approval.precision ||
          plan.escrowRaw !== approval.escrowRaw || plan.nonce !== approval.offerNonceRaw ||
          plan.expiry !== approval.offerExpiryBlockRaw || plan.durationBlocks !== approval.maxDurationBlocksRaw ||
          typeof plan.feeCapRaw !== "string" || BigInt(plan.feeCapRaw) + BigInt(approval.escrowRaw) !== BigInt(approval.approvedMaxRaw) ||
          typeof plan.endpoint !== "string" || new URL(plan.endpoint).href !== approval.endpoint) throw Error("APPROVAL_PLAN_MISMATCH");
      await assertApprovedRequest(approval, {
        endpoint: approval.endpoint, model: approval.model, prompt: body.prompt,
        maxTokens: approval.maxTokens, maxDurationSeconds: approval.maxDurationSeconds,
        maxFlop: BigInt(approval.escrowRaw), maxFeeMultiplierRaw: BigInt(approval.approvedMultiplierRaw), via: "offer",
      });
      startSession(session, { plan, prompt: body.prompt, duration: approval.maxDurationSeconds, multiplier: approval.approvedMultiplierRaw });
      return response({ status: "running" }, 202);
    }
    if (body.action !== "authorize" || Object.keys(body).length !== 3 || typeof body.id !== "string" || typeof body.signature !== "string") {
      throw Error("INVALID_REQUEST");
    }
    const { credentials } = await createSessionWithProof(body.id, body.signature);
    return response({ status: "created", ...credentials }, 201);
  } catch {
    return response({ status: "session_unavailable" }, 400);
  }
}

export async function GET(request: Request) {
  try {
    if (!sameOrigin(request)) throw Error("INVALID_REQUEST");
    const id = request.headers.get("x-flop-session-id") ?? "";
    const token = request.headers.get("x-flop-session-token") ?? "";
    const session = requireSession(id, token);
    return response({ status: session.status, wallet: session.wallet, signatureReleased: session.signatureReleased, signatureRequest: session.bridge.getRequest(),
      evidenceRequest: session.evidenceRequest ? { requestId: session.evidenceRequest.requestId, evidence: session.evidenceRequest.evidence } : null,
      result: session.result ?? null, error: session.error ?? null });
  } catch {
    return response({ status: "session_unavailable" }, 404);
  }
}

export async function DELETE(request: Request) {
  try {
    if (!sameOrigin(request)) throw Error("INVALID_REQUEST");
    discardUnsignedSession(request.headers.get("x-flop-session-id") ?? "", request.headers.get("x-flop-session-token") ?? "");
    return response({ status: "discarded" });
  } catch {
    return response({ status: "session_unavailable" }, 404);
  }
}
