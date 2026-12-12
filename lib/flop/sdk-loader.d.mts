import type {
  claimTestnetAgentFunds,
  d10AgentClaimMessage,
  getFaucetChainInfo,
} from "@flop-labs/sdk";

export interface VerifiedSdk {
  defaultMaxFeeMultiplierRaw: (runtimeSpec: number) => bigint;
  claimTestnetAgentFunds: typeof claimTestnetAgentFunds;
  d10AgentClaimMessage: typeof d10AgentClaimMessage;
  getFaucetChainInfo: typeof getFaucetChainInfo;
}

export function loadVerifiedSdk(): Promise<VerifiedSdk>;
