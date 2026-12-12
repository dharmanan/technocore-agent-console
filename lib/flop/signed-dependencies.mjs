// Use the very same import conditions and resolution parent as the ESM SDK.
// The parent process is CJS, but is isolated in a different process. Never
// load the SDK's Polkadot packages through require() in this ESM child.
import path from 'node:path';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const SDK_VERSION = '0.17.0';
export const DIRECT_SESSION_SHA256 = '2d8bf26d506b8840a04ed30f48c638b13ae4d3d977d2a14fcf27931428471995';
// Published SDK modules inspected for runtime admission, payment callbacks,
// calibration, chain calls and miner transport. Independent of diagnostics.
const inspectedFiles = {
  'faucet.js': '92e1233d48d70223104bd27fa9c461e1413e546e261250a5da35de6f38753b2d',
  'compute-channel/fee-guard.js': '3cf8f52c3de1291e05939583bae8a87c425ef19bdd932c4a06f023f4eb6a1dea',
  'miner-admission.js': '8fc5d0f931c4fb71de569cae58bedda8763181ee0e16cd0d56a625b111f582a4',
  'compute-channel/protocol.js': '70a6fc8082adb38efa1591f5e3564f51182459292836bce17d829948a93cf150',
  'runtime-compatibility.js': '3c9a2c85e19fb5734d1a42efadb5b7494c199ff947e333aaef6f76b102705e1c',
  'compute-channel/direct-session.js': DIRECT_SESSION_SHA256,
  'compute-channel/direct-session-chain.js': '4957b5ed5014adc929f32bdd54c61f2237ba6c9d1e309c8741be6d45626dc739',
  'compute-channel/capacity-reservation.js': '810dbec74cae4628b08642208f584e05987bbed1a61c777d3b8a0a418860290f',
  'compute-channel/chain.js': 'd0613d7e456dc5bc6b17f9e8ac15d44d19fdebd066ce9eb9f9ad507378d4b27b',
  'compute-channel/flop-submitter.js': '7252c0c7e60a65e17b379c9c238f36fe480e49091ca1545ec23f9d56a0c330c4',
  'compute-channel/peer-info.js': 'ab4fded217dd499b8d951e6062c47ee8683079e81b1178fae9703019c905ebda',
  'compute-channel/transport-http.js': 'b0de2aa2471930a4061e40a8d0c115502f41c0d669033e5d5e4b4db9d75cd7e6',
};

export function assertSdkArtifact(root) {
  const setupMessage = 'Run bash scripts/agent.sh setup in your existing guide directory to install SDK ' + SDK_VERSION;
  let version;
  try { ({ version } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))); }
  catch { throw Error(setupMessage); }
  if (version !== SDK_VERSION) throw Error(setupMessage);
  for (const [file, expected] of Object.entries(inspectedFiles)) {
    let actual;
    try { actual = createHash('sha256').update(readFileSync(path.join(root, 'dist', file))).digest('hex'); }
    catch { throw Error(setupMessage + ' (missing ' + file + ')'); }
    if (actual !== expected) throw Error('SDK ' + SDK_VERSION + ' differs from the inspected artifact at ' + file);
  }
}

export async function loadSdkPolkadot(root) {
  if (!process.execArgv.includes('--experimental-import-meta-resolve')) {
    throw Error('SDK ESM dependency resolution flag is missing. No payment attempted.');
  }
  const parent = pathToFileURL(path.join(root, 'dist', 'index.js')).href;
  const load = name => import(import.meta.resolve(name, parent));
  const [{decodeAddress, encodeAddress, cryptoWaitReady}, {Keyring}] = await Promise.all([
    load('@polkadot/util-crypto'), load('@polkadot/keyring'),
  ]);
  if (![decodeAddress, encodeAddress, cryptoWaitReady, Keyring].every(x => typeof x === 'function')) {
    throw Error('Invalid SDK ESM dependency exports. No payment attempted.');
  }
  return {decodeAddress, encodeAddress, cryptoWaitReady, Keyring};
}
