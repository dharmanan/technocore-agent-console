import test from 'node:test';
import assert from 'node:assert/strict';
import { Keyring } from '@polkadot/keyring';
import { cryptoWaitReady } from '@polkadot/util-crypto';
import { u8aToHex } from '@polkadot/util';
import { signatureFixture } from './extrinsic-signature-fixture.mjs';
import { POST, GET, DELETE } from '../../app/api/flop/inference/session/route.ts';
const url='https://console.example/api/flop/inference/session';
const origin='https://console.example';
const request=(method,headers={},body)=>new Request(url,{method,headers:{origin,...headers},...(body?{body:JSON.stringify(body)}:{})});
const json={'content-type':'application/json'};
test('HTTP session requires one-use wallet proof and isolates credentials',async t=>{
  await cryptoWaitReady();
  const pair=new Keyring({type:'sr25519',ss58Format:42}).addFromSeed(new Uint8Array(32).fill(91));
  const other=new Keyring({type:'sr25519',ss58Format:42}).addFromSeed(new Uint8Array(32).fill(92));
  const previous=process.env.NODE_ENV;
  t.after(()=>{if(previous===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=previous;});
  process.env.NODE_ENV='production';
  assert.equal((await POST(request('POST',json,{action:'challenge',wallet:pair.address}))).status,503);
  process.env.NODE_ENV='test';
  assert.equal((await POST(request('POST',{...json,origin:'https://attacker.example'},{action:'challenge',wallet:pair.address}))).status,400);
  assert.equal((await POST(request('POST',json,{action:'challenge',wallet:pair.address,password:'secret'}))).status,400);
  async function challenge(){return (await POST(request('POST',json,{action:'challenge',wallet:pair.address}))).json();}
  const failed=await challenge();
  const wrong='0x01'+u8aToHex(other.sign(new TextEncoder().encode(failed.message))).slice(2);
  assert.equal((await POST(request('POST',json,{action:'authorize',id:failed.id,signature:wrong}))).status,400);
  const validAfterFailure='0x01'+u8aToHex(pair.sign(new TextEncoder().encode(failed.message))).slice(2);
  assert.equal((await POST(request('POST',json,{action:'authorize',id:failed.id,signature:validAfterFailure}))).status,400);
  const c=await challenge();
  const signature='0x01'+u8aToHex(pair.sign(new TextEncoder().encode(c.message))).slice(2);
  const created=await POST(request('POST',json,{action:'authorize',id:c.id,signature}));
  assert.equal(created.status,201);
  const {id,token,paymentReady}=await created.json();
  assert.equal(paymentReady,false);
  assert.equal((await POST(request('POST',json,{action:'authorize',id:c.id,signature}))).status,400);
  const auth={'x-flop-session-id':id,'x-flop-session-token':token};
  assert.equal((await GET(request('GET',{...auth,'x-flop-session-token':'00'.repeat(32)}))).status,404);
  assert.equal((await (await GET(request('GET',auth))).json()).wallet,pair.address);
  assert.equal((await DELETE(request('DELETE',{...auth,origin:'https://attacker.example'}))).status,404);
  assert.equal((await DELETE(request('DELETE',auth))).status,200);
  assert.equal((await GET(request('GET',auth))).status,404);
});

test('synthetic SDK signer request crosses authenticated HTTP once',async t=>{
  await cryptoWaitReady();
  const {requireSession}=await import('../../lib/flop/v2/session-registry.mjs');
  const previous=process.env.NODE_ENV;
  process.env.NODE_ENV='test';
  t.after(()=>{if(previous===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=previous;});
  const pair=new Keyring({type:'sr25519',ss58Format:42}).addFromSeed(new Uint8Array(32).fill(93));
  const c=await (await POST(request('POST',json,{action:'challenge',wallet:pair.address}))).json();
  const signature='0x01'+u8aToHex(pair.sign(new TextEncoder().encode(c.message))).slice(2);
  const {id,token}=await (await POST(request('POST',json,{action:'authorize',id:c.id,signature}))).json();
  const auth={'x-flop-session-id':id,'x-flop-session-token':token};
  const session=requireSession(id,token);
  const fixture=signatureFixture(pair.address);
  const sdkWait=session.bridge.signer.signer.signPayload(
    fixture.payload,fixture.registry
  );
  const pending=(await (await GET(request('GET',auth))).json()).signatureRequest;
  assert.equal(pending.payload.method,'0x1234');
  const fake='0x01'+u8aToHex(pair.sign(new TextEncoder().encode('synthetic payload'))).slice(2);
  const body={
    action:'signature',
    requestId:pending.requestId,
    signature:fake
  };
  assert.equal(
    (await POST(request('POST',{...json,...auth},body))).status,400
  );
  assert.equal(session.signatureReleased,false);
  body.signature=fixture.sign(pair);
  assert.equal(
    (await POST(request('POST',{...json,...auth},body))).status,200
  );
  assert.equal(session.signatureReleased,true);
  assert.equal((await sdkWait).signature,body.signature);
  assert.equal((await POST(request('POST',{...json,...auth},body))).status,400);
  assert.equal((await DELETE(request('DELETE',auth))).status,404);
});

test('approved HTTP start invokes the V2 worker and its payment lock rejects before any submission',async t=>{
  await cryptoWaitReady();
  const {createHash}=await import('node:crypto');
  const previous=process.env.NODE_ENV;process.env.NODE_ENV='test';
  t.after(()=>{if(previous===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=previous;});
  const pair=new Keyring({type:'sr25519',ss58Format:42}).addFromSeed(new Uint8Array(32).fill(94));
  const miner=new Keyring({type:'sr25519',ss58Format:42}).addFromSeed(new Uint8Array(32).fill(95)).address;
  const c=await (await POST(request('POST',json,{action:'challenge',wallet:pair.address}))).json();
  const signature='0x01'+u8aToHex(pair.sign(new TextEncoder().encode(c.message))).slice(2);
  const {id,token}=await (await POST(request('POST',json,{action:'authorize',id:c.id,signature}))).json();
  const auth={'x-flop-session-id':id,'x-flop-session-token':token};
  const now=Date.now(), hash=n=>'0x'+n.repeat(64), prompt='synthetic prompt';
  const approval={approvalId:hash('a'),genesisHash:'0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800',wallet:pair.address,miner,modelHash:hash('b'),precision:1,measuredRoot:hash('c'),decodePolicyHash:hash('d'),enclaveKey:hash('e'),identityHash:hash('f'),escrowRaw:'800',approvedMaxRaw:'900',approvedMultiplierRaw:'50000000000000000000',endpoint:'https://miner.example/',model:'model',registryModel:'registry',registryVersion:'1',promptHash:'0x'+createHash('sha256').update(prompt).digest('hex'),maxTokens:64,maxDurationSeconds:600,maxDurationBlocksRaw:'600',pricePerGnRaw:'10',offerNonceRaw:'123',offerMessageHash:hash('8'),offerExpiryBlockRaw:'2000000',pricingExpiresAtMs:now+60000,approvedAtMs:now-1000,expiresAtMs:now+30000};
  const plan={miner,model:approval.model,modelHash:approval.modelHash,enclaveKey:approval.enclaveKey,identityHash:approval.identityHash,precision:1,escrowRaw:'800',nonce:'123',expiry:'2000000',durationBlocks:'600',feeCapRaw:'100',endpoint:'https://miner.example'};
  const body={action:'start',approval,plan,prompt};
  assert.equal((await POST(request('POST',{...json,...auth},{...body,prompt:'different'}))).status,400);
  assert.equal((await POST(request('POST',{...json,...auth},body))).status,202);
  await new Promise(resolve=>setImmediate(resolve));
  const status=await (await GET(request('GET',auth))).json();
  assert.equal(status.status,'failed');
  assert.match(status.error,/WEB_PAYMENT_DISABLED_PENDING_SETTLEMENT_AND_RECOVERY/);
  assert.equal(status.signatureReleased,false);
  assert.equal(status.result,null);
});
