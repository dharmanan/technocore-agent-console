'use strict';
// Shared constants and pure helpers. Nothing in here touches the network or the disk.

const RPC = 'wss://testnet.flop.network';
const GENESIS = '0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800';
const FAUCET = 'https://faucet.flop.network';
// Public block explorer. Its answers are only used as a hint where to look: every hint is verified against the RPC.
const EXPLORER = 'https://testnet.flopscan.io';
const TENSORMESH_URL = 'https://flop.tensormesh.app/api/miners';
const MINERS_URL = 'https://raw.githubusercontent.com/Tayadesu/flop-testnet-miners/main/miners.json';
const LIVE_URL = 'https://live.138-201-203-184.sslip.io/live';
const VOUCHER = '0x9eeb574d95c5fec6786b691f65a4b78ca519c5241883113a15418f44f7f076ee';
const FIRST_VOUCHER_BLOCK = 448897;
const MAX_DURATION = 1200;
const MODEL_RE = /^[a-z0-9][a-z0-9._\/-]{0,63}$/;

const UNIT = 10n ** 18n;
const parseFlop = (v) => {
  const s = String(v);
  if (!/^\d+(\.\d{1,18})?$/.test(s)) throw Error(`Invalid FLOP amount: ${s}`);
  const [w, f = ''] = s.split('.');
  return BigInt(w) * UNIT + BigInt(f.padEnd(18, '0'));
};
const fmt = (v) => {
  const s = BigInt(v).toString().padStart(19, '0');
  const f = s.slice(-18).replace(/0+$/, '');
  return s.slice(0, -18) + (f ? '.' + f : '');
};
const rawNum = (v) => BigInt(String(v).replace(/,/g, ''));
const hex64 = (v) => typeof v === 'string' && /^0x[0-9a-f]{64}$/i.test(v);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Strips control characters (including terminal escape sequences) from text that came from outside.
const clean = (v, max = Infinity) => String(v ?? '').replace(/[^\x20-\x7e\u00a0-\uffff\n]/g, '').slice(0, max);
// Times are always shown in UTC so the guide reads the same in every time zone.
const utc = (ms) => new Date(ms).toISOString().replace('T', ' ').slice(0, 19) + ' UTC';

// The public RPC rate limits bursts, so scans back off and retry instead of failing.
async function retry(fn, wait = sleep) {
  for (let i = 0; ; i++) {
    try { return await fn(); } catch (e) {
      if (i < 10 && /rate limit|-32999|429/i.test(String(e && e.message))) { await wait(Math.min(1000 * (i + 1), 8000)); continue; }
      throw e;
    }
  }
}

const lib = () => ({ ...require('@polkadot/api'), ...require('@polkadot/util-crypto') });
const normalize = (a) => {
  try { const { decodeAddress, encodeAddress } = lib(); return encodeAddress(decodeAddress(a), 42); } catch { return null; }
};

module.exports = {
  RPC, GENESIS, FAUCET, EXPLORER, TENSORMESH_URL, MINERS_URL, LIVE_URL,
  VOUCHER, FIRST_VOUCHER_BLOCK, MAX_DURATION, MODEL_RE, UNIT,
  parseFlop, fmt, rawNum, hex64, sleep, clean, utc, retry, lib, normalize,
};
