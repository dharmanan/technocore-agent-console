import test from "node:test";
import assert from "node:assert/strict";
import { encodeAddress } from "@polkadot/util-crypto";

import {
  saveRecovery,
  readRecovery,
  listRecoveryChannels,
} from "../../lib/flop/inference/recovery-storage.ts";

const records = new Map();
const locks = new Map();

globalThis.window = {
  localStorage: {
    get length() { return records.size; },
    key: i => [...records.keys()][i] ?? null,
    getItem: k => records.get(k) ?? null,
    setItem: (k, v) => records.set(k, String(v)),
    removeItem: k => records.delete(k),
  },
};

Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: {
    locks: {
      async request(key, callback) {
        const previous = locks.get(key) ?? Promise.resolve();

        const operation = previous
          .catch(() => {})
          .then(callback);

        locks.set(key, operation);

        try {
          return await operation;
        } finally {
          if (locks.get(key) === operation) {
            locks.delete(key);
          }
        }
      }
    }
  }
});

const walletA = encodeAddress(new Uint8Array(32).fill(1), 42);
const walletB = encodeAddress(new Uint8Array(32).fill(2), 42);

const channelA = "0x" + "ab".repeat(32);
const channelB = "0x" + "cd".repeat(32);
const channelC = "0x" + "ef".repeat(32);

const password = "test-only-password-2026";

const intent = {
  sessionSeed: "0x" + "12".repeat(32),
  channelId: channelA,
  escrow: "500000000000000000",
};

const receipt = {
  channelId: channelA,
  verified: true,
  amount: "450000000000000000",
};

test("01 - absent recovery returns null", async () => {
  assert.equal(
    await readRecovery(walletA, channelA, "prepared", password),
    null
  );
});

test("02 - prepared recovery persisted", async () => {
  await saveRecovery(
    walletA, channelA, "prepared", password, intent
  );

  assert.deepEqual(
    await readRecovery(walletA, channelA, "prepared", password),
    intent
  );
});

test("03 - session seed not stored in plaintext", () => {
  assert.equal(
    [...records.values()].some(v => v.includes(intent.sessionSeed)),
    false
  );
});

test("04 - prepared record cannot be overwritten", async () => {
  await assert.rejects(
    saveRecovery(walletA, channelA, "prepared", password, {}),
    /RECOVERY_ALREADY_EXISTS/
  );
});

test("05 - verified requires prepared", async () => {
  await assert.rejects(
    saveRecovery(walletA, channelB, "verified", password, receipt),
    /PREPARED_RECOVERY_MISSING/
  );
});

test("06 - verified record persisted separately", async () => {
  await saveRecovery(
    walletA, channelA, "verified", password, receipt
  );

  assert.deepEqual(
    await readRecovery(walletA, channelA, "verified", password),
    receipt
  );

  assert.deepEqual(
    await readRecovery(walletA, channelA, "prepared", password),
    intent
  );
});

test("07 - verified record cannot be overwritten", async () => {
  await assert.rejects(
    saveRecovery(walletA, channelA, "verified", password, {}),
    /RECOVERY_ALREADY_EXISTS/
  );
});

test("08 - wallet isolation", async () => {
  assert.equal(
    await readRecovery(walletB, channelA, "prepared", password),
    null
  );

  assert.deepEqual(listRecoveryChannels(walletB), []);
});

test("09 - wrong password rejected", async () => {
  await assert.rejects(
    readRecovery(walletA, channelA, "prepared", "wrong-password")
  );
});

test("10 - channel listing deduplicates stages", () => {
  assert.deepEqual(listRecoveryChannels(walletA), [channelA]);
});

test("11 - invalid channel rejected", async () => {
  await assert.rejects(
    readRecovery(walletA, "invalid", "prepared", password),
    /INVALID_CHANNEL_ID/
  );
});

test("12 - concurrent writes cannot overwrite", async () => {
  const results = await Promise.allSettled([
    saveRecovery(walletA, channelB, "prepared", password, { n: 1 }),
    saveRecovery(walletA, channelB, "prepared", password, { n: 2 }),
  ]);

  assert.equal(
    results.filter(r => r.status === "fulfilled").length, 1
  );

  assert.equal(
    results.filter(r => r.status === "rejected").length, 1
  );
});

test("13 - missing Web Locks fails closed", async () => {
  const previous = navigator.locks;
  navigator.locks = undefined;

  try {
    await assert.rejects(
      saveRecovery(walletA, channelC, "prepared", password, intent),
      /RECOVERY_LOCK_UNAVAILABLE/
    );
  } finally {
    navigator.locks = previous;
  }
});

test("14 - storage quota failure blocks persistence", async () => {
  const previous = window.localStorage.setItem;

  window.localStorage.setItem = () => {
    throw new Error("QUOTA_EXCEEDED");
  };

  try {
    await assert.rejects(
      saveRecovery(walletA, channelC, "prepared", password, intent),
      /QUOTA_EXCEEDED/
    );
  } finally {
    window.localStorage.setItem = previous;
  }

  assert.equal(
    await readRecovery(walletA, channelC, "prepared", password),
    null
  );
});

test("15 - copied ciphertext rejected across stages", async () => {
  const key = [...records.keys()].find(
    k => k.includes(channelB) && k.endsWith(".prepared")
  );

  const target = key.replace(/\.prepared$/, ".verified");

  records.set(target, records.get(key));

  try {
    await assert.rejects(
      readRecovery(walletA, channelB, "verified", password)
    );
  } finally {
    records.delete(target);
  }
});
