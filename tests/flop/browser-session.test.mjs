import test from 'node:test';
import assert from 'node:assert/strict';
import { createWallet } from '../../lib/flop/wallet/keystore.ts';
import { authorizeBrowserSession } from '../../lib/flop/inference/browser-session.ts';
import { POST, DELETE } from '../../app/api/flop/inference/session/route.ts';

test('synthetic browser wallet proves ownership over HTTP without sending its password or keystore', async t => {
  const oldEnv=process.env.NODE_ENV, oldFetch=globalThis.fetch, oldWindow=globalThis.window;
  process.env.NODE_ENV='test';
  globalThis.window={};
  t.after(()=>{if(oldEnv===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=oldEnv;globalThis.fetch=oldFetch;if(oldWindow===undefined)delete globalThis.window;else globalThis.window=oldWindow;});
  const password='synthetic-password';
  const generated=await createWallet(password);
  const wallet={address:generated.address,type:generated.type,keystore:generated.keystore};
  const sent=[];
  globalThis.fetch=async (_url,options)=>{
    sent.push(options.body);
    return POST(new Request('https://console.example/api/flop/inference/session',{...options,headers:{...options.headers,origin:'https://console.example'}}));
  };
  const credentials=await authorizeBrowserSession(wallet,password);
  assert.equal(sent.length,2);
  assert.equal(sent.join('').includes(password),false);
  assert.equal(sent.join('').includes(JSON.stringify(wallet.keystore)),false);
  const canceled=await DELETE(new Request('https://console.example/api/flop/inference/session',{method:'DELETE',headers:{origin:'https://console.example','x-flop-session-id':credentials.id,'x-flop-session-token':credentials.token}}));
  assert.equal(canceled.status,200);
});
