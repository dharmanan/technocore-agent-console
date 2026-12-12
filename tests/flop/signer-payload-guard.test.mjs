import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeAddress } from '@polkadot/util-crypto';
import { assertOpeningSignerPayload } from '../../lib/flop/inference/signer-payload-guard.ts';
const now=Date.now();
const hash=n=>'0x'+n.repeat(64);
const wallet=encodeAddress(new Uint8Array(32).fill(1),42);
const miner=encodeAddress(new Uint8Array(32).fill(2),42);
const genesis='0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800';
const approval={approvalId:hash('a'),genesisHash:genesis,wallet,miner,modelHash:hash('b'),precision:1,measuredRoot:hash('c'),decodePolicyHash:hash('d'),enclaveKey:hash('e'),identityHash:hash('f'),escrowRaw:'800',approvedMaxRaw:'900',approvedMultiplierRaw:'50000000000000000000',endpoint:'https://miner.example/',model:'model',registryModel:'registry',registryVersion:'1',promptHash:hash('9'),maxTokens:256,maxDurationSeconds:600,maxDurationBlocksRaw:'600',pricePerGnRaw:'10',offerNonceRaw:'123',offerMessageHash:hash('8'),offerExpiryBlockRaw:'2000000',pricingExpiresAtMs:now+60000,approvedAtMs:now-1000,expiresAtMs:now+30000};
const api={genesisHash:{toHex:()=>genesis},runtimeVersion:{specVersion:1,transactionVersion:1},registry:{signedExtensions:['CheckNonce']},extrinsicVersion:4};
const payload={address:wallet,genesisHash:genesis,method:'0x1234',specVersion:'1',transactionVersion:'1',tip:'0',signedExtensions:['CheckNonce'],version:4,era:'0x0500',blockHash:hash('1')};
test('approved signing payload remains read-only',()=>{assert.equal(assertOpeningSignerPayload(api,approval,payload,'0x1234').paymentReady,false)});
for (const [name,patch,error] of [
 ['wallet',{address:miner},'SIGNER_WALLET_MISMATCH'],
 ['genesis',{genesisHash:hash('2')},'SIGNER_GENESIS_MISMATCH'],
 ['call',{method:'0x4321'},'SIGNER_CALL_CHANGED'],
 ['runtime',{specVersion:'2'},'SIGNER_RUNTIME_MISMATCH'],
 ['transaction version',{transactionVersion:'2'},'SIGNER_RUNTIME_MISMATCH'],
 ['tip',{tip:'1'},'SIGNER_UNAPPROVED_TIP'],
 ['fee asset',{assetId:'0x01'},'SIGNER_UNAPPROVED_FEE_ASSET'],
 ['metadata mode',{mode:1},'SIGNER_UNSUPPORTED_METADATA_MODE'],
 ['metadata hash',{metadataHash:hash('3')},'SIGNER_UNAPPROVED_METADATA_HASH'],
 ['extensions',{signedExtensions:[]},'SIGNER_EXTENSIONS_MISMATCH'],
 ['extrinsic version',{version:5},'SIGNER_EXTRINSIC_VERSION_MISMATCH'],
 ['immortal era',{era:'0x00'},'SIGNER_MORTAL_ERA_REQUIRED'],
 ['block hash',{blockHash:'0x00'},'SIGNER_INVALID_BLOCK_HASH'],
]) test(`rejects changed ${name}`,()=>assert.throws(()=>assertOpeningSignerPayload(api,approval,{...payload,...patch},'0x1234'),new RegExp(error)));
