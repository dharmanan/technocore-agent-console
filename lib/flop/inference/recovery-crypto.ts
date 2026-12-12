const ITERATIONS = 600000;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

export type EncryptedRecovery = {
  version: 1;
  salt: string;
  iv: string;
  ciphertext: string;
};

function hex(bytes: Uint8Array): string {
  return Array.from(
    bytes,
    b => b.toString(16).padStart(2, "0")
  ).join("");
}

function unhex(value: string): Uint8Array<ArrayBuffer> {
  if (
    typeof value !== "string" ||
    !/^(?:[0-9a-f]{2})+$/.test(value)
  ) {
    throw new Error("INVALID_RECOVERY_ENCODING");
  }

  return Uint8Array.from(
    value.match(/../g)!,
    b => parseInt(b, 16)
  );
}

async function deriveKey(
  password: string,
  salt: Uint8Array<ArrayBuffer>
): Promise<CryptoKey> {
  if (password.length < 8) {
    throw new Error("PASSWORD_TOO_SHORT");
  }

  const bytes = encoder.encode(password);

  try {
    const material = await crypto.subtle.importKey(
      "raw", bytes, "PBKDF2", false, ["deriveKey"]
    );

    return await crypto.subtle.deriveKey(
      {
        name: "PBKDF2",
        hash: "SHA-256",
        salt,
        iterations: ITERATIONS,
      },
      material,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"]
    );
  } finally {
    bytes.fill(0);
  }
}

export async function encryptRecovery(
  value: unknown,
  password: string,
  context: string
): Promise<EncryptedRecovery> {
  const salt = crypto.getRandomValues(new Uint8Array(32));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(password, salt);
  const plaintext = encoder.encode(JSON.stringify(value));

  try {
    if (plaintext.length > 1048576) {
      throw new Error("RECOVERY_RECORD_TOO_LARGE");
    }

    const encrypted = await crypto.subtle.encrypt(
      {
        name: "AES-GCM",
        iv,
        additionalData: encoder.encode(context),
        tagLength: 128,
      },
      key,
      plaintext
    );

    return {
      version: 1,
      salt: hex(salt),
      iv: hex(iv),
      ciphertext: hex(new Uint8Array(encrypted)),
    };
  } finally {
    plaintext.fill(0);
  }
}

export async function decryptRecovery(
  record: EncryptedRecovery,
  password: string,
  context: string
): Promise<unknown> {
  if (
    record.version !== 1 ||
    typeof record.salt !== "string" ||
    record.salt.length !== 64 ||
    typeof record.iv !== "string" ||
    record.iv.length !== 24 ||
    typeof record.ciphertext !== "string" ||
    record.ciphertext.length < 32 ||
    record.ciphertext.length > 2097184
  ) {
    throw new Error("INVALID_RECOVERY_RECORD");
  }

  const salt = unhex(record.salt);
  const iv = unhex(record.iv);
  const ciphertext = unhex(record.ciphertext);
  const key = await deriveKey(password, salt);

  const plaintext = new Uint8Array(
    await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv,
        additionalData: encoder.encode(context),
        tagLength: 128,
      },
      key,
      ciphertext
    )
  );

  try {
    return JSON.parse(decoder.decode(plaintext));
  } finally {
    plaintext.fill(0);
  }
}
