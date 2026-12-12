import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { boundedFetch } from './miner-network.mjs';
import { loadVerifiedSdk } from './sdk-loader.mjs';
import {
  hex,
  INDEXERS,
  OFFER_PATH,
  readOffers,
  mapLimited
} from './miner-registry.mjs';
import common from './common.cjs';
import { createCatalogCache } from './catalog-cache.mjs';

const require = createRequire(
  join(process.cwd(), 'package.json')
);

const nativeImport = new Function(
  'specifier', 'return import(specifier)'
);

const GENESIS = Buffer.from(
  common.GENESIS.slice(2), 'hex'
);

const OFFER_ORIGINS = new Set(INDEXERS);
const CATALOG = 'https://gateway.testnet.flop.network/v1/models';

const read = boundedFetch((url, method) =>
  method === 'GET' && (
    url.href === CATALOG ||
    (
      OFFER_ORIGINS.has(url.origin) &&
      url.pathname === OFFER_PATH
    )
  )
);

async function readJson(url) {
  const response = await read(url, {
    signal: AbortSignal.timeout(8000),
  });

  if (!response.ok) {
    throw new Error('HTTP ' + response.status);
  }

  return response.json();
}


const { readCatalog } = createCatalogCache(
  () => readJson(CATALOG)
);

const sourceBackoff = new Map();
const sourceOffsets = new Map();
const sourceScanCounts = new Map();

const MAILBOX_ORIGIN =
  'https://mailbox.testnet.flop.network';

async function readOfferPages(minExpiry = null) {
  const deadline = AbortSignal.timeout(45000);

  const results = await mapLimited(
    INDEXERS,
    3,
    async origin => {
      const mailbox = origin === MAILBOX_ORIGIN;
      const blockedUntil = sourceBackoff.get(origin) ?? 0;

      if (Date.now() < blockedUntil) {
        return {
          rows: [],
          pages: 0,
          total: null,
          incomplete: true,
          reason: 'source-backoff'
        };
      }

      const scanCount = sourceScanCounts.get(origin) ?? 0;
      const savedOffset = sourceOffsets.get(origin) ?? 0;
      const refreshFirst = scanCount % 4 === 0;
      const startOffset = !refreshFirst
        ? savedOffset : 0;

      const result = await readOffers(origin, async url => {
      deadline.throwIfAborted();

      const blockedUntil = sourceBackoff.get(origin) ?? 0;

      if (Date.now() < blockedUntil) {
        throw Error('source-backoff');
      }

      const requestUrl = new URL(url);

      if (
        minExpiry !== null &&
        origin === 'https://mailbox.testnet.flop.network'
      ) {
        requestUrl.searchParams.set(
          'minExpiry', String(minExpiry)
        );
      }

      const response = await read(requestUrl.href, {
        signal: AbortSignal.any([
          deadline,
          AbortSignal.timeout(8000)
        ])
      });

      if (!response.ok) {
        if (response.status === 429 ||
            response.status === 503) {
          const header = response.headers.get('retry-after');
          const seconds = Number(header);

          const retryMs = !header ? 0 :
            Number.isFinite(seconds)
              ? Math.max(0, seconds * 1000)
              : Math.max(0, Date.parse(header) - Date.now()) || 0;

          const minimum = response.status === 429
            ? 60000 : 30000;

          sourceBackoff.set(
            origin,
            Date.now() + Math.max(minimum, retryMs)
          );
        }

        throw Object.assign(
          new Error('HTTP ' + response.status),
          { status: response.status }
        );
      }

      return {
        data: await response.json(),
        link: response.headers.get('link')
      };
      }, mailbox ? 10 : undefined, null, startOffset);

      if (result.pages > 0) {
        sourceScanCounts.set(origin, scanCount + 1);

        if (!refreshFirst || savedOffset === 0) {
          const next = result.nextOffset ?? 0;

          sourceOffsets.set(
            origin,
            result.incomplete &&
            next > startOffset &&
            (result.total === null || next < result.total)
              ? next : 0
          );
        }
      }

      return {
        ...result,
        startOffset,
        resumeOffset: sourceOffsets.get(origin) ?? 0
      };
    }
  );

  const sources = results.map((result, i) => {
    const value = result.ok ? result.value : null;

    return {
      origin: INDEXERS[i],
      pages: value?.pages ?? 0,
      startOffset: value?.startOffset ?? null,
      resumeOffset: sourceOffsets.get(INDEXERS[i]) ?? 0,
      rows: value?.rows?.length ?? 0,
      total: value?.total ?? null,
      incomplete: value?.incomplete ?? true,
      retryInSeconds: Math.max(
        0,
        Math.ceil(
          ((sourceBackoff.get(INDEXERS[i]) ?? 0)
            - Date.now()) / 1000
        )
      ),
      reason: value?.reason ??
        (result.ok ? null : 'source_unavailable')
    };
  });

  const rows = results.flatMap((result, i) =>
    result.ok
      ? result.value.rows.map(row => ({
          source: INDEXERS[i],
          row
        }))
      : []
  );

  const pagesRead = sources.reduce(
    (sum, source) => sum + source.pages, 0
  );

  return {
    data: rows,
    unavailable: pagesRead === 0,
    sources,
    pagination: {
      total: null,
      pagesRead,
      pageError: sources.some(s => s.incomplete)
        ? 'partial_indexer_coverage' : null,
      partial: sources.some(s => s.incomplete)
    }
  };
}

