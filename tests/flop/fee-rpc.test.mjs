import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  createFeeRpc,
} from '../../lib/flop/fee-rpc.mjs';

const GENESIS =
  '0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800';

function network(overrides = {}) {
  return {
    status: 'online',
    genesisVerified: true,
    genesisHash: GENESIS,
    stale: false,
    verifiedAt: new Date(Date.now()).toISOString(),
    ...overrides,
  };
}

function fixture(options = {}) {
  const stats = {
    providers: 0,
    connections: 0,
    disconnected: 0,
    providerDisconnected: 0,
  };

  const rpc = createFeeRpc({
    createProvider() {
      stats.providers++;

      return {
        async connect() {},
        async disconnect() {
          stats.providerDisconnected++;
        },
      };
    },

    async createApi() {
      stats.connections++;

      if (options.fail) {
        throw new Error('Simulated connection failure');
      }

      return {
        genesisHash: {
          toHex: () => options.genesis ?? GENESIS,
        },

        async disconnect() {
          stats.disconnected++;
        },
      };
    },
  });

  return { ...rpc, stats };
}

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

test('Verified network permits read operation', async () => {
  const rpc = fixture();

  const result = await rpc.withFeeApi(
    network(),
    async () => 'verified'
  );

  assert.equal(result, 'verified');
  assert.equal(rpc.stats.connections, 1);
});

test('Sequential operations reuse connection', async () => {
  const rpc = fixture();

  const first = await rpc.withFeeApi(
    network(), async api => api
  );

  const second = await rpc.withFeeApi(
    network(), async api => api
  );

  assert.equal(first, second);
  assert.equal(rpc.stats.providers, 1);
  assert.equal(rpc.stats.connections, 1);
});

test('Unavailable RPC is rejected before connection', async () => {
  const rpc = fixture();

  await assert.rejects(
    rpc.withFeeApi(
      network({ status: 'unavailable' }),
      async () => true
    ),
    /Fresh verified RPC required/
  );

  assert.equal(rpc.stats.connections, 0);
});

test('Rate limited RPC is rejected', async () => {
  const rpc = fixture();

  await assert.rejects(
    rpc.withFeeApi(
      network({ status: 'rate_limited' }),
      async () => true
    ),
    /Fresh verified RPC required/
  );

  assert.equal(rpc.stats.connections, 0);
});

test('Unverified genesis is rejected', async () => {
  const rpc = fixture();

  await assert.rejects(
    rpc.withFeeApi(
      network({ genesisVerified: false }),
      async () => true
    ),
    /Fresh verified RPC required/
  );

  assert.equal(rpc.stats.connections, 0);
});

test('Wrong network genesis is rejected', async () => {
  const rpc = fixture();

  await assert.rejects(
    rpc.withFeeApi(
      network({ genesisHash: '0xwrong' }),
      async () => true
    ),
    /Fresh verified RPC required/
  );

  assert.equal(rpc.stats.connections, 0);
});

test('Wrong API genesis disconnects connection', async () => {
  const rpc = fixture({ genesis: '0xwrong' });
  let executed = false;

  await assert.rejects(
    rpc.withFeeApi(network(), async () => {
      executed = true;
    }),
    /Genesis mismatch/
  );

  assert.equal(executed, false);
  assert.equal(rpc.stats.disconnected, 1);
});

test('Stale RPC snapshot is rejected', async () => {
  const rpc = fixture();

  await assert.rejects(
    rpc.withFeeApi(
      network({ stale: true }),
      async () => true
    ),
    /Fresh verified RPC required/
  );

  assert.equal(rpc.stats.connections, 0);
});

test('RPC freshness boundary is enforced', async () => {
  await scenario(async advance => {
    const rpc = fixture();
    const snapshot = network();

    advance(30000);

    await assert.rejects(
      rpc.withFeeApi(snapshot, async () => true),
      /Fresh verified RPC required/
    );

    assert.equal(rpc.stats.connections, 0);
  });
});

test('Future RPC timestamps are rejected', async () => {
  const rpc = fixture();

  await assert.rejects(
    rpc.withFeeApi(
      network({
        verifiedAt: new Date(
          Date.now() + 60000
        ).toISOString(),
      }),
      async () => true
    ),
    /Fresh verified RPC required/
  );

  assert.equal(rpc.stats.connections, 0);
});

