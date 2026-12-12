export function createCatalogCache(loader) {
  const CATALOG_TTL = 60000;
  const CATALOG_MAX_STALE = 600000;

  let catalogCache;
  let catalogPending;
  let catalogRetryAt = 0;
  let catalogFailures = 0;
  let catalogFailureStatus = 'unavailable';

  function fallbackCatalog() {
    const retained = catalogCache &&
      Date.now() - catalogCache.at <= CATALOG_MAX_STALE;

    return {
      data: retained ? catalogCache.data : [],
      status: retained ? 'stale' : catalogFailureStatus,
      checkedAt: retained
        ? new Date(catalogCache.at).toISOString()
        : null,
    };
  }

  async function readCatalog() {
    const now = Date.now();

    if (catalogFailures === 0 &&
        catalogCache &&
        now - catalogCache.at < CATALOG_TTL) {
      return {
        data: catalogCache.data,
        status: 'available',
        checkedAt: new Date(catalogCache.at).toISOString(),
      };
    }

    if (catalogPending) return catalogPending;

    if (now < catalogRetryAt) return fallbackCatalog();

    catalogPending = Promise.resolve().then(loader)
      .then(result => {
        if (!Array.isArray(result?.data)) {
          throw new Error('Invalid catalog response');
        }

        if (result.data.length === 0) {
          throw Object.assign(
            new Error('Empty model catalog'),
            { code: 'CATALOG_EMPTY' }
          );
        }

        catalogCache = {
          at: Date.now(),
          data: result.data.slice(0, 500),
        };

        catalogFailures = 0;
        catalogRetryAt = 0;

        return {
          data: catalogCache.data,
          status: 'available',
          checkedAt: new Date(catalogCache.at).toISOString(),
        };
      })
      .catch(error => {
        catalogFailureStatus =
          error?.code === 'CATALOG_EMPTY'
            ? 'empty'
            : 'unavailable';

        catalogFailures++;

        catalogRetryAt = Date.now() + Math.min(
          300000,
          30000 * 2 ** Math.min(catalogFailures, 4)
        );

        return fallbackCatalog();
      })
      .finally(() => {
        catalogPending = undefined;
      });

    return catalogPending;
  }

  return { readCatalog };
}
