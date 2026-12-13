import {
  assertExternalSignature
} from './external-signature-verifier.mjs';

// The child has an immutable HTTP policy before SDK imports, and discovery
// uses a signer that cannot sign. Only the pay branch decrypts the wallet.
import fs from 'node:fs';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { pathToFileURL } from 'node:url';
import common from '../common.cjs';
import { SDK_VERSION, assertSdkArtifact, loadSdkPolkadot } from '../signed-dependencies.mjs';
import guard from './signed-guard.cjs';
import observation from './signed-observation.cjs';
import pricing from './operator-pricing.cjs';
import policy from './session-policy.cjs';
import health from './miner-health.cjs';
import { boundedFetch, endpointOrigin, failureKind, installSdkHttpBoundary, connectFixedRpc } from '../miner-network.mjs';
import { ADS, offerIndexers, OFFER_PATH, AD_PATH, FIXED_HTTP, AD_TTL, CLOCK_SKEW, hex, freshTime, ttlCache,
  admissionKey, directoryAdvertisements, discoverRegistry, discoverTargetAds, discoveryTally, readTargetOffers, mapLimited, matchCandidates } from '../miner-registry.mjs';
import { acceptVerification, endpointAdChecks, acceptSessionEvidence } from '../sdk-contract.mjs';

const { writeVerified, writeAttempt, startSubmission, recordOpeningSignature, assertPayPermit } = observation;
const { fingerprint, assertExactOpening, same, canonical, checkPinnedOffer, sameOfferTerms,
  assertRefresh, PLAN_EXPIRY_MARGIN, EXPIRY_MARGIN, hasOfferTime } = guard;
const { STARTER, CAP, tiers, searchCeilings, webSearchCeilings, feePlan, payCheck, payFailure, approvalFeeCap } = policy;
const { GENESIS, RPC } = common;
const PROOF_TTL = 60_000;
const PRECISIONS = ['FP32', 'FP16', 'BF16', 'INT8', 'INT4', 'Mixed'];

// Rotate operator groups so one slow fleet cannot exhaust discovery.
export function interleaveOperators(items, endpointOf) {
  const queues = new Map();

  for (const item of items) {
    const endpoint = endpointOf(item);
    const host = new URL(endpoint).hostname;
    const operator = pricing.operatorFor(endpoint) ??
      host.replace(/^m[0-9]+\./i, '')
          .replace(/^edge-[0-9]+\./i, '');

    if (!queues.has(operator)) queues.set(operator, []);
    queues.get(operator).push(item);
  }

  const ordered = [];
  while (queues.size) {
    for (const [operator, queue] of queues) {
      ordered.push(queue.shift());
      if (!queue.length) queues.delete(operator);
    }
  }
  return ordered;
}

function registryText(value) {
  if (typeof value === 'string' && !value.startsWith('0x')) return value;
  if (typeof value === 'string' && /^0x(?:[0-9a-f]{2})*$/i.test(value)) {
    value = Buffer.from(value.slice(2), 'hex');
  } else if (typeof value?.toU8a === 'function') {
    value = value.toU8a(true);
  }
  if (!(value instanceof Uint8Array)) throw Error('Invalid registry text');
  return new TextDecoder('utf-8', { fatal: true }).decode(value);
}

function registryHash(value) {
  return Buffer.from(hex(
    typeof value?.toU8a === 'function' ? value.toU8a(true) : value
  ), 'hex');
}

// Read the exact signed model identity at one finalized block.
// This is a preflight optimization, not a replacement for the
// independent SDK resolver in the approved/payment flow.
export async function resolvePinnedIdentity(candidate, view) {
  const registry = view.at.query.modelRegistry;
  const modelHash = registryHash(candidate.modelHash);

  const [raw, policies] = await Promise.all([
    registry.models(modelHash),
    registry.allowedDecodePolicies(modelHash)
  ]);

  if (!raw.isSome) throw Error('Signed model is missing from registry');
  const entry = raw.unwrap();

  if (entry.status.toString() !== 'Verified') {
    throw Error('Signed model is not verified on chain');
  }

  const name = registryText(entry.get?.('modelName') ?? entry.modelName);
  const slug = candidate.model.toLowerCase();

  if (name.toLowerCase() !== slug &&
      name.split('/').pop().toLowerCase() !== slug.split('/').pop() &&
      '0x' + modelHash.toString('hex') !== slug) {
    throw Error('Registry model name mismatch');
  }

  if (!policies.isSome) throw Error('Missing decode policy');
  const allowed = Array.from(policies.unwrap(), registryHash);

  if (allowed.length !== 1) {
    throw Error('Registry decode policy is ambiguous');
  }

  const codes = Array.from(entry.supportedPrecisions, value => {
    const code = PRECISIONS.findIndex(p =>
      p.toLowerCase() === value.toString().trim().toLowerCase()
    );
    if (code < 0) throw Error('Unknown registry precision');
    return code;
  });

  const roots = await Promise.all(codes.map(async precision => ({
    precision,
    root: await registry.measuredRoots(modelHash, PRECISIONS[precision])
  })));

  const valid = roots.filter(item => item.root.isSome);

  if (valid.length !== 1 || valid[0].precision !== candidate.precision) {
    throw Error('Registry measured root or precision is ambiguous');
  }

  return {
    requestedSlug: candidate.model,
    registryModel: name,
    registryVersion: registryText(entry.get?.('version') ?? entry.version),
    modelHash,
    measuredRoot: registryHash(valid[0].root.unwrap()),
    decodePolicyHash: allowed[0],
    precision: valid[0].precision
  };
}

function preflightRuntime(api, view, seconds) {
  const blockMs = BigInt(view.at.consts.babe.expectedBlockTime.toString());
  if (blockMs <= 0n || !Number.isSafeInteger(seconds) || seconds <= 0) {
    throw Error('Invalid chain block time or channel duration');
  }
  const maxDuration = (BigInt(seconds) * 1000n + blockMs - 1n) / blockMs;
  if (BigInt(api.registry.createType('BlockNumber', maxDuration.toString()).toString()) !== maxDuration) {
    throw Error('Channel duration exceeds the chain block-number range');
  }
  return { maxDuration };
}

function resolveOfferDuration(api, view, blocks) {
  for (let seconds = 600; seconds <= 1200; seconds++) {
    if (preflightRuntime(api, view, seconds).maxDuration === blocks) {
      return seconds;
    }
  }

  return null;
}

async function pinnedCalibration(candidate, view, hasPendingCalibrationRecovery) {
  const calibration = view.at.query.hwCalibration;
  const [accepted, recoveryPending] = await Promise.all([
    calibration.benchmarkBurstCaps(candidate.miner),
    hasPendingCalibrationRecovery(calibration, candidate.miner)
  ]);
  if (recoveryPending) throw Error('Miner calibration recovery pending');
  if (!accepted.isSome) return false;

  const lease = BigInt(
    view.at.consts.hwCalibration.calibrationLeaseBlocks.toString()
  );

  return view.block <
    BigInt(accepted.unwrap().acceptedAt.toString()) + lease;
}
const SCAN_TTL = 200_000;
const QUICK_TTL = 90_000;
const QUICK_TOTAL_MAX = 120_000;
const BROAD_DISCOVERY_TTL = 40_000;
const BROAD_ASSESS_TTL = 60_000;
const BROAD_FINAL_TTL = 35_000;
const CANDIDATE_TTL = 50_000;

// A timeout can discard a read-only result, never authorize one. Abort the
// HTTP work and stop further stages; an SDK RPC already in flight may finish.
export async function firstVerified(parent, items, work) {
  parent.throwIfAborted();
  const controller = new AbortController();
  const signal = AbortSignal.any([parent, controller.signal]);
  try {
    const result = await untilDeadline(signal, () => Promise.any(
      items.map(item => Promise.resolve().then(() => work(item, signal)))
    ));
    parent.throwIfAborted();
    return result;
  } catch (error) {
    parent.throwIfAborted();
    if (error instanceof AggregateError) return null;
    throw error;
  } finally {
    controller.abort();
  }
}

