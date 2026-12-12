import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeAddress } from '@polkadot/util-crypto';
import { verifyChannelVoucher } from '../../lib/flop/inference/browser-chain.ts';
const wallet=encodeAddress(new Uint8Array(32).fill(1),42), other=encodeAddress(new Uint8Array(32).fill(2),42),channel='0x'+'aa'.repeat(32),hash='0x'+'bb'.repeat(32),tx='0x'+'cc'.repeat(32),genesis='0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800',voucher='0x9eeb574d95c5fec6786b691f65a4b78ca519c5241883113a15418f44f7f076ee';
const event=(section,method,data,index=1)=>({phase:{isApplyExtrinsic:true,asApplyExtrinsic:{toNumber:()=>index}},event:{section,method,data:{toHuman:()=>data}}});
function fixture(){const state={owner:wallet,closed:true,finalBlock:500001,events:[event('system','ExtrinsicSuccess',{}),event('computeChannel','Settled',{channelId:channel}),event('assets','Issued',{owner:wallet,assetId:voucher,amount:'1,000'}),event('ledger','Issued',{beneficiary:wallet,instrument:voucher,units:'1,000'})]};const api={genesisHash:{toHex:()=>genesis},rpc:{system:{health:async()=>({isSyncing:{isFalse:true}})},chain:{getFinalizedHead:async()=>({toHex:()=>hash}),getHeader:async()=>({hash:{toHex:()=>hash},number:state.finalBlock}),getBlockHash:async()=>({toHex:()=>hash}),getBlock:async()=>({block:{extrinsics:[{hash:{toHex:()=> '0x'+'dd'.repeat(32)},method:{section:'other'}},{hash:{toHex:()=>tx},method:{section:'computeChannel',method:'settle'}}]}})}},at:async()=>({query:{computeChannel:{channels:async()=>({isSome:true,unwrap:()=>({agent:state.owner,state:{type:state.closed?'Closed':'Open'}})})},system:{events:async()=>state.events}}})};return {state,api};}
test('voucher requires matching issuance events and the exact finalized settlement',async()=>{const {api}=fixture();const result=await verifyChannelVoucher(api,wallet,channel,tx,500001);assert.equal(result.verified,true);assert.equal(result.amountRaw,'1000')});
test('missing, ambiguous, foreign or mismatched issuance is never verified',async()=>{for(const change of [s=>s.events.pop(),s=>s.events.push(s.events.at(-1)),s=>s.events[3]=event('ledger','Issued',{beneficiary:wallet,instrument:voucher,units:'999'}),s=>s.events[1]=event('computeChannel','Settled',{channelId:'0x'+'ee'.repeat(32)}),s=>s.owner=other,s=>s.closed=false]){const {api,state}=fixture();change(state);assert.equal((await verifyChannelVoucher(api,wallet,channel,tx,500001)).verified,false)}});
test('unfinalized and pre-voucher blocks are rejected',async()=>{const {api,state}=fixture();state.finalBlock=500000;await assert.rejects(verifyChannelVoucher(api,wallet,channel,tx,500001),/VOUCHER_BLOCK_NOT_FINALIZED/);await assert.rejects(verifyChannelVoucher(api,wallet,channel,tx,1),/INVALID_VOUCHER_QUERY/)});


test('settlement remains verified when voucher events are missing', async () => {
  const {api,state}=fixture();
  state.events.pop();

  const result=await verifyChannelVoucher(
    api,wallet,channel,tx,500001
  );

  assert.equal(result.chainVerified,true);
  assert.equal(result.verified,false);
});

test('failed settlement is never verified', async () => {
  const {api,state}=fixture();

  state.events.push(
    event('system','ExtrinsicFailed',{})
  );

  const result=await verifyChannelVoucher(
    api,wallet,channel,tx,500001
  );

  assert.equal(result.chainVerified,false);
  assert.equal(result.verified,false);
});
