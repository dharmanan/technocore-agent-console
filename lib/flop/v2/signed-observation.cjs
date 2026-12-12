'use strict';
const fs=require('node:fs'), path=require('node:path'), crypto=require('node:crypto');
const hex=v=>typeof v==='string'&&/^0x[a-f0-9]{64}$/.test(v);
const attempt=v=>typeof v==='string'&&/^[a-f0-9]{32}$/.test(v);
function signedWait(duration){return Math.min(2100,Math.max(600,Number(duration)+600));}
function privateWrite(dir,name,value){
  const data=JSON.stringify(value,null,2);
  if(Buffer.byteLength(data)>2*1024*1024)throw Error('Local observation record too large');
  const dest=path.join(dir,name), tmp=dest+'.'+crypto.randomBytes(8).toString('hex')+'.tmp';
  const fd=fs.openSync(tmp,'wx',0o600);
  try{try{fs.writeFileSync(fd,data);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}fs.renameSync(tmp,dest);const d=fs.openSync(dir,'r');try{fs.fsyncSync(d);}finally{fs.closeSync(d);}}finally{try{fs.unlinkSync(tmp);}catch{}}
}
function privateRead(dir,name){try{const fd=fs.openSync(path.join(dir,name),fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{const s=fs.fstatSync(fd);if(!s.isFile()||(s.mode&0o077)||s.size>2*1024*1024)return null;return JSON.parse(fs.readFileSync(fd,'utf8'));}finally{fs.closeSync(fd);}}catch{return null;}}
function writeAttempt(dir,v){if(!attempt(v.attemptId)||!hex(v.expectedChannel))throw Error('Invalid opening evidence');privateWrite(dir,'offer-attempt.json',v);}
function matches(v,wallet,plan){return !!v&&!!plan&&attempt(plan.attemptId)&&v.attemptId===plan.attemptId&&v.wallet===wallet&&v.miner===plan.miner&&v.model===plan.model&&v.modelHash===plan.modelHash&&v.fingerprint===plan.fingerprint&&typeof plan.escrowRaw==='string'&&v.escrowRaw===plan.escrowRaw;}
function readAttempt(dir,wallet,plan){
  const v=privateRead(dir,'offer-attempt.json');
  return matches(v,wallet,plan)&&hex(v.expectedChannel)?v:null;
}
function expectedChannel(dir,wallet,plan){
  const gate=readGate(dir,wallet,plan);
  if(gate?.phase==='revoked')return null;
  if(gate?.phase==='submitting'&&hex(gate.expectedChannel))return gate.expectedChannel;
  return readAttempt(dir,wallet,plan)?.expectedChannel??null;
}
function assertPayPermit(dir,wallet,plan,attemptId,duration){
  const current=privateRead(dir,'session.json');
  const authorized=current?.plan;
  if(current?.status!=='running'||!matches(authorized,wallet,{...plan,attemptId})||
      authorized.endpoint!==plan.endpoint||authorized.feeCapRaw!==plan.feeCapRaw||
      authorized.channelDuration!==duration||authorized.journalVersion!==4){
    throw Error('No durable authorization for this exact signed attempt');
  }
}
// Publishing a fsynced record with link is atomic against both a submitting
// child and reconciliation. The v3 worker used exclusive create at this same
// path, so a revocation also prevents a surviving v3 child from crossing it.
function publishGate(dir,id,value){
  if(!attempt(id))throw Error('Invalid opening attempt ID');
  const tmp='opening-'+id+'.'+crypto.randomBytes(8).toString('hex')+'.tmp';
  try{
    privateWrite(dir,tmp,value);
    try{fs.linkSync(path.join(dir,tmp),path.join(dir,'opening-'+id+'.lock'));}
    catch(error){if(error.code==='EEXIST')return false;throw error;}
    const d=fs.openSync(dir,'r');
    try{fs.fsyncSync(d);}finally{fs.closeSync(d);}
    return true;
  }finally{try{fs.unlinkSync(path.join(dir,tmp));}catch{}}
}
function readGate(dir,wallet,plan){
  if(!attempt(plan?.attemptId))return null;
  const gate=privateRead(dir,'opening-'+plan.attemptId+'.lock');
  return matches(gate,wallet,plan)?gate:null;
}
function revokeOpening(dir,wallet,session){
  const {plan}=session;
  if(![3,4].includes(plan?.journalVersion)||plan.wallet!==wallet||!attempt(plan.attemptId)||
      session.channel!=null||session.tx!=null||!['running','uncertain'].includes(session.status))return false;
  const stored=privateRead(dir,'session.json');
  if(!matches(stored?.plan,wallet,plan)||stored.status!==session.status||stored.channel!=null||stored.tx!=null)return false;
  const gate=readGate(dir,wallet,plan);
  if(gate?.phase==='revoked'){
    // The previous reconciler may have died after link and before fsync.
    const d=fs.openSync(dir,'r');
    try{fs.fsyncSync(d);}finally{fs.closeSync(d);}
    return true;
  }
  if(gate||readAttempt(dir,wallet,plan)?.phase==='submitting')return false;
  return publishGate(dir,plan.attemptId,{...plan,wallet,phase:'revoked'});
}
const callHex=v=>typeof v==='string'&&/^0x(?:[a-f0-9]{2}){1,16384}$/.test(v);
const signatureHex=v=>typeof v==='string'&&/^0x(?:[a-f0-9]{2}){64,66}$/.test(v);
function startSubmission(dir,v){
  if(!attempt(v.attemptId)||!hex(v.expectedChannel)||!callHex(v.callHex))throw Error('Invalid opening evidence');
  if(!publishGate(dir,v.attemptId,{...v,phase:'submitting'}))throw Error('Opening gate already closed');
}
function recordOpeningSignature(dir,v,signature){
  if(!attempt(v.attemptId)||!signatureHex(signature))throw Error('Invalid opening signature evidence');
  privateWrite(dir,'opening-'+v.attemptId+'.signature.json',{...v,signature});
}
function openingEvidence(dir,wallet,plan){
  const gate=readGate(dir,wallet,plan);
  if(gate?.phase!=='submitting'||!hex(gate.expectedChannel)||!callHex(gate.callHex))return null;
  const signed=privateRead(dir,'opening-'+plan.attemptId+'.signature.json');
  if(!matches(signed,wallet,plan)||signed.expectedChannel!==gate.expectedChannel||
      signed.callHex!==gate.callHex||!signatureHex(signed.signature))return null;
  return signed;
}
function attemptPhase(dir,wallet,plan){
  return readGate(dir,wallet,plan)?.phase??readAttempt(dir,wallet,plan)?.phase??null;
}
function writeVerified(dir,v){if(!attempt(v.attemptId)||!hex(v.channel)||v.claim?.channelId!==v.channel||typeof v.reply!=='string'||!v.reply.trim()||v.reply.length>262144||!v.receipt||!v.claim)throw Error('Invalid verified inference evidence');privateWrite(dir,'verified-'+v.channel+'.json',v);}
function readVerified(dir,wallet,plan,channel){const expected=expectedChannel(dir,wallet,plan);const id=channel||expected;if(!hex(id)||id!==expected)return null;const v=privateRead(dir,'verified-'+id+'.json');return matches(v,wallet,plan)&&v.channel===id&&v.claim?.channelId===id&&typeof v.reply==='string'&&v.reply.trim()&&v.receipt?v:null;}
module.exports={privateRead,privateWrite,signedWait,writeAttempt,startSubmission,revokeOpening,recordOpeningSignature,openingEvidence,assertPayPermit,expectedChannel,attemptPhase,writeVerified,readVerified};
