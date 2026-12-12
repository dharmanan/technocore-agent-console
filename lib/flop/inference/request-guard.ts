import {
  validateInferenceApproval,
  type InferenceApproval,
} from "./inference-approval";

export type InferenceRequest = {
  endpoint: string;
  model: string;
  prompt: string;
  maxTokens: number;
  maxDurationSeconds: number;
  maxFlop: bigint;
  maxFeeMultiplierRaw: bigint;
  via: string;
};

export async function hashInferencePrompt(
  prompt: string
): Promise<string> {
  if (
    typeof prompt !== "string" ||
    prompt.trim().length === 0
  ) {
    throw new Error("INVALID_INFERENCE_PROMPT");
  }

  if (!globalThis.crypto?.subtle) {
    throw new Error("PROMPT_CRYPTO_UNAVAILABLE");
  }

  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(prompt)
  );

  return "0x" + Array.from(
    new Uint8Array(digest),
    b => b.toString(16).padStart(2, "0")
  ).join("");
}

export async function assertApprovedRequest(
  input: InferenceApproval,
  request: InferenceRequest
) {
  const approval = validateInferenceApproval(input);
  const selected = Object.freeze({...request});

  if (selected.endpoint !== approval.endpoint) {
    throw new Error("REQUEST_ENDPOINT_MISMATCH");
  }

  if (selected.model !== approval.model) {
    throw new Error("REQUEST_MODEL_MISMATCH");
  }

  if (selected.maxTokens !== approval.maxTokens) {
    throw new Error("REQUEST_TOKEN_LIMIT_MISMATCH");
  }

  if (
    selected.maxDurationSeconds !==
    approval.maxDurationSeconds
  ) {
    throw new Error("REQUEST_DURATION_MISMATCH");
  }

  if (
    typeof selected.maxFlop !== "bigint" ||
    selected.maxFlop.toString() !== approval.escrowRaw
  ) {
    throw new Error("REQUEST_ESCROW_MISMATCH");
  }

  if (
    typeof selected.maxFeeMultiplierRaw !== "bigint" ||
    selected.maxFeeMultiplierRaw.toString() !==
      approval.approvedMultiplierRaw
  ) {
    throw new Error("REQUEST_FEE_LIMIT_MISMATCH");
  }

  if (selected.via !== "offer") {
    throw new Error("REQUEST_METHOD_MISMATCH");
  }

  const promptHash = await hashInferencePrompt(
    selected.prompt
  );

  if (promptHash !== approval.promptHash) {
    throw new Error("REQUEST_PROMPT_MISMATCH");
  }

  validateInferenceApproval(approval);

  return Object.freeze({
    approvalId: approval.approvalId,
    endpoint: approval.endpoint,
    model: approval.model,
    promptHash,
    maxTokens: approval.maxTokens,
    maxDurationSeconds: approval.maxDurationSeconds,
    escrowRaw: approval.escrowRaw,
    approvedMultiplierRaw: approval.approvedMultiplierRaw,
    via: "offer" as const,
    requestChecksPassed: true as const,
    paymentReady: false as const,
  });
}
