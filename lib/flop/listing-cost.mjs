import {
  quoteOfferOpening,
  formatFlop
} from './fee-policy.mjs';

import {
  resolvePinnedIdentity
} from './v2/signed-session.mjs';

export async function quoteListingOffer(
  api, sdk, view, sender, offer,
  identityCache = new Map()
) {
  const signed = sdk.offerFromRow(offer.signedOfferRow);

  if (
    signed.offer.forward ||
    signed.offer.feeProfile !== 1 ||
    signed.offer.minEscrow <= 0n ||
    signed.offer.minEscrow !== BigInt(offer.minEscrowRaw) ||
    signed.offer.expiry < BigInt(view.block) + 75n
  ) {
    throw Error('Offer incompatible with listing quote');
  }

  const candidate = {
    model: offer.model ?? offer.modelHash,
    modelHash: offer.modelHash,
    precision: offer.precision
  };

  const identityKey = JSON.stringify([
    String(view.block),
    candidate.model,
    candidate.modelHash,
    candidate.precision
  ]);

  if (!identityCache.has(identityKey)) {
    const pendingIdentity = resolvePinnedIdentity(
      candidate, view
    ).catch(error => {
      identityCache.delete(identityKey);
      throw error;
    });

    identityCache.set(identityKey, pendingIdentity);
  }

  const identity = await identityCache.get(identityKey);

  const open = await quoteOfferOpening(
    api, sdk, sender, signed, identity
  );

  const normalTotal = signed.offer.minEscrow + open;
  const total = normalTotal;

  return {
    openingFeeRaw: String(open),
    openingFeeFlop: formatFlop(open),
    normalTotalRaw: String(normalTotal),
    normalTotalFlop: formatFlop(normalTotal),
    requiredSpendableRaw: String(total),
    requiredSpendableFlop: formatFlop(total),
    estimatedAt: new Date().toISOString(),
    finalizedBlock: String(view.block),
    status: 'estimated',
    paymentReady: false
  };
}


const lastPricingAttempt = new Map();

function pricingJobKey(job) {
  const { miner, offer } = job;

  return JSON.stringify([
    miner.account,
    miner.endpoint,
    miner.enclaveKey,
    miner.identityHash,
    offer.modelHash,
    offer.precision,
    offer.nonce,
    offer.minEscrowRaw,
    offer.maxDurationBlocks,
    offer.expiryBlock
  ]);
}

