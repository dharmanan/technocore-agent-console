import test from 'node:test';
import assert from 'node:assert/strict';
import { createSignedSession } from '../../lib/flop/v2/signed-session.mjs';

test('paid SDK sessions fail before initializing the SDK or signer', async () => {
  let initialized = false;
  const worker = createSignedSession({
    args: {}, mode: 'pay', dir: '/tmp', approvedToPay: true,
    sdkFactory: async () => { initialized = true; throw Error('unexpected'); },
  });
  const result = await worker.run();
  assert.equal(result.code, 1);
  assert.match(result.result.message, /WEB_PAYMENT_DISABLED_PENDING_SETTLEMENT_AND_RECOVERY/);
  assert.equal(result.result.no_payment, true);
  assert.equal(initialized, false);
});

test('production rejects mock adapter installation and still blocks the SDK payment path', async t => {
  const {setMockAdaptersForTests}=await import('../../lib/flop/v2/session-registry.mjs');
  const previous=process.env.NODE_ENV;process.env.NODE_ENV='production';
  t.after(()=>{if(previous===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=previous;});
  const http={connect(){throw Error('network called')},resolve(){throw Error('network called')}};
  assert.throws(()=>setMockAdaptersForTests({sdkFactory:async()=>({}),http}),/TEST_ADAPTERS_DISABLED/);
  const result=await createSignedSession({args:{},mode:'pay',dir:'/tmp',approvedToPay:true,sdkFactory:async()=>{throw Error('SDK invoked')},http}).run();
  assert.equal(result.code,1);
  assert.match(result.result.message,/WEB_PAYMENT_DISABLED_PENDING_SETTLEMENT_AND_RECOVERY/);
});
