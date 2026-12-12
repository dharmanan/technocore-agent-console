// SDK verifier return contracts.
//
// In SDK 0.15.0, verifyMinerEndpointAd returns the verified identity record
// for a valid advertisement (not `true`). Session evidence verification may do
// the same. A result is accepted only when it is `true` or a plain record that
// positively carries the expected identity:
//   - every required field is present, in a comparable encoding, and equal;
//   - every other identity field that is present and comparable is equal.
// A thrown error, any falsy value, a primitive, an array, a promise, an empty
// or unrelated record, or a record that reports itself invalid is a failure.
import { hex } from './miner-registry.mjs';

const NEGATIVE_FLAGS = ['ok', 'valid', 'verified', 'isValid', 'isReady'];

const identity32 = value => {
  try { return hex(value); } catch { return null; }
};

// 'match' | 'mismatch' | 'absent' | 'uncomparable' for one identity field.
function compare(record, { names, value, kind = 'bytes32', normalize = identity32 }) {
  let outcome = 'absent';
  for (const name of names) {
    if (!Object.hasOwn(record, name) || record[name] == null) continue;
    const found = record[name];
    if (kind === 'origin') {
      if (typeof found !== 'string') { outcome = outcome === 'match' ? outcome : 'uncomparable'; continue; }
      if (found !== value) return 'mismatch';
      outcome = 'match';
      continue;
    }
    const a = normalize(found), b = normalize(value);
    if (!a || !b) { outcome = outcome === 'match' ? outcome : 'uncomparable'; continue; }
    if (a !== b) return 'mismatch';
    outcome = 'match';
  }
  return outcome;
}

export function acceptVerification(result, checks = []) {
  if (result === true) return true;
  if (!result || typeof result !== 'object' || Array.isArray(result) || typeof result.then === 'function') return false;
  if (NEGATIVE_FLAGS.some(flag => result[flag] === false)) return false;
  const outcomes = checks.map(check => ({ check, outcome: compare(result, check) }));
  if (outcomes.some(({ outcome }) => outcome === 'mismatch')) return false;
  // A required field must be positively confirmed by the record.
  if (outcomes.some(({ check, outcome }) => check.required && outcome !== 'match')) return false;
  // Each anyOf group needs at least one positively confirmed member.
  const groups = new Set(checks.map(check => check.anyOf).filter(Boolean));
  for (const group of groups) {
    if (!outcomes.some(({ check, outcome }) => check.anyOf === group && outcome === 'match')) return false;
  }
  return true;
}

// `accountKey` maps an SS58 address, hex public key or bytes to one canonical
// 32-byte hex key (the SDK's decodeAddress). Without it only hex/bytes compare.
const accountNormalizer = accountKey => value => {
  try { return accountKey ? accountKey(value) : identity32(value); } catch { return identity32(value); }
};

// The advertisement binds an account to an endpoint origin and an enclave key.
// The verified record must confirm all three; a model identity hash, when the
// record carries one, must match the advertisement too.
export function endpointAdChecks(ad, accountKey) {
  return [
    { names: ['account_id', 'accountId', 'account'], value: ad.account_id, normalize: accountNormalizer(accountKey), required: true },
    { names: ['endpoint'], value: ad.endpoint, kind: 'origin', required: true },
    { names: ['enclave_key', 'enclaveKey'], value: ad.enclave_key, required: true },
    { names: ['model_identity_hash', 'modelIdentityHash'], value: ad.model_identity_hash },
  ];
}

// SDK 0.15.0 verifySessionInfoEvidence returns `undefined` (malformed
// challenge) or the falsy result of verifySessionInfoProof on failure. On
// success it returns `{ image, backend? }`: account, enclave key, challenge and
// model identity are checked cryptographically inside verifySessionInfoProof
// against the `expected` argument and are not repeated in the result. The
// result is accepted only with that exact structure.
const versionField = value => (typeof value === 'string' && value.trim().length > 0) || Number.isSafeInteger(value);
const plainRecord = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value) && typeof value.then !== 'function';

export function acceptSessionEvidence(result) {
  if (!plainRecord(result) || !plainRecord(result.image)) return false;
  if (!versionField(result.image.version) || !versionField(result.image.revision)) return false;
  if (Object.hasOwn(result, 'backend')) {
    const backend = result.backend;
    if (!plainRecord(backend) || !versionField(backend.version) || !versionField(backend.revision) || backend.chat_profile == null) return false;
  }
  return Object.keys(result).every(key => key === 'image' || key === 'backend');
}
