import { endpointOrigin, failureKind } from './miner-network.mjs';
import common from './common.cjs';

export const INDEXERS = [
  'https://m1.flop.outcrop.vc',
  'https://collectif-flop.collectif-flop.workers.dev',
  'https://mailbox.testnet.flop.network',
  'https://flopmesh.com',
  // Community operators that serve the same signed-offer route (verified live:
  // HTTP 200 with signed offers). Their rows authorize nothing on their own.
  new URL(common.TENSORMESH_URL).origin,
  new URL(common.LIVE_URL).origin,
];
export const AD_PATH = '/.well-known/flop-miner-endpoint.json';
export const ADS = [
  'https://live.138-201-203-184.sslip.io/api/endpoint-ads',
  'https://flopmesh.com/api/miner-endpoints',
  INDEXERS[0] + '/api/endpoint-ads',
  'https://antju2.5-am.fr' + AD_PATH,
];
export const CATALOG = 'https://gateway.testnet.flop.network/v1/models';
export const FIXED_HTTP = new Set([
  ...INDEXERS, new URL(CATALOG).origin, ...ADS.map(url => new URL(url).origin),
  ...[common.TENSORMESH_URL, common.MINERS_URL, common.LIVE_URL].map(url => new URL(url).origin),
]);
export const AD_TTL = 600_000;
export const CLOCK_SKEW = 5_000;
export const OFFER_PATH = '/api/session-offers';
// The official mailbox reports about 4,100 offer rows (41 pages of 100). The
// full inventory can read that index in one pass. Selection also uses a
// bounded account-scoped query on the same index route.
const PAGE_LIMIT = 60;
const ROW_LIMIT = 6000;
const DIRECTORY_ROW_LIMIT = 800;
const FOCUSED_PAGE_LIMIT = 3;
const FOCUSED_PROBE_LIMIT = 12;
const FOCUSED_TARGET_LIMIT = 12;
// About 140 distinct endpoints were seen live, most of them answering 401 to
// the public advertisement path. A bounded probe of every hint is cheap.
const ORIGIN_LIMIT = 192;
const PROBE_CONCURRENCY = 8;
const SAMPLE_LIMIT = 5;
const GROUP_LIMIT = 96;
const EXTRA_INDEXER_LIMIT = 4;
export const SCAN_LIMITS = Object.freeze({
  pagesPerIndexer: PAGE_LIMIT, rowsPerIndexer: ROW_LIMIT, endpointProbes: ORIGIN_LIMIT, candidateGroups: GROUP_LIMIT, rowsPerDirectory: DIRECTORY_ROW_LIMIT,
});

export function offerIndexers(extra = []) {
  if (!Array.isArray(extra) || extra.length > EXTRA_INDEXER_LIMIT || extra.some(origin => !endpointOrigin(origin))) {
    throw Error('Offer indexers must be canonical public HTTPS origins (maximum four additional sources)');
  }
  return [...new Set([...INDEXERS, ...extra])];
}

export const hex = value => {
  const str = typeof value === 'string' ? value.replace(/^0x/i, '') :
    value instanceof Uint8Array ? Buffer.from(value).toString('hex') : '';
  if (!/^[a-f0-9]{64}$/i.test(str)) throw Error('Invalid 32-byte identity');
  return str.toLowerCase();
};

export function freshTime(value, now, ttl, skew = 0) {
  return Number.isSafeInteger(value) && value <= now + skew && now - value <= ttl;
}

export function ttlCache(ttl, now = Date.now) {
  const entries = new Map();
  return (key, load) => {
    const previous = entries.get(key);
    if (previous && (previous.at === null || freshTime(previous.at, now(), ttl))) return previous.promise;
    const entry = { at: null, promise: null };
    entry.promise = Promise.resolve().then(load).then(value => {
      entry.at = now();
      return value;
    }, error => {
      entries.delete(key);
      throw error;
    });
    entries.set(key, entry);
    return entry.promise;
  };
}

