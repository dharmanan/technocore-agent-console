const UNIT = 10n ** 18n;

export const MIN_BALANCE_RESERVE = UNIT / 20n;
export const FOLLOWUP_FLOOR = UNIT / 20n;
export const SETTLEMENT_ALLOWANCE = UNIT / 40n;

export function formatFlop(raw) {
  if (typeof raw !== 'bigint' || raw < 0n) {
    throw new Error('Invalid FLOP amount');
  }

  const whole = raw / UNIT;
  const fraction = (raw % UNIT)
    .toString()
    .padStart(18, '0')
    .replace(/0+$/, '');

  return fraction ? `${whole}.${fraction}` : String(whole);
}

export function feePlan(open, timeout, finalize) {
  if ([open, timeout, finalize].some(
    value => typeof value !== 'bigint' || value <= 0n
  )) {
    throw new Error('Invalid chain fee estimate');
  }

  const recovery = timeout > finalize ? timeout : finalize;
  const followup = SETTLEMENT_ALLOWANCE + recovery;

  return {
    open,
    timeout,
    finalize,
    recovery,
    settlementAllowance: SETTLEMENT_ALLOWANCE,
    total: open + (
      followup > FOLLOWUP_FLOOR ? followup : FOLLOWUP_FLOOR
    ),
  };
}

// Read-only quote: never signs or submits an extrinsic.
// api must be an initialized connection to the verified chain.
export async function quoteTransfer(api, sender, recipient, amountRaw) {
  const genesis =
    '0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800';

  if (api.genesisHash.toHex().toLowerCase() !== genesis) {
    throw new Error('Genesis mismatch');
  }

  if (api.registry.chainDecimals[0] !== 18) {
    throw new Error('Unexpected chain decimals');
  }

  if (typeof amountRaw !== 'bigint' || amountRaw <= 0n) {
    throw new Error('Invalid transfer amount');
  }

  const tx = api.tx.balances.transferKeepAlive(
    recipient,
    amountRaw.toString()
  );

  const info = await tx.paymentInfo(sender);
  const fee = BigInt(info.partialFee.toString());

  if (fee <= 0n) {
    throw new Error('Invalid transfer fee estimate');
  }

  return {
    method: 'balances.transferKeepAlive',
    feeRaw: fee.toString(),
    feeFlop: formatFlop(fee),
    amountRaw: amountRaw.toString(),
    estimatedAt: new Date().toISOString(),
    submitted: false,
  };
}


export async function quoteOfferOpening(
  api, sdk, sender, signed, identity
) {
  const genesis =
    '0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800';

  if (
    api.genesisHash.toHex().toLowerCase() !== genesis ||
    api.registry.chainDecimals[0] !== 18
  ) {
    throw Error('Unexpected fee quote chain');
  }

  const escrow = signed.offer.minEscrow;

  if (typeof escrow !== 'bigint' || escrow <= 0n) {
    throw Error('Invalid signed offer escrow');
  }

  const [method, args] = sdk.offerOpenCall({
    agent: sender,
    offer: signed.offer,
    minerSignature: signed.minerSignature,
    measuredRoot: identity.measuredRoot,
    decodePolicyHash: identity.decodePolicyHash,
    agentKey: new Uint8Array(32),
    escrow,
    agentSignature: new Uint8Array(64)
  });

  if (method !== 'openChannelWithProfiledOffer') {
    throw Error('Unsupported offer opening method');
  }

  const info = await api.tx.computeChannel[method](
    ...args
  ).paymentInfo(sender);

  const fee = BigInt(info.partialFee.toString());

  if (fee <= 0n) {
    throw Error('Invalid opening fee estimate');
  }

  return fee;
}
