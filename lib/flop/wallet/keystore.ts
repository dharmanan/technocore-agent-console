import { getPublicKey } from "@scure/sr25519";
import { Keyring } from "@polkadot/keyring";
import {
  cryptoWaitReady,
  mnemonicGenerate,
  mnemonicValidate,
  decodeAddress,
  encodeAddress,
} from "@polkadot/util-crypto";

type WalletType = "sr25519" | "ed25519";

export type WalletJson = ReturnType<
  ReturnType<Keyring["addFromUri"]>["toJson"]
>;

export type WalletRecord = {
  address: string;
  type: WalletType;
  keystore: WalletJson;
};

function requirePassword(password: string) {
  if (password.length < 8) {
    throw new Error("PASSWORD_TOO_SHORT");
  }
}

async function makeKeyring(type: WalletType) {
  if (!await cryptoWaitReady()) {
    throw new Error("CRYPTO_UNAVAILABLE");
  }

  return new Keyring({
    type,
    ss58Format: 42,
  });
}

export async function createWallet(password: string) {
  requirePassword(password);

  const keyring = await makeKeyring("sr25519");
  const phrase = mnemonicGenerate(24);
  const pair = keyring.addFromMnemonic(phrase);

  try {
    return {
      address: pair.address,
      type: "sr25519" as const,
      keystore: pair.toJson(password),
      phrase,
    };
  } finally {
    pair.lock();
  }
}

export async function importPrivateKey(
  secret: string,
  password: string,
  type: WalletType
): Promise<WalletRecord> {
  requirePassword(password);

  const normalized = secret.trim().replace(/^0x/i, "");

  const seedFormat = /^[a-fA-F0-9]{64}$/.test(normalized);
  const expandedFormat = /^[a-fA-F0-9]{128}$/.test(normalized);

  if (
    !seedFormat &&
    !(expandedFormat && type === "sr25519")
  ) {
    throw new Error("INVALID_PRIVATE_KEY");
  }

  const keyring = await makeKeyring(type);

  const bytes = Uint8Array.from(
    normalized.match(/.{2}/g)!,
    value => Number.parseInt(value, 16)
  );

  let pair;

  try {
    pair = seedFormat
      ? keyring.addFromSeed(bytes)
      : keyring.createFromPair({
          publicKey: getPublicKey(bytes),
          secretKey: bytes,
        });

    const challenge = globalThis.crypto.getRandomValues(
      new Uint8Array(32)
    );

    const signature = pair.sign(challenge);

    if (!pair.verify(
      challenge,
      signature,
      pair.publicKey
    )) {
      throw new Error("PRIVATE_KEY_VERIFICATION_FAILED");
    }

    return {
      address: pair.address,
      type,
      keystore: pair.toJson(password),
    };
  } finally {
    pair?.lock();
    bytes.fill(0);
  }
}

export async function importRecoveryPhrase(
  phrase: string,
  password: string,
  type: WalletType
): Promise<WalletRecord> {
  requirePassword(password);

  const normalized = phrase.trim().split(/\s+/).join(" ");

  if (!mnemonicValidate(normalized)) {
    throw new Error("INVALID_RECOVERY_PHRASE");
  }

  const keyring = await makeKeyring(type);
  const pair = keyring.addFromMnemonic(normalized);

  try {
    return {
      address: pair.address,
      type,
      keystore: pair.toJson(password),
    };
  } finally {
    pair.lock();
  }
}

export async function importJson(
  text: string,
  password: string
): Promise<WalletRecord> {
  if (text.length > 65536) {
    throw new Error("INVALID_KEYSTORE");
  }

  const json = JSON.parse(text);

  if (
    !json ||
    typeof json.address !== "string" ||
    typeof json.encoded !== "string" ||
    !Array.isArray(json.encoding?.content) ||
    !Array.isArray(json.encoding?.type) ||
    !json.encoding.type.includes("scrypt") ||
    !json.encoding.type.includes("xsalsa20-poly1305")
  ) {
    throw new Error("INVALID_KEYSTORE");
  }

  const type = json.encoding.content[1];

  if (type !== "sr25519" && type !== "ed25519") {
    throw new Error("UNSUPPORTED_KEY_TYPE");
  }

  const keyring = await makeKeyring(type);
  const pair = keyring.addFromJson(json);

  try {
    pair.decodePkcs8(password);

    const expected = encodeAddress(
      decodeAddress(json.address), 42
    );

    if (pair.address !== expected) {
      throw new Error("ADDRESS_MISMATCH");
    }

    return {
      address: expected,
      type,
      keystore: json,
    };
  } finally {
    pair.lock();
  }
}

