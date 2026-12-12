import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  createInventoryCache,
} from '../../lib/flop/inventory-cache.ts';

function healthy(overrides = {}) {
  return {
    status: 'available',
    discoveryComplete: true,
    successfulSources: 4,
    failedSources: 0,
    totalSources: 4,
    offerSourceStatus: 'available',
    catalogStatus: 'available',
    pageError: null,
    pagesRead: 5,
    uniqueMiners: 1,
    minersWithOffers: 1,
    verifiedOffers: 1,
    totalIndexedOffers: 28375,
    miners: [
      {
        account: 'test-miner',
        endpoint: 'https://miner.example',
        enclaveKey: 'key',
        identityHash: 'identity',
        offers: [{ miner: 'test-miner', enclaveKey: 'key', modelHash: 'model-hash', model: 'model', precision: 1, nonce: '1', minEscrowRaw: '100', minEscrowFlop: '0.0000000000000001', maxDurationBlocks: '100', expiryBlock: '999999', verification: 'offer_signature_verified', expiryVerified: false, paymentReady: false }],
        paymentReady: false,
      },
    ],
    checkedAt: new Date(Date.now()).toISOString(),
    paymentReady: false,
    ...overrides,
  };
}

async function scenario(run) {
  const originalNow = Date.now;
  let now = originalNow();

  Date.now = () => now;

  const advance = ms => {
    now += ms;
  };

  try {
    await run(advance);
  } finally {
    Date.now = originalNow;
  }
}

test('Healthy inventory is marked fresh', async () => {
  const cache = createInventoryCache(async () => healthy());

  const result = await cache.getInventory();

  assert.equal(result.inventoryStatus, 'fresh');
  assert.equal(result.stale, false);
  assert.equal(result.uniqueMiners, 1);
  assert.equal(result.paymentReady, false);
});

test('Fresh cache prevents redundant source requests', async () => {
  let calls = 0;

  const cache = createInventoryCache(async () => {
    calls++;
    return healthy();
  });

  await cache.getInventory();
  await cache.getInventory();

  assert.equal(calls, 1);
});

test('Offer source failure preserves last good snapshot', async () => {
  await scenario(async advance => {
    let data = healthy();

    const cache = createInventoryCache(async () => data);

    await cache.getInventory();
    advance(31000);

    data = healthy({
      offerSourceStatus: 'unavailable',
      minersWithOffers: 0,
      verifiedOffers: null,
      miners: [],
    });

    const result = await cache.getInventory();

    assert.equal(result.inventoryStatus, 'stale');
    assert.equal(result.retainedSnapshot, true);
    assert.equal(result.minersWithOffers, 1);
    assert.equal(result.verifiedOffers, 1);
    assert.equal(result.miners.length, 1);
    assert.equal(result.latestOfferSourceStatus, 'unavailable');
    assert.equal(result.paymentReady, false);
  });
});

test('Catalog failure preserves model inventory', async () => {
  await scenario(async advance => {
    let data = healthy();

    const cache = createInventoryCache(async () => data);

    await cache.getInventory();
    advance(31000);

    data = healthy({
      catalogStatus: 'unavailable',
      miners: [],
    });

    const result = await cache.getInventory();

    assert.equal(result.stale, true);
    assert.equal(result.retainedSnapshot, true);
    assert.equal(result.latestCatalogStatus, 'unavailable');
    assert.equal(result.miners.length, 1);
  });
});


test('Partial directory failure uses current verified inventory', async () => {
  await scenario(async advance => {
    let data = healthy();

    const cache = createInventoryCache(async () => data);

    await cache.getInventory();
    advance(31000);

    data = healthy({
      discoveryComplete: false,
      successfulSources: 2,
      failedSources: 2,
      uniqueMiners: 48,
    });

    const result = await cache.getInventory();

    assert.equal(result.stale, true);
    assert.equal(result.uniqueMiners, 1);
    assert.equal(result.retainedSnapshot, false);
    assert.equal(result.inventoryStatus, 'degraded');
    assert.equal(result.retryInSeconds, 30);
    assert.equal(result.paymentReady, false);
    assert.equal(
      result.degradationReason,
      'directory_coverage_incomplete'
    );
  });
});

