import { ApiPromise, WsProvider } from '@polkadot/api';

const RPC = 'wss://testnet.flop.network';

const GENESIS =
  '0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800';

export function createFeeRpc({
  createProvider = () => new WsProvider(RPC, false),
  createApi = options => ApiPromise.create(options),
} = {}) {
  const CONNECTION_TTL = 120000;
  const DEADLINE = 15000;
  const MAX_BACKOFF = 300000;

  let active = null;
  let pending = null;
  let failures = 0;
  let retryAt = 0;
  let running = false;
  let operationTail = Promise.resolve();

  function requireFreshNetwork(network) {
    const verifiedAt = Date.parse(network?.verifiedAt);
    const age = Date.now() - verifiedAt;

    if (
      network?.status !== 'online' ||
      network?.genesisVerified !== true ||
      network?.genesisHash !== GENESIS ||
      network?.stale !== false ||
      !Number.isFinite(age) ||
      age < 0 ||
      age >= 30000
    ) {
      throw new Error('Fresh verified RPC required');
    }
  }

  async function disconnect(connection) {
    if (!connection) return;

    clearTimeout(connection.timer);

    try {
      await connection.api.disconnect();
    } catch {}
  }

  async function invalidate() {
    const previous = active;
    active = null;

    await disconnect(previous);
  }

  function recordFailure() {
    failures++;

    retryAt = Date.now() + Math.min(
      MAX_BACKOFF,
      30000 * 2 ** Math.min(failures, 4)
    );
  }

  async function connect() {
    const provider = createProvider();

    let api;
    let timer;
    let expired = false;

    const task = (async () => {
      await provider.connect();

      if (expired) {
        await provider.disconnect();
        throw new Error('RPC connection expired');
      }

      api = await createApi({
        provider,
        throwOnConnect: true,
        noInitWarn: true,
      });

      if (expired) {
        await api.disconnect();
        throw new Error('RPC connection expired');
      }

      if (api.genesisHash.toHex().toLowerCase() !== GENESIS) {
        throw new Error('Genesis mismatch');
      }

      return api;
    })();

    try {
      const connection = await Promise.race([
        task,
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            expired = true;
            reject(new Error('RPC connection deadline exceeded'));
          }, DEADLINE);
        }),
      ]);

      const entry = {
        api: connection,
        at: Date.now(),
        timer: undefined,
      };

      active = entry;

      return entry;
    } catch (error) {
      expired = true;

      try {
        if (api) await api.disconnect();
        else await provider.disconnect();
      } catch {}

      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  async function getConnection() {
    if (Date.now() < retryAt) {
      throw new Error('RPC connection cooldown');
    }

    if (
      active &&
      Date.now() - active.at < CONNECTION_TTL
    ) {
      clearTimeout(active.timer);
      return active;
    }

    if (!pending) {
      pending = (async () => {
        await invalidate();
        return connect();
      })().finally(() => {
        pending = null;
      });
    }

    return pending;
  }

  async function withFeeApi(network, operation) {
    requireFreshNetwork(network);
    return withVerifiedApi(async api => {
      requireFreshNetwork(network);
      return operation(api);
    });
  }

  function withVerifiedApi(operation) {
    const queuedAt = Date.now();

    const task = operationTail.then(() => {
      if (Date.now() - queuedAt >= DEADLINE) {
        throw Error('RPC queue deadline exceeded');
      }

      return executeVerifiedOperation(operation);
    });

    operationTail = task.then(
      () => undefined,
      () => undefined
    );

    return task;
  }

  async function executeVerifiedOperation(operation) {

    if (Date.now() < retryAt) {
      throw new Error('RPC connection cooldown');
    }

    running = true;
    let timer;

    try {
      const connection = await getConnection();

      const result = await Promise.race([
        Promise.resolve().then(() => operation(connection.api)),
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('RPC operation deadline exceeded')),
            DEADLINE
          );
        }),
      ]);

      failures = 0;
      retryAt = 0;

      return result;

    } catch (error) {
      recordFailure();
      await invalidate();
      throw error;

    } finally {
      clearTimeout(timer);
      running = false;

      if (active) {
        const entry = active;

        entry.timer = setTimeout(() => {
          if (!running && active === entry) {
            active = null;
            void disconnect(entry);
          }
        }, Math.max(0, CONNECTION_TTL - (Date.now() - entry.at)));

        entry.timer.unref?.();
      }
    }
  }

  return { withFeeApi, withVerifiedApi };
}

export const {
  withFeeApi,
  withVerifiedApi
} = createFeeRpc();

export async function readVerifiedNetwork() {
  return withVerifiedApi(async api => {
    if (api.genesisHash.toHex().toLowerCase() !== GENESIS) {
      throw Error('Genesis mismatch');
    }

    if (api.registry.chainDecimals[0] !== 18) {
      throw Error('Unexpected chain decimals');
    }

    const hash = await api.rpc.chain.getFinalizedHead();
    const header = await api.rpc.chain.getHeader(hash);

    if (header.hash.toHex() !== hash.toHex()) {
      throw Error('Finalized header mismatch');
    }

    const block = Number(header.number.toString());

    if (!Number.isSafeInteger(block) || block < 0) {
      throw Error('Invalid finalized block');
    }

    return {
      genesisHash: GENESIS,
      finalizedHash: hash.toHex(),
      finalizedBlock: block,
      verifiedAt: new Date().toISOString()
    };
  });
}
