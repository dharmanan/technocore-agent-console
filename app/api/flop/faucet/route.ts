import { NextResponse } from "next/server";
import {
  decodeAddress,
  encodeAddress,
} from "@polkadot/util-crypto";


export const dynamic = "force-dynamic";

const FAUCET = "https://faucet.flop.network/limits";

const GENESIS =
  "0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800";

export async function GET() {
  const headers = { "Cache-Control": "no-store" };
  const started = Date.now();

  try {
    const response = await fetch(FAUCET, {
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const data = await response.json();
    const faucet = data.faucet;
    const agent = faucet?.agent;

    if (
      data.network !== "testnet" ||
      data.claimService?.genesisHash !== GENESIS ||
      !agent ||
      !agent.queue ||
      !agent.pools
    ) {
      throw new Error("Invalid faucet response");
    }


    if (
      typeof faucet.signer !== "string" ||
      faucet.signer.length > 128
    ) {
      throw new Error("Invalid faucet signer");
    }

    const signerKey = decodeAddress(faucet.signer);

    if (signerKey.length !== 32) {
      throw new Error("Invalid faucet signer");
    }

    const signer = encodeAddress(signerKey, 42);

    return NextResponse.json({
      status: faucet.status,
      signerAddress: signer,
      genesisHash: GENESIS,
      refillSpendMultiplier: agent.refillSpendMultiplier,
      starterRequiresZeroBalanceOrSpend:
        agent.starterRequiresZeroBalanceOrSpend,
      payerAttributionSupported:
        agent.payerAttributionSupported,
      funded: faucet.funded,
      signingHeld: data.signingHeld,
      indexerReady: data.claimService.indexerReady,
      stale: data.stale,
      starterFlop: agent.grantFlop,
      refillFlop: agent.refillFlop,
      minimumSpendFlop: agent.minimumRefillSpendFlop,
      rolling24HourCapFlop: agent.rolling24HourCapFlop,
      cooldownSeconds: agent.cooldownSeconds,
      pendingGrants: faucet.pendingGrants,
      queue: {
        waiting: agent.queue.waiting,
        capacity: agent.queue.capacity,
        accepting: agent.queue.accepting,
      },
      pools: {
        starter: agent.pools.ordinaryStarter,
        refill: agent.pools.refill,
      },
      perClient: faucet.perClient,
      asOf: data.asOf,
      latencyMs: Date.now() - started,
      checkedAt: new Date().toISOString(),
    }, { headers });

  } catch (error) {
    return NextResponse.json({
      status: "unavailable",
      error: error instanceof Error
        ? error.message
        : "Unknown error",
      checkedAt: new Date().toISOString(),
    }, { headers });
  }
}