export async function mapLimited(items, limit, work) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      try { results[index] = { value: await work(items[index]), ok: true }; }
      catch (error) { results[index] = { error, ok: false }; }
    }
  }));
  return results;
}

function nextLink(header) {
  return [...String(header || '').matchAll(/<([^>]+)>\s*;\s*rel\s*=\s*"?next"?(?=\s*(?:;|,|$))/gi)][0]?.[1];
}

// Continuation, in order of preference: a same-route Link/next URL, or the
// offset contract an index reports itself ({limit, offset, hasMore[, total]},
// at the top level or under `pagination`). No other parameter is invented.
function pageMeta(data) {
  const meta = data?.pagination && typeof data.pagination === 'object' ? data.pagination : data;
  const int = value => (typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value))) &&
    Number.isSafeInteger(Number(value)) ? Number(value) : null;
  return { more: meta?.hasMore ?? data?.hasMore, offset: int(meta?.offset), limit: int(meta?.limit), total: int(meta?.total ?? data?.total) };
}

export async function readOffers(
  origin, read, maxPages = PAGE_LIMIT,
  target = null, startOffset = 0
) {
  let url = new URL(OFFER_PATH + '?limit=100', origin);

  if (!target &&
      Number.isSafeInteger(startOffset) &&
      startOffset > 0) {
    url.searchParams.set('offset', String(startOffset));
  }
  const visited = new Set();
  const rows = [];
  let pages = 0, total = null;
  const result = reason => {
    const offset = Number(
      url.searchParams.get('offset') ?? 0
    );

    return {
      rows, pages, total,
      incomplete: Boolean(reason),
      reason,
      nextOffset:
        reason &&
        !target &&
        Number.isSafeInteger(offset) &&
        offset >= 0
          ? offset : 0
    };
  };
  while (true) {
    if (url.origin !== origin || url.pathname !== OFFER_PATH || url.username || url.password || url.hash) {
      return result('continuation-outside-index');
    }
    if (target) {
      try {
        if (url.searchParams.getAll('miner').some(value => target.accountKey(value) !== target.key)) {
          return result('continuation-outside-miner');
        }
      } catch { return result('continuation-outside-miner'); }
      url.searchParams.set('miner', target.miner);
      if (target.minExpiry != null) url.searchParams.set('minExpiry', String(target.minExpiry));
    }
    if (visited.has(url.href)) return result('continuation-loop');
    if (pages >= maxPages) return result('page-limit');
    visited.add(url.href);
    let data, link;
    try { ({ data, link } = await read(url.href)); }
    catch (error) { return result('request-failed:' + failureKind(error)); }
    if (!Array.isArray(data?.data)) return result('invalid-response');
    pages++;
    const meta = pageMeta(data);
    if (meta.total !== null) total = meta.total;
    const room = ROW_LIMIT - rows.length;
    rows.push(...data.data.slice(0, room));
    if (data.data.length > room) return result('row-limit');
    const next = nextLink(link) ?? data.next ?? data.pagination?.next;
    if (typeof next === 'string' && next) {
      if (rows.length >= ROW_LIMIT) return result('row-limit');
      try { url = new URL(next, url); }
      catch { return result('invalid-continuation'); }
      continue;
    }
    if (next != null) return result('invalid-continuation');
    if (meta.more === false) return result(null);
    const requested = url.searchParams.has('offset') ? Number(url.searchParams.get('offset')) : 0;
    if (meta.more === true && meta.offset !== null && meta.limit !== null && meta.limit > 0) {
      // The index must echo the offset that was requested; anything else
      // could skip or repeat rows silently.
      if (meta.offset !== requested) return result('offset-mismatch');
      if (!data.data.length) return result('continuation-missing');
      if (meta.total !== null && meta.offset + data.data.length >= meta.total) return result(null);
      if (rows.length >= ROW_LIMIT) return result('row-limit');
      url = new URL(url);
      url.searchParams.set('limit', '100');
      url.searchParams.set('offset', String(meta.offset + data.data.length));
      continue;
    }
    const partial = meta.more === true || (meta.more == null && data.data.length >= 100);
    return result(partial ? 'continuation-missing' : null);
  }
}

