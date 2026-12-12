import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { Keyring } from '@polkadot/keyring';
import { TypeRegistry } from '@polkadot/types/create';
import { cryptoWaitReady, encodeAddress, decodeAddress } from '@polkadot/util-crypto';
import { u8aToHex } from '@polkadot/util';
import { loadVerifiedSdk } from '../../lib/flop/sdk-loader.mjs';
await cryptoWaitReady();
const realSdk = await loadVerifiedSdk();
const cc = realSdk.computeChannel;
import { createSignedSession, resolvePinnedIdentity, withCandidateDeadline, firstVerified } from '../../lib/flop/v2/signed-session.mjs';
import { INDEXERS, CATALOG, AD_PATH } from '../../lib/flop/miner-registry.mjs';
import guard from '../../lib/flop/v2/signed-guard.cjs';
import common from '../../lib/flop/common.cjs';
import observation from '../../lib/flop/v2/signed-observation.cjs';
import health from '../../lib/flop/v2/miner-health.cjs';
import policy from '../../lib/flop/v2/session-policy.cjs';

const hex = byte => '0x' + byte.repeat(64);
const bytes = value => Buffer.from(value.slice(2), 'hex');
const starter = '900000000000000000';
const regular = '3500000000000000000';
const minerKey=cc.SessionKey.fromSeed(bytes(hex('b'))), enclaveKey=cc.SessionKey.fromSeed(bytes(hex('c')));
const miner = encodeAddress(minerKey.publicKey,42), enclave = u8aToHex(enclaveKey.publicKey), modelHash = hex('d'), identityHash = hex('e');
const tx = hex('1'), endpoint = 'https://new-operator.example';
let fixtureNumber=0;
const model = 'qwen/test';

