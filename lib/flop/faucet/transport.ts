const ORIGIN = "https://faucet.flop.network";

const CLAIM_URL =
  ORIGIN + "/v1/testnet/agent-claims";

const GENESIS =
  "0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800";

export type FaucetPayload = {
  address: string;
  nonce: string;
  signature: string;
};

export type FaucetResponse = {
  outcome: "pending" | "accepted" | "refused" | "unknown";
  upstreamStatus: number | null;
  retryInSeconds: number;
  receipt: string | null;
  reason: string | null;
  action: string | null;
  queue: "busy" | null;
  txHash: string | null;
  reportedAmount: number | null;
  reportedTransferStatus: "included" | "finalized" | null;
  nextEligibleAt: string | null;
  nextFreeAt: string | null;
};

function base(): FaucetResponse {
  return {
    outcome: "unknown",
    upstreamStatus: null,
    retryInSeconds: 60,
    receipt: null,
    reason: null,
    action: null,
    queue: null,
    txHash: null,
    reportedAmount: null,
    reportedTransferStatus: null,
    nextEligibleAt: null,
    nextFreeAt: null,
  };
}

function retryAfter(response: Response): number {
  const value = response.headers.get("retry-after");

  if (value === null) return 60;

  const seconds = /^\d+$/.test(value)
    ? Number(value)
    : Math.ceil((Date.parse(value) - Date.now()) / 1000);

  return Number.isSafeInteger(seconds) && seconds >= 0
    ? Math.max(3, seconds)
    : 60;
}

function safeCode(value: unknown): string | null {
  return typeof value === "string" &&
    /^[a-z0-9_]{1,80}$/.test(value)
      ? value
      : null;
}

function safeDate(value: unknown): string | null {
  return typeof value === "string" &&
    value.length <= 64 &&
    Number.isFinite(Date.parse(value))
      ? value
      : null;
}

function validReceipt(value: unknown): value is string {
  return typeof value === "string" &&
    /^0x[0-9a-f]{32}$/.test(value);
}

export async function parseFaucetResponse(
  response: Response,
  previousReceipt: string | null = null
): Promise<FaucetResponse> {
  const result = base();

  result.upstreamStatus = response.status;
  result.retryInSeconds = retryAfter(response);
  result.receipt = previousReceipt;

  let data;

  try {
    data = await response.json();

    if (!data || typeof data !== "object" ||
        Array.isArray(data)) {
      return result;
    }
  } catch {
    return result;
  }

  if (response.status === 202) {
    if (
      data.status !== "pending" ||
      data.success !== false ||
      !validReceipt(data.receipt) ||
      (previousReceipt && previousReceipt !== data.receipt)
    ) {
      return result;
    }

    return {
      ...result,
      outcome: "pending",
      receipt: data.receipt,
    };
  }

  result.reason = safeCode(data.reason);
  result.action = safeCode(data.action);
  result.queue = data.queue === "busy" ? "busy" : null;

  result.nextEligibleAt =
    safeDate(data.details?.nextEligibleAt);

  result.nextFreeAt =
    safeDate(data.details?.nextFreeAt);

  if (response.status === 200) {
    if (
      data.success === true &&
      Number.isSafeInteger(data.amount) &&
      data.amount > 0 &&
      typeof data.txHash === "string" &&
      /^0x[0-9a-fA-F]{64}$/.test(data.txHash) &&
      (
        data.status === "included" ||
        data.status === "finalized"
      )
    ) {
      return {
        ...result,
        outcome: "accepted",
        txHash: data.txHash.toLowerCase(),
        reportedAmount: data.amount,
        reportedTransferStatus: data.status,
      };
    }

    return result;
  }

  if (previousReceipt) {
    if (
      response.status === 502 &&
      result.reason === "transfer_failed"
    ) {
      result.outcome = "refused";
    }

    return result;
  }

  const definitive = [
    "faucet_busy",
    "signing_held",
    "transfer_failed",
    "transfer_preparation_failed",
  ];

  if (
    (response.status >= 400 &&
      response.status < 500 &&
      response.status !== 408) ||
    (response.status >= 500 &&
      definitive.includes(result.reason ?? ""))
  ) {
    result.outcome = "refused";
  }

  return result;
}

export async function submitSignedClaim(
  payload: FaucetPayload
): Promise<FaucetResponse> {
  const chainResponse = await fetch(ORIGIN + "/chain", {
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(8000),
  });

  if (!chainResponse.ok) {
    throw new Error("FAUCET_CHAIN_UNAVAILABLE");
  }

  const chain = await chainResponse.json();

  if (
    chain.network !== "testnet" ||
    chain.genesisHash !== GENESIS ||
    chain.asyncClaims !== true
  ) {
    throw new Error("FAUCET_CHAIN_UNVERIFIED");
  }

  const response = await fetch(CLAIM_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      address: payload.address,
      nonce: payload.nonce,
      signature: payload.signature,
      async: true,
    }),
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });

  return parseFaucetResponse(response);
}

export async function readClaimStatus(
  receipt: string
): Promise<FaucetResponse> {
  if (!validReceipt(receipt)) {
    throw new Error("INVALID_RECEIPT");
  }

  const response = await fetch(CLAIM_URL + "/status", {
    method: "GET",
    headers: {
      Authorization: "Bearer " + receipt,
    },
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });

  return parseFaucetResponse(response, receipt);
}