test('Partial offer pagination cannot replace snapshot', async () => {
  await scenario(async advance => {
    let data = healthy();

    const cache = createInventoryCache(async () => data);

    await cache.getInventory();
    advance(31000);

    data = healthy({
      pagesRead: 2,
      pageError: 'HTTP 429',
      verifiedOffers: 150,
    });

    const result = await cache.getInventory();

    assert.equal(result.stale, true);
    assert.equal(result.verifiedOffers, 1);
    assert.equal(result.latestPageError, 'HTTP 429');
  });
});

test('Cold start failure reports unknown offer counts', async () => {
  const cache = createInventoryCache(async () => healthy({
    offerSourceStatus: 'unavailable',
    verifiedOffers: null,
    minersWithOffers: 0,
  }));

  const result = await cache.getInventory();

  assert.equal(result.inventoryStatus, 'degraded');
  assert.equal(result.retainedSnapshot, false);
  assert.equal(result.minersWithOffers, null);
  assert.equal(result.paymentReady, false);
});

test('Expired snapshot is not retained', async () => {
  await scenario(async advance => {
    let data = healthy();

    const cache = createInventoryCache(async () => data);

    await cache.getInventory();
    advance(601000);

    data = healthy({
      offerSourceStatus: 'unavailable',
      miners: [],
    });

    const result = await cache.getInventory();

    assert.equal(result.retainedSnapshot, false);
    assert.equal(result.inventoryStatus, 'degraded');
    assert.equal(result.miners.length, 0);
  });
});

test('Successful recovery replaces stale snapshot', async () => {
  await scenario(async advance => {
    let data = healthy();

    const cache = createInventoryCache(async () => data);

    await cache.getInventory();
    advance(31000);

    data = healthy({
      offerSourceStatus: 'unavailable',
    });

    const failed = await cache.getInventory();

    assert.equal(failed.retryInSeconds, 60);

    advance(61000);

    data = healthy({
      uniqueMiners: 115,
      minersWithOffers: 85,
    });

    const result = await cache.getInventory();

    assert.equal(result.stale, false);
    assert.equal(result.inventoryStatus, 'fresh');
    assert.equal(result.uniqueMiners, 1);
    assert.equal(result.consecutiveFailures, 0);
    assert.equal(result.retryInSeconds, 30);
  });
});

test('Concurrent requests share one source load', async () => {
  let calls = 0;

  const cache = createInventoryCache(async () => {
    calls++;
    return healthy();
  });

  await Promise.all([
    cache.getInventory(),
    cache.getInventory(),
    cache.getInventory(),
  ]);

  assert.equal(calls, 1);
});

test('Loader rejection does not authorize payment', async () => {
  const cache = createInventoryCache(async () => {
    throw new Error('Simulated network failure');
  });

  const result = await cache.getInventory();

  assert.equal(result.inventoryStatus, 'degraded');
  assert.equal(result.paymentReady, false);
  assert.equal(result.retainedSnapshot, false);
});

test('Retained snapshot age updates on cache hits', async () => {
  await scenario(async advance => {
    let data = healthy();

    const cache = createInventoryCache(async () => data);

    await cache.getInventory();

    advance(31000);

    data = healthy({
      offerSourceStatus: 'unavailable',
    });

    const first = await cache.getInventory();

    assert.equal(first.staleAgeSeconds, 31);

    advance(10000);

    const second = await cache.getInventory();

    assert.equal(second.staleAgeSeconds, 41);
    assert.equal(second.consecutiveFailures, 1);
    assert.equal(second.retainedSnapshot, true);
  });
});

