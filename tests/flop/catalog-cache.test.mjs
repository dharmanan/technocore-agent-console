import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  createCatalogCache,
} from '../../lib/flop/catalog-cache.mjs';

const model = { id: 'test-model' };

async function scenario(run) {
  const originalNow = Date.now;
  let now = originalNow();

  Date.now = () => now;

  try {
    await run(ms => { now += ms; });
  } finally {
    Date.now = originalNow;
  }
}

test('Healthy catalog is available', async () => {
  const cache = createCatalogCache(
    async () => ({ data: [model] })
  );

  const result = await cache.readCatalog();

  assert.equal(result.status, 'available');
  assert.deepEqual(result.data, [model]);
  assert.ok(result.checkedAt);
});

test('Catalog cache prevents redundant requests', async () => {
  let calls = 0;

  const cache = createCatalogCache(async () => {
    calls++;
    return { data: [model] };
  });

  await cache.readCatalog();
  await cache.readCatalog();

  assert.equal(calls, 1);
});

test('Catalog failure preserves last successful data', async () => {
  await scenario(async advance => {
    let failed = false;

    const cache = createCatalogCache(async () => {
      if (failed) throw new Error('HTTP 503');
      return { data: [model] };
    });

    const first = await cache.readCatalog();

    advance(61000);
    failed = true;

    const result = await cache.readCatalog();

    assert.equal(result.status, 'stale');
    assert.deepEqual(result.data, [model]);
    assert.equal(result.checkedAt, first.checkedAt);
  });
});

test('Invalid response cannot replace valid catalog', async () => {
  await scenario(async advance => {
    let data = { data: [model] };

    const cache = createCatalogCache(async () => data);

    await cache.readCatalog();
    advance(61000);

    data = { data: null };

    const result = await cache.readCatalog();

    assert.equal(result.status, 'stale');
    assert.deepEqual(result.data, [model]);
  });
});

test('Cold start failure reports unavailable', async () => {
  const cache = createCatalogCache(async () => {
    throw new Error('HTTP 429');
  });

  const result = await cache.readCatalog();

  assert.equal(result.status, 'unavailable');
  assert.deepEqual(result.data, []);
  assert.equal(result.checkedAt, null);
});

test('Concurrent catalog requests share one load', async () => {
  let calls = 0;

  const cache = createCatalogCache(async () => {
    calls++;
    return { data: [model] };
  });

  await Promise.all([
    cache.readCatalog(),
    cache.readCatalog(),
    cache.readCatalog(),
  ]);

  assert.equal(calls, 1);
});

test('Repeated failures respect exponential backoff', async () => {
  await scenario(async advance => {
    let calls = 0;

    const cache = createCatalogCache(async () => {
      calls++;
      throw new Error('HTTP 503');
    });

    await cache.readCatalog();
    assert.equal(calls, 1);

    advance(59000);
    await cache.readCatalog();
    assert.equal(calls, 1);

    advance(1000);
    await cache.readCatalog();
    assert.equal(calls, 2);

    advance(119000);
    await cache.readCatalog();
    assert.equal(calls, 2);

    advance(1000);
    await cache.readCatalog();
    assert.equal(calls, 3);

    advance(239000);
    await cache.readCatalog();
    assert.equal(calls, 3);

    advance(1000);
    await cache.readCatalog();
    assert.equal(calls, 4);

    advance(299000);
    await cache.readCatalog();
    assert.equal(calls, 4);

    advance(1000);
    await cache.readCatalog();
    assert.equal(calls, 5);
  });
});

test('Expired catalog is not retained', async () => {
  await scenario(async advance => {
    let failed = false;

    const cache = createCatalogCache(async () => {
      if (failed) throw new Error('HTTP 503');
      return { data: [model] };
    });

    await cache.readCatalog();

    advance(601000);
    failed = true;

    const result = await cache.readCatalog();

    assert.equal(result.status, 'unavailable');
    assert.deepEqual(result.data, []);
    assert.equal(result.checkedAt, null);
  });
});

test('Successful recovery replaces stale catalog', async () => {
  await scenario(async advance => {
    let failed = false;
    let data = [model];

    const cache = createCatalogCache(async () => {
      if (failed) throw new Error('HTTP 503');
      return { data };
    });

    await cache.readCatalog();

    advance(61000);
    failed = true;

    const stale = await cache.readCatalog();
    assert.equal(stale.status, 'stale');

    advance(60000);
    failed = false;
    data = [{ id: 'updated-model' }];

    const result = await cache.readCatalog();

    assert.equal(result.status, 'available');
    assert.deepEqual(result.data, data);
  });
});

test('Synchronous loader failure is handled', async () => {
  const cache = createCatalogCache(() => {
    throw new Error('Simulated loader error');
  });

  const result = await cache.readCatalog();

  assert.equal(result.status, 'unavailable');
  assert.deepEqual(result.data, []);
});

test('Catalog cache enforces 500 model limit', async () => {
  const data = Array.from(
    { length: 700 },
    (_, i) => ({ id: 'model-' + i })
  );

  const cache = createCatalogCache(async () => ({ data }));

  const result = await cache.readCatalog();

  assert.equal(result.data.length, 500);
});
