import { hexToU8a } from "@polkadot/util";

import {
  settlementArgs,
  forceSettlePayable
} from "./browser-sdk-crypto";

import type { ApiPromise } from "@polkadot/api";

import {
  assertEvidenceCryptography
} from "./browser-session";

import {
  readRecovery
} from "./recovery-storage";

import {
  type InferenceApproval
} from "./inference-approval";

const GENESIS =
  "0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800";

function bytes(value: unknown, length: number): Uint8Array {
  if (
    typeof value !== "string" ||
    !/^0x(?:[0-9a-f]{2})+$/i.test(value) ||
    value.length !== 2 + length * 2
  ) {
    throw Error("INVALID_RECOVERY_CLAIM_BYTES");
  }

  return hexToU8a(value);
}

function amount(value: unknown): bigint {
  if (
    typeof value !== "string" ||
    !/^(0|[1-9][0-9]{0,38})$/.test(value)
  ) {
    throw Error("INVALID_RECOVERY_CLAIM_AMOUNT");
  }

  const result = BigInt(value);

  if (result >= (1n << 128n)) {
    throw Error("INVALID_RECOVERY_CLAIM_AMOUNT");
  }

  return result;
}

export async function buildVerifiedForceSettleArgs(
  wallet: string,
  channelId: string,
  password: string,
  chain?: {
    at: Awaited<ReturnType<ApiPromise["at"]>>;
    basePerTurn: bigint;
  }
) {
  const prepared = await readRecovery(
    wallet, channelId, "prepared", password
  ) as Record<string, unknown> | null;

  const evidence = await readRecovery(
    wallet, channelId, "verified", password
  ) as Record<string, unknown> | null;

  if (
    !prepared ||
    !evidence ||
    prepared.wallet !== wallet ||
    prepared.channelId !== channelId ||
    prepared.genesisHash !== GENESIS ||
    evidence.wallet !== wallet ||
    evidence.channel !== channelId ||
    typeof evidence.prompt !== "string" ||
    !prepared.approvalSnapshot
  ) {
    throw Error("RECOVERY_CLAIM_UNAVAILABLE");
  }

  const approval =
    prepared.approvalSnapshot as InferenceApproval;

  if (
    approval.wallet !== wallet ||
    approval.approvalId !== prepared.approvalId ||
    approval.genesisHash !== GENESIS ||
    approval.escrowRaw !== prepared.escrowRaw
  ) {
    throw Error("RECOVERY_APPROVAL_MISMATCH");
  }

  // Recovery may occur after the original opening approval expires.
  // Recheck the saved cryptographic evidence, not opening eligibility.
  await assertEvidenceCryptography(
    approval,
    { modelIdentity: evidence.modelIdentity },
    evidence.prompt,
    prepared,
    evidence
  );

  const claim = evidence.claim as Record<string, any>;

  if (
    !claim ||
    claim.channelId !== channelId ||
    claim.cooperative !== false ||
    claim.transcriptRef !== null ||
    !Array.isArray(claim.verifiedTurns) ||
    claim.verifiedTurns.length !== 1
  ) {
    throw Error("UNSUPPORTED_RECOVERY_CLAIM");
  }

  const payable = amount(claim.payable);

  if (payable > amount(approval.escrowRaw)) {
    throw Error("RECOVERY_PAYABLE_EXCEEDS_ESCROW");
  }

  const zero = "0x" + "00".repeat(32);

  const verifiedTurns = claim.verifiedTurns.map(turn => ({
    leafVersion: turn.leafVersion,
    turnIndex: turn.turnIndex,
    hIn: bytes(turn.hIn, 32),
    hOut: bytes(turn.hOut, 32),
    gN: amount(turn.gN),
    decodePolicyHash: bytes(turn.decodePolicyHash ?? zero, 32),
    hIds: bytes(turn.hIds ?? zero, 32),
    toplocCommitmentHash: bytes(
      turn.toplocCommitmentHash ?? zero, 32
    ),
    minerRecvMs: amount(turn.minerRecvMs),
    minerDoneMs: amount(turn.minerDoneMs),
    latencyMs: amount(turn.latencyMs),
    enclaveSig: bytes(turn.enclaveSig, 64),
    merklePath: turn.merklePath.map(
      (item: [string, boolean]) =>
        [bytes(item[0], 32), item[1]] as [Uint8Array, boolean]
    )
  }));

  const settlement = {
    channelId: bytes(claim.channelId, 32),
    finalRoot: bytes(claim.finalRoot, 32),
    aggregateGn: amount(claim.aggregateGn),
    payable,
    claimedMeasuredRoot: bytes(
      claim.claimedMeasuredRoot, 32
    ),
    agentReceiptSig: bytes(claim.agentReceiptSig, 64),
    transcriptRef: null,
    verifiedTurns,
    cooperative: false
  };

  if (chain) {
    const priceStorage =
      chain.at.query.computeChannel.channelPricePerGn;

    const evidenceStorage =
      chain.at.query.computeChannel.channelToplocEvidence;

    if (
      typeof priceStorage !== "function" ||
      typeof evidenceStorage !== "function"
    ) {
      throw Error("RECOVERY_CHAIN_POLICY_UNAVAILABLE");
    }

    const [price, toploc] = await Promise.all([
      priceStorage(channelId),
      evidenceStorage(channelId)
    ]) as unknown as [
      {
        isSome: boolean;
        unwrap(): { toString(): string };
      },
      {
        isSome: boolean;
        unwrap(): unknown;
      }
    ];

    if (price.isSome !== true) {
      throw Error("RECOVERY_CHANNEL_PRICE_UNVERIFIED");
    }

    const pricePerGn = amount(price.unwrap().toString());

    if (
      pricePerGn <= 0n ||
      pricePerGn !== amount(approval.pricePerGnRaw)
    ) {
      throw Error("RECOVERY_CHANNEL_PRICE_MISMATCH");
    }

    const expectedPayable = forceSettlePayable(
      chain.basePerTurn,
      verifiedTurns.length,
      settlement.aggregateGn,
      pricePerGn
    );

    if (
      payable !== expectedPayable ||
      expectedPayable > amount(approval.escrowRaw)
    ) {
      throw Error("RECOVERY_TARIFF_MISMATCH");
    }

    if (toploc.isSome !== true) {
      throw Error("RECOVERY_TOPLOC_EVIDENCE_MISSING");
    }
  }

  // Use the SDK's canonical argument encoder.
  return settlementArgs(settlement);
}
