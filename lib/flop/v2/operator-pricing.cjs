'use strict';
// Operator information is an additional veto, never an authorization or a
// substitute for a signed endpoint, offer, chain check or readiness proof.
const COLLECTIF='https://collectif-flop.collectif-flop.workers.dev/api/miners';
const OUTCROP='https://m1.flop.outcrop.vc/api/miners';
const SCALE=10n**18n;
const MAX_AGE=60000;
const MAX_CLOCK_SKEW=5000;
const PRICE_FIELDS=new Set(['availableGasFlop','requiredGasFlop','freeFlop','minEscrowFlop','minAdmissibleFlop','feeMultiplier']);
function parseFeed(text){
  return JSON.parse(text,(key,value,meta)=>{
    if(!PRICE_FIELDS.has(key)||typeof value!=='number')return value;
    // Converting through Number first would round values before BigInt parsing.
    if(typeof meta?.source!=='string')throw Error('Lossless operator JSON parsing requires a supported Node version');
    return meta.source;
  });
}
const operatorFor=endpoint=>endpoint==='https://antju2.5-am.fr'?'collectif':/^https:\/\/m[1-9][0-9]*\.flop\.outcrop\.vc$/.test(endpoint)?'outcrop':null;
function decimalRaw(v){
  if(typeof v!=='string'&&typeof v!=='number')throw Error('Invalid operator decimal');
  const s=String(v);
  if(!/^(?:0|[1-9]\d{0,19})(?:\.\d{1,18})?$/.test(s))throw Error('Invalid operator decimal');
  const [a,b='']=s.split('.');return BigInt(a)*SCALE+BigInt(b.padEnd(18,'0'));
}
const adapters = { collectif: COLLECTIF, outcrop: OUTCROP };
const unknown = signedMinimum => ({
  operator: null, mode: 'signed-offer-only', economicStatus: 'operator-unverified',
  minimum: String(signedMinimum), feeMultiplier: null,
});

function publishedRows(feed, operator) {
  if (operator === 'outcrop' && feed?.network === 'flop-testnet' &&
      ['operated by Outcrop', 'Outcrop'].includes(feed.operator) &&
      Array.isArray(feed.miners)) return feed.miners;
  if (operator === 'collectif' && feed?.network === 'testnet' &&
      feed.operator === 'Collectif FLOP (ANTJU)' && Array.isArray(feed.data)) return feed.data;
  return null;
}

const matchesIdentity = (row, candidate, accountEq) =>
  row?.endpoint === candidate.endpoint && accountEq(row.miner, candidate.miner) &&
  row.model === candidate.model && typeof row.modelHash === 'string' &&
  row.modelHash.toLowerCase() === candidate.modelHash.toLowerCase();

