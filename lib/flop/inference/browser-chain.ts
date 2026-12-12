"use client";

import { ApiPromise, WsProvider } from "@polkadot/api";

const RPC = "wss://testnet.flop.network";

const GENESIS =
  "0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800";

export async function withBrowserChain<T>(
  operation: (api: ApiPromise) => Promise<T>
): Promise<T> {
  if (typeof window === "undefined") {
    throw new Error("BROWSER_CHAIN_REQUIRED");
  }

  const provider = new WsProvider(RPC, false);

  let api: ApiPromise | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let expired = false;

  const connect = async () => {
    await provider.connect();

    if (expired) {
      await provider.disconnect();
      throw new Error("BROWSER_RPC_TIMEOUT");
    }

    api = await ApiPromise.create({
      provider,
      throwOnConnect: true,
      noInitWarn: true
    });

    if (expired) {
      await api.disconnect();
      throw new Error("BROWSER_RPC_TIMEOUT");
    }

    if (
      api.genesisHash.toHex().toLowerCase() !== GENESIS ||
      api.registry.chainDecimals[0] !== 18
    ) {
      throw new Error("BROWSER_CHAIN_MISMATCH");
    }

    return api;
  };

  try {
    const connected = await Promise.race([
      connect(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          expired = true;
          reject(new Error("BROWSER_RPC_TIMEOUT"));
        }, 15000);
      })
    ]);

    clearTimeout(timer);

    return await operation(connected);
  } finally {
    expired = true;
    clearTimeout(timer);

    try {
      if (api) await api.disconnect();
      else await provider.disconnect();
    } catch {}
  }
}