export async function exportPrivateKey(
  record: WalletRecord,
  password: string
): Promise<{
  privateKey: string;
  format: "sr25519-expanded-64";
  address: string;
}> {
  if (record.type !== "sr25519") {
    throw new Error("UNSUPPORTED_EXPORT_TYPE");
  }

  const verified = await importJson(
    JSON.stringify(record.keystore),
    password
  );

  if (
    verified.address !== record.address ||
    verified.type !== record.type
  ) {
    throw new Error("ADDRESS_MISMATCH");
  }

  const ring = await makeKeyring("sr25519");
  const pair = ring.createFromJson(verified.keystore);

  let encoded: Uint8Array | undefined;
  let secret: Uint8Array | undefined;

  const same = (a: Uint8Array, b: Uint8Array) =>
    a.length === b.length &&
    a.every((value, i) => value === b[i]);

  try {
    pair.decodePkcs8(password);

    encoded = pair.encodePkcs8();

    const header = new Uint8Array([
      48,83,2,1,1,48,5,6,3,43,101,112,4,34,4,32
    ]);

    const divider = new Uint8Array([
      161,35,3,33,0
    ]);

    if (
      encoded.length !== 117 ||
      !same(encoded.subarray(0, 16), header) ||
      !same(encoded.subarray(80, 85), divider) ||
      !same(encoded.subarray(85), pair.publicKey)
    ) {
      throw new Error("UNSUPPORTED_PRIVATE_KEY_FORMAT");
    }

    secret = Uint8Array.from(encoded.subarray(16, 80));

    const publicKey = getPublicKey(secret);

    if (
      !same(publicKey, pair.publicKey) ||
      encodeAddress(publicKey, 42) !== record.address
    ) {
      throw new Error("PRIVATE_KEY_VERIFICATION_FAILED");
    }

    const restored = ring.createFromPair({
      publicKey,
      secretKey: secret,
    });

    try {
      const challenge = globalThis.crypto.getRandomValues(
        new Uint8Array(32)
      );

      if (!pair.verify(
        challenge,
        restored.sign(challenge),
        pair.publicKey
      )) {
        throw new Error("PRIVATE_KEY_VERIFICATION_FAILED");
      }

      return {
        privateKey: "0x" + Array.from(
          secret,
          value => value.toString(16).padStart(2, "0")
        ).join(""),
        format: "sr25519-expanded-64",
        address: record.address,
      };
    } finally {
      restored.lock();
    }
  } finally {
    pair.lock();
    secret?.fill(0);
    encoded?.fill(0);
  }
}

export async function signFaucetClaim(
  record: WalletRecord,
  password: string,
  nonce: string
): Promise<{
  address: string;
  nonce: string;
  signature: string;
}> {
  const genesis =
    "0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800";

  if (!/^(0|[1-9][0-9]{0,18})$/.test(nonce)) {
    throw new Error("INVALID_NONCE");
  }

  if (record.type !== "sr25519") {
    throw new Error("UNSUPPORTED_FAUCET_KEY_TYPE");
  }

  const verified = await importJson(
    JSON.stringify(record.keystore),
    password
  );

  if (
    verified.address !== record.address ||
    verified.type !== record.type
  ) {
    throw new Error("ADDRESS_MISMATCH");
  }

  const ring = await makeKeyring(record.type);
  const pair = ring.createFromJson(verified.keystore);

  try {
    pair.decodePkcs8(password);

    const address = encodeAddress(pair.publicKey, 42);

    if (address !== record.address) {
      throw new Error("ADDRESS_MISMATCH");
    }

    const message = new TextEncoder().encode(
      [
        "flop-faucet-agent/v1",
        genesis,
        address,
        nonce,
      ].join("|")
    );

    const signature = pair.sign(message);

    if (
      signature.length !== 64 ||
      !pair.verify(message, signature, pair.publicKey)
    ) {
      throw new Error("FAUCET_SIGNATURE_INVALID");
    }

    return {
      address,
      nonce,
      signature: "0x" + Array.from(
        signature,
        value => value.toString(16).padStart(2, "0")
      ).join(""),
    };
  } finally {
    pair.lock();
  }
}


/**
 * Run a bounded wallet operation inside the browser.
 * The unlocked keypair must never be exported or persisted.
 */
export async function withUnlockedWallet<T>(
  record: WalletRecord,
  password: string,
  operation: (
    pair: ReturnType<Keyring["addFromUri"]>
  ) => Promise<T>
): Promise<T> {
  if (typeof window === "undefined") {
    throw new Error("BROWSER_WALLET_REQUIRED");
  }

  requirePassword(password);

  if (record.type !== "sr25519") {
    throw new Error("UNSUPPORTED_INFERENCE_KEY_TYPE");
  }

  const verified = await importJson(
    JSON.stringify(record.keystore),
    password
  );

  if (
    verified.address !== record.address ||
    verified.type !== record.type
  ) {
    throw new Error("ADDRESS_MISMATCH");
  }

  const ring = await makeKeyring(record.type);
  const pair = ring.createFromJson(verified.keystore);

  try {
    pair.decodePkcs8(password);

    if (
      pair.isLocked ||
      encodeAddress(pair.publicKey, 42) !== record.address
    ) {
      throw new Error("WALLET_UNLOCK_FAILED");
    }

    return await operation(pair);
  } finally {
    pair.lock();
  }
}
