import type { ApiPromise } from "@polkadot/api";

export const MIN_BALANCE_RESERVE: bigint;
export const FOLLOWUP_FLOOR: bigint;
export const SETTLEMENT_ALLOWANCE: bigint;

export function formatFlop(raw: bigint): string;

export function feePlan(
  open: bigint,
  timeout: bigint,
  finalize: bigint
): {
  open: bigint;
  timeout: bigint;
  finalize: bigint;
  recovery: bigint;
  settlementAllowance: bigint;
  total: bigint;
};

export function quoteTransfer(
  api: ApiPromise,
  sender: string,
  recipient: string,
  amountRaw: bigint
): Promise<{
  method: string;
  feeRaw: string;
  feeFlop: string;
  amountRaw: string;
  estimatedAt: string;
  submitted: false;
}>;
