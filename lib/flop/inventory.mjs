import { discoverMiners } from './discovery.mjs';
import { scanOffers } from './offers.mjs';

export async function loadInventory(network = null) {
  const [discovery, scan] = await Promise.all([
    discoverMiners(),
    scanOffers(network).catch(() => ({
      status: 'unavailable',
      offers: [],
      totalIndexedOffers: null,
      sampledRows: null,
      verifiedOffers: null,
    })),
  ]);

  const offerMap = new Map();

  for (const offer of scan.offers) {
    const key = offer.miner + ':' + offer.enclaveKey;

    if (!offerMap.has(key)) {
      offerMap.set(key, []);
    }

    offerMap.get(key).push(offer);
  }

  const miners = discovery.miners.map(miner => {
    const key = miner.account + ':' + miner.enclaveKey;
    const offers = offerMap.get(key) ?? [];

    const models = [...new Set(
      offers.map(o => o.model).filter(Boolean)
    )];

    const minEscrow = offers.reduce((best, offer) => {
      if (
        best === null ||
        BigInt(offer.minEscrowRaw) <
        BigInt(best.minEscrowRaw)
      ) {
        return offer;
      }

      return best;
    }, null);

    return {
      ...miner,
      models,
      verifiedOfferCount: scan.status === 'available'
        ? offers.length : null,
      minEscrowFlop: minEscrow?.minEscrowFlop ?? null,
      verification: offers.length
        ? 'advertisement_and_offer_signatures_verified'
        : 'advertisement_verified',
      modelIdentityVerified: false,
      paymentReady: false,
      offers,
    };
  });

  return {
    status: discovery.status,
    discoveryComplete: discovery.sourcesComplete,
    successfulSources: discovery.successfulSources,
    failedSources: discovery.failedSources,
    totalSources: discovery.totalSources,
    discoverySources: discovery.sources,
    discoveryCheckedAt: discovery.checkedAt,
    offerSourceStatus: scan.status,
    offerSources: scan.offerSources ?? [],
    catalogStatus: scan.catalogStatus ?? 'unknown',
    catalogCheckedAt: scan.catalogCheckedAt ?? null,
    pagesRead: scan.pagesRead ?? null,
    pageError: scan.pageError ?? null,
    expiryReferenceBlock:
      scan.expiryReferenceBlock ?? null,
    insufficientExpiry:
      scan.insufficientExpiry ?? null,
    matchedModels: scan.matchedModels ?? null,
    rejectedOffers: scan.rejected ?? null,
    duplicateOffers: scan.duplicates ?? null,
    partial: true,
    scope: 'partial_offer_inventory',
    uniqueMiners: discovery.uniqueMiners,
    minersWithOffers: scan.status !== 'available'
      ? null : new Set(
      miners.filter(m => m.verifiedOfferCount > 0)
        .map(m => m.account)
    ).size,
    totalIndexedOffers: scan.totalIndexedOffers,
    sampledOffers: scan.status === 'available'
      ? scan.sampledRows : null,
    verifiedOffers: scan.verifiedOffers,
    paymentReady: false,
    checkedAt: new Date().toISOString(),
    miners,
  };
}