function catalogPrice(model, account, decodeAddress) {
  const sources = model?.['x-flop']?.price_sources;

  if (!Array.isArray(sources)) return null;

  const now = Date.now();
  const decimal = value =>
    typeof value === 'string' &&
    /^[0-9]+(?:\.[0-9]+)?$/.test(value) &&
    value.length <= 64;

  const matching = sources.filter(source => {
    try {
      const effective = Date.parse(source.effective_at);
      const expires = Date.parse(source.expires_at);

      return hex(decodeAddress(source.miner_address)) === hex(account) &&
        effective <= now &&
        expires > now &&
        decimal(source.flop_per_gn) &&
        decimal(source.gn_per_prompt_token) &&
        decimal(source.gn_per_completion_token);
    } catch {
      return false;
    }
  });

  if (matching.length !== 1) return null;

  const price = matching[0];

  return {
    flopPerGn: price.flop_per_gn,
    gnPerPromptToken: price.gn_per_prompt_token,
    gnPerCompletionToken: price.gn_per_completion_token,
    effectiveAt: price.effective_at,
    expiresAt: price.expires_at,
    verification: 'catalog_reported',
    chainVerified: false,
  };
}

function reliabilityStats(row, account, decodeAddress) {
  const stats = row?.onChainFacts?.reliability;

  if (!stats) return null;

  try {
    if (hex(decodeAddress(stats.miner)) !== hex(account)) {
      return null;
    }

    const counts = [
      stats.settledCount,
      stats.timeoutCount,
      stats.voidedCount,
      stats.forceOpenExpiredCount,
    ];

    if (!counts.every(n =>
      Number.isSafeInteger(n) && n >= 0
    )) return null;

    const [settled, timeout, voided, expired] = counts;

    return {
      settled,
      timeout,
      voided,
      expired,
      verification: 'indexer_reported',
      chainVerified: false,
    };
  } catch {
    return null;
  }
}

