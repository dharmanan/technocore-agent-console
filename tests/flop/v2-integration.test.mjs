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
    try {
    const evidence=await readRecovery(wallet.address,f.channel,'verified',password);
    assert.equal(evidence.reply,'verified reply');
    assert.equal(evidence.prompt,prompt);
    assert.equal([...values.values()].some(value=>value.includes(prompt)),false);
    assert.equal(evidence.claim.channelId,f.channel);
    const prepared=await readRecovery(wallet.address,f.channel,'prepared',password);
    const {receipt,claim}=evidence, cc=realSdk.computeChannel;

    const {buildVerifiedForceSettleArgs}=await import(
      '../../lib/flop/inference/recovery-claim.ts'
    );

    const args=await buildVerifiedForceSettleArgs(
      wallet.address,f.channel,password
    );

    assert.equal(args.length,7);
    assert.equal(u8aToHex(args[0]),claim.channelId);
    assert.equal(u8aToHex(args[1]),claim.finalRoot);
    assert.equal(args[2],BigInt(claim.aggregateGn));
    assert.equal(u8aToHex(args[3]),claim.claimedMeasuredRoot);
    assert.equal(u8aToHex(args[4]),claim.agentReceiptSig);
    assert.equal(args[5],null);
    assert.equal(args[6].length,1);

    const turn=args[6][0];
    const original=claim.verifiedTurns[0];

    assert.equal(turn.turn_index,original.turnIndex);
    assert.equal(turn.leaf_version,original.leafVersion);
    assert.equal(u8aToHex(turn.h_in),original.hIn);
    assert.equal(u8aToHex(turn.h_out),original.hOut);
    assert.equal(turn.g_n,BigInt(original.gN));
    assert.equal(u8aToHex(turn.enclave_sig),original.enclaveSig);

    const {quoteChannelRecovery,executeChannelRecoveryForTest}=
      await import('../../lib/flop/inference/browser-chain.ts');

    const recoveryCalls=[];
    let recoveryState='Open';
    let recoveryBlock=100;
    let eventChannel=f.channel;
    let includeSuccess=true;
    let recoveryFee='23';
    let pinnedPrice=approval.pricePerGnRaw;
    let pricePresent=true;
    let toplocPresent=true;

    const basePerTurn=1n;

    assert.equal(
      BigInt(claim.payable),
      basePerTurn +
        BigInt(claim.aggregateGn)*BigInt(pinnedPrice)
    );

    const recoveryTx=(action,...callArgs)=>({
      method:{toHex:()=>action==='forceSettle'?'0x0501':'0x0502'},
      paymentInfo:async()=>({partialFee:recoveryFee}),
      hash:codec(hash(action==='forceSettle'?'9':'8')),
      signAsync:async(pair,options)=>{
        assert.equal(pair.address,wallet.address);
        assert.equal(options.tip,0);
      },
      send:async(callback)=>{
        recoveryCalls.push({action,callArgs});

        const method=action==='forceSettle'
          ? 'SettlementPosted'
          : 'Settled';

        const events=[
          {event:{
            section:'computeChannel',
            method,
            data:{toHuman:()=>({channelId:eventChannel})}
          }}
        ];

        if(includeSuccess)events.push({
          event:{section:'system',method:'ExtrinsicSuccess'}
        });

        queueMicrotask(()=>callback({
          status:{isFinalized:true},
          txHash:codec(hash(action==='forceSettle'?'9':'8')),
          events
        }));

        return ()=>{};
      }
    });

    const recoveryApi={
      genesisHash:browserApi.genesisHash,
      rpc:{
        system:{
          health:async()=>({isSyncing:{isFalse:true}})
        },
        chain:{
          getFinalizedHead:async()=>codec(head),
          getHeader:async()=>({
            hash:codec(head),number:recoveryBlock
          })
        }
      },
      at:async()=>({
        consts:{
          computeChannel:{
            basePerTurn
          }
        },
        query:{
          computeChannel:{
            channelPricePerGn:async id=>{
              assert.equal(id,f.channel);
              return {
                isSome:pricePresent,
                unwrap:()=>pinnedPrice
              };
            },
            channelToplocEvidence:async id=>{
              assert.equal(id,f.channel);
              return {
                isSome:toplocPresent,
                unwrap:()=>({synthetic:true})
              };
            },
            channels:async()=>({
              isSome:true,
              unwrap:()=>({
                agent:wallet.address,
                state:{
                  type:recoveryState,
                  asSettling:{challengeEnd:200}
                },
                openedAt:50,
                sla:{maxDuration:1000}
              })
            })
          }
        }
      }),
      query:{
        system:{
          account:async()=>({
            data:{free:'1000000',frozen:'0'}
          })
        }
      },
      consts:{balances:{existentialDeposit:'10'}},
      tx:{
        computeChannel:{
          forceSettle:(...a)=>recoveryTx('forceSettle',...a),
          finalize:(...a)=>recoveryTx('finalize',...a)
        }
      }
    };

    setBrowserChainForTests(recoveryApi);

    try {
      const getQuote=()=>quoteChannelRecovery(
        recoveryApi,wallet.address,f.channel,
        'forceSettle',password
      );

      pricePresent=false;

      await assert.rejects(
        getQuote(),
        /RECOVERY_CHANNEL_PRICE_UNVERIFIED/
      );

      pricePresent=true;
      pinnedPrice=String(BigInt(approval.pricePerGnRaw)+1n);

      await assert.rejects(
        getQuote(),
        /RECOVERY_CHANNEL_PRICE_MISMATCH/
      );

      pinnedPrice=approval.pricePerGnRaw;
      toplocPresent=false;

      await assert.rejects(
        getQuote(),
        /RECOVERY_TOPLOC_EVIDENCE_MISSING/
      );

      toplocPresent=true;

      assert.equal(recoveryCalls.length,0);

      const quote=await getQuote();

      assert.equal(quote.callHex,'0x0501');
      assert.equal(quote.feeRaw,'23');
      assert.equal(quote.paymentReady,false);

      const recoveryInput={
        wallet,password,channelId:f.channel,
        action:'forceSettle',
        approvalId:'b'.repeat(32),
        approvedCapRaw:'50',
        expectedCallHex:quote.callHex,
        confirmed:true
      };

      await assert.rejects(
        executeChannelRecoveryForTest(
          recoveryApi,{...recoveryInput,confirmed:false}
        ),
        /RECOVERY_APPROVAL_REQUIRED/
      );

      await assert.rejects(
        executeChannelRecoveryForTest(
          recoveryApi,{...recoveryInput,approvedCapRaw:'22'}
        ),
        /RECOVERY_APPROVAL_MISMATCH/
      );

      assert.equal(recoveryCalls.length,0);

      const posted=await executeChannelRecoveryForTest(
        recoveryApi,recoveryInput
      );

      assert.equal(posted.finalized,true);
      assert.equal(posted.action,'forceSettle');
      assert.equal(recoveryCalls.length,1);

      assert.deepEqual(recoveryCalls[0].callArgs,args);

      await assert.rejects(
        executeChannelRecoveryForTest(
          recoveryApi,{
            ...recoveryInput,approvalId:'c'.repeat(32)
          }
        ),
        /RECOVERY_PREVIOUS_SUBMISSION_UNRESOLVED/
      );

      recoveryState='Settling';
      recoveryBlock=200;

      await assert.rejects(
        quoteChannelRecovery(
          recoveryApi,wallet.address,f.channel,'finalize'
        ),
        /RECOVERY_NOT_ELIGIBLE/
      );

      recoveryBlock=201;

      const finalizeQuote=await quoteChannelRecovery(
        recoveryApi,wallet.address,f.channel,'finalize'
      );

      const finalizeInput={
        ...recoveryInput,
        action:'finalize',
        expectedCallHex:finalizeQuote.callHex
      };

      recoveryFee='28';

      await assert.rejects(
        executeChannelRecoveryForTest(
          recoveryApi,finalizeInput
        ),
        /RECOVERY_APPROVAL_REQUIRED/
      );

      assert.equal(recoveryCalls.length,1);

      recoveryFee='23';

      const finalized=await executeChannelRecoveryForTest(
        recoveryApi,finalizeInput
      );

      assert.equal(finalized.action,'finalize');
      assert.equal(finalized.finalized,true);
      assert.equal(recoveryCalls.length,2);
      assert.deepEqual(
        recoveryCalls[1].callArgs,[f.channel]
      );

      recoveryState='Closed';

      await assert.rejects(
        quoteChannelRecovery(
          recoveryApi,wallet.address,f.channel,
          'forceSettle',password
        ),
        /RECOVERY_NOT_ELIGIBLE/
      );
    } finally {
      setBrowserChainForTests(browserApi);
    }
    assert.equal(cc.verifyEnclaveLeaf(hexToU8a(approval.enclaveKey),receipt.leafVersion,hexToU8a(f.channel),receipt.turnIndex,hexToU8a(receipt.hIn),hexToU8a(receipt.hOut),BigInt(receipt.gN),hexToU8a(receipt.decodePolicyHash),BigInt(receipt.minerRecvMs),BigInt(receipt.minerDoneMs),BigInt(receipt.latencyMs),hexToU8a(receipt.enclaveSig)),true);
    assert.equal(cc.verifyReceipt(hexToU8a(prepared.agentKey),hexToU8a(f.channel),hexToU8a(claim.finalRoot),BigInt(claim.aggregateGn),BigInt(claim.payable),hexToU8a(claim.agentReceiptSig)),true);
    const changed=structuredClone(evidence);changed.receipt.output='0x00';
    await assert.rejects(assertEvidenceCryptography(approval,plan,prompt,prepared,changed),/EVIDENCE_OUTPUT_MISMATCH/);
    const forged=structuredClone(evidence);forged.claim.agentReceiptSig='0x'+'00'.repeat(64);
    await assert.rejects(assertEvidenceCryptography(approval,plan,prompt,prepared,forged),/EVIDENCE_CLAIM_SIGNATURE_INVALID/);
    await assert.rejects(assertEvidenceCryptography(approval,plan,'changed prompt',prepared,evidence),/EVIDENCE_PROMPT_MISMATCH/);
    } catch (error) {
      console.error("RECOVERY_TEST_ROOT_CAUSE:",error);
      throw error;
    }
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
