import { NextResponse } from "next/server";
import { decodeAddress } from "@polkadot/util-crypto";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CATALOG =
  "https://gateway.testnet.flop.network/v1/models";

type Price = {
  miner: string;
  account: string;
  modelHash: string;
  precision: number;
  model: string;
  flopPerGn: string;
  gnPerPromptToken: string;
  gnPerCompletionToken: string;
  effectiveAt: string;
  expiresAt: string;
  verification: "catalog_reported";
  chainVerified: false;
};

async function readOperatorMinimums() {
  const sources = [
    {
      operator: "outcrop",
      url: "https://m1.flop.outcrop.vc/api/miners",
    },
    {
      operator: "collectif",
      url: "https://collectif-flop.collectif-flop.workers.dev/api/miners",
    },
  ];

  const results = await Promise.allSettled(
    sources.map(async source => {
      const response = await fetch(source.url, {
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(8000),
      });

      if (!response.ok) throw Error("Operator unavailable");

      const feed = await response.json();
      const checkedAt = feed.updatedAt;
      const age = Date.now() - Date.parse(checkedAt);

      if (!Number.isFinite(age) || age < -5000 || age > 60000) {
        throw Error("Operator feed stale");
      }

      const outcrop = source.operator === "outcrop";

      if (outcrop
        ? feed.network !== "flop-testnet" ||
          !["operated by Outcrop", "Outcrop"].includes(feed.operator)
        : feed.network !== "testnet" ||
          feed.operator !== "Collectif FLOP (ANTJU)") {
        throw Error("Operator identity mismatch");
      }

      const rows = outcrop ? feed.miners : feed.data;

      if (!Array.isArray(rows)) {
        throw Error("Invalid operator feed");
      }

      function raw(value: unknown): bigint {
        if (!decimal(value)) {
          throw Error("Invalid operator minimum");
        }

        const [whole, fraction = ""] = value.split(".");

        if (whole.length > 20 || fraction.length > 18) {
          throw Error("Invalid decimal precision");
        }

        return BigInt(whole) * 10n ** 18n +
          BigInt(fraction.padEnd(18, "0"));
      }

      const globalMinimum = outcrop
        ? raw(String(feed.minAdmissibleFlop))
        : 0n;

      if (outcrop && globalMinimum <= 0n) {
        throw Error("Invalid global minimum");
      }

      return rows.slice(0, 500).flatMap(row => {
        try {
          const key = decodeAddress(row.miner);
          if (key.length !== 32) return [];

          if (
            typeof row.endpoint !== "string" ||
            typeof row.modelHash !== "string" ||
            !/^0x[a-f0-9]{64}$/i.test(row.modelHash)
          ) return [];

          const minimum = raw(row.minEscrowFlop);
          if (minimum <= 0n) return [];

          return [{
            operator: source.operator,
            account: "0x" + Buffer.from(key).toString("hex"),
            endpoint: row.endpoint,
            modelHash: row.modelHash.toLowerCase(),
            minimumRaw: String(
              minimum > globalMinimum ? minimum : globalMinimum
            ),
            ready: row.ready === true,
            workerReady: typeof row.workerReady === "boolean"
              ? row.workerReady : null,
            capacityFits: typeof row.capacity_fits === "boolean"
              ? row.capacity_fits : null,
            offerAvailable: typeof row.offerAvailable === "boolean"
              ? row.offerAvailable : null,
            freeSlots: Number.isSafeInteger(row.free_slots) &&
              row.free_slots >= 0 ? row.free_slots : null,
            totalSlots: Number.isSafeInteger(row.total_slots) &&
              row.total_slots >= 0 ? row.total_slots : null,
            checkedAt,
            verification: "operator_reported",
            paymentReady: false,
          }];
        } catch {
          return [];
        }
      });
    })
  );

  return results.flatMap(result =>
    result.status === "fulfilled" ? result.value : []
  );
}

type CatalogResult = {
  status: string;
  prices: Price[];
  checkedAt: string;
};