export async function scanOffers(network = null) {
  const {
    PLAN_EXPIRY_MARGIN,
    hasOfferTime
  } = require(
    join(process.cwd(), 'lib/flop/v2/signed-guard.cjs')
  );

  const age = Date.now() -
    Date.parse(network?.verifiedAt ?? '');

  const finalizedBlock =
    network?.status === 'online' &&
    network?.genesisVerified === true &&
    network?.stale === false &&
    Number.isSafeInteger(network?.finalizedBlock) &&
    network.finalizedBlock >= 0 &&
    Number.isFinite(age) &&
    age >= 0 && age < 30000
      ? BigInt(network.finalizedBlock)
      : null;

  let insufficientExpiry = 0;

  const sdk = await loadVerifiedSdk();

  const { decodeAddress } = await nativeImport(
    pathToFileURL(
      join(process.cwd(), 'node_modules/@polkadot/util-crypto/index.js')
    ).href
  );

  const [catalog, index] = await Promise.all([
    readCatalog(),
    readOfferPages(
      finalizedBlock === null
        ? null
        : finalizedBlock + PLAN_EXPIRY_MARGIN
    ).catch(() => ({
      data: [],
      unavailable: true,
      pagination: {
        total: null,
        pagesRead: 0,
        pageError: 'offer_source_unavailable',
        partial: true,
      },
    })),
  ]);

  if (!Array.isArray(catalog.data) ||
      !Array.isArray(index.data)) {
    throw new Error('Invalid source response');
  }

  const models = new Map();

  for (const model of catalog.data.slice(0, 500)) {
    try {
      const x = model['x-flop'];
      const key = hex(x.model_hash) + ':' + Number(x.precision);

      if (!models.has(key)) models.set(key, []);
      models.get(key).push(model);
    } catch {}
  }

  const offers = [];
  const seen = new Set();
  let rejected = 0;
  let duplicates = 0;

  for (const { source, row } of index.data) {
    try {
      const signed = sdk.offerFromRow(row);
      const offer = signed.offer;
      const account = decodeAddress(offer.miner);

      if (!sdk.verify(
        account,
        sdk.sessionOfferMessage(GENESIS, offer),
        signed.minerSignature
      )) {
        rejected++;
        continue;
      }

      if (offer.minEscrow <= 0n ||
          offer.expiry <= 0n) {
        rejected++;
        continue;
      }

      if (
        finalizedBlock !== null &&
        !hasOfferTime(
          offer.expiry,
          finalizedBlock,
          PLAN_EXPIRY_MARGIN
        )
      ) {
        insufficientExpiry++;
        continue;
      }

      const miner = '0x' + hex(account);
      const key = miner + ':' + String(offer.nonce);

      if (seen.has(key)) {
        duplicates++;
        continue;
      }

      seen.add(key);

      const matching = models.get(
        hex(offer.modelHash) + ':' + offer.precision
      ) ?? [];

      const model = matching.length === 1
        ? matching[0] : null;

      offers.push({
        offerSource: source,
        signedOfferRow: {
          minerSignature: '0x' + Buffer.from(signed.minerSignature).toString('hex'),
          offer: {
            miner: offer.miner,
            modelHash: '0x' + hex(offer.modelHash),
            precision: offer.precision,
            enclaveKey: '0x' + hex(offer.enclaveKey),
            minEscrow: String(offer.minEscrow),
            maxTurns: offer.maxTurns,
            maxDuration: String(offer.maxDuration),
            reattestEvery: offer.reattestEvery,
            capacityHint: offer.capacityHint,
            expiry: String(offer.expiry),
            nonce: String(offer.nonce),
            feeProfile: offer.feeProfile,
            forward: offer.forward,
          }
        },
        pricing: catalogPrice(model, account, decodeAddress),
        reliability: reliabilityStats(row, account, decodeAddress),
        miner,
        enclaveKey: '0x' + hex(offer.enclaveKey),
        modelHash: '0x' + hex(offer.modelHash),
        model: model?.id ?? null,
        precision: offer.precision,
        minEscrowRaw: String(offer.minEscrow),
        minEscrowFlop: common.fmt(offer.minEscrow),
        maxDurationBlocks: String(offer.maxDuration),
        expiryBlock: String(offer.expiry),
        nonce: String(offer.nonce),
        verification: 'offer_signature_verified',
        expiryVerified: false,
        paymentReady: false,
      });
    } catch (error) {
      if (rejected === 0) {
        console.warn(
          "[OFFER DECODE]",
          error.name,
          error.message
        );
      }
      rejected++;
    }
  }

  return {
    scope: 'v2_multi_indexer_inventory',
    offerSources: index.sources ?? [],
    totalIndexedOffers: index.pagination?.total ?? null,
    pagesRead: index.pagination?.pagesRead ?? 0,
    pageError: index.pagination?.pageError ?? null,
    partial: index.pagination?.partial ?? true,
    sampledRows: index.data.length,
    verifiedOffers: index.unavailable ? null : offers.length,
    status: index.unavailable ? 'unavailable' : 'available',
    catalogStatus: catalog.status,
    catalogCheckedAt: catalog.checkedAt,
    expiryReferenceBlock:
      finalizedBlock === null
        ? null : String(finalizedBlock),
    insufficientExpiry,
    matchedModels: offers.filter(o => o.model !== null).length,
    rejected,
    duplicates,
    paymentReady: false,
    checkedAt: new Date().toISOString(),
    offers,
  };
}
