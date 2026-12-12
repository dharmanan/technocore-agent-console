import {
  signFaucetClaim,
  type WalletRecord,
} from "../wallet/keystore";

import {
  loadClaim,
  saveNewClaim,
  replaceFailedClaim,
  updateClaim,
  type ClaimRecord,
} from "./storage";

import { withFaucetLock } from "./lock";

import {
  canRotateNonce,
  nextClaimNonce,
} from "./nonce-policy";


export async function requestFaucet(
  wallet: WalletRecord,
  password?: string
): Promise<ClaimRecord> {
  return withFaucetLock(wallet.address, async () => {
    let claim = loadClaim(wallet.address);

    if (claim) {
      if (canRotateNonce(claim)) {
        if (!password) {
          throw new Error("NONCE_ROTATION_PASSWORD_REQUIRED");
        }

        const previousNonce = claim.nonce;

        const signed = await signFaucetClaim(
          wallet,
          password,
          nextClaimNonce(previousNonce)
        );

        claim = replaceFailedClaim(
          previousNonce,
          signed
        );
      }
    }

    if (claim) {
      if (
        claim.status === "accepted" ||
        claim.status === "refused" ||
        claim.txHash !== null
      ) {
        throw new Error("CLAIM_RECONCILIATION_REQUIRED");
      }

      if (Date.now() < claim.retryAt) {
        throw new Error("FAUCET_COOLDOWN");
      }
    } else {
      if (!password) {
        throw new Error("PASSWORD_REQUIRED");
      }

      const nonce = Date.now().toString();

      const signed = await signFaucetClaim(
        wallet,
        password,
        nonce
      );

      claim = saveNewClaim(signed);
    }

    const address = claim.address;
    const nonce = claim.nonce;
    const receipt = claim.receipt ?? null;
    const polling = receipt !== null;

    const priorUncertainty =
      claim.priorUncertainty === true ||
      (
        claim.attempts > 0 &&
        (
          claim.status === "unknown" ||
          claim.priorUncertainty === undefined
        )
      );
    const attempts = claim.attempts + (polling ? 0 : 1);

    // Persist before submitting. A browser interruption
    // must not cause a new nonce to be generated.
    claim = updateClaim(address, nonce, {
      status: "unknown",
      attempts,
      retryAt: Date.now() + 120000,
      txHash: null,
      reason: null,
      upstreamStatus: null,
      queue: undefined,
      priorUncertainty,
    });

    let result: Record<string, unknown>;
    let httpStatus: number;

    try {
      const response = polling
        ? await fetch(
            "/api/flop/faucet/claim/status",
            {
              method: "GET",
              headers: {
                Authorization: "Bearer " + receipt,
              },
              credentials: "same-origin",
              cache: "no-store",
              redirect: "error",
              signal: AbortSignal.timeout(30000),
            }
          )
        : await fetch(
            "/api/flop/faucet/claim",
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
              },
              credentials: "same-origin",
              cache: "no-store",
              redirect: "error",
              signal: AbortSignal.timeout(60000),
              body: JSON.stringify({
                address,
                nonce,
                signature: claim.signature,
              }),
            }
          );

      httpStatus = response.status;
      result = await response.json();

      console.info("[FLOP Faucet]", {
        httpStatus,
        status: result.status,
        outcome: result.outcome,
        upstreamStatus: result.upstreamStatus,
        reason: result.reason,
        action: result.action,
        queue: result.queue,
        receiptReceived: typeof result.receipt === "string",
        reportedTransferStatus: result.reportedTransferStatus,
        retryInSeconds: result.retryInSeconds,
      });

      if (
        !result ||
        typeof result !== "object" ||
        (!polling && result.nonce !== nonce) ||
        (
          result.address !== undefined &&
          result.address !== address
        ) ||
        (
          polling &&
          result.receipt != null &&
          result.receipt !== receipt
        )
      ) {
        throw new Error("CLAIM_RESPONSE_MISMATCH");
      }
    } catch {
      return updateClaim(address, nonce, {
        status: "unknown",
        attempts,
        retryAt: Date.now() + 120000,
        txHash: null,
      });
    }

    const suppliedRetry = result.retryInSeconds;

    const retrySeconds =
      typeof suppliedRetry === "number" &&
      Number.isSafeInteger(suppliedRetry) &&
      suppliedRetry > 0 &&
      suppliedRetry <=
        Math.floor((Number.MAX_SAFE_INTEGER - Date.now()) / 1000)
        ? Math.max(5, suppliedRetry)
        : 120;

    let retryAt = Date.now() + retrySeconds * 1000;

    for (const value of [
      result.nextEligibleAt,
      result.nextFreeAt,
    ]) {
      if (typeof value === "string") {
        const time = Date.parse(value);

        if (Number.isSafeInteger(time)) {
          retryAt = Math.max(retryAt, time);
        }
      }
    }

    const txHash =
      typeof result.txHash === "string" &&
      /^0x[0-9a-fA-F]{64}$/.test(result.txHash)
        ? result.txHash
        : null;

    const returnedReceipt =
      typeof result.receipt === "string" &&
      /^0x[0-9a-f]{32}$/.test(result.receipt)
        ? result.receipt
        : null;

    const effectiveReceipt = receipt ?? returnedReceipt;

    let status: ClaimRecord["status"] = "unknown";

    if (
      result.outcome === "accepted" &&
      httpStatus >= 200 &&
      httpStatus < 300
    ) {
      status = "accepted";
    } else if (
      result.outcome === "refused" &&
      (
        result.action === "retry_later" ||
        result.reason === "faucet_busy" ||
        result.status === "local_cooldown" ||
        result.upstreamStatus === 429 ||
        httpStatus === 429
      )
    ) {
      status = "retry_later";
    } else if (result.outcome === "refused") {
      status = "refused";
    }

    if (
      result.outcome === "pending" &&
      effectiveReceipt &&
      httpStatus >= 200 &&
      httpStatus < 300
    ) {
      status = "pending";
    }

    if (
      effectiveReceipt &&
      status !== "accepted" &&
      !(
        result.outcome === "refused" &&
        result.upstreamStatus === 502 &&
        result.reason === "transfer_failed"
      )
    ) {
      status = "pending";
    }

    return updateClaim(address, nonce, {
      status,
      attempts,
      retryAt,
      txHash,
      receipt: effectiveReceipt,
      queue:
        result.queue === "busy"
          ? "busy"
          : result.queue === null
            ? null
            : undefined,
      reportedAmount:
        typeof result.reportedAmount === "number" &&
        Number.isSafeInteger(result.reportedAmount) &&
        result.reportedAmount > 0
          ? result.reportedAmount
          : null,
      reportedTransferStatus:
        result.reportedTransferStatus === "included" ||
        result.reportedTransferStatus === "finalized"
          ? result.reportedTransferStatus
          : null,
      reason:
        typeof result.reason === "string" &&
        /^[a-z0-9_]{1,80}$/.test(result.reason)
          ? result.reason
          : null,
      upstreamStatus:
        typeof result.upstreamStatus === "number" &&
        Number.isInteger(result.upstreamStatus) &&
        result.upstreamStatus >= 100 &&
        result.upstreamStatus <= 599
          ? result.upstreamStatus
          : null,
    });
  });
}
