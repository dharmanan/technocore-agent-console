import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './v2-mock-fixture.mjs';
test('V2 mocked discovery picks signed miner offer', async t => {
  const f=fixture(t);
  const result=await f.worker('discover').run();
  assert.equal(result.code,0,result.result.message);
  assert.equal(result.result.ok,true,JSON.stringify(result.result));
});

async function scenario(t, tamper=false) {
  const { setMockAdaptersForTests } = await import('../../lib/flop/v2/session-registry.mjs');
  const { runBrowserInferenceSession, assertEvidenceCryptography } = await import('../../lib/flop/inference/browser-session.ts');
  const { setBrowserChainForTests } = await import('../../lib/flop/inference/browser-chain.ts');
  const { loadVerifiedSdk } = await import('../../lib/flop/sdk-loader.mjs');
  const { signatureVerify } = await import('@polkadot/util-crypto');
  const { readRecovery } = await import('../../lib/flop/inference/recovery-storage.ts');
  const { POST, GET, DELETE } = await import('../../app/api/flop/inference/session/route.ts');
  const { createHash } = await import('node:crypto');
  const { u8aToHex, hexToU8a } = await import('@polkadot/util');
  const oldEnv=process.env.NODE_ENV, oldFetch=globalThis.fetch, oldWindow=globalThis.window;
  const oldNavigator=Object.getOwnPropertyDescriptor(globalThis,'navigator');
  process.env.NODE_ENV='test';
  const values=new Map();
  const storage={getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,String(v)),removeItem:k=>values.delete(k),key:i=>[...values.keys()][i]??null,get length(){return values.size;}};
  globalThis.window={localStorage:storage};
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{locks:{request:async (_name,fn)=>fn()}}});
  t.after(()=>{setMockAdaptersForTests(null);setBrowserChainForTests();if(oldEnv===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=oldEnv;globalThis.fetch=oldFetch;if(oldWindow===undefined)delete globalThis.window;else globalThis.window=oldWindow;if(oldNavigator)Object.defineProperty(globalThis,'navigator',oldNavigator);else delete globalThis.navigator;});
  const f=fixture(t);
  const selected=await f.worker('discover').run();
  assert.equal(selected.result.ok,true,JSON.stringify(selected.result));
  const plan=selected.result.plan, identity=plan.modelIdentity;
  const prompt='Synthetic mock inference prompt', password='synthetic-password';
  const wallet={address:f.pair.address,type:'sr25519',keystore:f.pair.toJson(password)};
  const now=Date.now(), hash=n=>'0x'+n.repeat(64);
  const realSdk=await loadVerifiedSdk();
  const signedOffer=f.sdk.offerFromRow(plan.signedOffer);
  if(signedOffer.offer.forward===null)signedOffer.offer.forward=undefined;
  const offerHash='0x'+createHash('sha256').update(realSdk.sessionOfferMessage(Buffer.from('918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800','hex'),signedOffer.offer)).digest('hex');
  const approval={approvalId:hash('a'),genesisHash:'0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800',wallet:wallet.address,miner:plan.miner,modelHash:plan.modelHash,precision:plan.precision,measuredRoot:identity.measuredRoot,decodePolicyHash:identity.decodePolicyHash,enclaveKey:plan.enclaveKey,identityHash:plan.identityHash,escrowRaw:plan.escrowRaw,approvedMaxRaw:String(BigInt(plan.escrowRaw)+BigInt(plan.feeCapRaw)),approvedMultiplierRaw:'50000000000000000000',endpoint:new URL(plan.endpoint).href,model:plan.model,registryModel:identity.registryModel,registryVersion:identity.registryVersion,promptHash:'0x'+createHash('sha256').update(prompt).digest('hex'),maxTokens:64,maxDurationSeconds:1200,maxDurationBlocksRaw:plan.durationBlocks,pricePerGnRaw:'10',offerNonceRaw:plan.nonce,offerMessageHash:offerHash,offerExpiryBlockRaw:plan.expiry,pricingExpiresAtMs:now+60000,approvedAtMs:now-1000,expiresAtMs:now+30000};
  const requestBodies=[];
  globalThis.fetch=async (_url,options)=>{
    if(options.body)requestBodies.push(options.body);
    const req=new Request('https://console.example/api/flop/inference/session',{...options,headers:{...options.headers,origin:'https://console.example'}});
    const response=await (options.method==='POST'?POST(req):options.method==='DELETE'?DELETE(req):GET(req));
    if(tamper && options.method!=='POST' && options.method!=='DELETE' && response.ok){
      const data=await response.clone().json();
      if(data.evidenceRequest){data.evidenceRequest.evidence.receipt.output='0x00';return Response.json(data);}
    }
    return response;
  };
  setMockAdaptersForTests({sdkFactory:async()=>f.sdk,http:f.http,now:()=>f.control.clock});
  const head=hash('3');
  const codec=value=>({toHex:()=>typeof value==='string'?value:u8aToHex(value),toString:()=>String(value)});
  const browserApi={genesisHash:{toHex:()=>approval.genesisHash},runtimeVersion:{specVersion:1,transactionVersion:1},extrinsicVersion:4,
    registry:{
      signedExtensions:f.control.signingRegistry.signedExtensions,
      createType:(kind,value,options)=>{
      if(kind==='Call'){
        const opened=f.control.lastOpen;
        return {toHex:()=> '0x0102',section:'computeChannel',method:'openChannelWithProfiledOffer',args:[codec('0x0102'),codec(opened.minerSignature),codec(opened.measuredRoot),codec(opened.decodePolicyHash),codec(opened.agentKey),codec(opened.escrow),codec(opened.agentSignature),codec('Standard'),codec('1')]};
      }
      if(kind==='ExtrinsicEra')return {isMortalEra:true,asMortalEra:{birth:()=>90,death:()=>200}};
      if(kind==='ExtrinsicPayload')
        return f.control.signingRegistry.createType(
          kind,value,options
        );
      return codec('0x0102');
    }},
    rpc:{system:{health:async()=>({isSyncing:{isFalse:true}}),accountNextIndex:async()=>3},chain:{getHeader:async()=>({hash:{toHex:()=>head},number:100}),getFinalizedHead:async()=>({toHex:()=>head}),getBlockHash:async()=>({toHex:()=>head})}},
    at:async()=>({query:{computeChannel:{channels:async()=>({isSome:false}),usedOfferNonces:async()=>({isSome:false})}}}),
    query:{system:{account:async()=>f.account},transactionPayment:{nextFeeMultiplier:async()=> '1750000000000000000'}},
    consts:{balances:{existentialDeposit:'10000000000000000'}},tx:()=>({paymentInfo:async()=>({partialFee:'20000000000000000'})})};
  setBrowserChainForTests(browserApi);
  f.control.beforeMockAck=async()=>{
    const evidence=await readRecovery(wallet.address,f.channel,'verified',password);
    assert.equal(evidence.reply,'verified reply');
    assert.equal(evidence.prompt,prompt);
    assert.equal([...values.values()].some(value=>value.includes(prompt)),false);
    assert.equal(evidence.claim.channelId,f.channel);
    const prepared=await readRecovery(wallet.address,f.channel,'prepared',password);
    const {receipt,claim}=evidence, cc=realSdk.computeChannel;
    assert.equal(cc.verifyEnclaveLeaf(hexToU8a(approval.enclaveKey),receipt.leafVersion,hexToU8a(f.channel),receipt.turnIndex,hexToU8a(receipt.hIn),hexToU8a(receipt.hOut),BigInt(receipt.gN),hexToU8a(receipt.decodePolicyHash),BigInt(receipt.minerRecvMs),BigInt(receipt.minerDoneMs),BigInt(receipt.latencyMs),hexToU8a(receipt.enclaveSig)),true);
    assert.equal(cc.verifyReceipt(hexToU8a(prepared.agentKey),hexToU8a(f.channel),hexToU8a(claim.finalRoot),BigInt(claim.aggregateGn),BigInt(claim.payable),hexToU8a(claim.agentReceiptSig)),true);
    const changed=structuredClone(evidence);changed.receipt.output='0x00';
    await assert.rejects(assertEvidenceCryptography(approval,plan,prompt,prepared,changed),/EVIDENCE_OUTPUT_MISMATCH/);
    const forged=structuredClone(evidence);forged.claim.agentReceiptSig='0x'+'00'.repeat(64);
    await assert.rejects(assertEvidenceCryptography(approval,plan,prompt,prepared,forged),/EVIDENCE_CLAIM_SIGNATURE_INVALID/);
    await assert.rejects(assertEvidenceCryptography(approval,plan,'changed prompt',prepared,evidence),/EVIDENCE_PROMPT_MISMATCH/);
  };
  if (tamper) {
    await assert.rejects(runBrowserInferenceSession({approval,plan,signedOffer,prompt,password,wallet}),/EVIDENCE_OUTPUT_MISMATCH/);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(f.control.ackCalls??0,0);
    assert.equal(await readRecovery(wallet.address,f.channel,'verified',password),null);
    return;
  }
  const result=await runBrowserInferenceSession({approval,plan,signedOffer,prompt,password,wallet});
  assert.equal(result.reply,'verified reply');
  assert.equal(result.channel,f.channel);
  const terminal=await readRecovery(wallet.address,f.channel,'terminal',password);
  assert.equal(terminal.settleTx,hash('1'));
  assert.equal(terminal.chainVerified,false);
  assert.equal(terminal.voucherVerified,false);
  const {assertExternalSignature}=await import(
    '../../lib/flop/v2/external-signature-verifier.mjs'
  );

  assert.equal(
    await assertExternalSignature(
      f.control.signingRegistry,
      wallet.address,
      f.control.signingPayload,
      f.control.lastSignature.signature
    ),
    true
  );
  const prepared=await readRecovery(wallet.address,f.channel,'prepared',password);
  assert.equal(prepared.approvalId,approval.approvalId);
  assert.equal(f.control.openCalls,1);
  assert.equal(f.control.ackCalls,1);
  assert.equal(requestBodies.join('').includes(password),false);
  assert.equal(requestBodies.join('').includes(JSON.stringify(wallet.keystore)),false);
}

test('synthetic selected offer flows through browser, HTTP, V2 SDK runner and verified mock reply', t => scenario(t));
test('tampered receipt is rejected before encrypted evidence and ACK', t => scenario(t,true));