const dataRows = (data, key) => Array.isArray(data?.[key]) ? data[key].slice(0, DIRECTORY_ROW_LIMIT) : [];
const adRows = data => Array.isArray(data?.data) ? dataRows(data, 'data') : [data];

export function directoryAdvertisements(url, data) {
  if (url === 'https://flopmesh.com/api/miner-endpoints' && Array.isArray(data?.ads)) return data.ads;
  if (Array.isArray(data?.data)) return data.data;
  if (typeof data?.endpoint === 'string') return [data];
  throw new SyntaxError('Invalid signed directory response');
}

// Targeted discovery uses the same HTTP route and pagination rules as broad
// discovery. Bind each page to the requested account, even if an indexer
// returns unrelated rows. Those rows can never authorize a payment.
export async function readTargetOffers(origin, { read, miner, accountKey, minExpiry, maxPages = 2 }) {
  const key = accountKey(miner);
  const result = await readOffers(origin, read, maxPages, { miner, minExpiry, accountKey, key });
  const rows = result.rows.filter(row => {
    try { return accountKey(row.offer.miner) === key; }
    catch { return false; }
  }).map(row => ({ source: origin, row }));
  return { ...result, rows, foreignRows: result.rows.length - rows.length };
}

export function admissionKey(ad) {
  return [hex(ad.account_id), hex(ad.enclave_key), hex(ad.model_identity_hash), endpointOrigin(ad.endpoint)].join('|');
}

// Returns why an advertisement was or was not admitted. Only 'accepted'
// enters the registry; every other outcome is a diagnostic.
export function insertAd(ads, ad, verifyAd, now) {
  let key;
  try {
    if (!ad || typeof ad !== 'object' || Array.isArray(ad)) return 'invalid-format';
    if (!endpointOrigin(ad.endpoint)) return 'invalid-endpoint';
    key = admissionKey(ad);
  } catch { return 'invalid-format'; }
  const issued = typeof ad.issued_at_ms === 'string' && /^\d+$/.test(ad.issued_at_ms)
    ? Number(ad.issued_at_ms) : ad.issued_at_ms;
  if (!freshTime(issued, now(), AD_TTL, CLOCK_SKEW)) return Number.isSafeInteger(issued) && issued > now() ? 'future-dated' : 'stale';
  let valid = false;
  try { valid = verifyAd(ad) === true; } catch { valid = false; }
  if (!valid) return 'invalid-signature';
  if (!ads.has(key) || issued > Number(ads.get(key).issued_at_ms)) ads.set(key, ad);
  return 'accepted';
}

export function discoveryTally() {
  const counts = {}, samples = {};
  return {
    add(kind, origin) {
      counts[kind] = (counts[kind] ?? 0) + 1;
      if (origin && (samples[kind] ??= []).length < SAMPLE_LIMIT) samples[kind].push(origin);
    },
    value: () => ({ counts, samples }),
  };
}

// Order of preference for one origin when several rows disagree.
const AD_PRIORITY = ['accepted', 'invalid-signature', 'identity-mismatch', 'stale', 'future-dated', 'invalid-endpoint', 'invalid-format'];

