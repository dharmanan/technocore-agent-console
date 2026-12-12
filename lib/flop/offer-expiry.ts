const MAX_RPC_AGE_MS = 30000;

export type OfferExpiryStatus =
  | "valid_at_finalized_block"
  | "expired"
  | "unverified"
  | "invalid";

export function evaluateOfferExpiry(
  expiryBlock: unknown,
  network: Record<string, unknown> | null,
  now = Date.now()
): OfferExpiryStatus {
  if (
    typeof expiryBlock !== "string" ||
    !/^[0-9]{1,20}$/.test(expiryBlock)
  ) {
    return "invalid";
  }

  const expiry = BigInt(expiryBlock);

  if (
    expiry <= 0n ||
    expiry > 18446744073709551615n
  ) {
    return "invalid";
  }

  if (
    !network ||
    network.status !== "online" ||
    network.genesisVerified !== true ||
    network.stale !== false
  ) {
    return "unverified";
  }

  const block = network.finalizedBlock;

  if (
    typeof block !== "number" ||
    !Number.isSafeInteger(block) ||
    block < 0
  ) {
    return "unverified";
  }

  const verifiedAt = Date.parse(
    String(network.verifiedAt ?? "")
  );

  const age = now - verifiedAt;

  if (
    !Number.isFinite(verifiedAt) ||
    !Number.isFinite(age) ||
    age < 0 ||
    age >= MAX_RPC_AGE_MS
  ) {
    return "unverified";
  }

  return expiry <= BigInt(block)
    ? "expired"
    : "valid_at_finalized_block";
}
