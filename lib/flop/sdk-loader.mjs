import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertSdkArtifact } from './signed-dependencies.mjs';

const require = createRequire(join(process.cwd(), 'package.json'));

let loading;

async function initialize() {
  const root = join(
    dirname(require.resolve('@flop-labs/sdk')),
    '..',
    '..'
  );

  assertSdkArtifact(root);

  const nativeImport = new Function('specifier', 'return import(specifier)');

  const load = (file) =>
    nativeImport(pathToFileURL(join(root, 'dist', file)).href);

  const [admission, crypto, row, offers] = await Promise.all([
    load('miner-admission.js'),
    load('compute-channel/crypto.js'),
    load('compute-channel/offer-row.js'),
    load('compute-channel/offers.js'),
  ]);

  const sdk = await load('index.js');
  const chain = await load('compute-channel/chain.js');
  const feeGuard = await load('compute-channel/fee-guard.js');

  if (typeof feeGuard.defaultMaxFeeMultiplierRaw !== 'function') {
    throw Error('SDK fee guard interface missing');
  }

  if (typeof chain.offerOpenCall !== 'function') {
    throw Error('SDK offer opening interface missing');
  }

  const faucet = await load('faucet.js');

  if (
    typeof faucet.claimTestnetAgentFunds !== 'function' ||
    typeof faucet.d10AgentClaimMessage !== 'function' ||
    typeof faucet.getFaucetChainInfo !== 'function' ||
    faucet.D10_FAUCET_GENESIS_HASH !==
      '0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800'
  ) {
    throw new Error('SDK faucet interfaces invalid');
  }


  if (
    typeof admission.verifyMinerEndpointAd !== 'function' ||
    typeof crypto.verify !== 'function' ||
    typeof crypto.ready !== 'function' ||
    typeof row.offerFromRow !== 'function' ||
    typeof offers.sessionOfferMessage !== 'function'
  ) {
    throw new Error('SDK verification interfaces missing');
  }

  await crypto.ready();

  return {
    ...sdk,
    offerOpenCall: chain.offerOpenCall,
    defaultMaxFeeMultiplierRaw: feeGuard.defaultMaxFeeMultiplierRaw,
    claimTestnetAgentFunds: faucet.claimTestnetAgentFunds,
    d10AgentClaimMessage: faucet.d10AgentClaimMessage,
    getFaucetChainInfo: faucet.getFaucetChainInfo,
    verifyMinerEndpointAd: admission.verifyMinerEndpointAd,
    modelIdentityHash: admission.modelIdentityHash,
    verify: crypto.verify,
    offerFromRow: row.offerFromRow,
    sessionOfferMessage: offers.sessionOfferMessage,
  };
}

export function loadVerifiedSdk() {
  if (!loading) {
    loading = initialize().catch(error => {
      loading = undefined;
      throw error;
    });
  }

  return loading;
}
