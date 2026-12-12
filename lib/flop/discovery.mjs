import { createDirectoryCache } from './directory-cache.mjs';
import { boundedFetch } from './miner-network.mjs';
import {
  ADS,
  hex,
  insertAd,
  directoryAdvertisements,
  mapLimited,
} from './miner-registry.mjs';
import {
  acceptVerification,
  endpointAdChecks,
} from './sdk-contract.mjs';
import { loadVerifiedSdk } from './sdk-loader.mjs';

const GENESIS = Buffer.from(
  '918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800',
  'hex'
);

const allowed = new Set(ADS);

const read = boundedFetch(
  (url, method) => method === 'GET' && allowed.has(url.href)
);


const { readDirectory } = createDirectoryCache(
  ADS,
  async url => {
    const response = await read(url, {
      signal: AbortSignal.timeout(8000),
    });

    if (!response.ok) {
      throw Object.assign(
        new Error('HTTP ' + response.status),
        { status: response.status }
      );
    }

    return directoryAdvertisements(
      url, await response.json()
    );
  }
);

let cached;
let inFlight;

async function scan() {
  const sdk = await loadVerifiedSdk();
  const ads = new Map();
  const outcomes = {};

  const verifyAd = ad => {
    try {
      return acceptVerification(
        sdk.verifyMinerEndpointAd(ad, GENESIS),
        endpointAdChecks(ad)
      );
    } catch {
      return false;
    }
  };


  const results = await mapLimited(
    ADS, 2, readDirectory
  );

  for (const result of results) {
    if (!result.ok) continue;

    for (const ad of result.value.rows) {
      const outcome = insertAd(
        ads, ad, verifyAd, Date.now
      );

      outcomes[outcome] =
        (outcomes[outcome] ?? 0) + 1;
    }
  }

  const miners = [...ads.values()].map(ad => ({
    account: '0x' + hex(ad.account_id),
    endpoint: ad.endpoint,
    enclaveKey: '0x' + hex(ad.enclave_key),
    identityHash: '0x' + hex(ad.model_identity_hash),
    issuedAt: Number(ad.issued_at_ms),
    verification: 'advertisement_verified',
    paymentReady: false,
  }));


  const sources = ADS.map((url, i) => {
    const data = results[i].ok
      ? results[i].value : null;

    return {
      url,
      success: data?.status === 'available',
      status: data?.status ?? 'unavailable',
      rows: data?.totalRows ?? null,
      retainedRows: data?.rows.length ?? 0,
      checkedAt: data?.checkedAt ?? null,
      failures: data?.failures ?? null,
      retryInSeconds: data?.retryInSeconds ?? null,
      error: data?.error ?? null,
    };
  });

  return {
    status: sources.some(s => s.success) || miners.length > 0
      ? 'available' : 'unavailable',
    sourcesComplete: sources.length > 0 && sources.every(s => s.success),
    successfulSources: sources.filter(s => s.success).length,
    failedSources: sources.filter(s => !s.success).length,
    totalSources: sources.length,
    scope: 'advertisements_only',
    paymentReady: false,
    verifiedAdvertisements: miners.length,
    uniqueMiners: new Set(
      miners.map(m => m.account)
    ).size,
    miners,
    sources,
    outcomes,
    checkedAt: new Date().toISOString(),
  };
}

export async function discoverMiners() {
  if (cached && Date.now() - cached.at < 30000) {
    return cached.result;
  }

  if (!inFlight) {
    inFlight = scan().then(result => {
      cached = { at: Date.now(), result };
      return result;
    }).finally(() => {
      inFlight = undefined;
    });
  }

  return inFlight;
}
