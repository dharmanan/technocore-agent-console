import { randomBytes } from 'node:crypto';
import { createSignedSession } from './signed-session.mjs';
import { createExternalSignerBridge } from './external-signer-bridge.mjs';
import { installSdkHttpBoundary } from '../miner-network.mjs';

let bridge, evidencePending, started=false;
const send = msg => { if (process.connected) process.send(msg); };
process.on('disconnect', () => process.exit(1));
process.on('message', async msg => {
  if (msg?.type === 'signature' && bridge) {
    try { await bridge.submitSignature(msg.requestId,msg.signature); send({type:'signature_result',ok:true}); }
    catch { send({type:'signature_result',ok:false}); }
    return;
  }
  if (msg?.type === 'evidence_result' && evidencePending && evidencePending.id === msg.requestId) {
    const p=evidencePending; evidencePending=null; clearTimeout(p.timer);
    if (msg.ok === true) p.resolve(); else p.reject(Error('BROWSER_EVIDENCE_PERSISTENCE_FAILED'));
    return;
  }
  if (msg?.type !== 'start' || started) return;
  started=true;
  let timer;
  try {
    if (process.env.FLOP_TESTNET_ACCEPTANCE !== '1' || !process.send) throw Error('ACCEPTANCE_DISABLED');
    const {wallet,plan,prompt,duration,multiplier,attemptId,dir}=msg;
    bridge=createExternalSignerBridge(wallet);
    const worker=createSignedSession({
      args:{wallet,plan,prompt,duration,attemptId,approvedMultiplierRaw:multiplier},
      mode:'pay',dir,approvedToPay:true,externalSigner:bridge.signer,
      persistVerifiedEvidence:evidence=>new Promise((resolve,reject)=>{
        if(evidencePending) return reject(Error('EVIDENCE_REQUEST_NOT_ALLOWED'));
        const id=randomBytes(32).toString('hex');
        const timer=setTimeout(()=>{evidencePending=null;reject(Error('BROWSER_EVIDENCE_TIMEOUT'));},90000);
        evidencePending={id,resolve,reject,timer};
        send({type:'evidence',requestId:id,evidence});
      })
    });
    installSdkHttpBoundary(worker.fetch);
    let previous=null;
    timer=setInterval(()=>{
      const request=bridge.getRequest();
      if(request && request.requestId!==previous){previous=request.requestId;send({type:'request',request});}
    },100);
    const result=await worker.run();
    if(process.connected) await new Promise(resolve=>process.send({type:'result',...result},resolve));
  } catch {
    if(process.connected) await new Promise(resolve=>process.send({type:'result',code:1,result:{message:'SESSION_WORKER_FAILED'}},resolve));
  } finally {
    clearInterval(timer);bridge?.close();
    if(evidencePending) clearTimeout(evidencePending.timer);
    process.exit(0);
  }
});