test('Snapshot expiry preserves active retry backoff', async () => {
  await scenario(async advance => {
    let calls = 0;
    let data = healthy();

    const cache = createInventoryCache(async () => {
      calls++;
      return data;
    });

    await cache.getInventory();

    advance(590000);

    data = healthy({
      offerSourceStatus: 'unavailable',
      miners: [],
    });

    const retained = await cache.getInventory();

    assert.equal(retained.retainedSnapshot, true);
    assert.equal(calls, 2);

    advance(10000);

    const expired = await cache.getInventory();

    assert.equal(expired.retainedSnapshot, false);
    assert.equal(expired.inventoryStatus, 'degraded');
    assert.equal(expired.degradationReason, 'snapshot_expired');
    assert.equal(expired.miners.length, 0);
    assert.equal(expired.uniqueMiners, null);
    assert.equal(expired.verifiedOffers, null);
    assert.equal(expired.paymentReady, false);
    assert.equal(calls, 2);

    advance(50000);

    await cache.getInventory();

    assert.equal(calls, 3);
  });
});

test('Repeated inventory failures enforce maximum backoff', async () => {
  await scenario(async advance => {
    let calls = 0;

    const cache = createInventoryCache(async () => {
      calls++;
      throw new Error('Simulated source failure');
    });

    for (const seconds of [60, 120, 240, 300, 300]) {
      const result = await cache.getInventory();

      assert.equal(result.retryInSeconds, seconds);

      const before = calls;

      advance(seconds * 1000 - 1);

      await cache.getInventory();

      assert.equal(calls, before);

      advance(1);
    }

    assert.equal(calls, 5);
  });
});


test('Partial discovery keeps healthy sources refreshing', async () => {
  await scenario(async advance => {
    let calls = 0;

    const cache = createInventoryCache(async () => {
      calls++;

      return healthy({
        discoveryComplete: false,
        successfulSources: 2,
        failedSources: 2,
      });
    });

    await cache.getInventory();

    advance(29999);
    await cache.getInventory();
    assert.equal(calls, 1);

    advance(1);
    await cache.getInventory();
    assert.equal(calls, 2);
  });
});

test('Partial discovery cannot replace complete snapshot', async () => {
  await scenario(async advance => {
    let data = healthy();

    const cache = createInventoryCache(async () => data);

    await cache.getInventory();
    advance(31000);

    data = healthy({
      discoveryComplete: false,
      uniqueMiners: 48,
    });

    await cache.getInventory();
    advance(31000);

    data = healthy({
      offerSourceStatus: 'unavailable',
    });

    const result = await cache.getInventory();

    assert.equal(result.retainedSnapshot, true);
    assert.equal(result.uniqueMiners, 1);
    assert.equal(result.paymentReady, false);
  });
});

test('Complete directory recovery restores fresh inventory', async () => {
  await scenario(async advance => {
    let data = healthy({
      discoveryComplete: false,
      successfulSources: 2,
      failedSources: 2,
    });

    const cache = createInventoryCache(async () => data);

    const partial = await cache.getInventory();

    assert.equal(partial.inventoryStatus, 'degraded');

    advance(31000);
    data = healthy();

    const result = await cache.getInventory();

    assert.equal(result.inventoryStatus, 'fresh');
    assert.equal(result.stale, false);
    assert.equal(result.discoveryComplete, true);
    assert.equal(result.retryInSeconds, 30);
  });
});

test('Partial discovery with offer failure remains degraded', async () => {
  const cache = createInventoryCache(async () => healthy({
    discoveryComplete: false,
    offerSourceStatus: 'unavailable',
    verifiedOffers: null,
  }));

  const result = await cache.getInventory();

  assert.equal(result.inventoryStatus, 'degraded');
  assert.equal(result.retryInSeconds, 60);
  assert.equal(result.verifiedOffers, null);
  assert.equal(result.paymentReady, false);
});