// Explicit targets do not share the generic hint queue or its truncation.
export async function discoverTargetAds({ account, endpoint, read, readAd, verifyAd, adDirectories, now, accountKey, deadline }) {
  const ads = new Map();
  const outcomes = discoveryTally();
  const unavailable = [];
  const sources = new Map();
  const accept = (ad, source, direct) => {
    if (!ad || typeof ad !== 'object') {
      if (direct) outcomes.add('ad-invalid-format', source);
      return;
    }
    let matchesAccount = false;
    try { matchesAccount = hex(ad.account_id) === account; } catch { /* Malformed advertisement. */ }
    if (!matchesAccount || (endpoint && ad.endpoint !== endpoint)) {
      if (direct || matchesAccount || (endpoint && ad.endpoint === endpoint)) outcomes.add('ad-identity-mismatch', source);
      return;
    }
    const outcome = insertAd(ads, ad, verifyAd, now);
    outcomes.add('ad-' + outcome, direct ? source : new URL(source).origin);
    if (outcome === 'accepted' && !direct) {
      const key = admissionKey(ad);
      if (!sources.has(key)) sources.set(key, new Set());
      sources.get(key).add(source);
    }
  };
  if (endpoint) {
    try {
      const data = await readAd(endpoint + AD_PATH);
      for (const ad of Array.isArray(data?.data) ? data.data : [data]) accept(ad, endpoint, true);
      if (!ads.size && Array.isArray(data?.data) && !data.data.length) outcomes.add('ad-missing', endpoint);
    } catch (error) {
      const reason = failureKind(error);
      outcomes.add(reason, endpoint);
      if (!['http-401', 'http-404'].includes(reason)) unavailable.push(reason);
    }
    if (ads.size) return { ads: [...ads.values()], outcomes: outcomes.value(), unavailable, sources };
  }
  const directories = [...new Set([...ADS, ...adDirectories])];
  await mapLimited(directories, 2, async url => {
    try {
      const { data } = await read(url);
      // Apply the exact account filter before the general directory row cap.
      for (const ad of directoryAdvertisements(url, data)) accept(ad, url, false);
    } catch (error) {
      const reason = failureKind(error);
      unavailable.push(reason);
      outcomes.add(reason, new URL(url).origin);
    }
  });
  if (!endpoint && !ads.size && !deadline.aborted) {
    // Community records are only hints for this account. Never authorize a
    // session without independently verifying the advertised origin.
    const hints = new Set();
    await mapLimited([common.TENSORMESH_URL, common.MINERS_URL, common.LIVE_URL], 2, async url => {
      try {
        const { data } = await read(url);
        const rows = url === common.TENSORMESH_URL ? (data?.network === 'testnet' ? data.data : null) :
          url === common.MINERS_URL ? (data?.genesis === common.GENESIS ? data.miners : null) : data?.miners;
        if (!Array.isArray(rows)) throw new SyntaxError('Invalid community discovery list');
        for (const row of rows) {
          try {
            if (accountKey(row.miner) === account && endpointOrigin(row.endpoint)) hints.add(row.endpoint);
          } catch { /* Ignore a malformed or unrelated row. */ }
        }
      } catch (error) {
        const reason = failureKind(error);
        outcomes.add(reason, new URL(url).origin);
        unavailable.push(reason);
      }
    });
    const origins = [...hints].sort();
    if (origins.length > 8) { outcomes.add('target-endpoint-limit'); unavailable.push('target-endpoint-limit'); }
    await mapLimited(origins.slice(0, 8), 2, async origin => {
      try {
        const data = await readAd(origin + AD_PATH);
        for (const ad of Array.isArray(data?.data) ? data.data : [data]) {
          if (ad?.endpoint === origin) accept(ad, origin, true);
          else outcomes.add('ad-identity-mismatch', origin);
        }
      } catch (error) {
        const reason = failureKind(error);
        outcomes.add(reason, origin);
        if (!['http-401', 'http-404'].includes(reason)) unavailable.push(reason);
      }
    });
  }
  if (!ads.size && !Object.keys(outcomes.value().counts).length) outcomes.add('ad-missing');
  return { ads: [...ads.values()], outcomes: outcomes.value(), unavailable, sources };
}

