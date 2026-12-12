"use client";

import { ApiPromise, WsProvider } from "@polkadot/api";
import { decodeAddress, encodeAddress } from "@polkadot/util-crypto";
import { withUnlockedWallet, type WalletRecord } from "../wallet/keystore";

const RPC = "wss://testnet.flop.network";

const GENESIS =
  "0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800";
let testApi: ApiPromise | undefined;

export function setBrowserChainForTests(api?: ApiPromise) {
  if (process.env.NODE_ENV !== "test") throw Error("TEST_ADAPTERS_DISABLED");
  testApi = api;
}

export async function withBrowserChain<T>(
  operation: (api: ApiPromise) => Promise<T>
): Promise<T> {
  if (typeof window === "undefined") {
    throw new Error("BROWSER_CHAIN_REQUIRED");
  }

  if (process.env.NODE_ENV === "test" && testApi) return operation(testApi);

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

// Read-only quote for the exact finalized channel and call. This never signs
// or submits; recovery requires a separate explicit authorization.
export type RecoveryAction =
  "timeout" | "finalize" | "forceSettle";

export async function quoteChannelRecovery(
  api: ApiPromise,
  wallet: string,
  channelId: string,
  action: RecoveryAction,
  password?: string
) {
  const account = encodeAddress(decodeAddress(wallet), 42);
  if (!/^0x[0-9a-f]{64}$/.test(channelId) || api.genesisHash.toHex().toLowerCase() !== GENESIS) throw Error("RECOVERY_CHAIN_MISMATCH");
  const [health, head] = await Promise.all([api.rpc.system.health(), api.rpc.chain.getFinalizedHead()]);
  if (health.isSyncing.isFalse !== true) throw Error("RECOVERY_CHAIN_UNAVAILABLE");
  const [header, at] = await Promise.all([api.rpc.chain.getHeader(head), api.at(head)]);
  if (header.hash.toHex().toLowerCase() !== head.toHex().toLowerCase()) throw Error("RECOVERY_FINALITY_MISMATCH");
  const block = BigInt(header.number.toString());
  const raw = await at.query.computeChannel.channels(channelId) as unknown as {
    isSome?: boolean; unwrap?: () => { agent: { toString(): string }; state: { type: string; asSettling?: { challengeEnd: { toString(): string } } }; openedAt: { toString(): string }; sla: { maxDuration: { toString(): string } } };
  };
  if (raw?.isSome !== true || typeof raw.unwrap !== "function") throw Error("RECOVERY_CHANNEL_UNAVAILABLE");
  const channel = raw.unwrap();
  if (encodeAddress(decodeAddress(channel.agent.toString()), 42) !== account) throw Error("RECOVERY_CHANNEL_OWNER_MISMATCH");
  if (action === "timeout") {
    if (channel.state.type !== "Open" || block <= BigInt(channel.openedAt.toString()) + BigInt(channel.sla.maxDuration.toString())) throw Error("RECOVERY_NOT_ELIGIBLE");
  } else if (action === "finalize") {
    if (channel.state.type !== "Settling" || !channel.state.asSettling || block <= BigInt(channel.state.asSettling.challengeEnd.toString())) throw Error("RECOVERY_NOT_ELIGIBLE");
  } else if (action === "forceSettle") {
    if (channel.state.type !== "Open") {
      throw Error("RECOVERY_NOT_ELIGIBLE");
    }

    if (block > BigInt(channel.openedAt.toString()) +
        BigInt(channel.sla.maxDuration.toString())) {
      throw Error("RECOVERY_CHANNEL_EXPIRED");
    }

    if (!password) {
      throw Error("RECOVERY_PASSWORD_REQUIRED");
    }
  } else {
    throw Error("RECOVERY_ACTION_UNSUPPORTED");
  }

  let callArgs: unknown[] = [channelId];

  if (action === "forceSettle") {
    const { buildVerifiedForceSettleArgs } =
      await import("./recovery-claim");

    const base = at.consts.computeChannel?.basePerTurn;

    if (!base) {
      throw Error("RECOVERY_CHAIN_TARIFF_UNAVAILABLE");
    }

    const basePerTurn = BigInt(base.toString());

    if (basePerTurn < 0n || basePerTurn >= (1n << 128n)) {
      throw Error("RECOVERY_CHAIN_TARIFF_INVALID");
    }

    callArgs = await buildVerifiedForceSettleArgs(
      account,
      channelId,
      password!,
      { at, basePerTurn }
    );
  }

  const call = api.tx.computeChannel[action];

  if (typeof call !== "function") {
    throw Error("RECOVERY_CALL_UNAVAILABLE");
  }

  const tx = call(...callArgs);


  const fee = BigInt((await tx.paymentInfo(account, { tip: 0 })).partialFee.toString());
  if (fee <= 0n || fee >= (1n << 128n)) throw Error("RECOVERY_FEE_UNVERIFIED");
  return Object.freeze({ action, channelId, wallet: account, finalizedHash: head.toHex(), finalizedBlock: block.toString(),
    callHex: tx.method.toHex().toLowerCase(), feeRaw: fee.toString(), paymentReady: false as const });
}

// Verify the precise finalized settlement extrinsic and both agent-voucher
// issuance events. A missing event is an unverified result, not evidence of
// zero issuance. This operation only reads chain data.
export async function verifyChannelVoucher(api: ApiPromise, wallet: string, channelId: string, txHash: string, blockNumber: number) {
  const account = encodeAddress(decodeAddress(wallet), 42);
  const voucher = "0x9eeb574d95c5fec6786b691f65a4b78ca519c5241883113a15418f44f7f076ee";
  if (api.genesisHash.toHex().toLowerCase() !== GENESIS || !/^0x[0-9a-f]{64}$/.test(channelId) ||
      !/^0x[0-9a-f]{64}$/i.test(txHash) || !Number.isSafeInteger(blockNumber) || blockNumber < 448897) throw Error("INVALID_VOUCHER_QUERY");
  const [health, finalized] = await Promise.all([api.rpc.system.health(), api.rpc.chain.getFinalizedHead()]);
  if (health.isSyncing.isFalse !== true) throw Error("RECOVERY_CHAIN_UNAVAILABLE");
  const finalizedHeader = await api.rpc.chain.getHeader(finalized);
  if (finalizedHeader.hash.toHex().toLowerCase() !== finalized.toHex().toLowerCase() || BigInt(finalizedHeader.number.toString()) < BigInt(blockNumber)) throw Error("VOUCHER_BLOCK_NOT_FINALIZED");
  const hash = await api.rpc.chain.getBlockHash(blockNumber);
  const [signedBlock, at, header] = await Promise.all([api.rpc.chain.getBlock(hash), api.at(hash), api.rpc.chain.getHeader(hash)]);
  if (header.hash.toHex().toLowerCase() !== hash.toHex().toLowerCase() || BigInt(header.number.toString()) !== BigInt(blockNumber)) throw Error("RECOVERY_FINALITY_MISMATCH");
  const matches = signedBlock.block.extrinsics.map((extrinsic, index) => ({ extrinsic, index }))
    .filter(({ extrinsic }) => extrinsic.hash.toHex().toLowerCase() === txHash.toLowerCase());
  if (matches.length !== 1 || matches[0].extrinsic.method.section !== "computeChannel") return { verified: false as const, reason: "settlement_transaction_unverified" };
  const raw = await at.query.computeChannel.channels(channelId) as unknown as { isSome?: boolean; unwrap?: () => { agent: { toString(): string }; state: { type: string } } };
  if (raw?.isSome !== true || typeof raw.unwrap !== "function") return { verified: false as const, reason: "channel_unverified" };
  const channel = raw.unwrap();
  if (channel.state.type !== "Closed" || encodeAddress(decodeAddress(channel.agent.toString()), 42) !== account) return { verified: false as const, reason: "channel_unverified" };
  const events = await at.query.system.events() as unknown as Array<{
    phase: { isApplyExtrinsic: boolean; asApplyExtrinsic: { toNumber(): number } };
    event: { section: string; method: string; data: { toHuman(): unknown } };
  }>;
  const selected = events.filter(record => record.phase.isApplyExtrinsic && record.phase.asApplyExtrinsic.toNumber() === matches[0].index);
  let success = false, failed = false, settled = 0, conflicting = false;
  const assets: bigint[] = [], ledger: bigint[] = [];
  const amount = (value: unknown) => {
    const raw = String(value);
    if (!/^(?:0|[1-9][0-9]*|[1-9][0-9]{0,2}(?:,[0-9]{3})+)$/.test(raw)) throw Error("INVALID_VOUCHER_AMOUNT");
    const text = raw.replace(/,/g, "");
    if (!/^(0|[1-9][0-9]{0,38})$/.test(text)) throw Error("INVALID_VOUCHER_AMOUNT");
    return BigInt(text);
  };
  const isAccount = (value: unknown) => {
    try { return encodeAddress(decodeAddress(String(value)), 42) === account; } catch { return false; }
  };
  for (const { event } of selected) {
    const name = `${event.section}.${event.method}`;
    const data = event.data.toHuman() as unknown as Record<string, unknown> | null;
    if (name === "system.ExtrinsicSuccess") success = true;
    if (name === "system.ExtrinsicFailed") failed = true;
    if (name === "computeChannel.Settled" || name === "computeChannel.CertificateSettled") {
      settled++;
      if (name !== "computeChannel.Settled" || String(data?.channelId).toLowerCase() !== channelId) conflicting = true;
    }
    const asset = name === "assets.Issued" && isAccount(data?.owner) && String(data?.assetId).toLowerCase() === voucher;
    const entry = name === "ledger.Issued" && isAccount(data?.beneficiary) && String(data?.instrument).toLowerCase() === voucher;
    if (asset || entry) {
      const linked = data?.channelId ?? data?.channel_id;
      if (linked != null && String(linked).toLowerCase() !== channelId) conflicting = true;
      (asset ? assets : ledger).push(amount(asset ? data?.amount : data?.units));
    }
  }
  const method = matches[0].extrinsic.method.method;
  const chainVerified =
    (method === "settle" || method === "finalize") &&
    success && !failed && settled === 1 && !conflicting;

  const verified = chainVerified &&
    assets.length === 1 &&
    ledger.length === 1 &&
    assets[0] > 0n &&
    assets[0] === ledger[0];

  return verified
    ? {
        verified: true as const,
        chainVerified: true as const,
        channelId,
        txHash: txHash.toLowerCase(),
        blockNumber,
        amountRaw: assets[0].toString()
      }
    : {
        verified: false as const,
        chainVerified,
        reason: chainVerified
          ? "voucher_events_unverified"
          : "settlement_events_unverified"
      };
}


// Locate an exact transaction within a bounded finalized block range.
// The server-provided starting block is a hint, not settlement proof.
export async function locateFinalizedSettlement(
  api: ApiPromise,
  txHash: string,
  fromBlockRaw: string
) {
  if (
    api.genesisHash.toHex().toLowerCase() !== GENESIS ||
    !/^0x[0-9a-f]{64}$/i.test(txHash) ||
    !/^(0|[1-9][0-9]{0,15})$/.test(fromBlockRaw)
  ) {
    throw Error("INVALID_SETTLEMENT_SEARCH");
  }

  const from = Number(fromBlockRaw);

  if (!Number.isSafeInteger(from)) {
    throw Error("INVALID_SETTLEMENT_SEARCH");
  }

  const [health, finalized] = await Promise.all([
    api.rpc.system.health(),
    api.rpc.chain.getFinalizedHead()
  ]);

  if (health.isSyncing.isFalse !== true) {
    throw Error("RECOVERY_CHAIN_UNAVAILABLE");
  }

  const header = await api.rpc.chain.getHeader(finalized);
  const end = Number(header.number.toString());

  if (
    header.hash.toHex().toLowerCase() !==
      finalized.toHex().toLowerCase() ||
    !Number.isSafeInteger(end)
  ) {
    throw Error("RECOVERY_FINALITY_MISMATCH");
  }

  if (from > end) {
    return { found: false as const, reason: "not_finalized" };
  }

  // Avoid unbounded historical RPC queries.
  const limit = Math.min(end, from + 127);
  const deadline = Date.now() + 15000;

  async function boundedRpc<T>(operation: () => Promise<T>): Promise<T> {
    const remaining = deadline - Date.now();

    if (remaining <= 0) {
      throw Error("SETTLEMENT_SEARCH_DEADLINE");
    }

    let timer: ReturnType<typeof setTimeout> | undefined;

    try {
      return await Promise.race([
        operation(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(Error("SETTLEMENT_SEARCH_DEADLINE")),
            remaining
          );
        })
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  for (let blockNumber = from; blockNumber <= limit; blockNumber++) {
    if (Date.now() >= deadline) {
      return { found: false as const, reason: "search_deadline" };
    }

    const hash = await boundedRpc(
      () => api.rpc.chain.getBlockHash(blockNumber)
    );
    const block = await boundedRpc(
      () => api.rpc.chain.getBlock(hash)
    );

    if (
      block.block.header.hash.toHex().toLowerCase() !==
        hash.toHex().toLowerCase() ||
      Number(block.block.header.number.toString()) !== blockNumber
    ) {
      throw Error("SETTLEMENT_BLOCK_MISMATCH");
    }

    const matches = block.block.extrinsics.filter(
      extrinsic =>
        extrinsic.hash.toHex().toLowerCase() === txHash.toLowerCase()
    );

    if (matches.length > 1) {
      throw Error("AMBIGUOUS_SETTLEMENT_TRANSACTION");
    }

    if (matches.length === 1) {
      return {
        found: true as const,
        txHash: txHash.toLowerCase(),
        blockHash: hash.toHex().toLowerCase(),
        blockNumber
      };
    }
  }

  return {
    found: false as const,
    reason: limit < end ? "search_limit" : "transaction_not_found"
  };
}

// Test-only submission path. The production gate remains closed until the
// complete recovery and multi-instance lifecycle has been verified.
export async function executeChannelRecoveryForTest(api: ApiPromise, input: {
  wallet: WalletRecord; password: string; channelId: string; action: RecoveryAction;
  approvalId: string; approvedCapRaw: string; expectedCallHex: string; confirmed: boolean;
}) {
  if (process.env.NODE_ENV !== "test" || api !== testApi) throw Error("RECOVERY_PAYMENT_DISABLED");
  if (input.confirmed !== true || !/^(?:[1-9][0-9]{0,38})$/.test(input.approvedCapRaw)) throw Error("RECOVERY_APPROVAL_REQUIRED");
  const {
    readRecovery,
    reserveRecoveryFee,
    saveRecoveryOutcome
  } = await import("./recovery-storage");
  const prepared = await readRecovery(input.wallet.address, input.channelId, "prepared", input.password) as Record<string, unknown> | null;
  if (!prepared || prepared.wallet !== input.wallet.address || prepared.channelId !== input.channelId || prepared.genesisHash !== GENESIS) throw Error("RECOVERY_RECORD_UNVERIFIED");
  const quote = await quoteChannelRecovery(
    api,
    input.wallet.address,
    input.channelId,
    input.action,
    input.password
  );
  if (quote.callHex !== input.expectedCallHex || BigInt(quote.feeRaw) > BigInt(input.approvedCapRaw)) throw Error("RECOVERY_APPROVAL_MISMATCH");
  const account = await api.query.system.account(input.wallet.address) as unknown as { data: { free: { toString(): string }; frozen: { toString(): string } } };
  const free = BigInt(account.data.free.toString()), frozen = BigInt(account.data.frozen.toString());
  const deposit = BigInt(api.consts.balances.existentialDeposit.toString());
  if (free < BigInt(quote.feeRaw) + (frozen > deposit ? frozen : deposit)) throw Error("RECOVERY_INSUFFICIENT_BALANCE");
  await reserveRecoveryFee(input.wallet.address, input.channelId, input.approvalId, input.approvedCapRaw, quote.feeRaw, quote.callHex, input.password);
  const latest = await quoteChannelRecovery(
    api,
    input.wallet.address,
    input.channelId,
    input.action,
    input.password
  );
  if (latest.callHex !== quote.callHex || latest.feeRaw !== quote.feeRaw) throw Error("RECOVERY_QUOTE_CHANGED");
  return withUnlockedWallet(input.wallet, input.password, async pair => {
    let callArgs: unknown[] = [input.channelId];

    if (input.action === "forceSettle") {
      const { buildVerifiedForceSettleArgs } =
        await import("./recovery-claim");

      callArgs = await buildVerifiedForceSettleArgs(
        input.wallet.address,
        input.channelId,
        input.password
      );
    }

    const tx = api.tx.computeChannel[input.action](...callArgs);

    if (tx.method.toHex().toLowerCase() !== quote.callHex) {
      throw Error("RECOVERY_CALL_CHANGED");
    }

    const finalFee = BigInt(
      (await tx.paymentInfo(
        input.wallet.address, { tip: 0 }
      )).partialFee.toString()
    );

    if (finalFee !== BigInt(quote.feeRaw)) {
      throw Error("RECOVERY_QUOTE_CHANGED");
    }

    const balance = await api.query.system.account(
      input.wallet.address
    ) as unknown as {
      data: {
        free: { toString(): string };
        frozen: { toString(): string };
      };
    };

    const currentFree = BigInt(
      balance.data.free.toString()
    );

    const currentFrozen = BigInt(
      balance.data.frozen.toString()
    );

    const currentDeposit = BigInt(
      api.consts.balances.existentialDeposit.toString()
    );

    const unavailable = currentFrozen > currentDeposit
      ? currentFrozen
      : currentDeposit;

    if (currentFree < finalFee + unavailable) {
      throw Error("RECOVERY_INSUFFICIENT_BALANCE");
    }
    // Sign locally, then persist the exact signed extrinsic hash
    // before allowing any network submission.
    await tx.signAsync(pair, { tip: 0 });

    const signedTxHash = tx.hash.toHex().toLowerCase();

    if (!/^0x[0-9a-f]{64}$/.test(signedTxHash)) {
      throw Error("RECOVERY_TRANSACTION_HASH_INVALID");
    }

    await saveRecoveryOutcome(
      input.wallet.address,
      input.channelId,
      input.approvalId,
      quote.callHex,
      input.password,
      {
        action: input.action,
        txHash: signedTxHash,
        finalized: false,
        fromBlockRaw: latest.finalizedBlock
      }
    );

    const outcome = await new Promise<{
      txHash: string;
      channelId: string;
      action: RecoveryAction;
      finalized: true
    }>((resolve, reject) => {
      let unsubscribe: (() => void) | undefined, done = false;
      const finish = (error?: Error, txHash?: string) => {
        if (done) return;
        done = true; clearTimeout(timer);
        try { unsubscribe?.(); } catch { /* The reserved fee remains recorded. */ }
        if (error) reject(error); else resolve({ txHash: txHash!, channelId: input.channelId, action: input.action, finalized: true });
      };
      const timer = setTimeout(() => finish(Error("RECOVERY_OUTCOME_UNCERTAIN")), 60000);
      void tx.send(result => {
        if (
          result.txHash.toHex().toLowerCase() !== signedTxHash
        ) {
          return finish(Error("RECOVERY_TRANSACTION_HASH_MISMATCH"));
        }

        if (!result.status.isFinalized) return;

        if (result.dispatchError) {
          return finish(Error("RECOVERY_TRANSACTION_REJECTED"));
        }
        const eventName =
          input.action === "timeout"
            ? "TimedOutRefunded"
            : input.action === "forceSettle"
              ? "SettlementPosted"
              : "Settled";
        const matching = result.events.filter(({ event }) => {
          if (event.section !== "computeChannel" || event.method !== eventName) return false;
          const data = event.data.toHuman() as unknown as Record<string, unknown> | null;
          return String(data?.channelId).toLowerCase() === input.channelId;
        });
        const succeeded = result.events.filter(
          ({ event }) =>
            event.section === "system" &&
            event.method === "ExtrinsicSuccess"
        );

        const failed = result.events.some(
          ({ event }) =>
            event.section === "system" &&
            event.method === "ExtrinsicFailed"
        );

        if (
          matching.length !== 1 ||
          succeeded.length !== 1 ||
          failed
        ) {
          return finish(Error("RECOVERY_OUTCOME_UNCERTAIN"));
        }
        finish(undefined, result.txHash.toHex());
      }).then(unsub => { unsubscribe = unsub; if (done) unsub(); }).catch(() => finish(Error("RECOVERY_OUTCOME_UNCERTAIN")));
    });

    await saveRecoveryOutcome(
      input.wallet.address,
      input.channelId,
      input.approvalId,
      quote.callHex,
      input.password,
      outcome
    );

    return outcome;
  });
}


export async function reconcileRecoverySubmission(
  api: ApiPromise,
  wallet: string,
  channelId: string,
  submission: {
    action: string | null;
    txHash: string | null;
    callHex: string;
  },
  fromBlockRaw: string
) {
  if (
    !submission.txHash ||
    !submission.action ||
    !["timeout", "finalize", "forceSettle"].includes(
      submission.action
    ) ||
    !/^0x[0-9a-f]{64}$/.test(channelId) ||
    !/^0x(?:[0-9a-f]{2})+$/.test(submission.callHex)
  ) {
    throw Error("INVALID_RECOVERY_SUBMISSION");
  }

  const account = encodeAddress(decodeAddress(wallet), 42);

  const location = await locateFinalizedSettlement(
    api, submission.txHash, fromBlockRaw
  );

  if (!location.found) {
    return {
      verified: false as const,
      reason: location.reason
    };
  }

  const [block, at] = await Promise.all([
    api.rpc.chain.getBlock(location.blockHash),
    api.at(location.blockHash)
  ]);

  if (
    block.block.header.hash.toHex().toLowerCase() !==
      location.blockHash
  ) {
    throw Error("RECOVERY_FINALITY_MISMATCH");
  }

  const matches = block.block.extrinsics
    .map((extrinsic,index) => ({extrinsic,index}))
    .filter(({extrinsic}) =>
      extrinsic.hash.toHex().toLowerCase() ===
        submission.txHash!.toLowerCase()
    );

  if (matches.length !== 1) {
    throw Error("RECOVERY_TRANSACTION_UNVERIFIED");
  }

  const {extrinsic,index} = matches[0];

  if (
    !extrinsic.isSigned ||
    encodeAddress(
      decodeAddress(extrinsic.signer.toString()), 42
    ) !== account ||
    extrinsic.method.section !== "computeChannel" ||
    extrinsic.method.method !== submission.action ||
    extrinsic.method.toHex().toLowerCase() !==
      submission.callHex
  ) {
    throw Error("RECOVERY_TRANSACTION_MISMATCH");
  }

  const events = await at.query.system.events() as unknown as Array<{
    phase: {
      isApplyExtrinsic: boolean;
      asApplyExtrinsic: { toNumber(): number };
    };
    event: {
      section: string;
      method: string;
      data: { toHuman(): unknown };
    };
  }>;

  const selected = events.filter(record =>
    record.phase.isApplyExtrinsic &&
    record.phase.asApplyExtrinsic.toNumber() === index
  );

  const succeeded = selected.filter(({event}) =>
    event.section === "system" &&
    event.method === "ExtrinsicSuccess"
  );

  const failed = selected.filter(({event}) =>
    event.section === "system" &&
    event.method === "ExtrinsicFailed"
  );

  if (failed.length === 1 && succeeded.length === 0) {
    return {
      verified: false as const,
      reason: "finalized_failed"
    };
  }

  const expectedEvent =
    submission.action === "timeout"
      ? "TimedOutRefunded"
      : submission.action === "forceSettle"
        ? "SettlementPosted"
        : "Settled";

  const outcomes = selected.filter(({event}) => {
    if (
      event.section !== "computeChannel" ||
      event.method !== expectedEvent
    ) return false;

    const data = event.data.toHuman() as
      Record<string,unknown> | null;

    return String(data?.channelId).toLowerCase() ===
      channelId;
  });

  if (
    succeeded.length !== 1 ||
    failed.length !== 0 ||
    outcomes.length !== 1
  ) {
    return {
      verified: false as const,
      reason: "recovery_events_unverified"
    };
  }

  return {
    verified: true as const,
    action: submission.action,
    channelId,
    txHash: location.txHash,
    blockHash: location.blockHash,
    blockNumber: location.blockNumber,
    finalized: true as const
  };
}
