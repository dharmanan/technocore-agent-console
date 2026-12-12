'use strict';
const { createHash } = require('node:crypto');
// Leave time for confirmation and RPC work in addition to the opening safety margin.
const PLAN_EXPIRY_MARGIN=75n, EXPIRY_MARGIN=30n;
const hasOfferTime=(expiry,block,margin)=>expiry>block+margin;
function canonical(v) {
  if (typeof v === 'bigint') return v.toString();
  if (v instanceof Uint8Array) return '0x' + Buffer.from(v).toString('hex');
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map(k => [k, canonical(v[k])]));
  return v;
}
const same = (a,b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
const fingerprint = (message, signature) => createHash('sha256').update(message).update(signature).digest('hex');
function assertExactOpening(method,args,expectedMethod,expectedArgs) {
  if (method !== 'openChannelWithProfiledOffer' || method !== expectedMethod || !Array.isArray(args) || args.length !== 9 || !same(args,expectedArgs))
    throw Error('Opening call differs from the approved signed offer. Nothing submitted.');
  if (!(args[4] instanceof Uint8Array) || args[4].length !== 32 || !(args[6] instanceof Uint8Array) || args[6].length !== 64)
    throw Error('Invalid agent acceptance. Nothing submitted.');
}
function affordable(free,frozen,ed,escrow,fee,reserve) {
  const max=(a,b)=>a>b?a:b;
  return free >= escrow + max(reserve, fee + max(frozen,ed));
}
// Revalidate the exact stored signed row, not a replacement from a mutable index.
async function checkPinnedOffer({pinned,decode,verifySignature,offerId,accountEq,norm,candidate,budget,duration,view,margin,feeProfile}) {
  if (!pinned.signedOffer) throw Error('Approved signed offer payload missing; create a new proposal');
  const signed=decode(pinned.signedOffer), o=signed.offer;
  if (offerId(signed)!==pinned.fingerprint || String(o.nonce)!==pinned.nonce || String(o.expiry)!==pinned.expiry || String(o.maxDuration)!==pinned.durationBlocks || String(o.minEscrow)!==pinned.minEscrowRaw) throw Error('Approved signed offer payload changed');
  if (o.forward || o.feeProfile!==1 || !accountEq(o.miner,candidate.miner) || norm(o.enclaveKey)!==norm(candidate.ad.enclave_key) || norm(o.modelHash)!==norm(candidate.modelHash) || o.precision!==candidate.precision || o.minEscrow<=0n || o.minEscrow>budget || o.maxDuration!==duration) throw Error('Approved offer identity, budget or duration mismatch');
  if (await verifySignature(signed) !== true) throw Error('Approved offer signature invalid');
  if (!hasOfferTime(o.expiry,view.block,margin)) throw Error('Approved offer expired or too close to expiry');
  const maxTurns=Number(view.at.consts.computeChannel.maxSettlementTurns.toString());
  if (!Number.isSafeInteger(maxTurns) || o.maxTurns<1 || o.maxTurns>maxTurns) throw Error('Approved offer turn limit invalid');
  if (await feeProfile(view.at)!==o.feeProfile) throw Error('Approved offer fee profile changed');
  if (!(await view.at.query.computeChannel.usedOfferNonces(candidate.miner,o.nonce)).isNone) throw Error('Approved offer nonce already used');
  return signed;
}
// A user's YES permits a fresh signature, nonce and expiry only. Every other
// signed field and every displayed identity/budget field must remain identical.
function offerTerms(signed) {
  if (!signed?.offer || typeof signed.offer !== 'object' || Array.isArray(signed.offer)) throw Error('Missing signed offer terms');
  const {nonce,expiry,...terms}=signed.offer;
  if (nonce==null||expiry==null||signed.minerSignature==null) throw Error('Incomplete signed offer');
  return terms;
}
function sameOfferTerms(a,b) { return same(offerTerms(a),offerTerms(b)); }
function assertRefresh(approved,fresh) {
  for (const k of ['source','indexer','miner','endpoint','model','modelHash','precision','escrowRaw','minEscrowRaw','durationBlocks','enclaveKey','identityHash']) {
    if (approved[k]==null||fresh[k]==null||!same(approved[k],fresh[k])) throw Error('Renewed offer changed '+k+'; no payment authorized');
  }
  if (approved.backendModel !== fresh.backendModel || approved.feeCapRaw !== fresh.feeCapRaw ||
      approved.livePricing?.economicStatus !== fresh.livePricing?.economicStatus ||
      approved.livePricing?.operator !== fresh.livePricing?.operator) {
    throw Error('Renewed offer changed the approved model, fee reserve or economic status; no payment authorized');
  }
  if (!sameOfferTerms(approved.signedOffer,fresh.signedOffer)) throw Error('Renewed offer changed signed terms; no payment authorized');
  return fresh;
}
module.exports={offerTerms,sameOfferTerms,assertRefresh,PLAN_EXPIRY_MARGIN,EXPIRY_MARGIN,hasOfferTime,canonical,same,fingerprint,assertExactOpening,affordable,checkPinnedOffer};
