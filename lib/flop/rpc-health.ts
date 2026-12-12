import { readVerifiedNetwork } from "./fee-rpc.mjs";

const RPC = "wss://testnet.flop.network";
const GENESIS =
  "0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800";

const CACHE_MS = 30000;
const MAX_BACKOFF_MS = 300000;

type Snapshot = {
  finalizedBlock: number;
  finalizedHash: string;
  genesisHash: string;
  verifiedAt: string;
};

type Status = Record<string, unknown>;

let lastGood: Snapshot | null = null;
let latest: Status | null = null;
let nextCheckAt = 0;
let failures = 0;
let pending: Promise<Status> | null = null;

class RpcError extends Error {
  constructor(
    message: string,
    public httpStatus: number,
    public retryAfterMs = 0
  ) {
    super(message);
  }
}

async function checkNetwork(): Promise<Status> {
  const started = Date.now();

  try {
    const verified = await readVerifiedNetwork();

    if (verified.genesisHash !== GENESIS) {
      throw new Error("Genesis mismatch");
    }

    const block = verified.finalizedBlock;

    if (!Number.isSafeInteger(block) || block < 0) {
      throw new Error("Invalid finalized block");
    }

    if (lastGood && block < lastGood.finalizedBlock) {
      throw new Error("Finalized block regression");
    }

    if (
      lastGood &&
      block === lastGood.finalizedBlock &&
      verified.finalizedHash !== lastGood.finalizedHash
    ) {
      throw new Error("Finalized block hash mismatch");
    }

    lastGood = verified;

    failures = 0;
    nextCheckAt = Date.now() + CACHE_MS;

    latest = {
      status: "online",
      rpc: RPC,
      ...lastGood,
      genesisVerified: true,
      stale: false,
      latencyMs: Date.now() - started,
      checkedAt: new Date().toISOString(),
    };

  } catch (error) {
    failures += 1;

    const limited =
      error instanceof RpcError &&
      error.httpStatus === 429;

    const mismatch =
      error instanceof Error &&
      error.message === "Genesis mismatch";

    const delay = Math.max(
      Math.min(
        MAX_BACKOFF_MS,
        CACHE_MS * 2 ** Math.min(failures, 4)
      ),
      error instanceof RpcError
        ? error.retryAfterMs : 0
    );

    nextCheckAt = Date.now() + delay;

    latest = {
      status: mismatch ? "unavailable" :
        limited ? "rate_limited" : "unavailable",
      rpc: RPC,
      ...(lastGood ?? {}),
      genesisVerified: false,
      stale: true,
      error: mismatch ? "Genesis mismatch" :
        error instanceof RpcError
          ? error.message : "RPC verification failed",
      latencyMs: Date.now() - started,
      consecutiveFailures: failures,
      checkedAt: new Date().toISOString(),
    };
  }

  return latest;
}

export async function getStatus(): Promise<Status> {
  if (latest && Date.now() < nextCheckAt) {
    return latest;
  }

  if (!pending) {
    pending = checkNetwork().finally(() => {
      pending = null;
    });
  }

  return pending;
}


export async function getNetworkStatus(): Promise<Status> {
  const result = await getStatus();

  return {
    ...result,
    retryInSeconds: Math.max(
      0,
      Math.ceil((nextCheckAt - Date.now()) / 1000)
    ),
    nextCheckAt: new Date(nextCheckAt).toISOString(),
    paymentReady: false,
  };
}
