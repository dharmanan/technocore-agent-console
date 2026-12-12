import test from "node:test";
import assert from "node:assert/strict";

import {
  encryptRecovery,
  decryptRecovery
} from "../../lib/flop/inference/recovery-crypto.ts";

const password = "test-only-password-2026";
const context = "flop:testnet:wallet-a:channel-a";

const intent = {
  version: 1,
  sessionSeed: "0x" + "ab".repeat(32),
  channelId: "0x" + "cd".repeat(32),
  escrow: "500000000000000000"
};

const encrypted = await encryptRecovery(
  intent, password, context
);

test("01 - recovery encryption roundtrip", async () => {
  assert.deepEqual(
    await decryptRecovery(encrypted, password, context),
    intent
  );
});

test("02 - plaintext seed not exposed", () => {
  assert.equal(
    JSON.stringify(encrypted).includes(intent.sessionSeed),
    false
  );
});

test("03 - wrong password rejected", async () => {
  await assert.rejects(
    decryptRecovery(encrypted, "wrong-password", context)
  );
});

test("04 - wrong wallet context rejected", async () => {
  await assert.rejects(
    decryptRecovery(
      encrypted,
      password,
      "flop:testnet:wallet-b:channel-a"
    )
  );
});

test("05 - wrong channel context rejected", async () => {
  await assert.rejects(
    decryptRecovery(
      encrypted,
      password,
      "flop:testnet:wallet-a:channel-b"
    )
  );
});

test("06 - ciphertext tampering rejected", async () => {
  const changed = {
    ...encrypted,
    ciphertext:
      (encrypted.ciphertext[0] === "0" ? "1" : "0") +
      encrypted.ciphertext.slice(1)
  };

  await assert.rejects(
    decryptRecovery(changed, password, context)
  );
});

test("07 - random salt and IV", async () => {
  const second = await encryptRecovery(
    intent, password, context
  );

  assert.notEqual(second.salt, encrypted.salt);
  assert.notEqual(second.iv, encrypted.iv);
  assert.notEqual(
    second.ciphertext, encrypted.ciphertext
  );
});

test("08 - unsupported version rejected", async () => {
  await assert.rejects(
    decryptRecovery(
      { ...encrypted, version: 2 },
      password,
      context
    )
  );
});

test("09 - malformed salt rejected", async () => {
  await assert.rejects(
    decryptRecovery(
      { ...encrypted, salt: "zz".repeat(32) },
      password,
      context
    )
  );
});

test("10 - invalid IV length rejected", async () => {
  await assert.rejects(
    decryptRecovery(
      { ...encrypted, iv: "00" },
      password,
      context
    )
  );
});

test("11 - short password rejected", async () => {
  await assert.rejects(
    encryptRecovery(intent, "123", context)
  );
});

test("12 - oversized recovery rejected", async () => {
  await assert.rejects(
    encryptRecovery(
      { data: "x".repeat(1048577) },
      password,
      context
    )
  );
});

test("13 - truncated ciphertext rejected", async () => {
  await assert.rejects(
    decryptRecovery(
      {
        ...encrypted,
        ciphertext: encrypted.ciphertext.slice(0, -2)
      },
      password,
      context
    )
  );
});

test("14 - modified salt rejected", async () => {
  await assert.rejects(
    decryptRecovery(
      {
        ...encrypted,
        salt:
          (encrypted.salt[0] === "0" ? "1" : "0") +
          encrypted.salt.slice(1)
      },
      password,
      context
    )
  );
});

test("15 - modified IV rejected", async () => {
  await assert.rejects(
    decryptRecovery(
      {
        ...encrypted,
        iv:
          (encrypted.iv[0] === "0" ? "1" : "0") +
          encrypted.iv.slice(1)
      },
      password,
      context
    )
  );
});