export function matchCandidates(ads, indexRows, catalog, accountKey, filters = {}) {
  const identities = new Map();
  for (const ad of ads) {
    const key = [hex(ad.account_id), hex(ad.enclave_key)].join('|');
    if (!identities.has(key)) identities.set(key, []);
    identities.get(key).push(ad);
  }
  const models = new Map();
  for (const m of catalog) {
    try {
      if (!common.MODEL_RE.test(m.id) || typeof m['x-flop']?.backend_model_name !== 'string' ||
          !m['x-flop'].backend_model_name || !Number.isSafeInteger(Number(m['x-flop'].precision))) continue;
      const key = [hex(m['x-flop'].model_hash), Number(m['x-flop'].precision)].join('|');
      if (!models.has(key)) models.set(key, new Map());
      models.get(key).set(JSON.stringify([m.id, m['x-flop'].backend_model_name]), m);
    } catch { /* Ignore an invalid catalog row. */ }
  }
  const groups = new Map();
  let truncated = false;
  for (const { source, row, signed } of indexRows) {
    try {
      const offer = row.offer;
      const miner = accountKey(offer.miner);
      const enclave = hex(offer.enclaveKey);
      const modelHash = hex(offer.modelHash);
      const precision = Number(offer.precision);
      if (filters.miner && accountKey(filters.miner) !== miner) continue;
      const matching = models.get([modelHash, precision].join('|'));
      if (!matching) continue;
      for (const ad of identities.get([miner, enclave].join('|')) ?? []) {
        if (filters.endpoint && filters.endpoint !== ad.endpoint) continue;
        for (const model of matching.values()) {
          if (filters.model && filters.model !== model.id) continue;
          const backendModel = model['x-flop'].backend_model_name;
          const id = JSON.stringify([admissionKey(ad), model.id, modelHash, precision, backendModel]);
          if (!groups.has(id) && groups.size >= GROUP_LIMIT) { truncated = true; continue; }
          if (!groups.has(id)) groups.set(id, {
            id, ad, miner: offer.miner, model: model.id, modelHash: '0x' + modelHash, precision,
            backendModel, sources: new Set(), rows: [],
          });
          const group = groups.get(id);
          group.sources.add(source);
          group.rows.push(signed ? { source, row, signed } : { source, row });
        }
      }
    } catch { /* Unverified rows never authorize anything. */ }
  }
  return { groups: [...groups.values()], truncated };
}

// How many distinct signed-offer identities (account, enclave) have a verified
// endpoint advertisement. Rows that do not parse are counted, not trusted.
function offerIdentities(indexRows, ads, accountKey) {
  const advertised = new Set([...ads.values()].map(ad => {
    try { return hex(ad.account_id) + '|' + hex(ad.enclave_key); } catch { return null; }
  }));
  const seen = new Set();
  let unparsed = 0;
  for (const { row } of indexRows) {
    try { seen.add(accountKey(row.offer.miner) + '|' + hex(row.offer.enclaveKey)); } catch { unparsed++; }
  }
  const withAd = [...seen].filter(key => advertised.has(key)).length;
  return { distinct: seen.size, withVerifiedAd: withAd, withoutVerifiedAd: seen.size - withAd, unparsedRows: unparsed };
}

