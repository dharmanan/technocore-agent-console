import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decodeAddress } from '@polkadot/util-crypto';
import { createSignedSession } from './signed-session.mjs';
import { installSdkHttpBoundary, endpointOrigin }
  from '../miner-network.mjs';

const accountKey = value =>
  Buffer.from(decodeAddress(value)).toString('hex');

const hashKey = value => {
  if (typeof value !== 'string' ||
      !/^(0x)?[a-f0-9]{64}$/i.test(value)) {
    throw Error('Invalid model hash');
  }

  return value.replace(/^0x/i, '').toLowerCase();
};

async function main() {
  const input = JSON.parse(process.argv[2] ?? '{}');

  const wallet = input.wallet;
  const miner = input.miner;
  const endpoint = input.endpoint;
  const modelHash = hashKey(input.modelHash);
  const enclaveKey = hashKey(input.enclaveKey);
  const identityHash = hashKey(input.identityHash);
  const precision = input.precision;
  const escrowRaw = input.escrowRaw;

  accountKey(wallet);
  accountKey(miner);

  if (endpointOrigin(endpoint) !== endpoint ||
      typeof endpoint !== 'string' ||
      !Number.isSafeInteger(precision) ||
      precision < 0 ||
      typeof escrowRaw !== 'string' ||
      !/^[1-9][0-9]{0,38}$/.test(escrowRaw)) {
    throw Error('Invalid selected offer');
  }

  const dir = await mkdtemp(join(tmpdir(), 'flop-quote-'));

  try {
    const worker = createSignedSession({
      args: {
        wallet,
        miner,
        endpoint,
        model: typeof input.model === 'string'
          ? input.model : undefined,
        selectedEnclaveKey: enclaveKey,
        selectedIdentityHash: identityHash,
        selectedOfferRow: input.signedOfferRow,
        selectedOfferSource: input.offerSource,
        requestedEscrow: escrowRaw,
        exactEscrow: false,
        webQuote: true,
        duration: 600,
      },
      mode: 'discover',
      dir,
      approvedToPay: false,
    });

    installSdkHttpBoundary(worker.fetch);

    const { code, result } = await worker.run();
    const p = result.plan;

    if (code !== 0 || result.ok !== true || !p) {
      return {
        ok: false,
        status: 'quote_unavailable',
        message: result.message,
        coverage: result.coverage?.targetOutcomes,
        offerOutcomes: result.coverage?.offerOutcomes,
        diagnostics: Array.isArray(result.skipped)
          ? result.skipped.slice(0, 3).map(
              v => String(v).slice(0, 300)
            )
          : [],
        no_payment: true,
        paymentReady: false,
      };
    }

    if (
      accountKey(p.miner) !== accountKey(miner) ||
      p.endpoint !== endpoint ||
      hashKey(p.enclaveKey) !== enclaveKey ||
      hashKey(p.identityHash) !== identityHash ||
      hashKey(p.modelHash) !== modelHash ||
      p.precision !== precision ||
      typeof p.escrowRaw !== 'string' ||
      !/^[1-9][0-9]{0,38}$/.test(p.escrowRaw) ||
      (input.model && p.model !== input.model)
    ) {
      return {
        ok: false,
        status: 'selected_offer_changed',
        no_payment: true,
        paymentReady: false,
      };
    }

    if (
      !p.signedOffer?.offer ||
      typeof p.signedOffer.minerSignature !== 'string' ||
      !/^0x[0-9a-f]{128}$/i.test(
        p.signedOffer.minerSignature
      ) ||
      !/^[0-9a-f]{64}$/i.test(p.fingerprint) ||
      String(p.signedOffer.offer.nonce) !== String(p.nonce) ||
      String(p.signedOffer.offer.expiry) !== String(p.expiry) ||
      String(p.signedOffer.offer.maxDuration) !==
        String(p.durationBlocks) ||
      String(p.signedOffer.offer.minEscrow) !==
        String(p.minEscrowRaw)
    ) {
      throw Error('Selected signed offer contract invalid');
    }

    // Price the same identity at quote completion, independently of the UI cache.
    let pricing = null;
    try {
      const response = await worker.fetch('https://gateway.testnet.flop.network/v1/models', {
        signal: AbortSignal.timeout(8000)
      });
      if (!response.ok) throw Error('Catalog unavailable');
      const catalog = await response.json();
      const now = Date.now();
      const prices = (Array.isArray(catalog.data) ? catalog.data : []).flatMap(row => {
        const info = row?.['x-flop'];
        if (row?.id !== p.model || info?.model_hash?.toLowerCase() !== p.modelHash.toLowerCase() ||
            info.precision !== p.precision || !Array.isArray(info.price_sources)) return [];
        return info.price_sources.filter(source => {
          try {
            return accountKey(source.miner_address) === accountKey(p.miner) &&
              typeof source.flop_per_gn === 'string' &&
              /^(0|[1-9][0-9]{0,20})(\.[0-9]{1,18})?$/.test(source.flop_per_gn) &&
              Date.parse(source.effective_at) <= now &&
              Date.parse(source.expires_at) > now;
          } catch { return false; }
        });
      });
      if (prices.length === 1) pricing = {
        flopPerGn: prices[0].flop_per_gn, expiresAt: prices[0].expires_at
      };
    } catch { /* Missing price keeps the quote non-payable. */ }
    return {
      ok: true,
      pricing,
      status: 'quote_verified',
      wallet,
      miner: p.miner,
      endpoint: p.endpoint,
      model: p.model,
      modelHash: p.modelHash,
      enclaveKey: p.enclaveKey,
      identityHash: p.identityHash,
      precision: p.precision,
      escrowRaw: p.escrowRaw,
      balanceRaw: result.balanceRaw,
      spendableRaw: result.spendableRaw,
      normalTotalRaw: result.normalTotalRaw,
      openingFeeRaw: p.fees.open,
      missingNormalBalanceRaw:
        result.missingNormalBalanceRaw,
      normalAffordable: result.normalAffordable,
      capacityStatus:
        ['available', 'unavailable', 'unverified']
          .includes(result.capacityStatus)
          ? result.capacityStatus
          : 'unverified',
      economicStatus:
        p.livePricing?.economicStatus ?? 'operator-unverified',
      operatorPricing: {
        signedMinimumRaw:
          p.livePricing?.signedMinimumRaw ?? null,
        operatorMinimumRaw:
          p.livePricing?.minimum ?? null,
        updatedAt:
          p.livePricing?.updatedAt ?? null
      },
      fees: p.fees,
      feeCapRaw: p.feeCapRaw,
      maximumSpendRaw: String(
        BigInt(p.escrowRaw) + BigInt(p.feeCapRaw)
      ),
      selectedOffer: {
        signedOffer: p.signedOffer,
        fingerprint: p.fingerprint,
        nonce: p.nonce,
        expiryBlock: p.expiry,
        durationBlocks: p.durationBlocks,
        minEscrowRaw: p.minEscrowRaw,
        indexer: p.indexer,
      },
      plan: p,
      finalizedBlock: result.finalizedBlock,
      expiryBlock: p.expiry,
      durationSeconds: result.durationSeconds,
      checkedAt: new Date().toISOString(),
      no_payment: true,
      paymentReady: false,
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

try {
  const result = await main();
  console.log(JSON.stringify(result));
} catch {
  console.log(JSON.stringify({
    ok: false,
    status: 'quote_worker_failed',
    no_payment: true,
    paymentReady: false,
  }));
  process.exitCode = 1;
}