export async function withCandidateDeadline(parent, work, ms = CANDIDATE_TTL) {
  parent.throwIfAborted();
  const controller = new AbortController();
  const signal = AbortSignal.any([parent, controller.signal]);
  const timer = setTimeout(() => controller.abort(
    new DOMException('Candidate validation deadline reached', 'TimeoutError')
  ), ms);
  try {
    return await untilDeadline(signal, async () => {
      signal.throwIfAborted();
      const value = await work(signal);
      signal.throwIfAborted();
      return value;
    });
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
const QUICK_LIMIT = 12;

async function untilDeadline(signal, work) {
  signal.throwIfAborted();
  let abort;
  const stopped = new Promise((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
  });
  try { return await Promise.race([Promise.resolve().then(work), stopped]); }
  finally { signal.removeEventListener('abort', abort); }
}
const REFRESH_LIMIT = 6;
const GROUP_OFFER_LIMIT = 12;
const GROUP_NONCE_LIMIT = 32;
const TARGET_TTL = 90_000;
const FOCUSED_ACCOUNT_LIMIT = 12;
const FOCUSED_QUERY_LIMIT = 24;
const TARGET_ROW_LIMIT = 800;

function discoveryError(kind, message, cause) {
  return Object.assign(Error(message, { cause }), { discoveryKind: kind });
}

function assessmentKind(error) {
  if (error?.discoveryKind) return error.discoveryKind;
  const message = String(error?.message ?? '');
  if (message.includes('nonce already used')) return 'offer-nonce-consumed';
  if (message.includes('offer expired')) return 'offer-expired';
  if (message.includes('identity mismatch')) return 'model-identity-mismatch';
  if (message.includes('calibration')) return 'calibration-unavailable';
  if (message.includes('Fee or balance check')) return 'fee-or-balance-incompatible';
  return failureKind(error);
}

async function loadSdk(dir) {
  const root = path.join(process.cwd(), 'node_modules/@flop-labs/sdk');
  assertSdkArtifact(root);
  const load = file => import(pathToFileURL(path.join(root, 'dist', file)).href);
  const [
    index, runtime, peer, admission, offers, chain, transcript, crypto, row, transport, session, capacity, polkadot,
  ] = await Promise.all([
    load('index.js'), load('compute-channel/direct-session-chain.js'), load('compute-channel/peer-info.js'),
    load('miner-admission.js'), load('compute-channel/offers.js'), load('compute-channel/chain.js'),
    load('compute-channel/transcript.js'), load('compute-channel/crypto.js'), load('compute-channel/offer-row.js'),
    load('compute-channel/transport-http.js'), load('compute-channel/direct-session.js'),
    load('compute-channel/capacity-reservation.js'), loadSdkPolkadot(root),
  ]);
  const modules = {
    FlopClient: index.FlopClient, connectFlopApi: index.connectFlopApi, getFlopNetworkProfile: index.getFlopNetworkProfile,
    listDirectSessionOffers: index.listDirectSessionOffers, runDirectSession: index.runDirectSession,
    createDirectSessionRuntime: runtime.createDirectSessionRuntime, fetchSessionInfoEvidence: peer.fetchSessionInfoEvidence,
    hasPendingCalibrationRecovery: capacity.hasPendingCalibrationRecovery,
    readMinerCapacity: capacity.readMinerCapacity,
    verifySessionInfoEvidence: peer.verifySessionInfoEvidence, verifyMinerEndpointAd: admission.verifyMinerEndpointAd,
    fetchSessionInfoProof: admission.fetchSessionInfoProof,
    verifySessionInfoProof: admission.verifySessionInfoProof,
    modelIdentityHash: admission.modelIdentityHash, sessionOfferMessage: offers.sessionOfferMessage,
    newSessionOfferFeeProfile: offers.newSessionOfferFeeProfile, offerOpenCall: chain.offerOpenCall,
    channelIdV1: transcript.channelIdV1, ready: crypto.ready, verify: crypto.verify, offerFromRow: row.offerFromRow,
    decodeTextTurnOutput: transport.decodeTextTurnOutput, getDirectSessionDiagnostics: session.getDirectSessionDiagnostics,
    ...polkadot,
  };
  // Never turn missing callbacks or a changed SDK interface into an unchecked route.
  for (const name of ['connectFlopApi','getFlopNetworkProfile','listDirectSessionOffers','runDirectSession',
    'createDirectSessionRuntime','readMinerCapacity','hasPendingCalibrationRecovery','fetchSessionInfoEvidence','verifySessionInfoEvidence','verifyMinerEndpointAd',
    'fetchSessionInfoProof','verifySessionInfoProof','modelIdentityHash','sessionOfferMessage','newSessionOfferFeeProfile','offerOpenCall','channelIdV1','verify','offerFromRow',
    'decodeTextTurnOutput','getDirectSessionDiagnostics','cryptoWaitReady','ready','Keyring','decodeAddress','encodeAddress']) {
    if (typeof modules[name] !== 'function') throw Error('Missing SDK ' + SDK_VERSION + ' interface: ' + name);
  }
  if (typeof modules.FlopClient?.fromApiReadOnly !== 'function') throw Error('Missing SDK chain client');
  return modules;
}

export function createSignedSession({
  args, mode, dir, password: pw, approvedToPay, externalSigner = null, persistVerifiedEvidence = null,
  sdkFactory = loadSdk, http, adDirectories = [], extraIndexers = [], now = Date.now, selectionTiming = {},
}) {
  if (!Array.isArray(adDirectories) || adDirectories.length > 8 || adDirectories.some(value => {
    try {
      const url = new URL(value);
      return !endpointOrigin(url.origin) || url.username || url.password || url.hash || url.href !== value;
    } catch { return true; }
  })) throw Error('Invalid signed advertisement directory URL');
  const extraDirectories = new Set(adDirectories);
  const trustedAdDirectories = new Set([...ADS, ...extraDirectories]);
  const safeAdSources = sources => Array.isArray(sources)
    ? [...new Set(sources.filter(source => trustedAdDirectories.has(source)))]
    : [];
  const indexers = offerIndexers(extraIndexers);
  const offerOrigins = new Set(indexers);
  const admittedOrigins = new Set();
  let healthRecorded = false;
  const offerScope = new AsyncLocalStorage();
  const guardedFetch = boundedFetch((url, method) =>
    ((FIXED_HTTP.has(url.origin) || extraDirectories.has(url.href) ||
      (offerOrigins.has(url.origin) && url.pathname === OFFER_PATH)) && method === 'GET') ||
    (admittedOrigins.has(url.origin) && /^\/session(?:\/|$)/.test(url.pathname)), {
    ...http,
    observe(url, status) {
      const scope = offerScope.getStore();
      if (scope?.indexer === url.origin && url.pathname === OFFER_PATH && status >= 400 && scope.status !== 429) {
        scope.status = status;
      }
      const plan = args.plan;
      if (!healthRecorded && mode === 'pay' && url.origin === plan?.endpoint && status === 503 &&
          /^\/session(?:\/|$)/.test(url.pathname)) {
        health.recordHealth(dir, { miner: plan.miner, endpoint: plan.endpoint,
          operator: plan.livePricing?.operator ?? pricing.operatorFor(plan.endpoint) }, 'unavailable');
        healthRecorded = true;
      }
    },
  });
  const sdkFetch = (input, init) => {
    const scope = offerScope.getStore();
    if (!scope) return guardedFetch(input, init);
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (scope.indexer !== url.origin || url.pathname !== OFFER_PATH || request.method !== 'GET') {
      scope.blocked = true;
      throw Object.assign(Error('SDK offer lookup left the configured offer route'), { code: 'GUIDE_HTTP_POLICY' });
    }
    return guardedFetch(request, scope.signal ? { signal: AbortSignal.any([scope.signal, request.signal]) } : undefined);
  };
  const adFetch = boundedFetch((url, method) => method === 'GET' && url.pathname === AD_PATH && !url.search, http);
  let api, connection, started = false, openedId = null, expectedId = null, sdk;
  let quickTrace = null;
  const traceQuick = (endpoint, stage) => {
    if (quickTrace) quickTrace.set(endpoint, stage);
  };
  const h = value => '0x' + hex(value);
  const safe = error => String(error?.message ?? error).replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 240);
  const accountKey = address => hex(sdk.decodeAddress(address));
  const normalizeAccount = address => sdk.encodeAddress(sdk.decodeAddress(address), 42);
  const accountEq = (a, b) => {
    try { return accountKey(a) === accountKey(b); } catch { return false; }
  };
  const offerId = signed => fingerprint(sdk.sessionOfferMessage(api.genesisHash.toU8a(), signed.offer), signed.minerSignature);
  const verifySignature = (candidate, signed) => sdk.verify(sdk.decodeAddress(candidate.miner),
    sdk.sessionOfferMessage(api.genesisHash.toU8a(), signed.offer), signed.minerSignature);
  const dummy = address => ({ address, publicKey: sdk.decodeAddress(address), sign() {
    throw Error('Read-only signer cannot sign');
  } });

  async function readJson(url, fetcher = sdkFetch, parse = JSON.parse, deadline) {
    const timeout = AbortSignal.timeout(12_000);
    const response = await fetcher(url, { signal: deadline ? AbortSignal.any([timeout, deadline]) : timeout });
    if (!response.ok) throw Object.assign(Error('HTTP ' + response.status), { status: response.status });
    return { data: parse(await response.text()), link: response.headers.get('link') };
  }

  async function snapshot(addr) {
    try {
      const hash = await api.rpc.chain.getFinalizedHead();
      const [at, header] = await Promise.all([api.at(hash), api.rpc.chain.getHeader(hash)]);
      const data = (await at.query.system.account(addr)).data;
      return { at, hash, block: BigInt(header.number.toString()), free: BigInt(data.free.toString()),
        frozen: BigInt(data.frozen.toString()), ed: BigInt(at.consts.balances.existentialDeposit.toString()) };
    } catch (error) {
      throw discoveryError('chain-query-failed', 'Finalized chain snapshot could not be read', error);
    }
  }

  async function active(at, miner) {
    let raw;
    try { raw = await at.query.minerStaking.miners(miner); }
    catch (error) { throw discoveryError('chain-query-failed', 'Finalized miner status could not be read', error); }
    if (!raw.isSome || String(raw.unwrap().isActive ?? raw.unwrap().get?.('isActive')) !== 'true') {
      throw discoveryError('miner-inactive', 'Miner is not active on finalized chain');
    }
  }

  async function requireMinerCapacity(miner, view) {
    let capacity;
    try {
      capacity = await sdk.readMinerCapacity(api, miner, view.hash);
    } catch (error) {
      throw discoveryError(
        'capacity-query-failed',
        'Miner capacity could not be verified',
        error
      );
    }
    if (!capacity || typeof capacity.fits !== 'boolean') {
      throw discoveryError(
        'capacity-unavailable',
        'Miner capacity information unavailable'
      );
    }
    if (!capacity.fits) {
      throw discoveryError(
        'capacity-incompatible',
        'Miner capacity unavailable: ' + capacity.reason
      );
    }
  }

  async function capacityForQuote(miner, view, quoteOnly) {
    try {
      await requireMinerCapacity(miner, view);
      return 'available';
    } catch (error) {
      if (!quoteOnly) throw error;

      if (error?.discoveryKind === 'capacity-incompatible') {
        return 'unavailable';
      }

      if (['capacity-query-failed', 'capacity-unavailable']
          .includes(error?.discoveryKind)) {
        return 'unverified';
      }

      throw error;
    }
  }

  async function operatorPricing(candidate, budget, signedMinimum, cache, requiredOperator, signal, quoteOnly = false) {
    signal?.throwIfAborted();
    const load = async url => (await readJson(url, sdkFetch, pricing.parseFeed, signal)).data;
    const readFeed = url => cache ? cache(url, () => load(url)) : load(url);
    return pricing.checkPricing({
      candidate: { ...candidate, endpoint: candidate.ad.endpoint }, budget, signedMinimum, readFeed, accountEq, requiredOperator, now, quoteOnly,
      readChain: async () => {
        signal?.throwIfAborted();
        return BigInt((await api.query.transactionPayment.nextFeeMultiplier()).toString());
      },
    });
  }

  function options(candidate, budget, signer, duration, prompt) {
    return { api, signer, miner: candidate.miner, model: candidate.model, endpoint: candidate.ad.endpoint,
      indexerUrl: candidate.source, maxFlop: budget, maxDurationSeconds: duration, via: 'offer', maxTokens: 64, prompt };
  }

  // The SDK returns the verified identity record for a valid ad.
  const adSignatureValid = ad => {
    try { return acceptVerification(sdk.verifyMinerEndpointAd(ad, api.genesisHash.toU8a()), endpointAdChecks(ad, accountKey)); }
    catch { return false; }
  };
  const adCurrent = ad => Boolean(endpointOrigin(ad?.endpoint) &&
    freshTime(Number(ad.issued_at_ms), now(), AD_TTL, CLOCK_SKEW) && adSignatureValid(ad));

  function pinnedFields(signed) {
    return { signedOffer: canonical(signed), fingerprint: offerId(signed), nonce: String(signed.offer.nonce),
      expiry: String(signed.offer.expiry), durationBlocks: String(signed.offer.maxDuration),
      minEscrowRaw: String(signed.offer.minEscrow) };
  }

  function checkOffer(pinned, candidate, budget, rt, view, margin) {
    return checkPinnedOffer({ pinned, decode: sdk.offerFromRow, offerId, accountEq, norm: hex, candidate, budget,
      duration: rt.maxDuration, view, margin, feeProfile: sdk.newSessionOfferFeeProfile,
      verifySignature: signed => verifySignature(candidate, signed) });
  }

  async function identityFor(candidate, rt, view, signal, preflight = false) {
    let resolved;

    if (preflight) {
      signal?.throwIfAborted();
      const [pinned, calibrated] = await Promise.all([
        resolvePinnedIdentity(candidate, view),
        pinnedCalibration(candidate, view, sdk.hasPendingCalibrationRecovery),
        active(view.at, candidate.miner)
      ]);
      signal?.throwIfAborted();

      if (!calibrated) throw Error('No current calibration');
      resolved = pinned;
    } else {
      resolved = await rt.resolveIdentity();
    }

    const identity = {
      ...resolved, backendModelName: candidate.backendModel
    };
    if (hex(identity.modelHash) !== hex(candidate.modelHash) || identity.precision !== candidate.precision ||
        hex(sdk.modelIdentityHash(identity)) !== hex(candidate.ad.model_identity_hash)) {
      throw Error('Signed ad / chain identity mismatch');
    }
    if (!preflight) {
      await active(view.at, candidate.miner);
      if (!await rt.minerCalibrated()) throw Error('No current calibration');
    }
    return identity;
  }

  async function readiness(candidate, signed, identity, cache, saved, signal) {
    signal?.throwIfAborted();
    const origin = candidate.ad.endpoint;
    const expected = { genesisHash: api.genesisHash.toU8a(), account: sdk.decodeAddress(candidate.miner),
      enclaveKey: signed.offer.enclaveKey, modelIdentity: identity };
    const valid = async proof => {
      try {
        return Boolean(proof && freshTime(proof.at, now(), PROOF_TTL) &&
          acceptSessionEvidence(await sdk.verifySessionInfoEvidence(proof.evidence, expected)));
      } catch { return false; }
    };
    if (await valid(saved)) return saved;
    const read = async () => {
      const at = now();
      let evidence;
      try {
        evidence = await sdk.fetchSessionInfoEvidence(origin, expected, async (url, init) => {
          if (String(url) !== origin + '/session/info-proof' || init?.method !== 'POST') {
            throw Error('Unexpected proof endpoint');
          }
          const response = await sdkFetch(url, signal ? { ...init,
            signal: AbortSignal.any([signal, init.signal ?? AbortSignal.timeout(12_000)]) } : init);
          if (!response.ok) throw Object.assign(Error('Readiness HTTP request failed'), { status: response.status });
          return response;
        }, signal ? AbortSignal.any([signal, AbortSignal.timeout(12_000)]) : AbortSignal.timeout(12_000));
      } catch (error) {
        throw discoveryError('readiness-request-' + failureKind(error), 'Signed readiness request failed', error);
      }
      let verified;
      try { verified = await sdk.verifySessionInfoEvidence(evidence, expected); }
      catch (error) { throw discoveryError('readiness-proof-rejected', 'Signed readiness proof rejected', error); }
      if (!verified) throw discoveryError('readiness-proof-rejected', 'Signed readiness proof rejected');
      if (!acceptSessionEvidence(verified)) {
        throw discoveryError('sdk-contract-rejected', 'Local SDK readiness return contract rejected');
      }
      const proof = { at, evidence };
      if (!freshTime(at, now(), PROOF_TTL)) throw Error('Readiness evidence expired during verification');
      return proof;
    };
    const key = GENESIS + '|' + admissionKey(candidate.ad);
    const proof = cache ? await cache(key, read) : await read();
    if (!await valid(proof)) throw Error('Readiness evidence expired during verification');
    return proof;
  }

  function opening(addr, offer, signature, identity, budget, key, acceptance) {
    return sdk.offerOpenCall({ agent: addr, offer, minerSignature: signature, measuredRoot: identity.measuredRoot,
      decodePolicyHash: identity.decodePolicyHash, agentKey: key, escrow: budget, agentSignature: acceptance });
  }

  async function estimateOpeningFee(addr, method, call, onProgress) {
    if (method !== 'openChannelWithProfiledOffer') {
      throw Error('Unexpected opening fee call');
    }

    onProgress?.('Estimating opening transaction fee');

    const info = await api.tx.computeChannel[method](
      ...call
    ).paymentInfo(addr);

    const open = BigInt(info.partialFee.toString());

    if (open <= 0n || open >= (1n << 128n)) {
      throw Error('Invalid opening fee estimate');
    }

    return open;
  }

  async function estimateFees(addr, channel, method, call, onProgress, recoveryEstimates = null) {
    if (method !== 'openChannelWithProfiledOffer') throw Error('Unexpected opening fee call');

    const pending = new Set(recoveryEstimates
      ? ['open']
      : ['open', 'timeout', 'finalize']);
    const report = () => onProgress?.(
      'Fee estimation pending: ' +
      ([...pending].join(', ') || 'none')
    );

    report();

    const estimate = async (name, tx) => {
      const fee = BigInt((await tx.paymentInfo(addr)).partialFee.toString());
      pending.delete(name);
      report();
      return fee;
    };

    const [open, timeout, finalize] = await Promise.all([
      estimate('open', api.tx.computeChannel[method](...call)),
      recoveryEstimates
        ? Promise.resolve(recoveryEstimates.timeout)
        : estimate('timeout', api.tx.computeChannel.timeout(channel)),
      recoveryEstimates
        ? Promise.resolve(recoveryEstimates.finalize)
        : estimate('finalize', api.tx.computeChannel.finalize(channel)),
    ]);

    return feePlan(open, timeout, finalize);
  }

  function candidateFromPlan(plan, catalog, ad) {
    if (!offerOrigins.has(plan.indexer) || !adCurrent(ad) || !accountEq(plan.miner, '0x' + hex(ad.account_id)) ||
        ad.endpoint !== plan.endpoint || hex(ad.enclave_key) !== hex(plan.enclaveKey) ||
        hex(ad.model_identity_hash) !== hex(plan.identityHash)) throw Error('Approved endpoint advertisement expired or changed');
    const backends = new Set(catalog.flatMap(row => {
      try {
        if (row.id === plan.model && hex(row['x-flop'].model_hash) === hex(plan.modelHash) &&
            Number(row['x-flop'].precision) === plan.precision) return [row['x-flop'].backend_model_name];
      } catch { /* Ignore malformed unrelated catalog rows. */ }
      return [];
    }));
    if (typeof plan.backendModel !== 'string' || !plan.backendModel || !backends.has(plan.backendModel)) throw Error('Approved catalog identity changed');
    admittedOrigins.add(ad.endpoint);
    return { source: plan.indexer, ad,
      adSources: safeAdSources(plan.endpointAdSources),
      miner: plan.miner, model: plan.model,
      modelHash: plan.modelHash, precision: plan.precision, backendModel: plan.backendModel };
  }

  async function nonceUnused(view, miner, nonce) {
    try {
      const value = await view.at.query.computeChannel.usedOfferNonces(miner, nonce);
      if (value?.isNone === true) return true;
      if (value?.isSome === true || value?.isNone === false) return false;
      throw Error('Invalid nonce storage result');
    } catch (error) {
      throw discoveryError('chain-query-failed', 'Finalized offer nonce query failed', error);
    }
  }

  async function assess(candidate, ceiling, duration, addr, view, caches, approved, refreshSource, signal, forceRefresh = false) {
    signal?.throwIfAborted();
    const mark = stage => {
      if (signal && !signal.aborted) traceQuick(candidate.ad.endpoint, stage);
    };
    const budget = ceiling;
    const dynamicDuration =
      mode === 'discover' &&
      args.webQuote === true &&
      !approved;

    const preflight = approved || dynamicDuration
      ? null
      : preflightRuntime(api, view, duration);
    const structuralMatch = o => {
      const maxTurns = Number(view.at.consts.computeChannel.maxSettlementTurns.toString());
      return o.minEscrow > 0n && o.minEscrow <= budget &&
        !(!approved && args.requestedEscrow == null && budget > STARTER && o.minEscrow <= STARTER) &&
        hasOfferTime(o.expiry, view.block, PLAN_EXPIRY_MARGIN) &&
        accountEq(o.miner, candidate.miner) && hex(o.enclaveKey) === hex(candidate.ad.enclave_key) &&
        hex(o.modelHash) === hex(candidate.modelHash) && o.precision === candidate.precision &&
        !o.forward && o.feeProfile === 1 && Number.isSafeInteger(maxTurns) &&
        o.maxTurns >= 1 && o.maxTurns <= maxTurns &&
        (dynamicDuration
          ? resolveOfferDuration(api, view, o.maxDuration) !== null
          : !preflight || o.maxDuration === preflight.maxDuration);
    };
    const signer = dummy(addr);
    const rows = approved ? [] : refreshSource ? candidate.rows.slice() : candidate.rows;
    if (approved) {
      // A still-valid pinned offer already carries the exact signed terms.
      if (!forceRefresh &&
          hasOfferTime(BigInt(approved.expiry), view.block, PLAN_EXPIRY_MARGIN)) {
        rows.push({ source: candidate.source, row: approved.signedOffer });
      }
    }
    const refreshIndexer = approved ? candidate.source : refreshSource;
    // The Codespace fast path verifies current rows locally. Call the SDK's
    // model-specific lookup for renewal, or once to replace a stale row.
    const queriedIndexer = Boolean(refreshIndexer &&
      (approved ? forceRefresh || !rows.length :
        !preflight || forceRefresh || !rows.length));
    let refreshFailure;
    if (queriedIndexer) {
      const scope = { indexer: refreshIndexer, signal };
      try {
        if (!offerOrigins.has(refreshIndexer)) throw Error('Unconfigured offer indexer');
        mark('SDK targeted signed-offer and nonce query');
        const refreshed = await offerScope.run(scope, () => sdk.listDirectSessionOffers({
          api, indexerUrl: refreshIndexer, miner: candidate.miner,
          modelHash: Buffer.from(hex(candidate.modelHash), 'hex'), precision: candidate.precision, maxFlop: budget,
        }));
        if (!scope.blocked && !scope.status) {
          for (const signed of refreshed.offers) rows.push({ source: refreshIndexer, signed });
        }
      } catch (error) { refreshFailure = error; }
      if (scope.blocked) refreshFailure = discoveryError('indexer-policy-blocked', 'SDK offer lookup left the configured offer route');
      else if (scope.status) refreshFailure = discoveryError('indexer-http-' + scope.status, 'SDK offer lookup returned HTTP ' + scope.status);
      if (refreshFailure) caches.outcomes?.add(assessmentKind(refreshFailure), refreshIndexer);
    }
    // Large indices (the mailbox reports thousands of rows) can place many
    // rows in one group. Apply the cheap structural filters first, order by
    // price and expiry, and verify signatures only until the per-group limit
    // is known to be exceeded. The selected set is the same as verifying all.
    signal?.throwIfAborted();
    const structural = [];
    const rejected = new Set();
    const reject = kind => { rejected.add(kind); caches.outcomes?.add(kind); };
    for (const { source, row, signed: refreshed } of rows) {
      try {
        const signed = refreshed ?? sdk.offerFromRow(row);
        const o = signed.offer;
        if (!accountEq(o.miner, candidate.miner) || hex(o.enclaveKey) !== hex(candidate.ad.enclave_key) ||
            hex(o.modelHash) !== hex(candidate.modelHash) || o.precision !== candidate.precision) continue;
        if (o.minEscrow <= 0n || o.minEscrow > budget) { reject('escrow-incompatible'); continue; }
        if (!hasOfferTime(o.expiry, view.block, PLAN_EXPIRY_MARGIN)) { reject('offer-expired'); continue; }
        if (!structuralMatch(o) || (approved && !sameOfferTerms(approved.signedOffer, signed))) continue;
        structural.push({ signed, source });
      } catch { /* A bad offer never masks another offer in the group. */ }
    }
    structural.sort((a, b) => {
      const diff = a.signed.offer.minEscrow - b.signed.offer.minEscrow;
      return diff ? (diff < 0n ? -1 : 1) :
        a.signed.offer.expiry > b.signed.offer.expiry ? -1 : a.signed.offer.expiry < b.signed.offer.expiry ? 1 : 0;
    });
    const unique = new Map(), seen = new Set(), nonceStatus = new Map();
    let capped = false, examined = 0;
    for (const { signed, source } of structural) {
      signal?.throwIfAborted();
      if (examined++ >= TARGET_ROW_LIMIT || unique.size > GROUP_OFFER_LIMIT) { capped = true; break; }
      let fields;
      try {
        fields = pinnedFields(signed);
        if (seen.has(fields.fingerprint)) continue;
        seen.add(fields.fingerprint);
        if (await verifySignature(candidate, signed) !== true) { reject('offer-signature-rejected'); continue; }
      } catch { reject('offer-signature-rejected'); continue; }
      {
        if (!nonceStatus.has(fields.nonce)) {
          if (nonceStatus.size >= GROUP_NONCE_LIMIT) { capped = true; break; }
          nonceStatus.set(fields.nonce, await nonceUnused(view, candidate.miner, signed.offer.nonce));
        }
        if (!nonceStatus.get(fields.nonce)) { reject('offer-nonce-consumed'); continue; }
      }
      unique.set(fields.fingerprint, { signed, source, fields });
    }
    const offers = [...unique.values()];
    const refreshOnce = async () => {
      signal?.throwIfAborted();
      mark('Refreshing stale or used signed offer');
      const fresh = await snapshot(addr);
      signal?.throwIfAborted();
      return assess(candidate, budget, duration, addr, fresh, caches, approved, refreshIndexer, signal, true);
    };
    const canRefresh = Boolean((approved || preflight) &&
      refreshIndexer && !queriedIndexer && !forceRefresh);
    if (!offers.length && canRefresh && (rejected.has('offer-expired') || rejected.has('offer-nonce-consumed'))) {
      return refreshOnce();
    }
    if (!offers.length && approved && canRefresh) {
      return refreshOnce();
    }
    if (!offers.length) {
      if (capped) throw discoveryError('offer-limit', 'Signed offer check limit reached');
      if (refreshFailure) throw refreshFailure;
      const reason = rejected.size === 1 ? [...rejected][0] : 'no-current-offer';
      const messages = {
        'offer-signature-rejected': 'Invalid offer signature: no matching offer verified for this miner',
        'offer-expired': 'No offer has enough time before expiry',
        'offer-nonce-consumed': 'Matching offer nonces were already consumed at finality',
        'escrow-incompatible': 'Matching offers exceed the requested escrow or have an invalid minimum',
      };
      throw discoveryError(reason, messages[reason] ?? 'No current verified signed offer for this escrow');
    }
    admittedOrigins.add(candidate.ad.endpoint);
    let lastError;
    let identity;

    const compareCosts =
      mode === 'discover' &&
      args.webQuote === true &&
      !approved;

    let bestQuote = null;
    let initialCapacityStatus = null;

    const totalCost = value =>
      BigInt(value.plan.escrowRaw) +
      BigInt(value.plan.fees.open);
    for (const { signed, source, fields } of offers.slice(0, GROUP_OFFER_LIMIT)) {
      signal?.throwIfAborted();
      try {
        let budget = approved || args.exactEscrow === true ? ceiling : signed.offer.minEscrow;
        const c = { ...candidate, source, miner: approved?.miner ?? normalizeAccount(candidate.miner) };
        if (!c.miner) throw Error('Invalid miner account');
        mark(preflight ? 'Checking duration against finalized chain constants' : 'Creating SDK read-only runtime');
        const offerDuration = dynamicDuration
          ? resolveOfferDuration(api, view, signed.offer.maxDuration)
          : duration;

        if (offerDuration === null) {
          throw discoveryError(
            'selected-offer-duration-incompatible',
            'Unsupported signed offer duration'
          );
        }

        const rt = preflight ??
          (dynamicDuration
            ? preflightRuntime(api, view, offerDuration)
            : await sdk.createDirectSessionRuntime(
                options(c, budget, signer, offerDuration, 'Read-only preflight')
              ));
        signal?.throwIfAborted();
        mark('Checking pinned offer and nonce');
        await checkOffer(fields, c, budget, rt, view, PLAN_EXPIRY_MARGIN);
        signal?.throwIfAborted();
        mark('Resolving registry identity and miner calibration');
        identity ??= await identityFor(
          c, rt, view, signal,
          Boolean(preflight) || dynamicDuration
        );
        signal?.throwIfAborted();
        mark('Checking finalized miner capacity');
        if (!compareCosts ||
            initialCapacityStatus === null) {
          const status = await capacityForQuote(
            c.miner, view, compareCosts
          );

          if (compareCosts) {
            initialCapacityStatus = status;
          }
        }
        signal?.throwIfAborted();
        mark('Checking operator pricing');
        let livePricing = await operatorPricing(
          c, budget, signed.offer.minEscrow, caches.pricing,
          approved?.livePricing?.operator, signal, compareCosts
        );
        if (compareCosts && livePricing.operator) {
          const minimum = BigInt(livePricing.minimum);
          if (livePricing.operator === 'outcrop' && minimum > budget) budget = minimum;
          await checkOffer(fields, c, budget, rt, view, PLAN_EXPIRY_MARGIN);
          try {
            livePricing = await operatorPricing(c, budget, signed.offer.minEscrow,
              caches.pricing, livePricing.operator, signal, false);
          } catch {
            signal?.throwIfAborted();
            livePricing = {...livePricing, economicStatus:'operator-payment-unverified'};
          }
        }
        signal?.throwIfAborted();
        if (!approved && health.cooldown(caches.health, {
          miner: c.miner, endpoint: c.ad.endpoint, operator: livePricing.operator,
        }, now())) throw Error('Recent miner or operator unavailability');
        const expected = h(sdk.channelIdV1(api.genesisHash.toU8a(), sdk.decodeAddress(addr),
          sdk.decodeAddress(c.miner), signed.offer.nonce));
        // These fixed-size stand-ins estimate encoded length only. The actual SDK
        // call and acknowledgement signature are compared and quoted before payment.
        const [method, call] = opening(addr, signed.offer, signed.minerSignature, identity, budget,
          new Uint8Array(32), new Uint8Array(64));
        mark('Estimating chain transaction fees');
        const fees = compareCosts
          ? {
              open: await estimateOpeningFee(
                addr, method, call, mark
              )
            }
          : await estimateFees(
              addr, expected, method, call, mark
            );
        signal?.throwIfAborted();
        const feeCheck = compareCosts
          ? policy.normalPaymentCheck(view, budget, fees.open)
          : payCheck(view, budget, fees,
              approved ? BigInt(approved.feeCapRaw) : fees.total);
        if (!feeCheck.ok && !compareCosts) {
          throw payFailure('Fee or balance check failed', feeCheck);
        }
        signal?.throwIfAborted();
        mark('Verifying signed readiness evidence');
        const proof = await readiness(c, signed, identity, caches.proof, approved?.proof, signal);
        signal?.throwIfAborted();
        mark('Refreshing chain snapshot after readiness');
        const fresh = await snapshot(addr);
        signal?.throwIfAborted();
        mark('Rechecking final signed offer');
        await checkOffer(fields, c, budget, rt, fresh, PLAN_EXPIRY_MARGIN);
        const capacityStatus = await capacityForQuote(
          c.miner, fresh, compareCosts
        );
        const feeCapRaw = compareCosts
          ? String(fees.open)
          : approved?.feeCapRaw ??
              String(approvalFeeCap(fresh, budget, fees));

        const freshCheck = compareCosts
          ? policy.normalPaymentCheck(
              fresh, budget, fees.open
            )
          : payCheck(
              fresh, budget, fees, BigInt(feeCapRaw)
            );

        if (!freshCheck.ok && !compareCosts) {
          throw payFailure(
            'Fee or balance check failed after refresh',
            freshCheck
          );
        }
        signal?.throwIfAborted();
        if (!adCurrent(c.ad)) throw Error('Plan advertisement changed');
        const plan = { source: 'signed-offer', indexer: source, miner: c.miner, endpoint: c.ad.endpoint,
          model: c.model, modelHash: c.modelHash, precision: c.precision, backendModel: c.backendModel,
          modelIdentity: canonical(identity),
          escrowRaw: String(budget), enclaveKey: h(signed.offer.enclaveKey), identityHash: h(c.ad.model_identity_hash),
          endpointAd: c.ad,
          endpointAdSources: safeAdSources(c.adSources),
          ...fields, proof, livePricing, feeCapRaw, fees: canonical(fees) };
        if (approved) assertRefresh(approved, plan);
        mark(compareCosts
          ? 'Candidate cost calculated'
          : 'Candidate fully verified');
        const result = {
          plan,
          balanceRaw: String(fresh.free),
          finalizedBlock: String(fresh.block),
          durationSeconds: offerDuration,
          ...(compareCosts ? { capacityStatus } : {})
        };

        if (!compareCosts) return result;

        if (
          bestQuote === null ||
          totalCost(result) < totalCost(bestQuote) ||
          (
            totalCost(result) === totalCost(bestQuote) &&
            BigInt(result.plan.expiry) >
              BigInt(bestQuote.plan.expiry)
          )
        ) {
          bestQuote = result;
        }
      } catch (error) {
        signal?.throwIfAborted();
        lastError = error;
      }
    }
    if (compareCosts && bestQuote !== null) {
      signal?.throwIfAborted();

      const latest = await snapshot(addr);

      signal?.throwIfAborted();

      const selected = bestQuote.plan;

      if (!hasOfferTime(
        BigInt(selected.expiry),
        latest.block,
        PLAN_EXPIRY_MARGIN
      )) {
        throw discoveryError(
          'offer-expired',
          'Best quote expired during comparison'
        );
      }

      if (!adCurrent(selected.endpointAd) ||
          !freshTime(selected.proof.at, now(), PROOF_TTL)) {
        throw discoveryError(
          'advertisement-or-readiness-aged',
          'Best quote evidence aged during comparison'
        );
      }

      if (!await nonceUnused(
        latest,
        selected.miner,
        BigInt(selected.nonce)
      )) {
        throw discoveryError(
          'offer-nonce-consumed',
          'Best quote nonce consumed during comparison'
        );
      }

      const capacityStatus = await capacityForQuote(
        selected.miner, latest, true
      );

      const fees = {
        open: BigInt(selected.fees.open)
      };

      const escrow = BigInt(selected.escrowRaw);

      const normalCheck = policy.normalPaymentCheck(
        latest, escrow, fees.open
      );

      const normalTotal = normalCheck.details.required;
      const spendable = normalCheck.details.spendable;

      const cap = normalCheck.ok
        ? policy.normalApprovalFeeCap(
            latest, escrow, fees.open
          )
        : fees.open;

      signal?.throwIfAborted();

      return {
        ...bestQuote,
        plan: {
          ...selected,
          feeCapRaw: String(cap)
        },
        balanceRaw: String(latest.free),
        spendableRaw: String(spendable),
        normalTotalRaw: String(normalTotal),
        missingNormalBalanceRaw:
          String(normalCheck.details.missing),
        normalAffordable: normalCheck.ok,
        capacityStatus,
        paymentReady: false,
        finalizedBlock: String(latest.block)
      };
    }

    if (approved && canRefresh &&
        /nonce already used|expired or too close to expiry/i.test(safe(lastError))) {
      return refreshOnce();
    }
    if (capped || offers.length > GROUP_OFFER_LIMIT) {
      throw Object.assign(Error(
        'Per-candidate signed offer limit reached' +
        (lastError ? '; last rejection: ' + safe(lastError) : '')
      ), { code: 'GUIDE_OFFER_LIMIT' });
    }
    if (canRefresh && /nonce already used|expired or too close to expiry/i.test(safe(lastError))) {
      return refreshOnce();
    }
    throw lastError ?? Error('No eligible signed offer');
  }

  async function catalog() {
    const { data } = await readJson('https://gateway.testnet.flop.network/v1/models');
    if (!Array.isArray(data?.data)) throw Error('Invalid model catalog');
    return data.data;
  }

  async function freshAdvertisement(ad, key, endpoint, sources = [], signal) {
    signal?.throwIfAborted();
    if (adCurrent(ad)) return ad;

    const findCurrent = entries => entries.find(value => {
      try { return adCurrent(value) && admissionKey(value) === key; }
      catch { return false; }
    });

    for (const source of safeAdSources(sources)) {
      try {
        const { data } = await readJson(source, sdkFetch, JSON.parse, signal);
        const current = findCurrent(directoryAdvertisements(source, data));
        if (current) return current;
      } catch { signal?.throwIfAborted(); /* Continue only through allowed refresh sources. */ }
    }

    const { data } = await readJson(endpoint + AD_PATH, adFetch, JSON.parse, signal);
    const entries = Array.isArray(data?.data) ? data.data : [data];
    const current = findCurrent(entries);
    if (!current) throw Error('Exact signed advertisement could not be refreshed');
    return current;
  }

  async function queryAccountOffers(indexer, miner, view, deadline) {
    deadline.throwIfAborted();
    if (!offerOrigins.has(indexer)) throw Error('Unconfigured offer indexer');
    return readTargetOffers(indexer, {
      read: url => readJson(url, sdkFetch, JSON.parse, deadline),
      miner, accountKey, minExpiry: view.block + PLAN_EXPIRY_MARGIN,
    });
  }

  async function resolveAdvertisedModel(ad, signal) {
    signal?.throwIfAborted();

    if (!adCurrent(ad)) {
      throw Error('Invalid or expired advertisement');
    }

    const origin = ad.endpoint;
    admittedOrigins.add(origin);

    const { randomBytes } = await import('node:crypto');
    const challenge = randomBytes(32);

    const proof = await sdk.fetchSessionInfoProof(
      origin,
      challenge,
      (url, init) => {
        if (
          String(url) !== origin + '/session/info-proof' ||
          init?.method !== 'POST'
        ) {
          throw Error('Unexpected model proof endpoint');
        }

        return sdkFetch(url, {
          ...init,
          signal: AbortSignal.any([
            signal ?? AbortSignal.timeout(12000),
            init?.signal ?? AbortSignal.timeout(12000),
            AbortSignal.timeout(12000)
          ])
        });
      },
      2
    );

    const verified = sdk.verifySessionInfoProof(proof, {
      challenge,
      genesisHash: api.genesisHash.toU8a(),
      account: Buffer.from(hex(ad.account_id), 'hex'),
      enclaveKey: Buffer.from(hex(ad.enclave_key), 'hex'),
      modelIdentityHash: Buffer.from(
        hex(ad.model_identity_hash), 'hex'
      )
    });

    if (!verified || !adCurrent(ad)) {
      throw Error('Advertised model proof rejected');
    }

    const identity = verified.modelIdentity;

    if (
      !common.MODEL_RE.test(identity.requestedSlug) ||
      typeof identity.backendModelName !== 'string' ||
      !identity.backendModelName ||
      !Number.isSafeInteger(identity.precision)
    ) {
      throw Error('Invalid proven model identity');
    }

    return {
      id: identity.requestedSlug,
      'x-flop': {
        model_hash: '0x' + hex(identity.modelHash),
        precision: identity.precision,
        backend_model_name: identity.backendModelName
      }
    };
  }

  async function discoverTarget(addr, initial, duration, choices, caches) {
    const miner = normalizeAccount(args.miner);
    if (args.endpoint && !endpointOrigin(args.endpoint)) {
      throw discoveryError('ad-invalid-endpoint', 'Target endpoint must be a canonical HTTPS origin');
    }
    const deadline = AbortSignal.timeout(TARGET_TTL);
    const targetOutcomes = discoveryTally();
    const coverage = { targeted: true, targetMiner: miner, targetEndpoint: args.endpoint,
      targetOutcomes: null, targetQueries: 0, verifiedMiners: 0, matchedGroups: 0, assessedMiners: 0,
      eligibleMiners: 0, partial: false, deadlineReached: false };
    const skipped = new Set();
    const skip = (candidate, error) => {
      targetOutcomes.add(assessmentKind(error), candidate.ad.endpoint);
      if (skipped.size < 16) skipped.add(candidate.ad.endpoint + ' — ' + safe(error));
    };
    const finish = pick => {
      if (deadline.aborted) {
        coverage.deadlineReached = true;
        coverage.partial = true;
        targetOutcomes.add('discovery-deadline-exceeded');
      }
      coverage.targetOutcomes = targetOutcomes.value();
      coverage.offerOutcomes = caches.outcomes.value();
      const message = !choices.length ? 'The wallet cannot fund the requested escrow and fee reserve.' :
        coverage.partial ? 'Targeted discovery was incomplete. Eligibility for the requested miner could not be determined.' :
        'No eligible offer for the requested miner and criteria. See targeted discovery outcomes.';
      if (mode === 'list') {
        const p = pick?.plan;
        return { ok: true, coverage, skipped: [...skipped], candidates: p ? [{
          miner: p.miner, endpoint: p.endpoint, model: p.model, escrowRaw: p.escrowRaw,
          economicStatus: p.livePricing.economicStatus,
        }] : [] };
      }
      return pick ? { ok: true, coverage, ...pick } :
        { ok: false, coverage, skipped: [...skipped], no_payment: true, message: message + ' Nothing spent.' };
    };
    if (!choices.length) return finish();
    const found = await discoverTargetAds({
      account: accountKey(miner), endpoint: args.endpoint, verifyAd: adSignatureValid,
      adDirectories: [...extraDirectories], now,
      read: url => readJson(url, sdkFetch, JSON.parse, deadline),
      readAd: async url => (await readJson(url, adFetch, JSON.parse, deadline)).data, accountKey, deadline,
    });
    coverage.probeOutcomes = found.outcomes;
    coverage.partial = found.unavailable.length > 0;
    coverage.verifiedMiners = Number(found.ads.length > 0);
    if (!found.ads.length) return finish();
    let models;
    try { models = await readJson('https://gateway.testnet.flop.network/v1/models', sdkFetch, JSON.parse, deadline).then(({ data }) => {
      if (!Array.isArray(data?.data)) throw new SyntaxError('Invalid model catalog');
      return data.data;
    }); }
    catch (error) {
      coverage.partial = true;
      targetOutcomes.add('model-catalog-' + failureKind(error));
      models = [];
    }

    if (models.length === 0) {
      targetOutcomes.add('model-catalog-empty');
    }

    const provenModels = await mapLimited(
      found.ads,
      2,
      ad => resolveAdvertisedModel(ad, deadline)
    );

    for (const result of provenModels) {
      if (result.ok) {
        models.push(result.value);
        targetOutcomes.add('advertised-model-verified');
      } else {
        coverage.partial = true;
        targetOutcomes.add('advertised-model-unavailable');
      }
    }

    if (args.model && !models.some(row => row?.id === args.model)) {
      targetOutcomes.add('no-matching-model');
      return finish();
    }
    if (args.webQuote === true) {
      try {
        if (
          mode !== 'discover' ||
          !offerOrigins.has(args.selectedOfferSource) ||
          choices.length !== 1
        ) {
          throw discoveryError(
            'selected-offer-invalid',
            'Invalid selected quote scope'
          );
        }

        const original = sdk.offerFromRow(
          args.selectedOfferRow
        );

        const o = original.offer;

        if (
          !accountEq(o.miner, miner) ||
          hex(o.enclaveKey) !== args.selectedEnclaveKey ||
          o.minEscrow !== BigInt(args.requestedEscrow)
        ) {
          throw discoveryError(
            'selected-offer-invalid',
            'Selected offer identity mismatch'
          );
        }

        const ads = found.ads.filter(ad =>
          ad.endpoint === args.endpoint &&
          hex(ad.enclave_key) === args.selectedEnclaveKey &&
          hex(ad.model_identity_hash) === args.selectedIdentityHash
        );

        if (!ads.length) {
          targetOutcomes.add('selected-identity-unavailable');
          return finish();
        }

        const rows = [{
          source: args.selectedOfferSource,
          row: args.selectedOfferRow
        }];

        // Validate the original signed row before waiting
        // for alternative indexer responses.
        let originalPick = null;

        const originalGroups = matchCandidates(
          ads, rows, models, accountKey, args
        );

        if (originalGroups.groups.length === 1) {
          const originalCandidate = originalGroups.groups[0];

          originalCandidate.adSources = [
            ...(found.sources.get(
              admissionKey(originalCandidate.ad)
            ) ?? [])
          ];

          try {
            const originalView = await untilDeadline(
              deadline, () => snapshot(addr)
            );

            originalPick = await assess(
              originalCandidate,
              choices[0],
              duration,
              addr,
              originalView,
              caches,
              undefined,
              undefined,
              deadline
            );

            targetOutcomes.add(
              'original-selected-offer-verified'
            );
          } catch (error) {
            deadline.throwIfAborted();

            targetOutcomes.add(
              'original-selected-' + assessmentKind(error)
            );
          }
        }

        const sources = [
          ...new Set([
            args.selectedOfferSource,
            ...indexers
          ])
        ];

        const queries = await mapLimited(
          sources, 3, async source => {
            coverage.targetQueries++;

            return queryAccountOffers(
              source, miner, initial, deadline
            );
          }
        );

        for (const [i, result] of queries.entries()) {
          if (!result.ok) {
            coverage.partial = true;

            targetOutcomes.add(
              'indexer-' + failureKind(result.error),
              sources[i]
            );

            continue;
          }

          if (result.value.incomplete) {
            coverage.partial = true;

            targetOutcomes.add(
              'indexer-' + String(
                result.value.reason ?? 'incomplete'
              ).replace(/^request-failed:/, ''),
              sources[i]
            );
          }

          rows.push(...result.value.rows);
        }

        const relevant = rows.filter(({ row }) => {
          try {
            const candidate = sdk.offerFromRow(row).offer;

            return accountEq(candidate.miner, miner) &&
              hex(candidate.enclaveKey) === args.selectedEnclaveKey &&
              hex(candidate.modelHash) === hex(o.modelHash) &&
              candidate.precision === o.precision;
          } catch {
            return false;
          }
        });

        const { groups, truncated } = matchCandidates(
          ads, relevant, models, accountKey, args
        );

        coverage.partial ||= truncated;
        coverage.matchedGroups = groups.length;

        if (groups.length !== 1) {
          targetOutcomes.add(
            groups.length
              ? 'ambiguous-selected-model'
              : 'no-matching-model'
          );

          return finish();
        }

        const candidate = groups[0];

        candidate.adSources = [
          ...(found.sources.get(
            admissionKey(candidate.ad)
          ) ?? [])
        ];

        const view = await untilDeadline(
          deadline, () => snapshot(addr)
        );

        coverage.assessedMiners = 1;

        let pick;

        try {
          pick = await assess(
            candidate,
            choices[0],
            duration,
            addr,
            view,
            caches,
            undefined,
            undefined,
            deadline
          );
        } catch (error) {
          deadline.throwIfAborted();

          if (!originalPick) throw error;

          coverage.partial = true;

          targetOutcomes.add(
            'alternative-assessment-' +
            assessmentKind(error)
          );

          // Never reuse an aged quote without
          // rechecking the original signed row.
          const fallback = matchCandidates(
            ads,
            [{
              source: args.selectedOfferSource,
              row: args.selectedOfferRow
            }],
            models,
            accountKey,
            args
          );

          if (fallback.groups.length !== 1) {
            throw error;
          }

          const originalCandidate = fallback.groups[0];

          originalCandidate.adSources = [
            ...(found.sources.get(
              admissionKey(originalCandidate.ad)
            ) ?? [])
          ];

          const latestView = await untilDeadline(
            deadline, () => snapshot(addr)
          );

          pick = await assess(
            originalCandidate,
            choices[0],
            duration,
            addr,
            latestView,
            caches,
            undefined,
            undefined,
            deadline
          );

          targetOutcomes.add(
            'original-selected-offer-revalidated'
          );
        }

        coverage.eligibleMiners = 1;
        targetOutcomes.add('selected-offer-verified');

        return finish(pick);

      } catch (error) {
        targetOutcomes.add(assessmentKind(error));
        coverage.partial ||= incompleteAssessment(error);

        if (skipped.size < 16) {
          skipped.add(args.endpoint + ' — ' + safe(error));
        }

        return finish();
      }
    }

    if (args.selectedOfferRow !== undefined) {
      if (mode !== 'discover' ||
          !offerOrigins.has(args.selectedOfferSource) ||
          choices.length !== 1) {
        targetOutcomes.add('selected-offer-invalid');
        return finish();
      }

      try {
        const signed = sdk.offerFromRow(args.selectedOfferRow);
        const o = signed.offer;

        if (!accountEq(o.miner, miner) ||
            o.minEscrow !== BigInt(args.requestedEscrow)) {
          throw discoveryError(
            'selected-offer-invalid',
            'Selected offer terms changed'
          );
        }

        const ads = found.ads.filter(ad =>
          ad.endpoint === args.endpoint &&
          hex(ad.enclave_key) === hex(o.enclaveKey) &&
          hex(ad.enclave_key) === args.selectedEnclaveKey &&
          hex(ad.model_identity_hash) === args.selectedIdentityHash
        );

        const rows = [{
          source: args.selectedOfferSource,
          row: args.selectedOfferRow
        }];

        const { groups } = matchCandidates(
          ads, rows, models, accountKey, args
        );

        coverage.matchedGroups = groups.length;

        if (!groups.length) {
          targetOutcomes.add('no-matching-model');
          return finish();
        }

        const view = await untilDeadline(
          deadline, () => snapshot(addr)
        );

        for (const candidate of groups) {
          candidate.adSources = [
            ...(found.sources.get(
              admissionKey(candidate.ad)
            ) ?? [])
          ];

          try {
            coverage.assessedMiners = 1;

            const pick = await assess(
              candidate,
              choices[0],
              duration,
              addr,
              view,
              caches,
              undefined,
              undefined,
              deadline
            );

            coverage.eligibleMiners = 1;
            targetOutcomes.add('selected-offer-verified');

            return finish(pick);
          } catch (error) {
            skip(candidate, error);
          }
        }

        targetOutcomes.add('selected-offer-refresh-required');
      } catch (error) {
        targetOutcomes.add(assessmentKind(error));
        return finish();
      }
    }

    for (const budget of choices) {
      let partialTier = coverage.partial;
      // Query a small wave at a time. A valid target can be assessed before
      // waiting for all other sources; a failed source cannot veto its peers.
      for (let offset = 0; offset < indexers.length && !deadline.aborted; offset += 2) {
        const wave = indexers.slice(offset, offset + 2);
        coverage.targetQueries += wave.length;
        const queries = await mapLimited(wave, 2, source => queryAccountOffers(source, miner, initial, deadline));
        const rows = queries.flatMap((result, i) => {
          if (!result.ok) {
            partialTier = true;
            targetOutcomes.add('indexer-' + (result.error?.discoveryKind ?? failureKind(result.error)), wave[i]);
            return [];
          }
          if (result.value.incomplete) {
            partialTier = true;
            targetOutcomes.add('indexer-' + result.value.reason.replace(/^request-failed:/, ''), wave[i]);
          } else if (!result.value.rows.length && !result.value.foreignRows) {
            targetOutcomes.add('no-offers-returned', wave[i]);
          }
          if (result.value.foreignRows) targetOutcomes.add('offer-identity-mismatch', wave[i]);
          return result.value.rows;
        });
        const eligibleAds = args.selectedOfferRow !== undefined
          ? found.ads.filter(ad =>
              ad.endpoint === args.endpoint &&
              hex(ad.enclave_key) === args.selectedEnclaveKey &&
              hex(ad.model_identity_hash) === args.selectedIdentityHash
            )
          : found.ads;

        const enclaves = new Set(
          eligibleAds.map(ad => hex(ad.enclave_key))
        );
        const relevant = rows.filter(({ row }) => {
          try { return enclaves.has(hex(row.offer.enclaveKey)); } catch { return false; }
        });
        if (rows.length > relevant.length) targetOutcomes.add('offer-identity-mismatch');
        const selectedRows = args.selectedOfferRow !== undefined
          ? relevant.filter(({ row }) => {
              try {
                const original = sdk.offerFromRow(
                  args.selectedOfferRow
                ).offer;

                const alternative = sdk.offerFromRow(row).offer;

                return accountEq(alternative.miner, miner) &&
                  hex(alternative.enclaveKey) === args.selectedEnclaveKey &&
                  hex(alternative.modelHash) === hex(original.modelHash) &&
                  alternative.precision === original.precision;
              } catch {
                return false;
              }
            })
          : relevant;

        const { groups, truncated } = matchCandidates(
          eligibleAds, selectedRows, models, accountKey, args
        );
        if (relevant.length && !groups.length) targetOutcomes.add('no-matching-model');
        coverage.matchedGroups += groups.length;
        for (const group of groups) group.adSources = [...(found.sources.get(admissionKey(group.ad)) ?? [])];
        partialTier ||= truncated;
        if (!groups.length) continue;
        let view;
        try { view = await untilDeadline(deadline, () => snapshot(addr)); }
        catch (error) { partialTier = true; targetOutcomes.add('chain-query-failed'); break; }
        for (let groupOffset = 0; groupOffset < groups.length && !deadline.aborted; groupOffset += 2) {
          const candidates = groups.slice(groupOffset, groupOffset + 2);
          const results = await mapLimited(candidates, 2, async candidate => {
            deadline.throwIfAborted();
            coverage.assessedMiners = 1;
            if (health.cooldown(caches.health, { miner, endpoint: candidate.ad.endpoint,
              operator: pricing.operatorFor(candidate.ad.endpoint) }, now())) {
              throw discoveryError('miner-cooldown', 'Recent miner or operator unavailability');
            }
            return withCandidateDeadline(deadline, signal =>
              assess(candidate, budget, duration, addr, view, caches, null, null, signal),
              selectionTiming.candidateMs ?? CANDIDATE_TTL);
          });
          for (const [i, result] of results.entries()) if (!result.ok) {
            skip(candidates[i], result.error);
            partialTier ||= incompleteAssessment(result.error);
          }
          const valid = results.filter(result => result.ok);
          if (!valid.length || deadline.aborted) continue;
          let latest;
          try { latest = await untilDeadline(deadline, () => snapshot(addr)); }
          catch { partialTier = true; targetOutcomes.add('chain-query-failed'); break; }
          for (const { value } of valid) {
            const { plan } = value;
            if (!hasOfferTime(BigInt(plan.expiry), latest.block, PLAN_EXPIRY_MARGIN)) {
              targetOutcomes.add('offer-expired', plan.endpoint);
              continue;
            }
            if (!adCurrent(plan.endpointAd) || !freshTime(plan.proof.at, now(), PROOF_TTL)) {
              partialTier = true;
              targetOutcomes.add('advertisement-or-readiness-aged', plan.endpoint);
              continue;
            }
            try {
              if (!await untilDeadline(deadline, () => nonceUnused(latest, plan.miner, BigInt(plan.nonce)))) {
                targetOutcomes.add('offer-nonce-consumed', plan.endpoint);
                continue;
              }
            } catch (error) { partialTier = true; skip({ ad: plan.endpointAd }, error); continue; }
            if (deadline.aborted) break;
            const fees = feePlan(BigInt(plan.fees.open), BigInt(plan.fees.timeout), BigInt(plan.fees.finalize));
            const cap = BigInt(plan.feeCapRaw);
            const affordability = payCheck(latest, BigInt(plan.escrowRaw), fees, cap);
            if (!affordability.ok) { targetOutcomes.add('fee-or-balance-incompatible', plan.endpoint); continue; }
            const currentCap = approvalFeeCap(latest, BigInt(plan.escrowRaw), fees);
            coverage.partial = partialTier;
            coverage.eligibleMiners = 1;
            return finish({ ...value, plan: { ...plan, feeCapRaw: String(currentCap < cap ? currentCap : cap) },
              balanceRaw: String(latest.free), finalizedBlock: String(latest.block) });
          }
        }
      }
      coverage.partial = partialTier;
      if (partialTier) break; // Never raise escrow after an incomplete starter search.
    }
    return finish();
  }

  function incompleteAssessment(error) {
    const kind = assessmentKind(error);
    return kind === 'chain-query-failed' || kind === 'offer-limit' || error?.code === 'GUIDE_OFFER_LIMIT' ||
      /(?:timeout|http-429|http-5\d\d|invalid-json|network|connection|dns|tls)/.test(kind) ||
      /\b(?:HTTP[_ ](?:429|5\d\d)|timed out|fetch failed|network error|RPC error)\b/i.test(safe(error));
  }

  async function alternateFocusedRows(registry, view, history, deadline, coverage, outcomes, attempted) {
    const accountsByKey = new Map();
    for (const ad of [...registry.ads].sort((a, b) => Number(b.issued_at_ms) - Number(a.issued_at_ms))) {
      const key = hex(ad.account_id);
      const miner = normalizeAccount('0x' + key);
      if (!accountsByKey.has(key) && adCurrent(ad) &&
          !health.cooldown(history, { miner, endpoint: ad.endpoint, operator: pricing.operatorFor(ad.endpoint) }, now())) {
        accountsByKey.set(key, miner);
      }
    }
    const accounts = [...accountsByKey.values()].slice(0, FOCUSED_ACCOUNT_LIMIT);
    const mailbox = 'https://mailbox.testnet.flop.network';
    const sources = [mailbox, ...indexers.filter(source => source !== mailbox)];
    const available = sources.filter(source => !registry.rateLimited.has(source));
    const pending = accounts.map((miner, i) => {
      const candidates = available.filter(source => !attempted.has(source + '|' + miner));
      // Spread the first attempt across sources while keeping the newest
      // advertised accounts first. Subsequent rounds rotate the same accounts.
      const offset = i % Math.min(3, candidates.length || 1);
      return candidates.slice(offset).concat(candidates.slice(0, offset)).map(source => ({ source, miner }));
    });
    const jobs = available.flatMap((_, round) => pending.flatMap(queue => queue[round] ? [queue[round]] : []));
    const selected = jobs.slice(0, FOCUSED_QUERY_LIMIT - attempted.size);
    coverage.focusedAccountsDeferred = accountsByKey.size - accounts.length;
    coverage.focusedDeferred = jobs.length - selected.length;
    const results = await mapLimited(selected, 3, async ({ source, miner }) => {
      if (registry.rateLimited.has(source) || deadline.aborted) return null;
      attempted.add(source + '|' + miner);
      coverage.targetQueries++;
      const result = await queryAccountOffers(source, miner, view, deadline);
      if (result.reason === 'request-failed:http-429') registry.rateLimited.add(source);
      return result;
    });
    return results.flatMap((result, i) => {
      const { source } = selected[i];
      if (!result.ok || result.value?.incomplete) {
        coverage.focusedFailures++;
        const reason = result.ok ? result.value.reason.replace(/^request-failed:/, '') : failureKind(result.error);
        outcomes.add('indexer-' + reason, source);
      }
      if (!result.ok) return [];
      if (!result.value) { coverage.focusedDeferred++; return []; }
      if (result.value.foreignRows) outcomes.add('offer-identity-mismatch', source);
      if (!result.value.rows.length && !result.value.incomplete) outcomes.add('no-offers-returned', source);
      return result.value.rows;
    });
  }

  async function discover(addr, view, duration, quickSignal = null) {
    const requested = args.requestedEscrow == null ? null : BigInt(args.requestedEscrow);
    const webQuote =
      mode === 'discover' &&
      args.webQuote === true &&
      args.selectedOfferRow !== undefined &&
      !args.approvedPlan &&
      Boolean(args.miner && args.endpoint &&
        args.selectedEnclaveKey &&
        args.selectedIdentityHash);

    if (args.webQuote === true && !webQuote) {
      throw Error('Invalid web quote scope');
    }

    if (requested !== null &&
        (requested <= 0n || (!webQuote && requested > CAP))) {
      throw Error('Invalid requested budget');
    }
    const approved = args.approvedPlan ?? null;
    const caches = { pricing: ttlCache(10_000, now), proof: ttlCache(PROOF_TTL, now), health: health.loadHealth(dir) };
    if (args.exactEscrow === true && requested === null) throw Error('Exact escrow requires an amount');
    let choices = webQuote
      ? [(1n << 128n) - 1n]
      : approved || args.exactEscrow === true
        ? tiers(view, requested)
        : searchCeilings(view, requested);
    if (approved) {
      if (String(requested) !== approved.escrowRaw || choices.length !== 1) throw Error('Invalid approved renewal terms');
      const ad = await freshAdvertisement(approved.endpointAd, [
        accountKey(approved.miner), hex(approved.enclaveKey), hex(approved.identityHash), approved.endpoint,
      ].join('|'), approved.endpoint, approved.endpointAdSources);
      const candidate = candidateFromPlan(approved, await catalog(), ad);
      return { ok: true, ...await assess(candidate, requested, duration, addr, view, caches, approved) };
    }

    caches.outcomes = discoveryTally();
    if (args.miner) return discoverTarget(addr, view, duration, choices, caches);

    let quickSelection;
    if (!quickSignal && mode === 'discover' && choices.length && !args.interactive) {
      quickTrace = new Map();
      traceQuick('selection', 'Reading signed directories and offer indices');
      const signal = AbortSignal.timeout(Math.min(QUICK_TTL * choices.length, QUICK_TOTAL_MAX));
      try {
        const quick = await untilDeadline(signal, () => discover(addr, view, duration, signal));
        if (quick.ok) return quick;
        quickSelection = quick.coverage.quickSelection;
      } catch (error) {
        if (signal.aborted) {
          quickSelection = { outcome: 'deadline', results: [...quickTrace.entries()].map(
            ([endpoint, stage]) => ({ endpoint, outcome: 'interrupted', reason: 'Last stage: ' + stage })
          ).slice(-12) };
        } else {
          quickSelection = { outcome: 'fallback', results: [{ reason: safe(error) }] };
        }
      }
      quickTrace = null;
    }
    const scanStart = now();
    const independentBroad = mode === 'discover' && !quickSignal;
    const discoveryBudget = independentBroad
      ? (selectionTiming.discoveryMs ?? BROAD_DISCOVERY_TTL) : SCAN_TTL;
    const scanDeadline = quickSignal ?? AbortSignal.timeout(discoveryBudget);
    const registry = await discoverRegistry({
      read: url => readJson(url, sdkFetch, JSON.parse, scanDeadline),
      endpoint: args.endpoint, verifyAd: adSignatureValid, adDirectories: [...extraDirectories], indexers, now, accountKey, quick: Boolean(quickSignal), focused: independentBroad,
      accountAddress: normalizeAccount, minExpiry: String(view.block + PLAN_EXPIRY_MARGIN),
      readAd: async url => (await readJson(url, adFetch, JSON.parse, scanDeadline)).data,
    });
    const { groups, truncated } = matchCandidates(registry.ads, registry.indexRows, registry.catalog, accountKey, args);
    for (const group of groups) {
      group.adSources = [...(registry.adSources.get(admissionKey(group.ad)) ?? [])];
    }
    const skipped = new Set(), picks = [], assessed = new Set();
    const listed = new Set();
    const history = caches.health;
    const coverage = { ...registry.coverage, scanMode: quickSignal ? 'quick' : independentBroad ? 'focused' : 'broad', quickSelection,
      matchedGroups: groups.length, assessedMiners: 0,
      truncated, deadlineReached: scanDeadline.aborted, refreshLimit: REFRESH_LIMIT, scanTimeMs: SCAN_TTL,
      deferredRefreshes: 0, failedRefreshes: 0, finalValidation: [],
      incompleteAssessments: 0, offersPerGroup: GROUP_OFFER_LIMIT, partial: false };
    function partial() {
      // An endpoint that answers 401 or 404 to the public advertisement has
      // answered: its miner stays outside payment, but coverage is not partial.
      // Other probe failures matter only while some offer identity still lacks
      // a verified advertisement.
      const unresolved = (coverage.offerIdentities?.withoutVerifiedAd ?? 1) > 0;
      return Boolean(coverage.focused || coverage.truncated || coverage.deadlineReached ||
        (unresolved && (coverage.truncatedHints || coverage.failedHints)) || coverage.directoryFailures.length || coverage.cappedDirectories.length || coverage.indexers.some(index => index.reason) ||
        coverage.deferredRefreshes || coverage.failedRefreshes || coverage.incompleteAssessments ||
        coverage.focusedFailures || coverage.focusedDeferred || coverage.focusedAccountsDeferred);
    }
    const verified = p => Number(p.livePricing.economicStatus === 'operator-checked');
    const rankPenalty = p => health.penalty(history, { ...p, operator: p.livePricing.operator }, now());
    const asc = (a, b) => a < b ? -1 : a > b ? 1 : 0;
    const rank = (a, b) => rankPenalty(a.plan) - rankPenalty(b.plan) ||
      verified(b.plan) - verified(a.plan) || asc(BigInt(a.plan.fees.total), BigInt(b.plan.fees.total)) ||
      asc(BigInt(b.plan.expiry), BigInt(a.plan.expiry));
    const skip = (c, e) => {
      if (typeof e !== 'string') caches.outcomes.add(assessmentKind(e), c.ad.endpoint);
      if (skipped.size < 16) skipped.add(c.ad.endpoint + ' — ' + safe(e));
    };
    if (quickSignal) {
      quickSignal.throwIfAborted();
      traceQuick('selection', 'Reading finalized block and wallet balance');
      const initial = await snapshot(addr);
      traceQuick('selection', 'Filtering candidate offers');
      quickSignal.throwIfAborted();
      coverage.scanTimeMs = Math.min(QUICK_TTL * choices.length, QUICK_TOTAL_MAX);
      coverage.refreshLimit = QUICK_LIMIT;
      coverage.partial = true;
      coverage.limits = { ...coverage.limits, pagesPerIndexer: 2,
        rowsPerIndexer: 200, endpointProbes: 0 };
      let starterSearch = requested === null ? 'not-verified' : 'not-requested';
      const finish = (outcome, pick) => {
        coverage.assessedMiners = assessed.size;
        coverage.eligibleMiners = pick ? 1 : 0;
        coverage.starterSearch = starterSearch;
        coverage.offerOutcomes = caches.outcomes.value();
        coverage.quickSelection = { outcome, elapsedMs: now() - scanStart,
          results: coverage.finalValidation };
        return pick ? { ok: true, coverage, ...pick } : { ok: false, no_payment: true, coverage };
      };
      for (const budget of choices) {
        quickSignal.throwIfAborted();
        traceQuick('selection', 'Searching escrow tier ' + common.fmt(budget) + ' FLOP');
        const ranked = [];
        for (const candidate of groups) {
          const target = { miner: normalizeAccount(candidate.miner), endpoint: candidate.ad.endpoint,
            operator: pricing.operatorFor(candidate.ad.endpoint) };
          if (health.cooldown(history, target, now())) continue;
          for (const { row, source } of candidate.rows) {
            try {
              const signed = sdk.offerFromRow(row);
              const o = signed.offer;
              const maxTurns = Number(
                initial.at.consts.computeChannel.maxSettlementTurns.toString()
              );

              if (o.minEscrow > 0n && o.minEscrow <= budget &&
                  !(requested === null && budget > STARTER && o.minEscrow <= STARTER) &&
                  !o.forward && o.feeProfile === 1 &&
                  Number.isSafeInteger(maxTurns) &&
                  o.maxTurns >= 1 && o.maxTurns <= maxTurns &&
                  hasOfferTime(o.expiry, initial.block, PLAN_EXPIRY_MARGIN)) {
                quickSignal.throwIfAborted();
                if (await verifySignature(candidate, signed) !== true) {
                  caches.outcomes.add('offer-signature-rejected', candidate.ad.endpoint);
                  continue;
                }
                ranked.push({ candidate, source, price: o.minEscrow, expiry: o.expiry,
                  penalty: health.penalty(history, target, now()) });
              }
            } catch { /* Hints alone never authorize payment. */ }
          }
        }
        ranked.sort((a, b) => a.penalty - b.penalty || asc(a.price, b.price) || asc(b.expiry, a.expiry));
        const unique = new Map();
        for (const item of ranked) if (!unique.has(item.candidate.id)) unique.set(item.candidate.id, item);
        const shortlist = interleaveOperators(
          [...unique.values()],
          item => item.candidate.ad.endpoint
        ).slice(0, QUICK_LIMIT);
        coverage.deferredRefreshes += unique.size - shortlist.length;
        for (let offset = 0; offset < shortlist.length; offset += 2) {
          quickSignal.throwIfAborted();
          const wave = shortlist.slice(offset, offset + 2);
          traceQuick('selection', 'Reading candidate chain snapshot');
          const current = offset === 0 ? initial : await snapshot(addr);
          quickSignal.throwIfAborted();
          const completed = new Set();
          const pick = await firstVerified(quickSignal, wave, async ({ candidate, source }, waveSignal) => {
            try {
              const value = await withCandidateDeadline(waveSignal, async signal => {
                assessed.add(accountKey(candidate.miner));
                traceQuick(candidate.ad.endpoint, 'Refreshing advertisement');
                const ad = await freshAdvertisement(candidate.ad, admissionKey(candidate.ad),
                  candidate.ad.endpoint, candidate.adSources, signal);
                signal.throwIfAborted();
                const result = await assess({ ...candidate, ad }, budget, duration, addr, current,
                  { health: history, outcomes: caches.outcomes }, null, source, signal);
                signal.throwIfAborted();
                traceQuick(candidate.ad.endpoint, 'Checking final validated result');
                signal.throwIfAborted();
                if (!freshTime(result.plan.proof.at, now(), PROOF_TTL) ||
                    !hasOfferTime(BigInt(result.plan.expiry), BigInt(result.finalizedBlock), PLAN_EXPIRY_MARGIN) ||
                    !adCurrent(result.plan.endpointAd)) {
                  throw Error('Offer or readiness expired during quick validation');
                }
                return result;
              }, selectionTiming.candidateMs ?? CANDIDATE_TTL);
              waveSignal.throwIfAborted();
              completed.add(candidate.id);
              coverage.finalValidation.push({ endpoint: candidate.ad.endpoint, escrowRaw: value.plan.escrowRaw, outcome: 'accepted' });
              return value;
            } catch (error) {
              if (!waveSignal.aborted) {
                completed.add(candidate.id);
                coverage.failedRefreshes++;
                coverage.finalValidation.push({ endpoint: candidate.ad.endpoint, escrowRaw: String(budget),
                  outcome: 'rejected', reason: safe(error) });
              }
              throw error;
            }
          });
          if (pick) {
            for (const { candidate } of wave) if (!completed.has(candidate.id)) {
              coverage.finalValidation.push({ endpoint: candidate.ad.endpoint, escrowRaw: String(budget),
                outcome: 'deferred', reason: 'Another candidate completed validation first' });
            }
            if (budget === STARTER) starterSearch = 'verified';
            return finish('selected', pick);
          }
        }
        // A partial starter search is not evidence of absence. It does not
        // prohibit searching a separate, higher budget for a read-only proposal.
        if (budget === STARTER) starterSearch = 'incomplete';
      }
      return finish('no-eligible-candidate');
    }
    const assessmentDeadline = independentBroad
      ? AbortSignal.timeout(selectionTiming.assessMs ?? BROAD_ASSESS_TTL) : scanDeadline;
    let finalDeadline;
    if (independentBroad) {
      coverage.scanTimeMs = discoveryBudget;
      coverage.phaseBudgets = {
        discoveryMs: discoveryBudget,
        assessmentMs: selectionTiming.assessMs ?? BROAD_ASSESS_TTL,
        finalMs: selectionTiming.finalMs ?? BROAD_FINAL_TTL,
        candidateMs: selectionTiming.candidateMs ?? CANDIDATE_TTL
      };
      coverage.discoveryDeadlineReached = scanDeadline.aborted;
      view = await untilDeadline(assessmentDeadline, () => snapshot(addr));
      choices = args.exactEscrow === true ? tiers(view, requested) : searchCeilings(view, requested);
    }
    const attempted = new Set(registry.focusedQueries.map(({ origin, account }) => origin + '|' + account));
    const alternateOutcomes = discoveryTally();
    const matched = new Set(groups.map(group => group.id));
    coverage.targetQueries = 0;
    coverage.focusedFailures = 0;
    coverage.focusedDeferred = 0;
    coverage.focusedAccountsDeferred = 0;
    let alternateGroups;
    const assessGroups = async (candidates, budget) => {
      candidates = interleaveOperators(
        candidates, candidate => candidate.ad.endpoint
      );
      const results = await mapLimited(candidates, 3, async candidate => {
        if (listed.has(candidate.id)) return null;
        if (assessmentDeadline.aborted || (!independentBroad && now() - scanStart >= SCAN_TTL)) {
          coverage.deadlineReached = true;
          return null;
        }
        assessed.add(accountKey(candidate.miner));
        const target = { miner: normalizeAccount(candidate.miner), endpoint: candidate.ad.endpoint,
          operator: pricing.operatorFor(candidate.ad.endpoint) };
        if (health.cooldown(history, target, now())) throw Error('Recent miner or operator unavailability');
        return independentBroad
          ? withCandidateDeadline(assessmentDeadline, signal =>
              assess(candidate, budget, duration, addr, view, caches, null, null, signal),
              selectionTiming.candidateMs ?? CANDIDATE_TTL)
          : assess(candidate, budget, duration, addr, view, caches);
      });
      return results.flatMap((result, i) => {
        const candidate = candidates[i];
        if (!result.ok) {
          if (incompleteAssessment(result.error)) coverage.incompleteAssessments++;
          skip(candidate, result.error);
        }
        return result.ok && result.value ? [{ ...result.value, candidate }] : [];
      }).sort(rank);
    };
    const refreshRanked = async (ranked, budget, limit) => {
      const shortlist = ranked.slice(0, limit);
      coverage.deferredRefreshes += ranked.length - shortlist.length;
      // Reserve a final pass for the highest-ranked candidates even when
      // the broad scan hit its deadline. Nothing here reuses the scan's proof
      // or economic cache, and refreshed offers are validated from scratch.
      const eligible = [];
      if (independentBroad && shortlist.length && !finalDeadline) {
        finalDeadline = AbortSignal.timeout(selectionTiming.finalMs ?? BROAD_FINAL_TTL);
      }
      for (let offset = 0; offset < shortlist.length; offset += 2) {
        const wave = shortlist.slice(offset, offset + 2);
        if (finalDeadline?.aborted) {
          coverage.deadlineReached = true;
          coverage.deferredRefreshes += shortlist.length - offset;
          break;
        }
        const refresh = async ({ plan, candidate }, signal) => {
          const ad = await freshAdvertisement(candidate.ad, admissionKey(candidate.ad),
            candidate.ad.endpoint, candidate.adSources, signal);
          signal?.throwIfAborted();
          const fresh = await snapshot(addr);
          signal?.throwIfAborted();
          return assess({ ...candidate, ad }, budget, duration, addr, fresh,
            { health: history, outcomes: caches.outcomes }, null, plan.indexer, signal);
        };
        const refreshed = await mapLimited(wave, 2, item => independentBroad
          ? withCandidateDeadline(finalDeadline, signal => refresh(item, signal),
              selectionTiming.candidateMs ?? CANDIDATE_TTL)
          : refresh(item));
        let current;
        try {
          current = independentBroad
            ? await untilDeadline(finalDeadline, () => snapshot(addr))
            : await snapshot(addr);
        } catch (error) {
          coverage.deadlineReached ||= Boolean(finalDeadline?.aborted);
          for (const { candidate } of wave) {
            coverage.failedRefreshes++;
            coverage.finalValidation.push({ endpoint: candidate.ad.endpoint,
              escrowRaw: String(budget), outcome: 'rejected', reason: safe(error) });
          }
          break;
        }
        for (const [i, result] of refreshed.entries()) {
          if (result.ok && freshTime(result.value.plan.proof.at, now(), PROOF_TTL) &&
              hasOfferTime(BigInt(result.value.plan.expiry), current.block, PLAN_EXPIRY_MARGIN) &&
              adCurrent(result.value.plan.endpointAd)) {
            listed.add(wave[i].candidate.id);
            eligible.push(result.value);
            coverage.finalValidation.push({
              endpoint: wave[i].candidate.ad.endpoint,
              escrowRaw: result.value.plan.escrowRaw, outcome: 'accepted'
            });
          } else {
            coverage.failedRefreshes++;
            const reason = result.ok
              ? 'Offer or readiness expired during final validation'
              : safe(result.error);
            coverage.finalValidation.push({
              endpoint: wave[i].candidate.ad.endpoint,
              escrowRaw: String(budget), outcome: 'rejected', reason
            });
            skip(wave[i].candidate, reason);
          }
        }
        // A successful wave is selected immediately so its proof does not
        // expire while waiting for lower-ranked candidates.
        if (mode !== 'list' && eligible.length && (!args.interactive || eligible.length >= 5)) break;
      }
      return eligible;
    };
    for (const budget of choices) {
      const ranked = await assessGroups(groups, budget);
      let eligible = await refreshRanked(ranked, budget, REFRESH_LIMIT);
      const remaining = REFRESH_LIMIT - Math.min(ranked.length, REFRESH_LIMIT);
      if (!eligible.length && remaining && registry.ads.length &&
          !assessmentDeadline.aborted && !finalDeadline?.aborted) {
        if (!alternateGroups) {
          const rows = await alternateFocusedRows(registry, view, history, assessmentDeadline, coverage, alternateOutcomes, attempted);
          const alternates = matchCandidates(registry.ads, rows, registry.catalog, accountKey, args);
          coverage.truncated ||= alternates.truncated;
          alternateGroups = alternates.groups;
          for (const group of alternateGroups) {
            group.adSources = [...(registry.adSources.get(admissionKey(group.ad)) ?? [])];
            matched.add(group.id);
          }
          coverage.matchedGroups = matched.size;
        }
        eligible = await refreshRanked(await assessGroups(alternateGroups, budget), budget, remaining);
      }
      picks.push(...eligible.sort(rank));
      if (eligible.length && !(mode === 'list' && args.listAll)) break;
      if (budget === STARTER) coverage.starterSearch = eligible.length
        ? 'verified' : partial() ? 'incomplete' : 'no-verified-candidate';
      if (assessmentDeadline.aborted || finalDeadline?.aborted ||
          (!independentBroad && coverage.deadlineReached)) {
        coverage.deadlineReached = true;
        break;
      }
    }
    coverage.targetOutcomes = alternateOutcomes.value();
    coverage.offerOutcomes = caches.outcomes.value();
    coverage.assessedMiners = assessed.size;
    coverage.eligibleMiners = new Set(picks.map(({ plan }) => accountKey(plan.miner))).size;
    coverage.partial = partial();
    if (mode === 'list') {
      return { ok: true, coverage, candidates: picks.slice(0, args.listAll ? 96 : 32).map(({ plan }) => ({
        miner: plan.miner, endpoint: plan.endpoint, model: plan.model, escrowRaw: plan.escrowRaw,
        economicStatus: plan.livePricing.economicStatus,
      })), skipped: [...skipped] };
    }
    if (picks.length && args.interactive) {
      const unique = new Map();
      for (const pick of picks) {
        const key = accountKey(pick.plan.miner);
        if (!unique.has(key)) unique.set(key, pick);
      }
      return { ok: true, coverage, ...picks[0],
        proposals: [...unique.values()] };
    }
    if (picks.length) return { ok: true, coverage, ...picks[0] };
    return { ok: false, no_payment: true, coverage, skipped: [...skipped],
      message: choices.length ? (coverage.partial ?
        'Discovery coverage was incomplete; eligibility for the requested tier could not be determined. Nothing spent.' :
        'No eligible signed offer found in this scan. Nothing spent.') :
        'The wallet cannot fund the requested escrow and a fee reserve. Nothing spent.' };
  }

  async function pay(addr, view, duration) {
    if (!approvedToPay || (!pw && !externalSigner)) {
      throw Error('Explicit confirmation and authorized signer required');
    }

    if (externalSigner && (
      pw ||
      !accountEq(externalSigner.address, addr) ||
      typeof externalSigner.signer?.signPayload !== 'function'
    )) {
      throw Error('Invalid external signer configuration');
    }
    const p = args.plan, budget = BigInt(p.escrowRaw);
    if (!/^[a-f0-9]{32}$/.test(args.attemptId || '') || !/^[a-f0-9]{64}$/.test(p.fingerprint) ||
        !/^\d+$/.test(p.nonce) || !/^\d+$/.test(p.expiry) || !/^\d+$/.test(p.feeCapRaw) ||
        !/^\d+$/.test(p.fees?.open || '')) {
      throw Error('Invalid approved proposal');
    }

    const openingCheck = policy.normalPaymentCheck(
      view,
      budget,
      BigInt(p.fees.open),
      BigInt(p.feeCapRaw)
    );

    if (!openingCheck.ok) {
      throw payFailure(
        'Insufficient balance or opening fee approval',
        openingCheck
      );
    }
    assertPayPermit(dir, addr, p, args.attemptId, duration);
    const c = candidateFromPlan(p, await catalog(), p.endpointAd);
    if (externalSigner) {
      return await runPaidSession(
        c, p, budget, duration,
        externalSigner, addr, view
      );
    }

    const wallet = JSON.parse(fs.readFileSync(path.join(dir, 'wallet.json'), 'utf8'));
    const ring = new sdk.Keyring({ type: wallet.encoding?.content?.[1] ?? 'sr25519', ss58Format: 42 });
    const signer = ring.addFromJson(wallet);
    signer.decodePkcs8(pw);
    try {
      if (!accountEq(signer.address, addr)) throw Error('Wallet changed');
      return await runPaidSession(c, p, budget, duration, signer, addr, view);
    } finally { signer.lock(); }
  }

  async function runPaidSession(c, p, budget, duration, signer, addr, view) {
    let prepared = null, exactCall = null, signingOpening = false, signedOpening = false;
    const external = externalSigner !== null;

    if (external && (
      signer !== externalSigner ||
      !accountEq(signer.address, addr) ||
      typeof signer.signer?.signPayload !== 'function'
    )) {
      throw Error('Invalid external wallet signer');
    }

    const sign = external
      ? null
      : signer.sign.bind(signer);
    // Only one wallet signature can leave the opening call. Once the opening
    // outcome is uncertain, this signer cannot produce another opening signature.
    if (!external) signer.sign = (...input) => {
      if (!started) {
        throw Error('Wallet signature before approved opening blocked');
      }

      if (openedId) {
        throw Object.assign(
          Error('Recovery transaction requires separate authorization'),
          { code: 'RECOVERY_APPROVAL_REQUIRED' }
        );
      }
      if (!signingOpening || signedOpening) throw Error('Repeated or unapproved opening signature blocked');
      const signature = sign(...input);
      recordOpeningSignature(dir, prepared, '0x' + Buffer.from(signature).toString('hex'));
      signedOpening = true;
      return signature;
    };
    const sessionSigner = external ? {
      address: addr,
      signer: {
        async signPayload(payload) {
          if (
            !started ||
            !prepared ||
            !signingOpening ||
            signedOpening ||
            openedId
          ) {
            throw Error('Unapproved external signature blocked');
          }

          if (
            !accountEq(payload.address, addr) ||
            String(payload.genesisHash).toLowerCase() !== GENESIS ||
            String(payload.method).toLowerCase() !== prepared.callHex
          ) {
            throw Error('External signer payload mismatch');
          }

          signedOpening = true;

          const result = await signer.signer.signPayload(
            structuredClone(payload),
            api.registry
          );

          if (
            !result ||
            typeof result.signature !== 'string' ||
            !/^0x[0-9a-fA-F]{130}$/.test(result.signature) ||
            result.signedTransaction !== undefined
          ) {
            throw Error('Invalid external signature response');
          }

          await assertExternalSignature(
            api.registry,
            addr,
            payload,
            result.signature
          );

          recordOpeningSignature(
            dir,
            prepared,
            result.signature
          );

          return {
            id: result.id,
            signature: result.signature
          };
        }
      }
    } : signer;

    const opts = options(
      c, budget, sessionSigner, duration, args.prompt
    );

    if (external) {
      const approvedLimit = args.approvedMultiplierRaw;

      if (
        approvedLimit !== '50000000000000000000' &&
        approvedLimit !== '60000000000000000000'
      ) {
        throw Error('Invalid approved fee multiplier limit');
      }

      opts.maxFeeMultiplierRaw = BigInt(approvedLimit);
    }
    const rt = await sdk.createDirectSessionRuntime(opts);
    const signed = await checkOffer(p, c, budget, rt, view, EXPIRY_MARGIN);
    const identity = await identityFor(c, rt, view);
    let proof = await readiness(c, signed, identity, null, p.proof);
    const offer = signed.offer, genesis = api.genesisHash.toU8a();
    expectedId = h(sdk.channelIdV1(genesis, sdk.decodeAddress(addr), sdk.decodeAddress(c.miner), offer.nonce));
    const expectedOpen = rt.chain.openChannelWithOffer.bind(rt.chain);
    rt.offers = async id => {
      const fields = ['requestedSlug','registryModel','registryVersion','modelHash','measuredRoot','decodePolicyHash','precision'];
      if (!fields.every(field => same(id[field], identity[field]))) throw Error('Runtime resolved a different model');
      return [signed];
    };
    rt.chain.forceOpen = async () => { throw Error('Force-open is disabled'); };
    rt.chain.openChannelWithOffer = async proposed => {
      if (!prepared || started || offerId({ offer: proposed.offer, minerSignature: proposed.minerSignature }) !== p.fingerprint ||
          proposed.escrow !== budget) throw Error('Unapproved or repeated open');
      const [method, call] = sdk.offerOpenCall(proposed);
      assertExactOpening(method, call, exactCall.method, exactCall.args);
      assertPayPermit(dir, addr, p, args.attemptId, duration);
      startSubmission(dir, prepared);
      started = true;
      signingOpening = true;
      try {
        const result = await expectedOpen(proposed);
        if (h(result.channelId) !== expectedId) throw Error('Finalized channel ID differs from precomputed ID');
        openedId = expectedId;
        return result;
      } finally { signingOpening = false; }
    };
    // Preserve the SDK's own cooperative settlement scan boundary.
    // This is a search hint, never proof of finalized settlement.
    let settlementScanFrom = null;

    if (typeof rt.close === 'function') {
      const sdkClose = rt.close.bind(rt);

      rt.close = async (claim, key, fromBlock) => {
        if (
          typeof fromBlock === 'bigint' &&
          fromBlock >= 0n &&
          fromBlock <= BigInt(Number.MAX_SAFE_INTEGER)
        ) {
          settlementScanFrom = fromBlock.toString();
        }

        return sdkClose(claim, key, fromBlock);
      };
    }

    const result = await sdk.runDirectSession({ ...opts, async beforeOpen(method, call) {
      if (prepared || started) throw Error('Repeated opening blocked');
      const [expectedMethod, expectedCall] = opening(addr, offer, signed.minerSignature, identity, budget, call[4], call[6]);
      assertExactOpening(method, call, expectedMethod, expectedCall);
      exactCall = { method: expectedMethod, args: canonical(expectedCall) };
      const finalPricing = await operatorPricing(c, budget, offer.minEscrow, null, p.livePricing?.operator);
      if (finalPricing.economicStatus !== p.livePricing?.economicStatus || finalPricing.operator !== p.livePricing?.operator) throw Error('Operator price verification changed after approval');
      if (!freshTime(proof.at, now(), PROOF_TTL)) proof = await readiness(c, signed, identity);
      const fresh = await snapshot(addr);
      await checkOffer(p, c, budget, rt, fresh, EXPIRY_MARGIN);
      await active(fresh.at, c.miner);
      if (!await rt.minerCalibrated()) throw Error('Miner calibration no longer valid');
      const fees = await estimateFees(addr, expectedId, method, call);
      const latest = (await api.query.system.account(addr)).data;
      const best = await api.rpc.chain.getHeader();
      const cap = BigInt(p.feeCapRaw);
      for (const view of [fresh, { ...fresh, free: BigInt(latest.free.toString()), frozen: BigInt(latest.frozen.toString()) }]) {
        const check = policy.normalPaymentCheck(
          view, budget, fees.open, cap
        );

        if (!check.ok) {
          throw payFailure(
            'Opening fee or balance exceeds the approved plan',
            check
          );
        }
      }
      if (!hasOfferTime(offer.expiry, BigInt(best.number.toString()), EXPIRY_MARGIN) || !adCurrent(c.ad) ||
          !freshTime(proof.at, now(), PROOF_TTL)) throw Error('Offer, advertisement or readiness expired before opening');
      await requireMinerCapacity(c.miner, {
        hash: await api.rpc.chain.getFinalizedHead()
      });
      const callHex = api.tx.computeChannel[method](...call).method.toHex().toLowerCase();
      prepared = { version: 4, phase: 'prepared', callHex, attemptId: args.attemptId, expectedChannel: expectedId, wallet: addr,
        miner: c.miner, model: c.model, modelHash: c.modelHash, escrowRaw: String(budget), nonce: p.nonce,
        fingerprint: p.fingerprint, createdAt: now() };
      writeAttempt(dir, prepared);
    }, async onVerified(receipt, claim) {
      if (!started || openedId !== expectedId || h(claim.channelId) !== expectedId) throw Error('Verified receipt channel mismatch');
      const reply = new TextDecoder().decode(sdk.decodeTextTurnOutput(receipt.output));
      const evidence = { version: 1, attemptId: args.attemptId, channel: expectedId, wallet: addr,
        miner: c.miner, model: c.model, modelHash: c.modelHash, escrowRaw: String(budget), fingerprint: p.fingerprint,
        verifiedAt: now(), reply, receipt: canonical(receipt), claim: canonical(claim) };
      writeVerified(dir, evidence);
      // The SDK awaits this callback before publishing the payment ACK.
      if (external) {
        if (typeof persistVerifiedEvidence !== 'function') throw Error('BROWSER_EVIDENCE_PERSISTENCE_REQUIRED');
        await persistVerifiedEvidence(evidence);
      }
    } }, rt);
    return { channel: h(result.channelId), settle_tx: result.settleTx,
      settlementScanFrom,
      cooperative: result.settlement?.cooperative === true, settlement: canonical(result.settlement) };
  }

  async function main() {
    if (!['discover', 'list', 'pay', 'fees'].includes(mode) || !path.isAbsolute(dir || '')) throw Error('Invalid signed session invocation');
    // Web settlement and recovery are not yet complete. Keep this gate at
    // the SDK boundary even if a caller mistakenly requests payment mode.
    const synthetic = process.env.NODE_ENV === 'test' && sdkFactory !== loadSdk &&
        typeof http?.connect === 'function' && typeof http?.resolve === 'function';
    const acceptance = process.env.FLOP_TESTNET_ACCEPTANCE === '1' &&
        process.env.VERCEL !== '1' && process.send && sdkFactory === loadSdk &&
        http === undefined && externalSigner && !pw && approvedToPay === true &&
        typeof persistVerifiedEvidence === 'function';
    if (mode === 'pay' && !synthetic && !acceptance) {
      throw Error('WEB_PAYMENT_DISABLED_PENDING_SETTLEMENT_AND_RECOVERY');
    }
    const { wallet } = args;
    let duration = args.duration;
    if (!Number.isInteger(duration) || duration < 600 || duration > 1200) throw Error('Invalid channel duration');
    sdk = await sdkFactory(dir);
    await sdk.cryptoWaitReady();
    await sdk.ready();
    const profile = sdk.getFlopNetworkProfile('testnet');
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        connection = await connectFixedRpc(RPC, () => sdk.connectFlopApi(RPC, undefined,
          { expectedGenesisHash: profile.expectedGenesisHash, timeoutMs: 10000 }));
        break;
      } catch (error) {
        if (error?.code === 'GENESIS_MISMATCH' ||
            !String(error?.message).startsWith('RPC unreachable:') ||
            attempt === 3) throw error;
        await new Promise(resolve => setTimeout(resolve, attempt * 3000));
      }
    }
    api = sdk.FlopClient.fromApiReadOnly(connection).api;
    if (h(api.genesisHash.toU8a()) !== GENESIS) throw Error('Wrong chain genesis');
    if (mode === 'fees') {
      const hash = await api.rpc.chain.getFinalizedHead();
      const [at, header, runtime] = await Promise.all([
        api.at(hash), api.rpc.chain.getHeader(hash), api.rpc.state.getRuntimeVersion(hash),
      ]);
      const multiplier = BigInt((await at.query.transactionPayment.nextFeeMultiplier()).toString());
      const runtimeSpec = runtime.specVersion.toString();
      if (multiplier <= 0n) throw Error('Invalid finalized fee multiplier');
      if (!/^[1-9]\d*$/.test(runtimeSpec)) throw Error('Invalid finalized runtime version');
      return { ok: true, no_payment: true, multiplierRaw: String(multiplier),
        finalizedBlock: String(header.number.toString()), runtimeSpec, observedAt: now() };
    }
    const view = await snapshot(wallet);

    if (args.selectedOfferRow !== undefined) {
      if (mode !== 'discover') {
        throw Error('Selected offer requires discovery mode');
      }

      if (args.webQuote !== true) {
      const signed = sdk.offerFromRow(args.selectedOfferRow);
      const blocks = signed.offer.maxDuration;

      let matched = null;

      for (let seconds = 600; seconds <= 1200; seconds++) {
        if (
          preflightRuntime(api, view, seconds).maxDuration === blocks
        ) {
          matched = seconds;
          break;
        }
      }

      if (matched === null) {
        throw discoveryError(
          'selected-offer-duration-incompatible',
          'Selected offer duration is outside supported range'
        );
      }

      duration = matched;
      }
    }

    const result = mode === 'pay'
      ? await pay(wallet, view, duration)
      : await discover(wallet, view, duration);

    return args.selectedOfferRow !== undefined
      ? { ...result, durationSeconds: result.durationSeconds ?? duration }
      : result;
  }


  return {
    fetch: sdkFetch,
    async run() {
      try { return { code: 0, result: await main() }; }
      catch (error) {
        let diagnostics;
        try { diagnostics = sdk?.getDirectSessionDiagnostics?.(error); } catch { /* Diagnostics are optional. */ }
        const message = error?.code === 'RUNTIME_INCOMPATIBLE'
          ? safe(error) + ' Update the guide to a compatible release, then run bash scripts/agent.sh setup.'
          : safe(error);
        const unavailable = openedId && (/\bHTTP[_ ]503\b|\/session\/(?:info|open|turn)\s*(?:->|→)\s*503\b/i.test(message) ||
          /^HTTP_503$/.test(diagnostics?.failure?.code ?? ''));
        const result = { message: 'Signed session stopped: ' + message, no_payment: !started,
          ...(unavailable && !healthRecorded ? { minerOutcome: 'unavailable' } : {}),
          ...(openedId ? { channel: openedId } : {}), ...(expectedId ? { expected_channel: expectedId } : {}) };
        return { code: 1, result };
      } finally { if (connection) await connection.disconnect().catch(() => {}); }
    },
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const password = process.env.FLOP_PW;
  delete process.env.FLOP_PW;
  const worker = createSignedSession({
    args: JSON.parse(process.env.GUIDE_SIGNED_INPUT || '{}'), mode: process.argv[2],
    dir: process.env.GUIDE_DIR, password, approvedToPay: process.env.GUIDE_SIGNED_APPROVED === 'YES',
    adDirectories: JSON.parse(process.env.FLOP_SIGNED_AD_DIRECTORIES || '[]'),
    extraIndexers: JSON.parse(process.env.FLOP_SIGNED_OFFER_INDEXERS || '[]'),
  });
  installSdkHttpBoundary(worker.fetch);
  const { code, result } = await worker.run();
  console.log(JSON.stringify(result));
  process.exitCode = code || (result.ok === false ? 2 : 0);
}
