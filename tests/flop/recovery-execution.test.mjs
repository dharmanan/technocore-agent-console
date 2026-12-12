import test from 'node:test';
import assert from 'node:assert/strict';
import { createWallet } from '../../lib/flop/wallet/keystore.ts';
import { saveRecovery, listRecoverySubmissions } from '../../lib/flop/inference/recovery-storage.ts';
import { setBrowserChainForTests, executeChannelRecoveryForTest } from '../../lib/flop/inference/browser-chain.ts';

test('synthetic recovery needs separate approval, reserves its fee and verifies a finalized matching event',async t=>{
  const oldEnv=process.env.NODE_ENV,oldWindow=globalThis.window,oldNav=Object.getOwnPropertyDescriptor(globalThis,'navigator');
  process.env.NODE_ENV='test';const records=new Map();
  globalThis.window={localStorage:{get length(){return records.size},key:i=>[...records.keys()][i]??null,getItem:k=>records.get(k)??null,setItem:(k,v)=>records.set(k,String(v))}};
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{locks:{request:async (_key,fn)=>fn()}}});
  t.after(()=>{setBrowserChainForTests();if(oldEnv===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=oldEnv;if(oldWindow===undefined)delete globalThis.window;else globalThis.window=oldWindow;if(oldNav)Object.defineProperty(globalThis,'navigator',oldNav);else delete globalThis.navigator;});
  const password='synthetic-password',generated=await createWallet(password),wallet={address:generated.address,type:generated.type,keystore:generated.keystore};
  const channel='0x'+'aa'.repeat(32),head='0x'+'bb'.repeat(32),txHash='0x'+'cc'.repeat(32),genesis='0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800';
  await saveRecovery(wallet.address,channel,'prepared',password,{wallet:wallet.address,channelId:channel,genesisHash:genesis});
  let submitted=0,verified=false;
  const tx=()=>({method:{toHex:()=> '0x0102'},paymentInfo:async()=>({partialFee:'23'}),hash:{toHex:()=>txHash},signAsync:async(pair,_opts)=>{const message=new TextEncoder().encode('synthetic recovery only');verified=pair.verify(message,pair.sign(message),pair.publicKey);},send:async(callback)=>{
      const pending=await listRecoverySubmissions(
        wallet.address,channel,password
      );
      assert.equal(pending.length,1);
      assert.equal(pending[0].txHash,txHash);
      assert.equal(pending[0].action,'timeout');
      assert.equal(pending[0].finalized,false);
      submitted++;queueMicrotask(()=>callback({status:{isFinalized:true},txHash:{toHex:()=>txHash},events:[{event:{section:'system',method:'ExtrinsicSuccess'}},{event:{section:'computeChannel',method:'TimedOutRefunded',data:{toHuman:()=>({channelId:channel})}}}]}));return ()=>{};}});
  const api={genesisHash:{toHex:()=>genesis},rpc:{system:{health:async()=>({isSyncing:{isFalse:true}})},chain:{getFinalizedHead:async()=>({toHex:()=>head}),getHeader:async()=>({hash:{toHex:()=>head},number:111})}},at:async()=>({query:{computeChannel:{channels:async()=>({isSome:true,unwrap:()=>({agent:wallet.address,state:{type:'Open'},openedAt:10,sla:{maxDuration:100}})})}}}),query:{system:{account:async()=>({data:{free:'1000',frozen:'0'}})}},consts:{balances:{existentialDeposit:10}},tx:{computeChannel:{timeout:tx}}};
  setBrowserChainForTests(api);
  const input={wallet,password,channelId:channel,action:'timeout',approvalId:'a'.repeat(32),approvedCapRaw:'30',expectedCallHex:'0x0102',confirmed:true};
  await assert.rejects(executeChannelRecoveryForTest(api,{...input,confirmed:false}),/RECOVERY_APPROVAL_REQUIRED/);
  await assert.rejects(executeChannelRecoveryForTest(api,{...input,expectedCallHex:'0x0103'}),/RECOVERY_APPROVAL_MISMATCH/);
  assert.equal(submitted,0);
  const result=await executeChannelRecoveryForTest(api,input);
  assert.equal(result.finalized,true);assert.equal(result.txHash,txHash);assert.equal(verified,true);assert.equal(submitted,1);

  const history=await listRecoverySubmissions(
    wallet.address,channel,password
  );

  assert.equal(history.length,1);
  assert.equal(history[0].txHash,txHash);
  assert.equal(history[0].action,'timeout');
  assert.equal(history[0].finalized,true);
  assert.equal(history[0].feeRaw,'23');
  await assert.rejects(executeChannelRecoveryForTest(api,input),/RECOVERY_APPROVAL_ALREADY_USED/);
  await assert.rejects(
    executeChannelRecoveryForTest(
      api,
      {...input,approvalId:'b'.repeat(32)}
    ),
    /RECOVERY_PREVIOUS_SUBMISSION_UNRESOLVED/
  );
  assert.equal(submitted,1);

  process.env.NODE_ENV='production';
  await assert.rejects(executeChannelRecoveryForTest(api,input),/RECOVERY_PAYMENT_DISABLED/);
  process.env.NODE_ENV='test';
});
