import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { encodeAddress, signatureVerify } from '@polkadot/util-crypto';
import { u8aToHex } from '@polkadot/util';
import { loadVerifiedSdk } from '../../lib/flop/sdk-loader.mjs';
import { createWallet } from '../../lib/flop/wallet/keystore.ts';
import { setBrowserChainForTests } from '../../lib/flop/inference/browser-chain.ts';
import { prepareBrowserOpeningSignature } from '../../lib/flop/inference/browser-opening-signer.ts';
import { readRecovery } from '../../lib/flop/inference/recovery-storage.ts';

test('browser signer validates real synthetic SDK signatures and persists encrypted recovery before signing', async t=>{
  const oldEnv=process.env.NODE_ENV, oldWindow=globalThis.window, oldNav=Object.getOwnPropertyDescriptor(globalThis,'navigator');
  process.env.NODE_ENV='test';
  const records=new Map(), storage={getItem:k=>records.get(k)??null,setItem:(k,v)=>records.set(k,String(v)),removeItem:k=>records.delete(k),key:i=>[...records.keys()][i]??null,get length(){return records.size;}};
  globalThis.window={localStorage:storage};
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{locks:{request:async (_key,fn)=>fn()}}});
  t.after(()=>{setBrowserChainForTests();if(oldEnv===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=oldEnv;if(oldWindow===undefined)delete globalThis.window;else globalThis.window=oldWindow;if(oldNav)Object.defineProperty(globalThis,'navigator',oldNav);else delete globalThis.navigator;});
  const sdk=await loadVerifiedSdk(), cc=sdk.computeChannel;
  const password='synthetic-password', generated=await createWallet(password);
  const wallet={address:generated.address,type:generated.type,keystore:generated.keystore};
  const bytes=n=>new Uint8Array(32).fill(n), hex=b=>'0x'+Buffer.from(b).toString('hex'), h=n=>'0x'+n.repeat(64);
  const genesis=Buffer.from('918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800','hex');
  const minerKey=cc.SessionKey.fromSeed(bytes(7)), agentKey=cc.SessionKey.fromSeed(bytes(8)), miner=encodeAddress(minerKey.publicKey,42);
  const offer={miner,modelHash:bytes(0xbb),precision:1,enclaveKey:bytes(0xee),minEscrow:500n,maxTurns:1,maxDuration:600n,reattestEvery:1,capacityHint:1,expiry:1000n,nonce:123n,feeProfile:1};
  const signed=cc.signSessionOffer(genesis,offer,minerKey);
  const accepted={agent:wallet.address,offer,measuredRoot:bytes(0xcc),decodePolicyHash:bytes(0xdd),agentKey:agentKey.publicKey,escrow:800n,settlementClass:'Standard'};
  const agentSig=cc.signOfferAcceptance(genesis,accepted,agentKey), now=Date.now();
  const approval={approvalId:h('a'),genesisHash:hex(genesis),wallet:wallet.address,miner,modelHash:hex(offer.modelHash),precision:1,measuredRoot:hex(accepted.measuredRoot),decodePolicyHash:hex(accepted.decodePolicyHash),enclaveKey:hex(offer.enclaveKey),identityHash:h('f'),escrowRaw:'800',approvedMaxRaw:'900',approvedMultiplierRaw:'50000000000000000000',endpoint:'https://miner.example/',model:'model',registryModel:'registry',registryVersion:'1',promptHash:h('9'),maxTokens:64,maxDurationSeconds:600,maxDurationBlocksRaw:'600',pricePerGnRaw:'10',offerNonceRaw:'123',offerMessageHash:'0x'+createHash('sha256').update(sdk.sessionOfferMessage(genesis,offer)).digest('hex'),offerExpiryBlockRaw:'1000',pricingExpiresAtMs:now+60000,approvedAtMs:now-1000,expiresAtMs:now+30000};
  const type=x=>({toHex:()=>typeof x==='string'?x:hex(x),toString:()=>String(x)});
  const args=[type('0x0102'),type(signed.minerSignature),type(accepted.measuredRoot),type(accepted.decodePolicyHash),type(agentKey.publicKey),type('800'),type(agentSig),type('Standard'),type('1')];
  const head=h('1'), message=new TextEncoder().encode('synthetic-only extrinsic payload');
  const call={toHex:()=> '0x1234',section:'computeChannel',method:'openChannelWithProfiledOffer',args};
  const api={genesisHash:{toHex:()=>hex(genesis)},runtimeVersion:{specVersion:1,transactionVersion:1},extrinsicVersion:4,
    registry:{signedExtensions:['CheckNonce'],createType:(kind)=>kind==='Call'?call:kind==='ExtrinsicEra'?{isMortalEra:true,asMortalEra:{birth:()=>100,death:()=>200}}:kind==='ExtrinsicPayload'?{sign:pair=>({signature:'0x01'+u8aToHex(pair.sign(message)).slice(2)})}:type('0x0102')},
    rpc:{system:{health:async()=>({isSyncing:{isFalse:true}}),accountNextIndex:async()=>3},chain:{getHeader:async()=>({hash:{toHex:()=>head},number:110}),getFinalizedHead:async()=>({toHex:()=>head}),getBlockHash:async()=>({toHex:()=>head})}},
    at:async()=>({query:{computeChannel:{channels:async()=>({isSome:false}),usedOfferNonces:async()=>({isSome:false})}}}),
    query:{system:{account:async()=>({data:{free:'1000',frozen:'0'}})},transactionPayment:{nextFeeMultiplier:async()=> '1000000000000000000'}},
    consts:{balances:{existentialDeposit:10}},tx:()=>({paymentInfo:async()=>({partialFee:'20'})})};
  setBrowserChainForTests(api);
  const payload={address:wallet.address,genesisHash:hex(genesis),method:'0x1234',specVersion:'1',transactionVersion:'1',tip:'0',signedExtensions:['CheckNonce'],version:4,era:'0x0500',blockHash:head,blockNumber:'100',nonce:'3'};
  await assert.rejects(prepareBrowserOpeningSignature(approval,{...payload,method:'0x4321'},signed,password,wallet),/OPEN_CALL_ENCODING_MISMATCH|SIGNER_CALL_CHANGED/);
  const result=await prepareBrowserOpeningSignature(approval,payload,signed,password,wallet);
  assert.equal(signatureVerify(message,result.signature,wallet.address).isValid,true);
  assert.equal(result.recoveryPersisted,true);
  const saved=await readRecovery(wallet.address,result.channelId,'prepared',password);
  assert.equal(saved.approvalId,approval.approvalId);
  assert.equal([...records.values()].some(value=>value.includes(approval.approvalId)),false);
  await assert.rejects(prepareBrowserOpeningSignature(approval,payload,signed,password,wallet),/EXISTING_CHANNEL_REQUIRES_REVIEW/);
});