export async function enrichListingCosts(
  api, sdk, inventory, sender
) {
  const hash = await api.rpc.chain.getFinalizedHead();
  const header = await api.rpc.chain.getHeader(hash);
  const at = await api.at(hash);

  const view = {
    at,
    block: BigInt(header.number.toString())
  };


  const [multiplier] = await Promise.all([
    at.query.transactionPayment.nextFeeMultiplier()
  ]);

  const runtimeSpec = api.runtimeVersion.specVersion.toNumber();

  const multiplierRaw = BigInt(multiplier.toString());
  const maxMultiplierRaw =
    sdk.defaultMaxFeeMultiplierRaw(runtimeSpec);


  const miners = inventory.miners.map(miner => ({
    ...miner,
    offers: (miner.offers ?? []).map(offer => ({
      ...offer,
      listingCost: offer.listingCost ?? null
    }))
  }));

  const jobs = miners.flatMap(miner =>
    miner.offers.map(offer => ({ miner, offer }))
  );

  jobs.sort((a, b) => {
    const x = BigInt(a.offer.minEscrowRaw);
    const y = BigInt(b.offer.minEscrowRaw);
    return x < y ? -1 : x > y ? 1 : 0;
  });

  const groups = new Set();
  const primaryJobs = [];
  const alternativeJobs = [];

  for (const job of jobs) {
    const { miner, offer } = job;

    const key = JSON.stringify([
      miner.account,
      miner.endpoint,
      miner.enclaveKey,
      miner.identityHash,
      offer.modelHash,
      offer.precision
    ]);

    if (groups.has(key)) {
      alternativeJobs.push(job);
    } else {
      groups.add(key);
      primaryJobs.push(job);
    }
  }

  const activeKeys = new Set(jobs.map(pricingJobKey));

  for (const key of lastPricingAttempt.keys()) {
    if (!activeKeys.has(key)) {
      lastPricingAttempt.delete(key);
    }
  }

  alternativeJobs.sort((a, b) => {
    const x = lastPricingAttempt.get(pricingJobKey(a)) ?? 0;
    const y = lastPricingAttempt.get(pricingJobKey(b)) ?? 0;

    return x - y;
  });

  const queue = [
    ...primaryJobs,
    ...alternativeJobs
  ];

  const identityCache = new Map();
  const deadline = Date.now() + 20000;

  let cursor = 0;
  let completed = 0;
  let rejected = 0;
  let quoteTimeMs = 0;
  let maxQuoteTimeMs = 0;

  async function worker() {
    while (
      cursor < jobs.length &&
      Date.now() < deadline
    ) {
      const job = queue[cursor++];
      const { offer } = job;

      lastPricingAttempt.set(
        pricingJobKey(job),
        Date.now()
      );
      const started = Date.now();

      try {
        offer.listingCost = await quoteListingOffer(
          api, sdk, view, sender, offer,
          identityCache
        );
        completed++;
      } catch {
        rejected++;
      } finally {
        const elapsed = Date.now() - started;
        quoteTimeMs += elapsed;
        maxQuoteTimeMs = Math.max(
          maxQuoteTimeMs, elapsed
        );
      }
    }
  }

  await Promise.all(
    Array.from(
      { length: Math.min(6, jobs.length) },
      () => worker()
    )
  );

  return {
    ...inventory,
    miners,
    listingCosts: {
      status: completed === jobs.length && completed > 0
        ? 'available'
        : completed > 0 ? 'partial' : 'unavailable',
      total: jobs.length,
      completed,
      uniqueModelIdentities: identityCache.size,
      primaryOfferGroups: primaryJobs.length,
      alternativeOffers: alternativeJobs.length,
      primaryGroupsAttempted:
        Math.min(cursor, primaryJobs.length),
      pricingConcurrency: Math.min(6, jobs.length),
      averageQuoteMs: cursor
        ? Math.round(quoteTimeMs / cursor) : null,
      maxQuoteMs: maxQuoteTimeMs,
      pricingElapsedMs:
        Date.now() - (deadline - 20000),
      rejected,
      deferred: jobs.length - completed - rejected,
      finalizedBlock: String(view.block),
      multiplierRaw: multiplierRaw.toString(),
      maxMultiplierRaw: maxMultiplierRaw.toString(),
      runtimeSpec,
      feeGuardStatus: multiplierRaw > maxMultiplierRaw
        ? 'blocked' : 'within_limit',
      checkedAt: new Date().toISOString(),
      paymentReady: false
    }
  };
}


export async function loadListingCosts(inventory) {
  if (!Array.isArray(inventory.miners) ||
      !inventory.miners.some(m => m.offers?.length)) {
    return inventory;
  }

  let provider;
  let api;
  let timer;
  let expired = false;

  const unavailable = () => ({
    ...inventory,
    listingCosts: {
      status: 'unavailable',
      paymentReady: false
    }
  });

  const cleanup = () => {
    void Promise.resolve().then(async () => {
      if (api) await api.disconnect();
      else if (provider) await provider.disconnect();
    }).catch(() => {});
  };

  const checkDeadline = () => {
    if (expired) {
      cleanup();
      throw Error('Listing pricing deadline exceeded');
    }
  };

  const task = async () => {
    const { ApiPromise, WsProvider } =
      await import('@polkadot/api');

    const { loadVerifiedSdk } =
      await import('./sdk-loader.mjs');

    checkDeadline();

    provider = new WsProvider(
      'wss://testnet.flop.network', false
    );

    await provider.connect();
    checkDeadline();

    api = await ApiPromise.create({
      provider,
      throwOnConnect: true,
      noInitWarn: true
    });

    checkDeadline();

    if (
      api.genesisHash.toHex() !==
        '0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800' ||
      api.registry.chainDecimals[0] !== 18
    ) {
      throw Error('Unexpected listing chain');
    }

    const sdk = await loadVerifiedSdk();
    checkDeadline();

    return enrichListingCosts(
      api, sdk, inventory,
      '0x' + '01'.repeat(32)
    );
  };

  try {
    return await Promise.race([
      task(),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          expired = true;
          reject(Error('Listing pricing deadline exceeded'));
        }, 30000);
      })
    ]);
  } catch (error) {
    console.warn('[FLOP LISTING COST]', error.message);
    return unavailable();
  } finally {
    expired = true;
    clearTimeout(timer);
    cleanup();
  }
}
