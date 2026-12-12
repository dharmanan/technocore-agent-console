import type { ApiPromise } from "@polkadot/api";

export function withFeeApi<T>(
  network: Record<string, unknown>,
  operation: (api: ApiPromise) => Promise<T>
): Promise<T>;


export function readVerifiedNetwork(): Promise<{
  genesisHash: string;
  finalizedHash: string;
  finalizedBlock: number;
  verifiedAt: string;
}>;
