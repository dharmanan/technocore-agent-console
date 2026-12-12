import {
  validateInferenceApproval,
  type InferenceApproval,
} from "./inference-approval";

const PREFIX =
  "technocore.flop.testnet.approval.used.v1.";

export async function consumeInferenceApproval(
  input: InferenceApproval
): Promise<Readonly<InferenceApproval>> {
  const approval = validateInferenceApproval(input);

  if (
    typeof window === "undefined" ||
    typeof navigator === "undefined" ||
    !navigator.locks
  ) {
    throw new Error("APPROVAL_LOCK_UNAVAILABLE");
  }

  const key = PREFIX + approval.approvalId;

  return navigator.locks.request(key, async () => {
    validateInferenceApproval(approval);

    const storage = window.localStorage;

    if (storage.getItem(key) !== null) {
      throw new Error("APPROVAL_ALREADY_CONSUMED");
    }

    storage.setItem(key, "consumed");

    if (storage.getItem(key) !== "consumed") {
      throw new Error("APPROVAL_PERSISTENCE_FAILED");
    }

    return approval;
  });
}
