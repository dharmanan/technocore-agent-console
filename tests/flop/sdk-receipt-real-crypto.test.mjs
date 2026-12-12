import test from 'node:test';
import assert from 'node:assert/strict';
import { loadVerifiedSdk } from '../../lib/flop/sdk-loader.mjs';
const cc=(await loadVerifiedSdk()).computeChannel;
const bytes=n=>new Uint8Array(32).fill(n);
function fixture({tamper=false}={}) {
  const channel=bytes(1), policy=bytes(2), enclave=cc.SessionKey.fromSeed(bytes(3)), agent=cc.SessionKey.fromSeed(bytes(4));
  const output=new TextEncoder().encode('synthetic verified reply');
  const events=[];
  const transport={
    async serveTurn(input){
      const now=BigInt(Date.now()), hIn=cc.blake2_256(input), hOut=cc.blake2_256(output), gn=5n;
      const leaf=cc.transcriptLeafV2(channel,0,hIn,hOut,gn,policy,now,now,0n);
      const runningRoot=new cc.MerkleAccumulator().push(leaf);
      return {leafVersion:'V2',turnIndex:0,hIn,hOut,output:tamper?new TextEncoder().encode('changed'):output,gN:gn,decodePolicyHash:policy,minerRecvMs:now,minerDoneMs:now,latencyMs:0n,enclaveSig:enclave.sign(leaf),runningRoot};
    },
    async recordAck(){events.push('ack')},
    async recordCheckpoint(){events.push('checkpoint')},
  };
  const session=cc.ChannelSession.fromOpenChannel({chain:{},transport,enclaveKey:enclave.publicKey,agentKey:agent,maxUnackedGn:100n},{channelId:channel,decodePolicyHash:policy,escrow:100n,pricePerGn:1n});
  return {session,events};
}
const request={version:'flop.chat-turn.v1',model:'synthetic',messages:[{role:'user',content:'hello'}],max_tokens:64};
test('real SDK verifies synthetic enclave receipt and waits for persistence before ACK',async()=>{
  const {session,events}=fixture();
  const receipt=await session.chatTurn(request,undefined,async()=>{events.push('persist');assert.deepEqual(events,['persist'])});
  assert.equal(new TextDecoder().decode(receipt.output),'synthetic verified reply');
  assert.deepEqual(events,['persist','ack','checkpoint']);
});
test('real SDK sends no ACK when receipt is changed or persistence fails',async()=>{
  const invalid=fixture({tamper:true});
  await assert.rejects(invalid.session.chatTurn(request,undefined,async()=>invalid.events.push('persist')),/OutputHashMismatch/);
  assert.deepEqual(invalid.events,[]);
  const failed=fixture();
  await assert.rejects(failed.session.chatTurn(request,undefined,async()=>{throw Error('storage failed')}),/storage failed/);
  assert.deepEqual(failed.events,[]);
});
