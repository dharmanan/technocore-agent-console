const TTL = 30000;
const MAX_STALE = 600000;
const MAX_BACKOFF = 300000;
const MAX_ROWS = 800;

export function createDirectoryCache(sources, loader) {
  const allowed = new Set(sources);
  const entries = new Map();

  function result(entry) {
    const now = Date.now();
    const age = entry.at === null
      ? Infinity : now - entry.at;

    const retained =
      age >= 0 && age < MAX_STALE;

    return {
      status: entry.failures === 0 && retained
        ? 'available'
        : retained ? 'stale' : 'unavailable',
      rows: retained ? entry.rows : [],
      totalRows: retained ? entry.totalRows : null,
      checkedAt: retained
        ? new Date(entry.at).toISOString()
        : null,
      failures: entry.failures,
      retryInSeconds: Math.max(
        0,
        Math.ceil((entry.nextAt - now) / 1000)
      ),
      error: entry.error,
    };
  }

  async function readDirectory(url) {
    if (!allowed.has(url)) {
      throw new Error('Unknown directory source');
    }

    if (!entries.has(url)) {
      entries.set(url, {
        at: null,
        rows: [],
        totalRows: null,
        nextAt: 0,
        failures: 0,
        error: null,
        pending: null,
      });
    }

    const entry = entries.get(url);

    if (entry.pending) return entry.pending;

    if (Date.now() < entry.nextAt) {
      return result(entry);
    }

    entry.pending = Promise.resolve()
      .then(() => loader(url))
      .then(rows => {
        if (!Array.isArray(rows)) {
          throw new SyntaxError(
            'Invalid directory response'
          );
        }

        entry.rows = rows.slice(0, MAX_ROWS);
        entry.totalRows = rows.length;
        entry.at = Date.now();
        entry.failures = 0;
        entry.error = null;
        entry.nextAt = entry.at + TTL;

        return result(entry);
      })
      .catch(error => {
        entry.failures++;

        entry.error =
          error?.name === 'TimeoutError'
            ? 'timeout'
            : error?.name === 'SyntaxError'
              ? 'invalid-response'
              : 'request-failed';

        entry.nextAt = Date.now() + Math.min(
          MAX_BACKOFF,
          TTL * 2 ** Math.min(entry.failures, 4)
        );

        if (
          entry.at !== null &&
          Date.now() - entry.at >= MAX_STALE
        ) {
          entry.rows = [];
          entry.totalRows = null;
          entry.at = null;
        }

        return result(entry);
      })
      .finally(() => {
        entry.pending = null;
      });

    return entry.pending;
  }

  return { readDirectory };
}
