import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  createDirectoryCache,
} from '../../lib/flop/directory-cache.mjs';

const A = 'https://directory-a.example';
const B = 'https://directory-b.example';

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

test('Healthy directory returns available records', async () => {
  const cache = createDirectoryCache(
    [A], async () => [{ id: 'miner-a' }]
  );

  const result = await cache.readDirectory(A);

  assert.equal(result.status, 'available');
  assert.equal(result.rows.length, 1);
  assert.equal(result.failures, 0);
});

test('Unknown directory is rejected', async () => {
  let calls = 0;

  const cache = createDirectoryCache([A], async () => {
    calls++;
    return [];
  });

  await assert.rejects(
    cache.readDirectory(B),
    /Unknown directory source/
  );

  assert.equal(calls, 0);
});

test('Fresh cache avoids redundant requests', async () => {
  let calls = 0;

  const cache = createDirectoryCache([A], async () => {
    calls++;
    return [];
  });

  await cache.readDirectory(A);
  await cache.readDirectory(A);

  assert.equal(calls, 1);
});

test('Concurrent requests share one directory load', async () => {
  let calls = 0;

  const cache = createDirectoryCache([A], async () => {
    calls++;
    return [];
  });

  await Promise.all([
    cache.readDirectory(A),
    cache.readDirectory(A),
    cache.readDirectory(A),
  ]);

  assert.equal(calls, 1);
});

test('Directory failures remain isolated', async () => {
  await scenario(async advance => {
    let failA = false;

    const cache = createDirectoryCache([A, B], async url => {
      if (url === A && failA) {
        throw new Error('HTTP 503');
      }

      return [{ id: url }];
    });

    await cache.readDirectory(A);
    await cache.readDirectory(B);

    advance(31000);
    failA = true;

    const a = await cache.readDirectory(A);
    const b = await cache.readDirectory(B);

    assert.equal(a.status, 'stale');
    assert.equal(b.status, 'available');
    assert.equal(a.rows.length, 1);
    assert.equal(b.rows.length, 1);
    assert.equal(a.failures, 1);
    assert.equal(b.failures, 0);
  });
});

test('Cold start failure reports unavailable', async () => {
  const cache = createDirectoryCache([A], async () => {
    throw new Error('HTTP 503');
  });

  const result = await cache.readDirectory(A);

  assert.equal(result.status, 'unavailable');
  assert.deepEqual(result.rows, []);
  assert.equal(result.checkedAt, null);
  assert.equal(result.totalRows, null);
});

test('Malformed response preserves previous records', async () => {
  await scenario(async advance => {
    let rows = [{ id: 'miner-a' }];

    const cache = createDirectoryCache(
      [A], async () => rows
    );

    await cache.readDirectory(A);

    advance(31000);
    rows = null;

    const result = await cache.readDirectory(A);

    assert.equal(result.status, 'stale');
    assert.equal(result.rows.length, 1);
    assert.equal(result.error, 'invalid-response');
  });
});

test('Repeated failures respect backoff', async () => {
  await scenario(async advance => {
    let calls = 0;

    const cache = createDirectoryCache([A], async () => {
      calls++;
      throw new Error('HTTP 503');
    });

    for (const seconds of [60, 120, 240, 300, 300]) {
      const result = await cache.readDirectory(A);

      assert.equal(result.retryInSeconds, seconds);

      const before = calls;

      advance(seconds * 1000 - 1);

      await cache.readDirectory(A);

      assert.equal(calls, before);

      advance(1);
    }

    assert.equal(calls, 5);
  });
});

test('Expired directory records are not returned', async () => {
  await scenario(async advance => {
    let failed = false;

    const cache = createDirectoryCache([A], async () => {
      if (failed) throw new Error('HTTP 503');
      return [{ id: 'miner-a' }];
    });

    await cache.readDirectory(A);

    advance(590000);
    failed = true;

    const stale = await cache.readDirectory(A);

    assert.equal(stale.status, 'stale');

    advance(10000);

    const expired = await cache.readDirectory(A);

    assert.equal(expired.status, 'unavailable');
    assert.deepEqual(expired.rows, []);
    assert.equal(expired.retryInSeconds, 50);
  });
});

test('Directory recovery replaces retained records', async () => {
  await scenario(async advance => {
    let failed = false;
    let rows = [{ id: 'old-miner' }];

    const cache = createDirectoryCache([A], async () => {
      if (failed) throw new Error('HTTP 503');
      return rows;
    });

    await cache.readDirectory(A);

    advance(31000);
    failed = true;

    await cache.readDirectory(A);

    advance(60000);
    failed = false;
    rows = [{ id: 'new-miner' }];

    const result = await cache.readDirectory(A);

    assert.equal(result.status, 'available');
    assert.deepEqual(result.rows, rows);
    assert.equal(result.failures, 0);
  });
});

test('Directory row limit is enforced', async () => {
  const rows = Array.from(
    { length: 1000 },
    (_, i) => ({ id: i })
  );

  const cache = createDirectoryCache(
    [A], async () => rows
  );

  const result = await cache.readDirectory(A);

  assert.equal(result.rows.length, 800);
  assert.equal(result.totalRows, 1000);
});

test('Successful empty directory replaces old records', async () => {
  await scenario(async advance => {
    let rows = [{ id: 'miner-a' }];

    const cache = createDirectoryCache(
      [A], async () => rows
    );

    await cache.readDirectory(A);

    advance(31000);
    rows = [];

    const result = await cache.readDirectory(A);

    assert.equal(result.status, 'available');
    assert.deepEqual(result.rows, []);
    assert.equal(result.totalRows, 0);
  });
});