function assertPricing({ feed, candidate, budget, signedMinimum, chainMultiplier, quoteOnly = false, now = Date.now(),
  accountEq = (a, b) => a === b, operator = operatorFor(candidate.endpoint) }) {
  if (!operator) return unknown(signedMinimum);
  const outcrop = operator === 'outcrop';
  const published = publishedRows(feed, operator);
  if (!published) throw Error(outcrop ? 'Invalid Outcrop pricing feed' : 'Invalid Collectif pricing feed');
  if(typeof feed.updatedAt!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(feed.updatedAt))throw Error('Missing operator pricing timestamp');
  const age=now-Date.parse(feed.updatedAt);
  if(!Number.isFinite(age)||age< -MAX_CLOCK_SKEW||age>MAX_AGE)throw Error('Operator pricing feed stale or future-dated');
  const currentOutcropSchema = outcrop &&
    !Object.hasOwn(feed,'chainStale') &&
    !Object.hasOwn(feed,'gasPaused');

  if(outcrop && !currentOutcropSchema){
    if(feed.chainStale!==false)throw Error('Outcrop chain stale or unknown');
    if(feed.gasPaused!==false)throw Error('Outcrop global gas pause or unknown');
  }
  const rows=published.filter(r=>r?.endpoint===candidate.endpoint);
  if(!rows.length)throw Error('Operator endpoint missing');
  const matches=rows.filter(row=>matchesIdentity(row,candidate,accountEq));
  if(matches.length!==1)throw Error('Operator pricing identity mismatch or ambiguous');
  const row=matches[0];

  if (outcrop && quoteOnly) {
    if (row.operator !== feed.operator ||
        !accountEq(row.minerAddress, candidate.miner)) {
      throw Error('Outcrop row identity mismatch');
    }

    const capacityAvailable =
      row.ready === true &&
      row.workerReady === true &&
      row.offerAvailable === true &&
      row.capacity_fits === true &&
      Number.isSafeInteger(row.free_slots) &&
      row.free_slots > 0;

    const rowMinimum = decimalRaw(row.minEscrowFlop);
    const globalMinimum = decimalRaw(feed.minAdmissibleFlop);
    const minimum = rowMinimum > globalMinimum
      ? rowMinimum : globalMinimum;

    const publishedMultiplier = decimalRaw(feed.feeMultiplier);

    if (rowMinimum <= 0n || globalMinimum <= 0n) {
      throw Error('Invalid Outcrop minimum');
    }

    const priceMismatch =
      minimum > budget || minimum > signedMinimum;

    if (typeof chainMultiplier !== 'bigint' ||
        chainMultiplier <= 0n ||
        publishedMultiplier <= 0n) {
      throw Error('Invalid chain or operator fee multiplier');
    }

    return {
      operator,
      mode: 'quote-only',
      economicStatus: priceMismatch
        ? 'operator-price-mismatch'
        : 'operator-payment-unverified',
      priceMismatch,
      signedMinimumRaw: String(signedMinimum),
      minimum: String(minimum),
      feeMultiplier: String(feed.feeMultiplier),
      chainMultiplierRaw: String(chainMultiplier),
      updatedAt: feed.updatedAt,
      advertisedReady: row.ready === true,
      advertisedCapacity: capacityAvailable,
      paymentReady: false
    };
  }

  if(row.ready!==true)throw Error('Operator reports miner unavailable');
  if(outcrop){
    if(row.operator!==feed.operator||!accountEq(row.minerAddress,candidate.miner))throw Error('Outcrop row identity mismatch');
    if (
      row.workerReady !== true ||
      (row.pauseReason != null && row.pauseReason !== '') ||
      (Object.hasOwn(row,'gasPaused') && row.gasPaused !== false) ||
      (Object.hasOwn(row,'offerOnly') && row.offerOnly !== false)
    ) throw Error('Outcrop worker or gas gate unavailable');

    if(currentOutcropSchema){
      if (
        row.offerAvailable !== true ||
        row.capacity_fits !== true ||
        !Number.isSafeInteger(row.free_slots) ||
        row.free_slots <= 0
      ) throw Error('Outcrop offer or capacity unavailable');

      if (
        Object.hasOwn(row,'freeFlop') &&
        decimalRaw(row.freeFlop) <= 0n
      ) throw Error('Outcrop free balance unavailable');

      const hasGas =
        Object.hasOwn(row,'availableGasFlop') ||
        Object.hasOwn(row,'requiredGasFlop');

      if (hasGas) {
        const available = decimalRaw(row.availableGasFlop);
        const required = decimalRaw(row.requiredGasFlop);

        if (required <= 0n || available < required) {
          throw Error('Outcrop insufficient gas liquidity');
        }

        if (
          Object.hasOwn(row,'freeFlop') &&
          available > decimalRaw(row.freeFlop)
        ) throw Error('Outcrop inconsistent gas liquidity');
      }
    }else{
      if (
        row.gasPaused !== false ||
        row.offerOnly !== false
      ) throw Error('Outcrop legacy gas gate unavailable');

      const available = decimalRaw(row.availableGasFlop);
      const required = decimalRaw(row.requiredGasFlop);
      const free = decimalRaw(row.freeFlop);

      if(required<=0n||available<required||available>free)
        throw Error('Outcrop insufficient or inconsistent gas liquidity');
    }
  }else{
    if(row.pricingMode==='capital-preserve')throw Error('Operator capital-preserve mode; payment blocked');
    // Only an explicit normal mode is eligible. Unknown/missing modes fail closed.
    if(row.pricingMode!=='normal')throw Error('Operator pricing mode not recognized; payment blocked');
  }
  let minimum=decimalRaw(row.minEscrowFlop);
  if(outcrop){
    const globalMinimum=decimalRaw(feed.minAdmissibleFlop);
    if(globalMinimum<=0n||minimum<=0n)throw Error('Invalid Outcrop minimum');
    if(globalMinimum>minimum)minimum=globalMinimum;
  }
  const publishedMultiplier=decimalRaw(feed.feeMultiplier);
  if (
    minimum <= 0n ||
    minimum > budget ||
    signedMinimum <= 0n ||
    signedMinimum > budget ||
    (!outcrop && minimum > signedMinimum)
  ) throw Error('Operator live minimum exceeds approved budget');
  if(typeof chainMultiplier!=='bigint'||chainMultiplier<=0n||publishedMultiplier<=0n)throw Error('Invalid chain or operator fee multiplier');
  // No guessed threshold: reject a rise beyond the multiplier the operator
  // actually used. This conservative comparison may reject a rounded feed.
  if(chainMultiplier>publishedMultiplier)throw Error('Chain fee multiplier above operator pricing snapshot');
  return {operator,economicStatus:'operator-checked',mode:outcrop?(currentOutcropSchema?'operator-ready':'gas-ready'):row.pricingMode,minimum:String(minimum),feeMultiplier:String(feed.feeMultiplier),chainMultiplierRaw:String(chainMultiplier),updatedAt:feed.updatedAt};
}
async function checkPricing({ candidate, budget, signedMinimum, readFeed, readChain,
  accountEq = (a, b) => a === b, now = Date.now, requiredOperator = null, quoteOnly = false }) {
  let operator = operatorFor(candidate.endpoint) ?? requiredOperator;
  let feed;
  if (operator) {
    if (!Object.hasOwn(adapters, operator)) throw Error('Unrecognized approved operator');
    feed = await readFeed(adapters[operator]);
  } else {
    // A known operator can publish an origin outside its usual domain. Only
    // its own feed can bind that origin to this exact candidate.
    const matched = (await Promise.allSettled(Object.entries(adapters).map(async ([id, url]) => ({
      id, feed: await readFeed(url),
    })))).flatMap(result => {
      if (result.status !== 'fulfilled') return [];
      const { id, feed } = result.value;
      return publishedRows(feed, id)?.some(row => matchesIdentity(row, candidate, accountEq)) ? [result.value] : [];
    });
    if (matched.length > 1) throw Error('Ambiguous operator membership');
    if (matched.length === 0) return unknown(signedMinimum);
    ({ id: operator, feed } = matched[0]);
  }
  if (requiredOperator && requiredOperator !== operator) throw Error('Approved operator changed');
  const chainMultiplier = await readChain();
  return assertPricing({ feed, operator, candidate, budget, signedMinimum, chainMultiplier, accountEq, quoteOnly, now: now() });
}
module.exports={COLLECTIF,OUTCROP,MAX_AGE,MAX_CLOCK_SKEW,parseFeed,decimalRaw,operatorFor,assertPricing,checkPricing};
