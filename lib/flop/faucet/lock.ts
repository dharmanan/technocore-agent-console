import {
  decodeAddress,
  encodeAddress,
} from "@polkadot/util-crypto";

export async function withFaucetLock<T>(
  address: string,
  operation: () => Promise<T>
): Promise<T> {
  if (
    typeof navigator === "undefined" ||
    !navigator.locks ||
    typeof navigator.locks.request !== "function"
  ) {
    throw new Error("FAUCET_LOCK_UNAVAILABLE");
  }

  const publicKey = decodeAddress(address);

  if (publicKey.length !== 32) {
    throw new Error("INVALID_ADDRESS");
  }

  const normalized = encodeAddress(publicKey, 42);

  const name =
    "technocore.flop.testnet.faucet." + normalized;

  return navigator.locks.request(
    name,
    {
      mode: "exclusive",
      ifAvailable: true,
    },
    async lock => {
      if (!lock) {
        throw new Error("FAUCET_OPERATION_IN_PROGRESS");
      }

      return operation();
    }
  );
}