export async function discoverRegistry({ read, readAd, verifyAd, now = Date.now, endpoint, adDirectories = [], indexers = INDEXERS,
  accountKey = value => hex(value), quick = false, focused = false,
  accountAddress = value => value, minExpiry = null }) {
  const directories = [...ADS, ...adDirectories];
  const communitySources = [common.TENSORMESH_URL, common.MINERS_URL, common.LIVE_URL];
  const directoryLimits = new Set();
  const boundedRows = (url, list, key) => {
    if (list[key].length > DIRECTORY_ROW_LIMIT) directoryLimits.add(url);
    return dataRows(list, key);
  };
  const [indices, advertised, community, models] = await Promise.all([
    mapLimited(indexers, 3, origin => readOffers(origin, read,
      quick ? (origin === 'https://mailbox.testnet.flop.network' ? 1 : 2) : focused ? FOCUSED_PAGE_LIMIT : PAGE_LIMIT)),
    mapLimited(directories, 2, async url => {
      const { data } = await read(url);
      const rows = directoryAdvertisements(url, data);
      if (rows.length > DIRECTORY_ROW_LIMIT) directoryLimits.add(url);
      return rows.slice(0, DIRECTORY_ROW_LIMIT);
    }),
    mapLimited(quick || focused ? [] : communitySources, 2, async url => {
      const { data } = await read(url);
      if (url === common.TENSORMESH_URL) {
        if (data?.network !== 'testnet' || !Array.isArray(data.data)) throw Error('Invalid TensorMesh directory');
        return boundedRows(url, data, 'data');
      }
      if (!Array.isArray(data?.miners) || (url === common.MINERS_URL && data.genesis !== common.GENESIS)) {
        throw Error('Invalid Tayadesu directory');
      }
      return boundedRows(url, data, 'miners');
    }),
    read(CATALOG),
  ]);
  if (!Array.isArray(models.data?.data)) throw Error('Invalid model catalog');
  const ads = new Map();
  const directoryAds = discoveryTally();
  const adSources = new Map();
  for (const [i, result] of advertised.entries()) {
    if (!result.ok) continue;
    for (const ad of result.value) {
      const outcome = insertAd(ads, ad, verifyAd, now);
      directoryAds.add(outcome, directories[i]);
      if (outcome !== 'accepted') continue;
      const key = admissionKey(ad);
      if (!adSources.has(key)) adSources.set(key, new Set());
      adSources.get(key).add(directories[i]);
    }
  }
  const indexRows = indices.flatMap((result, i) => result.ok ?
    result.value.rows.map(row => ({ source: indexers[i], row })) : []);
  // Target advertised accounts missing from the initial sample. The source
  // must be a configured offer indexer; the account is from a verified ad.
  // Rows returned by this query are still only hints, never authorization.
  let targetedFailures = 0, focusedOutcomes;
  const focusedQueries = [];
  const rateLimited = new Set(indexers.filter((_, i) => indices[i]?.value?.reason === 'request-failed:http-429'));
  if (focused) {
    const represented = new Set(indexRows.flatMap(({ row }) => {
      try {
        if (minExpiry !== null && BigInt(row.offer.expiry) <= BigInt(minExpiry)) return [];
        return [accountKey(row.offer.miner) + '|' + hex(row.offer.enclaveKey)];
      } catch { return []; }
    }));
    const targets = new Map();
    for (const ad of [...ads.values()].sort((a, b) => Number(b.issued_at_ms) - Number(a.issued_at_ms))) {
      const id = hex(ad.account_id) + '|' + hex(ad.enclave_key);
      const origins = [...(adSources.get(admissionKey(ad)) ?? [])]
        .map(source => new URL(source).origin);
      const origin = origins.find(value => indexers.includes(value)) ??
        indexers.find(value => value === 'https://mailbox.testnet.flop.network');
      if (!origin) continue;
      const account = accountAddress('0x' + hex(ad.account_id));
      if (!account) continue;
      const key = origin + '|' + account;
      const missing = !represented.has(id);
      const previous = targets.get(key);
      if (!previous || (missing && !previous.missing)) targets.set(key, { origin, account, missing });
    }
    const selected = [...targets.values()].sort((a, b) => Number(b.missing) - Number(a.missing))
      .slice(0, FOCUSED_TARGET_LIMIT);
    const responses = await mapLimited(selected, 3, async target => {
      const { origin, account } = target;
      if (rateLimited.has(origin)) return null;
      focusedQueries.push(target);
      const result = await readTargetOffers(origin, { read, miner: account, accountKey, minExpiry, maxPages: 1 });
      if (result.reason === 'request-failed:http-429') rateLimited.add(origin);
      return result;
    });
    const targetedOutcomes = discoveryTally();
    for (const [i, result] of responses.entries()) {
      const { origin } = selected[i];
      if (result.ok && !result.value) continue;
      if (!result.ok || result.value.incomplete) {
        targetedFailures++;
        targetedOutcomes.add(result.ok ? result.value.reason : failureKind(result.error), origin);
      }
      if (result.ok) {
        if (!result.value.rows.length && !result.value.incomplete) targetedOutcomes.add('no-offers-returned', origin);
        indexRows.push(...result.value.rows);
      }
    }
    focusedOutcomes = targetedOutcomes.value();
  }
  // Endpoint hints only say where to look. Origins named next to a signed
  // offer come first; a mailbox `venue` is a hint, never identity evidence.
  const offerOrigins = new Set(), otherOrigins = new Set();
  const addHint = (set, value) => { const origin = endpointOrigin(value); if (origin) set.add(origin); };
  addHint(offerOrigins, endpoint);
  for (const { row } of indexRows) {
    addHint(offerOrigins, row?.endpoint);
    addHint(offerOrigins, row?.offer?.endpoint);
    addHint(offerOrigins, typeof row?.venue === 'string' ? row.venue : row?.venue?.endpoint);
  }
  const [tensor = [], staticList = [], liveList = []] = community.map(result => result.ok ? result.value : []);
  const staticEndpoints = new Set(staticList.map(row => row?.endpoint));
  for (const value of [...tensor.map(row => row?.endpoint), ...liveList
    .map(row => row?.endpoint).filter(origin => staticEndpoints.has(origin))]) addHint(otherOrigins, value);
  const knownOrigins = new Set([...ads.values()].map(ad => ad.endpoint));
  // A known origin can still publish a newer ad or a different model.
  const order = list => list.sort((a, b) => Number(knownOrigins.has(a)) - Number(knownOrigins.has(b)));
  const hints = [...order([...offerOrigins]), ...order([...otherOrigins].filter(origin => !offerOrigins.has(origin)))];
  const probeLimit = focused ? FOCUSED_PROBE_LIMIT : ORIGIN_LIMIT;
  const probeHints = focused ? hints.filter(origin => origin === endpoint || !knownOrigins.has(origin)) : hints;
  const probes = discoveryTally();
  const readResults = await mapLimited(quick ? [] : probeHints.slice(0, probeLimit), PROBE_CONCURRENCY, async origin => {
    let data;
    try { data = await readAd(origin + AD_PATH); }
    catch (error) { probes.add(failureKind(error), origin); throw error; }
    const outcomes = adRows(data).map(ad => ad && typeof ad === 'object' && !Array.isArray(ad) &&
      typeof ad.endpoint === 'string' && endpointOrigin(ad.endpoint) && ad.endpoint !== origin ?
      'identity-mismatch' : insertAd(ads, ad, verifyAd, now));
    const best = AD_PRIORITY.find(kind => outcomes.includes(kind)) ?? 'invalid-format';
    probes.add(best === 'accepted' ? 'ad-accepted' : 'ad-' + best, origin);
  });
  return {
    ads: [...ads.values()], adSources, focusedQueries, rateLimited, indexRows, catalog: models.data.data,
    coverage: {
      limits: focused ? { ...SCAN_LIMITS, pagesPerIndexer: FOCUSED_PAGE_LIMIT,
        rowsPerIndexer: FOCUSED_PAGE_LIMIT * 100, endpointProbes: FOCUSED_PROBE_LIMIT } : SCAN_LIMITS,
      focused, targetedCount: focusedQueries.length, targetedFailures, focusedOutcomes,
      indexers: indexers.map((origin, i) => {
        const result = indices[i]?.value;
        return { origin, pages: result?.pages ?? 0, rows: result?.rows.length ?? 0,
          total: result?.total ?? null, reason: result ? result.reason : 'request-failed' };
      }),
      directoryFailures: [...advertised, ...community].flatMap((result, i) =>
        result.ok ? [] : [[...directories, ...communitySources][i]]),
      cappedDirectories: [...directoryLimits].sort(),
      verifiedAds: ads.size,
      verifiedMiners: new Set([...ads.values()].map(ad => hex(ad.account_id))).size,
      endpointHints: hints.length,
      probedEndpoints: readResults.length,
      failedHints: readResults.filter(result => !result.ok && result.error?.status !== 404 && result.error?.status !== 401).length,
      missingAds: readResults.filter(result => !result.ok && result.error?.status === 404).length,
      unauthorizedAds: readResults.filter(result => !result.ok && result.error?.status === 401).length,
      probeOutcomes: probes.value(),
      directoryAdOutcomes: directoryAds.value(),
      offerIdentities: offerIdentities(indexRows, ads, accountKey),
      truncatedHints: Math.max(0, hints.length - (focused ? readResults.length : ORIGIN_LIMIT)),
    },
  };
}
