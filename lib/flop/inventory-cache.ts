import type { loadInventory } from "./inventory.mjs";
import { createRequire } from "node:module";
import { join } from "node:path";

const requireGuard = createRequire(
  join(process.cwd(), "package.json")
);

const { PLAN_EXPIRY_MARGIN, hasOfferTime } =
  requireGuard(
    join(process.cwd(), "lib/flop/v2/signed-guard.cjs")
  ) as {
    PLAN_EXPIRY_MARGIN: bigint;
    hasOfferTime: (
      expiry: bigint,
      block: bigint,
      margin: bigint
    ) => boolean;
  };

export function createInventoryCache(
  loader: typeof loadInventory,
  enrich?: (
    inventory: Awaited<ReturnType<typeof loadInventory>>
  ) => Promise<Awaited<ReturnType<typeof loadInventory>>>
) {
type Inventory = Awaited<ReturnType<typeof loadInventory>>;

const CACHE_TTL = 30000;
const MAX_STALE_AGE = 600000;
const MAX_BACKOFF = 300000;

let cache: {
  at: number;
  data: Inventory;
} | undefined;

let lastGood: {
  at: number;
  data: Inventory;
} | undefined;

let pending: Promise<Inventory> | undefined;
let failures = 0;
let latestExpiryReference: bigint | null = null;

type Offer = Record<string, unknown> & {
  miner: string;
  enclaveKey: string;
  modelHash: string;
  model: string | null;
  precision: number;
  nonce: string;
  minEscrowRaw: string;
  minEscrowFlop: string;
  maxDurationBlocks: string;
  expiryBlock: string;
  verification: string;
  expiryVerified: boolean;
  paymentReady: boolean;
};

type Miner = Record<string, unknown> & {
  account: string;
  endpoint: string;
  enclaveKey: string;
  identityHash: string;
  offers: Offer[];
};

type ObservedOffer = {
  offer: Offer;
  seenAt: number;
};

function minerKey(miner: Miner): string {
  return [
    miner.account,
    miner.endpoint,
    miner.enclaveKey,
    miner.identityHash,
  ].join(":");
}

function offerKey(offer: Offer): string {
  return [
    offer.miner,
    offer.enclaveKey,
    offer.modelHash,
    offer.precision,
    offer.nonce,
    offer.minEscrowRaw,
    offer.maxDurationBlocks,
    offer.expiryBlock,
  ].join(":");
}

function updateExpiryReference(value: unknown) {
  if (
    typeof value !== "string" ||
    !/^[0-9]{1,20}$/.test(value)
  ) return;

  const block = BigInt(value);

  if (
    latestExpiryReference === null ||
    block > latestExpiryReference
  ) {
    latestExpiryReference = block;
  }
}

function retainedExpiryCompatible(offer: Offer): boolean {
  if (
    typeof offer.expiryBlock !== "string" ||
    !/^[0-9]{1,20}$/.test(offer.expiryBlock)
  ) return false;

  const expiry = BigInt(offer.expiryBlock);

  if (
    expiry <= 0n ||
    expiry > 18446744073709551615n
  ) return false;

  return latestExpiryReference === null ||
    hasOfferTime(
      expiry,
      latestExpiryReference,
      PLAN_EXPIRY_MARGIN
    );
}

function mergeOffers(
  previous: Map<string, ObservedOffer>,
  incoming: Offer[],
  now: number
): Map<string, ObservedOffer> {
  const merged = new Map<string, ObservedOffer>();

  for (const [key, entry] of previous) {
    const age = now - entry.seenAt;

    if (
      age >= 0 &&
      age < MAX_STALE_AGE &&
      retainedExpiryCompatible(entry.offer)
    ) {
      merged.set(key, entry);
    }
  }

  for (const offer of incoming) {
    if (
      offer.verification !== "offer_signature_verified" ||
      !retainedExpiryCompatible(offer)
    ) {
      continue;
    }

    merged.set(offerKey(offer), {
      offer: {
        ...offer,
        listingCost:
          offer.listingCost ??
          previous.get(offerKey(offer))?.offer.listingCost ??
          null,
        expiryVerified: false,
        paymentReady: false,
      },
      seenAt: now,
    });
  }

  return merged;
}


const observedMiners = new Map<string, {
  miner: Miner;
  seenAt: number;
  offers: Map<string, ObservedOffer>;
}>();

function mergeInventory(
  current: Inventory,
  incoming: Inventory
): Inventory {
  const now = Date.now();

  const miners = Array.isArray(incoming.miners)
    ? incoming.miners as Miner[]
    : [];

  updateExpiryReference(incoming.expiryReferenceBlock);

  const currentKeys = new Set(miners.map(minerKey));

  for (const [key, entry] of observedMiners) {
    entry.offers = mergeOffers(entry.offers, [], now);

    if (
      now - entry.seenAt >= MAX_STALE_AGE ||
      (
        incoming.discoveryComplete === true &&
        current.retainedSnapshot !== true &&
        !currentKeys.has(key)
      )
    ) {
      observedMiners.delete(key);
    }
  }

  for (const miner of miners) {
    const key = minerKey(miner);
    const previous = observedMiners.get(key);

    observedMiners.set(key, {
      miner,
      seenAt: now,
      offers: mergeOffers(
        previous?.offers ?? new Map(),
        incoming.offerSourceStatus === "available" && Array.isArray(miner.offers) ? miner.offers : [],
        now
      ),
    });
  }

  const merged = [...observedMiners.entries()]
    .map(([key, entry]) => {
      const offers = [...entry.offers.values()]
        .map(value => ({
          ...value.offer,
          observedAt: new Date(value.seenAt).toISOString(),
          retainedOffer: value.seenAt !== now,
          expiryVerified: false,
          paymentReady: false,
        }));

      const minimum = offers.reduce<Offer | null>(
        (best, offer) =>
          best === null ||
          BigInt(offer.minEscrowRaw) <
          BigInt(best.minEscrowRaw)
            ? offer : best,
        null
      );

      return {
        ...entry.miner,
        retainedMiner: !currentKeys.has(key),
        models: [...new Set(
          offers.map(o => o.model).filter(Boolean)
        )],
        offers,
        verifiedOfferCount: offers.length,
        minEscrowFlop: minimum?.minEscrowFlop ?? null,
        paymentReady: false,
        modelIdentityVerified: false,
      };
    });

  const retained = merged.some(miner =>
    miner.retainedMiner ||
    miner.offers.some(offer => offer.retainedOffer)
  );

  return {
    ...current,
    miners: merged,
    uniqueMiners: new Set(
      merged.map(m => m.account)
    ).size,
    minersWithOffers: current.minersWithOffers === null && merged.every(m => m.offers.length === 0) ? null : new Set(
      merged.filter(m => m.offers.length > 0)
        .map(m => m.account)
    ).size,
    verifiedOffers: current.verifiedOffers === null && merged.every(m => m.offers.length === 0) ? null : new Set(
      merged.flatMap(m => m.offers.map(offerKey))
    ).size,
    retainedSnapshot: current.retainedSnapshot === true,
    retainedOffers: retained,
    stale: current.stale === true || retained,
    partial: true,
    paymentReady: false,
  };
}

function pruneCachedInventory(
  data: Inventory
): Inventory {
  const now = Date.now();

  const miners = (
    Array.isArray(data.miners)
      ? data.miners as Miner[]
      : []
  ).flatMap(miner => {
    const entry = observedMiners.get(minerKey(miner));

    if (!entry ||
        now - entry.seenAt >= MAX_STALE_AGE) {
      return [];
    }

    const offers = miner.offers.filter(offer => {
      const observed = entry.offers.get(offerKey(offer));

      return observed !== undefined &&
        now - observed.seenAt >= 0 &&
        now - observed.seenAt < MAX_STALE_AGE &&
        retainedExpiryCompatible(offer);
    });

    const minimum = offers.reduce<Offer | null>(
      (best, offer) =>
        best === null ||
        BigInt(offer.minEscrowRaw) <
        BigInt(best.minEscrowRaw)
          ? offer : best,
      null
    );

    return [{
      ...miner,
      offers,
      models: [...new Set(
        offers.map(o => o.model).filter(Boolean)
      )],
      verifiedOfferCount: offers.length,
      minEscrowFlop: minimum?.minEscrowFlop ?? null,
      paymentReady: false,
    }];
  });

  return {
    ...data,
    miners,
    uniqueMiners: new Set(
      miners.map(m => m.account)
    ).size,
    minersWithOffers: data.minersWithOffers === null && miners.every(m => m.offers.length === 0) ? null : new Set(
      miners.filter(m => m.offers.length > 0)
        .map(m => m.account)
    ).size,
    verifiedOffers: data.verifiedOffers === null && miners.every(m => m.offers.length === 0) ? null : new Set(
      miners.flatMap(m => m.offers.map(offerKey))
    ).size,
    paymentReady: false,
  };
}

function usable(data: Inventory): boolean {
  return (
    data.status === "available" &&
    data.discoveryComplete === true &&
    data.offerSourceStatus === "available" &&
    data.catalogStatus === "available" &&
    data.pageError == null &&
    Array.isArray(data.miners) &&
    Number.isSafeInteger(data.verifiedOffers) &&
    Number.isSafeInteger(data.pagesRead) &&
    Number(data.pagesRead) > 0
  );
}


function usablePartialInventory(data: Inventory): boolean {
  return (
    data.status === "available" &&
    Array.isArray(data.miners) &&
    data.miners.length > 0 &&
    data.offerSourceStatus === "available" &&
    Number.isSafeInteger(data.verifiedOffers) &&
    Number.isSafeInteger(data.pagesRead) &&
    Number(data.pagesRead) > 0 &&
    (
      data.pageError == null ||
      Number(data.verifiedOffers) > 0
    )
  );
}

function degraded(
  current: Inventory,
  reason: string
): Inventory {
  failures++;

  const retryInSeconds = Math.min(
    MAX_BACKOFF,
    CACHE_TTL * 2 ** Math.min(failures, 4)
  ) / 1000;

  const now = Date.now();

  const retained = lastGood &&
    now - lastGood.at < MAX_STALE_AGE
      ? lastGood
      : undefined;

  const data: Inventory = {
    ...(retained?.data ?? current),
    stale: true,
    partial: true,
    paymentReady: false,
    inventoryStatus: retained
      ? "stale"
      : "degraded",
    retainedSnapshot: !!retained,
    lastSuccessfulAt: lastGood
      ? new Date(lastGood.at).toISOString()
      : null,
    staleAgeSeconds: retained
      ? Math.floor((now - retained.at) / 1000)
      : null,
    latestAttemptAt: new Date(now).toISOString(),
    latestDiscoveryStatus: current.status ?? "unavailable",
    latestOfferSourceStatus:
      current.offerSourceStatus ?? "unknown",
    latestCatalogStatus:
      current.catalogStatus ?? "unknown",
    latestPageError: current.pageError ?? null,
    consecutiveFailures: failures,
    retryInSeconds,
    degradationReason: reason,
  };

  if (!retained && current.offerSourceStatus !== "available") {
    data.minersWithOffers = null;
    data.verifiedOffers = null;
    data.totalIndexedOffers = null;
  }

  console.warn("[FLOP inventory degraded]", {
    reason,
    retainedSnapshot: !!retained,
    discoveryStatus: current.status,
    offerSourceStatus: current.offerSourceStatus,
    catalogStatus: current.catalogStatus,
    consecutiveFailures: failures,
    retryInSeconds,
  });

  return data;
}

async function getInventory(
  activeSearch = false
): Promise<Inventory> {
  const ttl = failures
    ? Math.min(
        MAX_BACKOFF,
        CACHE_TTL * 2 ** Math.min(failures, 4)
      )
    : CACHE_TTL;


  if (pending) return pending;

  const effectiveTTL =
    activeSearch && failures === 0
      ? 10000
      : ttl;

  if (cache && Date.now() - cache.at < effectiveTTL) {
    if (cache.data.retainedSnapshot === true) {
      const age = lastGood
        ? Date.now() - lastGood.at
        : Infinity;

      if (age >= 0 && age < MAX_STALE_AGE) {
        return {
          ...pruneCachedInventory(cache.data),
          staleAgeSeconds: Math.floor(age / 1000),
        };
      }

      lastGood = undefined;

      cache.data = {
        ...cache.data,
        status: "unavailable",
        inventoryStatus: "degraded",
        stale: true,
        retainedSnapshot: false,
        staleAgeSeconds: null,
        degradationReason: "snapshot_expired",
        miners: [],
        uniqueMiners: null,
        minersWithOffers: null,
        verifiedOffers: null,
        totalIndexedOffers: null,
        sampledOffers: null,
        matchedModels: null,
        rejectedOffers: null,
        duplicateOffers: null,
        discoveryComplete: false,
        successfulSources: null,
        failedSources: null,
        discoverySources: [],
        offerSourceStatus:
          cache.data.latestOfferSourceStatus ?? "unknown",
        catalogStatus:
          cache.data.latestCatalogStatus ?? "unknown",
        paymentReady: false,
      };
      return cache.data;
    }

    return pruneCachedInventory(cache.data);
  }

  if (!pending) {
    pending = loader()
      .then(async current => {
        let data: Inventory;

        if (usable(current)) {
          failures = 0;

          data = {
            ...current,
            stale: false,
            inventoryStatus: "fresh",
            retainedSnapshot: false,
            lastSuccessfulAt: current.checkedAt,
            latestAttemptAt: current.checkedAt,
            consecutiveFailures: 0,
            retryInSeconds: 30,
            paymentReady: false,
          };

          lastGood = {
            at: Date.now(),
            data,
          };
        } else if (usablePartialInventory(current)) {
          failures = 0;

          data = {
            ...current,
            stale: true,
            partial: true,
            inventoryStatus: "degraded",
            retainedSnapshot: false,
            lastSuccessfulAt: lastGood
              ? new Date(lastGood.at).toISOString()
              : null,
            latestAttemptAt: current.checkedAt,
            latestDiscoveryStatus: current.status,
            latestDiscoveryComplete: current.discoveryComplete,
            latestSuccessfulSources: current.successfulSources,
            latestFailedSources: current.failedSources,
            latestOfferSourceStatus: current.offerSourceStatus,
            latestCatalogStatus: current.catalogStatus,
            latestPageError: current.pageError ?? null,
            consecutiveFailures: 0,
            retryInSeconds: 30,
            degradationReason:
              current.discoveryComplete !== true
                ? "directory_coverage_incomplete"
                : current.pageError != null
                  ? "offer_coverage_incomplete"
                  : "catalog_incomplete",
            paymentReady: false,
          };
        } else {
          data = degraded(
            current,
            "inventory_sources_incomplete"
          );
        }

        data = mergeInventory(data, current);

        if (enrich && data.retainedSnapshot !== true) {
          data = await enrich(data);

          for (const miner of data.miners as Miner[]) {
            const entry = observedMiners.get(minerKey(miner));
            if (!entry) continue;

            for (const offer of miner.offers) {
              const observed = entry.offers.get(offerKey(offer));

              if (observed && offer.listingCost) {
                observed.offer = {
                  ...observed.offer,
                  listingCost: offer.listingCost,
                  paymentReady: false,
                };
              }
            }
          }
        }

        cache = { at: Date.now(), data };

        return data;
      })
      .catch(() => {
        let data = degraded({
          status: "unavailable",
          offerSourceStatus: "unavailable",
          catalogStatus: "unknown",
          miners: [],
          partial: true,
          paymentReady: false,
        }, "inventory_request_failed");

        data = mergeInventory(data, {
          miners: [],
          discoveryComplete: false,
        });

        cache = { at: Date.now(), data };

        return data;
      })
      .finally(() => {
        pending = undefined;
      });
  }

  return pending;
}


  return { getInventory };
}