let cache: CatalogResult | undefined;
let cachedAt = 0;
let pending: Promise<CatalogResult> | undefined;

function decimal(value: unknown): value is string {
  return typeof value === "string" &&
    value.length <= 64 &&
    /^\d+(\.\d+)?$/.test(value);
}

async function readPrices(): Promise<CatalogResult> {
  const response = await fetch(CATALOG, {
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(8000),
  });

  if (!response.ok) {
    throw new Error("HTTP " + response.status);
  }

  const data = await response.json();

  if (!Array.isArray(data.data)) {
    throw new Error("Invalid catalog");
  }

  const now = Date.now();
  const prices: Price[] = [];

  for (const model of data.data.slice(0, 500)) {
    if (typeof model?.id !== "string") continue;

    const modelHash = model?.["x-flop"]?.model_hash;
    const precision = model?.["x-flop"]?.precision;

    if (
      typeof modelHash !== "string" ||
      !/^0x[0-9a-f]{64}$/i.test(modelHash) ||
      !Number.isSafeInteger(precision)
    ) continue;

    const sources = model?.["x-flop"]?.price_sources;

    if (!Array.isArray(sources)) continue;

    for (const source of sources.slice(0, 1000)) {
      if (
        typeof source?.miner_address !== "string" ||
        !decimal(source.flop_per_gn) ||
        !decimal(source.gn_per_prompt_token) ||
        !decimal(source.gn_per_completion_token) ||
        typeof source.effective_at !== "string" ||
        typeof source.expires_at !== "string" ||
        !(Date.parse(source.effective_at) <= now) ||
        !(Date.parse(source.expires_at) > now)
      ) continue;

      let account: string;

      try {
        const key = decodeAddress(source.miner_address);
        if (key.length !== 32) continue;
        account = "0x" + Buffer.from(key).toString("hex");
      } catch {
        continue;
      }

      prices.push({
        account,
        modelHash: modelHash.toLowerCase(),
        precision,
        miner: source.miner_address,
        model: model.id,
        flopPerGn: source.flop_per_gn,
        gnPerPromptToken: source.gn_per_prompt_token,
        gnPerCompletionToken: source.gn_per_completion_token,
        effectiveAt: source.effective_at,
        expiresAt: source.expires_at,
        verification: "catalog_reported",
        chainVerified: false,
      });
    }
  }

  return {
    status: prices.length ? "available" : "empty",
    prices,
    checkedAt: new Date().toISOString(),
  };
}

async function getPrices() {
  if (cache && Date.now() - cachedAt < 15000) {
    return cache;
  }

  if (!pending) {
    pending = readPrices().then(result => {
      cache = result;
      cachedAt = Date.now();
      return result;
    }).finally(() => {
      pending = undefined;
    });
  }

  return pending;
}

let operatorCache:
  Awaited<ReturnType<typeof readOperatorMinimums>> = [];

let operatorCachedAt = 0;
let operatorPending:
  ReturnType<typeof readOperatorMinimums> | undefined;

async function getOperatorMinimums() {
  if (Date.now() - operatorCachedAt < 15000) {
    return operatorCache;
  }

  if (!operatorPending) {
    operatorPending = readOperatorMinimums()
      .then(result => {
        operatorCache = result;
        operatorCachedAt = Date.now();
        return result;
      })
      .finally(() => {
        operatorPending = undefined;
      });
  }

  return operatorPending;
}

export async function GET() {
  try {
    const [result, operatorMinimums] = await Promise.all([
      getPrices().catch(() => ({
        status: "unavailable",
        prices: [],
        checkedAt: new Date().toISOString(),
      })),
      getOperatorMinimums(),
    ]);

    return NextResponse.json({
      ...result,
      operatorMinimums,
      prices: result.prices.filter(
        price => Date.parse(price.expiresAt) > Date.now()
      ),
    }, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch {
    return NextResponse.json({
      status: "unavailable",
      prices: [],
      checkedAt: new Date().toISOString(),
    }, {
      status: 503,
      headers: { "Cache-Control": "no-store" },
    });
  }
}
