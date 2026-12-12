"use client";

import { withUnlockedWallet } from "../wallet/keystore";

import type { SignerPayloadJSON } from "@polkadot/types/types";

import {
  validateInferenceApproval,
  type InferenceApproval
} from "./inference-approval";

import { withBrowserChain } from "./browser-chain";

import {
  assertSignedOpenCryptography
} from "./signed-open-call";

import {
  prepareSignedOpenRecovery
} from "./signed-open-recovery";

import {
  assertSignedOpenBudget
} from "./signed-open-budget";

import {
  assertOpeningPayloadFreshness
} from "./signer-payload-guard";

import {
  consumeInferenceApproval
} from "./approval-consumption";

import {
  listRecoveryChannels
} from "./recovery-storage";

export async function prepareBrowserOpeningSignature(
  input: InferenceApproval,
  source: SignerPayloadJSON,
  signed: Parameters<typeof assertSignedOpenCryptography>[3],
  password: string,
  wallet: Parameters<typeof withUnlockedWallet>[0]
) {
  const approval = validateInferenceApproval(input);
  const payload = structuredClone(source);
  const offer = structuredClone(signed);

  const walletRecord = structuredClone(wallet);

  if (walletRecord.address !== approval.wallet) {
    throw Error("SIGNING_WALLET_MISMATCH");
  }

  if (
    typeof window === "undefined" ||
    !navigator.locks
  ) {
    throw Error("BROWSER_SIGNING_LOCK_UNAVAILABLE");
  }

  const lock =
    "technocore.flop.opening." + approval.wallet;

  return navigator.locks.request(lock, async () => {
    if (listRecoveryChannels(approval.wallet).length > 0) {
      throw Error("EXISTING_CHANNEL_REQUIRES_REVIEW");
    }

    return withBrowserChain(async api => {
      const checked = await assertSignedOpenCryptography(
        api, approval, payload.method, offer
      );

      await assertOpeningPayloadFreshness(
        api, approval, payload, checked.callHex
      );

      await assertSignedOpenBudget(
        api, approval, checked.callHex
      );

      const prepared = await prepareSignedOpenRecovery(
        api, approval, checked.callHex, offer, password
      );

      await assertOpeningPayloadFreshness(
        api, approval, payload, checked.callHex
      );

      const budget = await assertSignedOpenBudget(
        api, approval, checked.callHex
      );

      const signature = await withUnlockedWallet(
        walletRecord,
        password,
        async pair => {
          const fresh = await assertOpeningPayloadFreshness(
            api, approval, payload, checked.callHex
          );

          await assertSignedOpenBudget(
            api, approval, checked.callHex
          );

          const signingPayload = api.registry.createType(
            "ExtrinsicPayload",
            fresh.payload,
            { version: fresh.payload.version }
          );

          await consumeInferenceApproval(approval);

          validateInferenceApproval(approval);

          const result = signingPayload.sign(pair);

          if (
            typeof result.signature !== "string" ||
            !/^0x[0-9a-fA-F]{130}$/.test(result.signature)
          ) {
            throw Error("INVALID_WALLET_SIGNATURE");
          }

          return result.signature;
        }
      );

      return Object.freeze({
        approvalId: approval.approvalId,
        channelId: prepared.channelId,
        callHex: checked.callHex,
        recoveryPersisted: true as const,
        approvalConsumed: true as const,
        budget,
        signature,
        signatureCreated: true as const,
        paymentReady: false as const
      });
    });
  });
}
