import type { ClaimRecord } from "./storage";

export function canRotateNonce(
  claim: ClaimRecord,
  now = Date.now()
): boolean {
  if (
    claim.txHash !== null ||
    claim.priorUncertainty !== false ||
    now < claim.retryAt
  ) {
    return false;
  }

  if (
    claim.status !== "refused" &&
    claim.status !== "retry_later"
  ) {
    return false;
  }

  if (claim.receipt) {
    return (
      claim.status === "refused" &&
      claim.upstreamStatus === 502 &&
      claim.reason === "transfer_failed"
    );
  }

  if (
    claim.upstreamStatus === 503 &&
    claim.reason === "faucet_busy" &&
    claim.queue === null
  ) {
    return true;
  }

  return (
    claim.upstreamStatus === 502 &&
    claim.reason === "transfer_failed"
  );
}

export function nextClaimNonce(
  previous: string,
  now = Date.now()
): string {
  if (
    !/^(0|[1-9][0-9]{0,18})$/.test(previous) ||
    !Number.isSafeInteger(now) ||
    now < 0
  ) {
    throw new Error("INVALID_NONCE");
  }

  const minimum = BigInt(previous) + 1n;
  const clock = BigInt(now);

  const next = (
    clock > minimum ? clock : minimum
  ).toString();

  if (next.length > 19) {
    throw new Error("NONCE_RANGE_EXHAUSTED");
  }

  return next;
}