test('Concurrent operations are serialized', async () => {
  const rpc = fixture();
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  const first = rpc.withFeeApi(network(), async () => waiting);
  let ran = false;
  const second = rpc.withFeeApi(network(), async () => { ran = true; return 'second'; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ran, false);
  release('first');
  assert.equal(await first, 'first');
  assert.equal(await second, 'second');
  assert.equal(rpc.stats.connections, 1);
});

test('Operation failure invalidates connection', async () => {
  const rpc = fixture();

  await assert.rejects(
    rpc.withFeeApi(network(), async () => {
      throw new Error('Simulated operation failure');
    }),
    /Simulated operation failure/
  );

  assert.equal(rpc.stats.disconnected, 1);

  await assert.rejects(
    rpc.withFeeApi(network(), async () => true),
    /RPC connection cooldown/
  );
});

test('Connection failure disconnects provider', async () => {
  const rpc = fixture({ fail: true });

  await assert.rejects(
    rpc.withFeeApi(network(), async () => true),
    /Simulated connection failure/
  );

  assert.equal(rpc.stats.providerDisconnected, 1);
});

test('Successful recovery after cooldown', async () => {
  await scenario(async advance => {
    const options = { fail: true };
    const rpc = fixture(options);

    await assert.rejects(
      rpc.withFeeApi(network(), async () => true)
    );

    advance(59999);

    await assert.rejects(
      rpc.withFeeApi(network(), async () => true),
      /RPC connection cooldown/
    );

    assert.equal(rpc.stats.connections, 1);

    advance(1);
    options.fail = false;

    const result = await rpc.withFeeApi(
      network(), async () => 'recovered'
    );

    assert.equal(result, 'recovered');
    assert.equal(rpc.stats.connections, 2);
  });
});

test('Expired connection is replaced', async () => {
  await scenario(async advance => {
    const rpc = fixture();

    await rpc.withFeeApi(network(), async () => true);

    advance(120000);

    await rpc.withFeeApi(network(), async () => true);

    assert.equal(rpc.stats.connections, 2);
    assert.equal(rpc.stats.disconnected, 1);
  });
});

test('Repeated failures enforce maximum cooldown', async () => {
  await scenario(async advance => {
    const rpc = fixture({ fail: true });

    for (const seconds of [60, 120, 240, 300, 300]) {
      await assert.rejects(
        rpc.withFeeApi(network(), async () => true),
        /Simulated connection failure/
      );

      const before = rpc.stats.connections;

      advance(seconds * 1000 - 1);

      await assert.rejects(
        rpc.withFeeApi(network(), async () => true),
        /RPC connection cooldown/
      );

      assert.equal(rpc.stats.connections, before);

      advance(1);
    }

    assert.equal(rpc.stats.connections, 5);
  });
});

test('Connection timeout disconnects provider', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });

  let disconnected = 0;
  let executed = false;

  const rpc = createFeeRpc({
    createProvider: () => ({
      async connect() {},
      async disconnect() {
        disconnected++;
      },
    }),
    createApi: () => new Promise(() => {}),
  });

  const request = rpc.withFeeApi(network(), async () => {
    executed = true;
  });

  const rejected = assert.rejects(
    request,
    /RPC connection deadline exceeded/
  );

  await new Promise(resolve => setImmediate(resolve));

  t.mock.timers.tick(15000);

  await rejected;

  assert.equal(disconnected, 1);
  assert.equal(executed, false);

  await assert.rejects(
    rpc.withFeeApi(network(), async () => true),
    /RPC connection cooldown/
  );
});

test('Late connection is disconnected after timeout', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });

  let resolveConnection;
  let disconnected = 0;
  let executed = false;

  const rpc = createFeeRpc({
    createProvider: () => ({
      async connect() {},
      async disconnect() {},
    }),
    createApi: () => new Promise(resolve => {
      resolveConnection = resolve;
    }),
  });

  const request = rpc.withFeeApi(network(), async () => {
    executed = true;
  });

  const rejected = assert.rejects(
    request,
    /RPC connection deadline exceeded/
  );

  await new Promise(resolve => setImmediate(resolve));

  t.mock.timers.tick(15000);

  await rejected;

  resolveConnection({
    genesisHash: {
      toHex: () => GENESIS,
    },
    async disconnect() {
      disconnected++;
    },
  });

  await new Promise(resolve => setImmediate(resolve));

  assert.equal(disconnected, 1);
  assert.equal(executed, false);

  await assert.rejects(
    rpc.withFeeApi(network(), async () => true),
    /RPC connection cooldown/
  );
});

test('Operation timeout invalidates active connection', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });

  const rpc = fixture();

  let resolveOperation;
  let started = false;

  const request = rpc.withFeeApi(network(), async () => {
    started = true;

    return new Promise(resolve => {
      resolveOperation = resolve;
    });
  });

  const rejected = assert.rejects(
    request,
    /RPC operation deadline exceeded/
  );

  await new Promise(resolve => setImmediate(resolve));

  assert.equal(started, true);

  t.mock.timers.tick(15000);

  await rejected;

  assert.equal(rpc.stats.disconnected, 1);

  resolveOperation('late response');

  await new Promise(resolve => setImmediate(resolve));

  await assert.rejects(
    rpc.withFeeApi(network(), async () => true),
    /RPC connection cooldown/
  );

  assert.equal(rpc.stats.connections, 1);
});