export function fixture(t) {
  const pair = new Keyring({type:'sr25519',ss58Format:42}).addFromSeed(new Uint8Array(32).fill(77 + fixtureNumber++));
  const addr=pair.address;
  const channel=u8aToHex(cc.channelIdV1(bytes(common.GENESIS),decodeAddress(addr),decodeAddress(miner),2n));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flop-offline-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'wallet.json'), JSON.stringify({ address: addr }), { mode: 0o600 });
  const issued = Date.now();
  const ad = { endpoint, account_id: u8aToHex(minerKey.publicKey), enclave_key: enclave, model_identity_hash: identityHash,
    issued_at_ms: issued, valid: true };
  const offer = (nonce, minEscrow, valid = true) => {
    const terms={miner,enclaveKey:bytes(enclave),modelHash:bytes(modelHash),precision:2,nonce:BigInt(nonce),expiry:1000n,
      minEscrow:BigInt(minEscrow),maxDuration:1200n,maxTurns:1,reattestEvery:1,capacityHint:1,feeProfile:1};
    const signature=cc.signSessionOffer(bytes(common.GENESIS),terms,minerKey).minerSignature;
    if (!valid) signature[0]^=1;
    return {endpoint,minerSignature:u8aToHex(signature),offer:{...guard.canonical(terms),forward:null}};
  };
  const rows = {
    invalid: offer(1, '1', false),
    starter: offer(2, starter),
    regular: offer(3, '3100000000000000000'),
    renewed: offer(4, starter),
  };
  const control = { rows: [rows.starter, rows.regular], refreshed: null, openCalls: 0,
    proofCalls: 0, walletUnlocks: 0, offerQueries: [], usedNonces: new Set(), requests: [], duringOpen: false, clock: issued, openFee: '0.02', block: 100 };
  const identity = { requestedSlug: model, registryModel: 'test', registryVersion: '1',
    modelHash: bytes(modelHash), measuredRoot: bytes(hex('1')), decodePolicyHash: bytes(hex('2')), precision: 2 };
  const account = { data: { free: 4n * common.UNIT, frozen: 0n } };
  control.registryReads = 0;
  control.sdkResolveCalls = 0;
  const some = value => ({ isSome: true, unwrap: () => value });
  const at = { query: {
    modelRegistry: {
      models: async hash => {
        control.registryReads++;
        assert.deepEqual(Buffer.from(hash), bytes(modelHash));
        return some({
          status: 'Verified',
          modelName: 'test',
          version: '1',
          supportedPrecisions: control.ambiguousRoot
            ? ['BF16', 'FP16'] : ['BF16']
        });
      },
      allowedDecodePolicies: async () => some(
        control.ambiguousPolicy
          ? [bytes(hex('2')), bytes(hex('3'))]
          : [bytes(hex('2'))]
      ),
      measuredRoots: async () => some(bytes(hex('1')))
    },
    hwCalibration: {
      benchmarkBurstCaps: async () => control.noCalibration ? { isNone: true, isSome: false } : some({ acceptedAt: 1 })
    },
    transactionPayment: { nextFeeMultiplier: async () => 1750000000000000000n },
    system: { account: async () => account },
    computeChannel: { usedOfferNonces: async (_miner, nonce) => ({ isNone: !new Set(control.usedNonces).has(String(nonce)) }) },
    minerStaking: { miners: async () => ({ isSome: true, unwrap: () => ({ isActive: true }) }) },
  }, consts: { balances: { existentialDeposit: common.parseFlop('0.01') },
    computeChannel: { maxSettlementTurns: 10 },
    hwCalibration: { calibrationLeaseBlocks: 10000 },
    babe: { expectedBlockTime: 1000 } } };
  const estimate = amount => () => ({ paymentInfo: async () => ({ partialFee: common.parseFlop(amount) }) });
  const signingRegistry = new TypeRegistry();
  signingRegistry.setSignedExtensions(['CheckNonce']);

  const signingPayload = {
    address:addr,
    genesisHash:common.GENESIS,
    method:'0x0102',
    specVersion:'1',
    transactionVersion:'1',
    tip:'0',
    signedExtensions:['CheckNonce'],
    version:4,
    era:'0x0500',
    blockHash:hex('3'),
    blockNumber:'100',
    nonce:'3'
  };

  control.signingRegistry=signingRegistry;
  control.signingPayload=signingPayload;

  let snapshotsAfterProof = 0;
  const api = { rpc: { chain: { getFinalizedHead: async () => {
    if (control.proofCalls && control.expireOnProof) control.block = 950;
    if (control.proofCalls === 1 && control.ageDuringScan && ++snapshotsAfterProof === 2) {
      control.clock += 61_000;
      control.block = 950;
    }
    return hex('3');
  }, getHeader: async () => ({ number: control.block }) },
  state: { getRuntimeVersion: async hash => {
    assert.equal(hash, hex('3'));
    return { specVersion: 1014047 };
  } } },
    at: async () => at, query: at.query, genesisHash: { toU8a: () => bytes(control.genesis ?? common.GENESIS) },
    registry: {
      signedExtensions: signingRegistry.signedExtensions,
      createType: (type,value,options) => {
      if(type==='ExtrinsicPayload')
        return signingRegistry.createType(type,value,options);
      assert.equal(type, 'BlockNumber');
      return BigInt(value);
    } },
    tx: { computeChannel: { openChannelWithProfiledOffer: () => ({ ...estimate(control.openFee)(), method: { toHex: () => '0x0102' } }), timeout: estimate('0.01'), finalize: estimate('0.03') } },
    disconnect: async () => { control.disconnects = (control.disconnects ?? 0) + 1; } };
  const decodeOffer = row => ({
    minerSignature: bytes(row.minerSignature),
    offer: { ...row.offer, enclaveKey: bytes(row.offer.enclaveKey), modelHash: bytes(row.offer.modelHash),
      ...Object.fromEntries(['nonce', 'expiry', 'minEscrow', 'maxDuration'].map(key => [key, BigInt(row.offer[key])])) },
  });
  const sdk = {
    FlopClient: { fromApiReadOnly: api => {
      if (control.runtimeError) throw control.runtimeError;
      return { api };
    } }, connectFlopApi: async () => api,
    getFlopNetworkProfile: () => ({ expectedGenesisHash: common.GENESIS }),
    decodeAddress, encodeAddress: address => encodeAddress(address,42),
    cryptoWaitReady: async () => {}, ready: async () => {},
    // The SDK returns a verified identity record.
    verifyMinerEndpointAd: ad => ad.valid === true ? { account_id: ad.account_id, endpoint: ad.endpoint,
      enclave_key: ad.enclave_key, model_identity_hash: ad.model_identity_hash } : null,
    modelIdentityHash: () => bytes(identityHash),
    sessionOfferMessage: realSdk.sessionOfferMessage,
    verify: realSdk.verify,
    offerFromRow: decodeOffer, newSessionOfferFeeProfile: async () => 1, channelIdV1: () => bytes(channel),
    readMinerCapacity: async (_api, _miner, hash) => {
      assert.equal(hash, hex('3'));
      control.capacityReads = (control.capacityReads ?? 0) + 1;
      if (control.capacityError) throw Error('Capacity RPC unavailable');
      if (control.capacityMissing) return undefined;
      if (control.capacityFull || control.capacityFullBeforeOpen)
        return { fits: false, reason: 'fully_reserved' };
      return { fits: true };
    },
    hasPendingCalibrationRecovery: async (calibration, account) =>
      calibration.recoveryRenewals ? (await calibration.recoveryRenewals(account)).isSome : false,
    listDirectSessionOffers: async () => {
      control.sdkListingCalls = (control.sdkListingCalls ?? 0) + 1;
      await control.onSdkListing?.();
      return { offers: control.refreshed ? [decodeOffer(control.refreshed)] : [] };
    },
    createDirectSessionRuntime: async ({ signer }) => {
      control.sdkRuntimeCalls = (control.sdkRuntimeCalls ?? 0) + 1;
      if (!signer.lock && !signer.signer) assert.throws(() => signer.sign(), /cannot sign/);
      return { maxDuration: 1200n, resolveIdentity: async () => {
        control.sdkResolveCalls++;
        return identity;
      }, minerCalibrated: async () => !control.noCalibration,
        chain: { forceOpen: assert.fail, openChannelWithOffer: async () => {
          if (signer.signer)
            control.lastSignature=await signer.signer.signPayload(
              structuredClone(signingPayload)
            );
          else signer.sign(Buffer.from('mock signing payload'));
          control.openCalls++;
          if (control.duringOpen) throw Error('submission outcome unknown');
          return { channelId: bytes(channel) };
        } } };
    },
    // Mirrors SDK 0.15.0: undefined for a malformed challenge, the falsy proof
    // result on failure, otherwise only { image, backend? }.
    verifySessionInfoEvidence: (evidence, expected) => {
      if (control.badProofContract) return { unexpected: true };
      if (!evidence || typeof evidence.challenge !== 'string' || !/^[0-9a-f]{64}$/.test(evidence.challenge)) return undefined;
      const verified = evidence.ok === true && expected.modelIdentity.backendModelName === 'backend-test' &&
        { image: { version: '0.15.0', revision: 'a1b2c3d' },
          ...(control.noBackend ? {} : { backend: { version: '1.0.0', revision: 'e4f5a6b', chat_profile: 'qwen3' } }) };
      return verified && { image: verified.image, ...(verified.backend ? { backend: verified.backend } : {}) };
    },
    fetchSessionInfoEvidence: async (origin, _expected, request, signal) => {
      control.proofCalls++;
      const response = await request(origin + '/session/info-proof', { method: 'POST', signal });
      assert.equal(response.status, 200);
      return response.json();
    },
    Keyring: class {
      addFromJson() { return { address: addr, decodePkcs8: () => { control.walletUnlocks++; }, lock: () => {}, sign: () => Buffer.alloc(64, 7) }; }
    },
    offerOpenCall: value => ['openChannelWithProfiledOffer',
      [value.offer, value.minerSignature, value.measuredRoot, value.decodePolicyHash,
        value.agentKey, value.escrow, value.agentSignature, 'Standard', 1]],
    runDirectSession: async (opts, rt) => {
      const [signed] = await rt.offers(identity);
      await assert.rejects(rt.chain.forceOpen(), /disabled/);
      const key=cc.SessionKey.fromSeed(bytes(hex('4')));
      const open = { agent: addr, offer: signed.offer, minerSignature: signed.minerSignature,
        measuredRoot: identity.measuredRoot, decodePolicyHash: identity.decodePolicyHash,
        agentKey: key.publicKey, escrow: opts.maxFlop, settlementClass:'Standard' };
      open.agentSignature=cc.signOfferAcceptance(bytes(common.GENESIS),open,key);
      control.lastOpen=open;
      const [method, call] = sdk.offerOpenCall(open);
      if (control.fillCapacityOnOpen)
        control.capacityFullBeforeOpen = true;
      await opts.beforeOpen(method, call);
      if (control.mutateCall) open.measuredRoot = bytes(hex('0'));
      await rt.chain.openChannelWithOffer(open);
      await assert.rejects(rt.chain.openChannelWithOffer(open), /repeated/);
      if (control.simulate503) {
        const response = await control.fetch(endpoint + '/session/open', { method: 'POST' });
        throw Error('/session/open -> ' + response.status);
      }
      const modelIdentity={...identity,backendModelName:'backend-test'};
      const transport={
        async serveTurn(input) {
          const now=BigInt(Date.now()), output=Buffer.from('verified reply'), hIn=cc.blake2_256(input);
          const hOut=cc.turnEvidenceHash(output,5n,2n,'stop',modelIdentity), gn=5n;
          const leaf=cc.transcriptLeafV2(bytes(channel),0,hIn,hOut,gn,identity.decodePolicyHash,now,now,0n);
          return {leafVersion:'V2',turnIndex:0,hIn,hOut,output,gN:gn,decodePolicyHash:identity.decodePolicyHash,
            promptTokens:5n,completionTokens:2n,finishReason:'stop',modelIdentity,
            minerRecvMs:now,minerDoneMs:now,latencyMs:0n,enclaveSig:enclaveKey.sign(leaf),runningRoot:new cc.MerkleAccumulator().push(leaf)};
        },
        async recordAck(){await control.beforeMockAck?.();control.ackCalls=(control.ackCalls??0)+1;},
        async recordCheckpoint() {},
      };
      const session=cc.ChannelSession.fromOpenChannel({chain:{},transport,enclaveKey:enclaveKey.publicKey,agentKey:key,
        measuredRoot:identity.measuredRoot,modelIdentity,basePerTurn:1n,maxUnackedGn:100n},
        {channelId:bytes(channel),decodePolicyHash:identity.decodePolicyHash,escrow:opts.maxFlop,pricePerGn:10n});
      await session.chatTurn({version:'flop.chat-turn.v1',model:opts.model,messages:[{role:'user',content:opts.prompt}],max_tokens:64},
        undefined, async receipt=>opts.onVerified(receipt,session.forceSettlement()));
      return { channelId: bytes(channel), settleTx: tx, settlement: { cooperative: true } };
    },
    decodeTextTurnOutput: value => value,
  };

  const http = {
    resolve: async () => [{ address: '8.8.8.8', family: 4 }],
    connect(url, _options, callback) {
      const req = new EventEmitter();
      req.end = () => {
        control.requests.push(url.href);
        const targeted = url.pathname === '/api/session-offers' && url.searchParams.has('miner');
        if (targeted) control.offerQueries.push({ indexerUrl: url.origin, miner: url.searchParams.get('miner'),
          minExpiry: url.searchParams.get('minExpiry'), cursor: url.searchParams.get('cursor') });
        if (control.hangProbe && [endpoint, 'https://slow-probe.example'].includes(url.origin) && url.pathname === AD_PATH) {
          const signal = _options.signal;
          const fail = () => req.emit('error', signal.reason);
          if (signal.aborted) queueMicrotask(fail);
          else signal.addEventListener('abort', fail, { once: true });
          return;
        }
        let data = { data: [] }, status = 200;
        if (url.href === CATALOG) data = { data: [{ id: model, 'x-flop': {
          model_hash: modelHash, precision: 2, backend_model_name: 'backend-test',
        } }] };
        else if (targeted) {
          const configured = control.targetResponses?.[url.origin];
          const response = typeof configured === 'function' ? configured(url) : configured;
          if (response instanceof Error) { queueMicrotask(() => req.emit('error', response)); return; }
          if (typeof response === 'number') status = response;
          else if (Array.isArray(response)) data = { data: response };
          else if (response) data = response;
          else if (control.targetedOnly && url.origin === 'https://live.138-201-203-184.sslip.io') data = { data: [rows.starter] };
        }
        else if (url.origin === INDEXERS[0] && url.pathname === '/api/session-offers') {
          if (control.thirdPage && url.searchParams.get('cursor') === 'next') {
            data = { data: [], next: '?cursor=third' };
          } else {
            data = url.searchParams.has('cursor') ? { data: control.rows } :
              { data: [rows.invalid], next: '?cursor=next' };
          }
        } else if (url.origin === control.extraIndexer && url.pathname === '/api/session-offers') data = { data: [rows.starter] };
        else if (url.origin === INDEXERS[1] && url.pathname === '/api/session-offers' && control.partial) status = 503;
        else if (url.href === common.TENSORMESH_URL) data = { network: 'testnet', data: [{ endpoint, miner }] };
        else if (url.href === common.MINERS_URL) data = { genesis: common.GENESIS, miners: [] };
        else if (url.href === common.LIVE_URL) data = { miners: [] };
        else if (url.origin === 'https://antju2.5-am.fr' && url.pathname === AD_PATH) data = { data: [] };
        else if (control.directoryOnly &&
          url.href === 'https://live.138-201-203-184.sslip.io/api/endpoint-ads') {
          data = { data: [{ ...ad, issued_at_ms: control.clock }] };
        }
        else if (url.href === control.adDirectory) data = { data: control.directoryAds ?? [ad] };
        else if (url.href === 'https://flopmesh.com/api/miner-endpoints' && control.flopMeshAds) {
          data = { ads: control.flopMeshAds(ad, control.clock) };
        }
        else if (url.origin === endpoint && url.pathname === AD_PATH) {
          status = control.adStatus ?? (control.directoryOnly ? 401 : 200);
          data = control.directAd ?? ad;
        }
        else if (url.origin === endpoint && url.pathname === '/session/info-proof') {
          data = { ok: !control.rejectProof && !control.invalidReadiness, challenge: 'ab'.repeat(32) };
          status = control.proofStatus ?? 200;
        }
        else if (url.origin === endpoint && url.pathname === '/session/open') status = 503;
        queueMicrotask(() => callback(Object.assign(Readable.from([Buffer.from(JSON.stringify(data))]),
          { statusCode: status, headers: {} })));
      };
      return req;
    },
  };
  const worker = (mode, args = {}) => {
    if (mode === 'pay' && !args.skipPermit) {
      const { plan, attemptId } = args;
      observation.privateWrite(dir,'session.json',{status:'running',plan:{...plan,wallet:addr,
        attemptId,journalVersion:4,channelDuration:1200}});
    }
    const w = createSignedSession({ args: { wallet: addr, duration: 1200, ...args },
      dir, mode, password: 'test-only', approvedToPay: true, sdkFactory: async () => sdk, http, now: () => control.clock,
      adDirectories: control.adDirectory ? [control.adDirectory] : [],
      extraIndexers: control.extraIndexer ? [control.extraIndexer] : [], selectionTiming: control.selectionTiming });
    control.fetch = w.fetch;
    return w;
  };
  return { dir, worker, control, rows, account, at, ad, sdk, http, pair, channel, api };
}
