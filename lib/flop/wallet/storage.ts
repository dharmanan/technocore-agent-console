import type { WalletRecord } from "./keystore";

const STORAGE_KEY = "technocore.flop.testnet.wallet.v1";

function validRecord(value: unknown): value is WalletRecord {
  if (!value || typeof value !== "object") return false;

  const record = value as WalletRecord;

  return (
    typeof record.address === "string" &&
    record.address.length <= 128 &&
    ["sr25519", "ed25519"].includes(record.type) &&
    typeof record.keystore?.address === "string" &&
    typeof record.keystore?.encoded === "string" &&
    Array.isArray(record.keystore?.encoding?.type) &&
    record.keystore.encoding.type.includes("scrypt") &&
    record.keystore.encoding.type.includes("xsalsa20-poly1305")
  );
}

export function loadWallet(): WalletRecord | null {
  if (typeof window === "undefined") return null;

  const raw = window.localStorage.getItem(STORAGE_KEY);

  if (!raw) return null;

  if (raw.length > 65536) {
    throw new Error("INVALID_STORED_WALLET");
  }

  const record: unknown = JSON.parse(raw);

  if (!validRecord(record)) {
    throw new Error("INVALID_STORED_WALLET");
  }

  return record;
}

export function saveWallet(record: WalletRecord): void {
  if (!validRecord(record)) {
    throw new Error("INVALID_WALLET");
  }

  if (window.localStorage.getItem(STORAGE_KEY) !== null) {
    throw new Error("WALLET_ALREADY_EXISTS");
  }

  const safeRecord = {
    address: record.address,
    type: record.type,
    keystore: {
      address: record.keystore.address,
      encoded: record.keystore.encoded,
      encoding: {
        content: record.keystore.encoding.content,
        type: record.keystore.encoding.type,
        version: record.keystore.encoding.version,
      },
      meta: {},
    },
  };

  window.localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify(safeRecord)
  );
}

export function forgetWallet(
  expectedAddress: string
): void {
  const current = loadWallet();

  if (!current || current.address !== expectedAddress) {
    throw new Error("WALLET_MISMATCH");
  }

  window.localStorage.removeItem(STORAGE_KEY);
}

export function downloadWallet(record: WalletRecord): void {
  if (!validRecord(record)) {
    throw new Error("INVALID_WALLET");
  }

  const keystore = {
    address: record.keystore.address,
    encoded: record.keystore.encoded,
    encoding: record.keystore.encoding,
    meta: {},
  };

  const blob = new Blob(
    [JSON.stringify(keystore, null, 2)],
    { type: "application/json" }
  );

  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");

  link.href = url;
  link.download = `flop-testnet-${record.address.slice(0, 12)}.json`;

  document.body.appendChild(link);
  link.click();
  link.remove();

  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
