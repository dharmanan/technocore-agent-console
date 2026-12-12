'use strict';

const { privateRead, privateWrite } = require('./signed-observation.cjs');
const NAME = 'miner-health.json';
const MINUTE = 60_000;
const AGE = 60 * MINUTE;

function loadHealth(dir) {
  const entries = privateRead(dir, NAME);
  return Array.isArray(entries) ? entries : [];
}

function keys(candidate) {
  return [
    ['miner', candidate.miner],
    ['operator', candidate.operator || new URL(candidate.endpoint).hostname],
  ];
}

function cooldown(entries, candidate, now = Date.now()) {
  return Math.max(0, ...keys(candidate).map(([scope, key]) => {
    const entry = entries.find(row => row?.scope === scope && row.key === key);
    return Number.isSafeInteger(entry?.until) && entry.until <= now + AGE ? entry.until - now : 0;
  }));
}

function penalty(entries, candidate, now = Date.now()) {
  return keys(candidate).reduce((sum, [scope, key]) => {
    const row = entries.find(entry => entry?.scope === scope && entry.key === key);
    return sum + (Number.isSafeInteger(row?.at) && row.at <= now && now - row.at < AGE &&
      Number.isInteger(row.strikes) && row.strikes > 0 && row.strikes <= 6 ? row.strikes : 0);
  }, 0);
}

function recordHealth(dir, candidate, outcome, now = Date.now()) {
  if (!['unavailable', 'inference'].includes(outcome)) return;
  const targets = keys(candidate);
  const old = loadHealth(dir).filter(row => Number.isSafeInteger(row?.at) && row.at <= now && now - row.at < AGE);
  const next = old.filter(row => !targets.some(([scope, key]) => row.scope === scope && row.key === key));
  if (outcome === 'unavailable') {
    for (const [scope, key] of targets) {
      const previous = old.find(row => row.scope === scope && row.key === key);
      const strikes = Math.min(6, (Number.isInteger(previous?.strikes) ? previous.strikes : 0) + 1);
      const delay = scope === 'operator' ? (strikes < 2 ? 0 : Math.min(4, strikes - 1) * MINUTE) : strikes * MINUTE;
      next.push({ scope, key, at: now, until: now + delay, strikes });
    }
  } else {
    // A healthy miner clears its own cooldown, not failures of its siblings.
    const operator = old.find(row => row.scope === targets[1][0] && row.key === targets[1][1]);
    if (operator) next.push(operator);
  }
  privateWrite(dir, NAME, next.slice(-128));
}

module.exports = { loadHealth, cooldown, penalty, recordHealth };
