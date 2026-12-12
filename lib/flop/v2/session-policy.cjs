'use strict';

const { parseFlop, fmt } = require('../common.cjs');

const STARTER = parseFlop('0.9');
const REGULAR = parseFlop('3.5');
const CAP = parseFlop('10');
// Minimum balance reserve, not an upper fee limit.
const MIN_BALANCE_RESERVE = parseFlop('0.05');
const FOLLOWUP_FLOOR = parseFlop('0.05');
const SETTLEMENT_ALLOWANCE = parseFlop('0.025');
const { affordable } = require('./signed-guard.cjs');

function webSearchCeilings(view) {
  const floor = view.frozen > view.ed
    ? view.frozen : view.ed;

  const reserve = MIN_BALANCE_RESERVE > floor
    ? MIN_BALANCE_RESERVE : floor;

  const available = view.free - reserve;

  return available > 0n ? [available] : [];
}

function tiers(view, requested) {
  return (requested == null ? [STARTER, REGULAR] : [requested]).filter(
    budget => budget > 0n && budget <= CAP &&
      affordable(view.free, view.frozen, view.ed, budget, 0n, MIN_BALANCE_RESERVE),
  );
}

// Discovery ceilings are not payment amounts.
function searchCeilings(view, requested) {
  const floor = view.frozen > view.ed ? view.frozen : view.ed;
  const reserve = MIN_BALANCE_RESERVE > floor ? MIN_BALANCE_RESERVE : floor;
  const available = view.free - reserve;
  const maximum = requested ?? REGULAR;
  const ceiling = maximum < available ? maximum : available;
  if (ceiling <= 0n || maximum > CAP) return [];
  return requested == null && ceiling > STARTER
    ? [STARTER, ceiling] : [ceiling];
}

// Only timeout/finalize have verified call shapes in this checkout. The
// settlement reserve is a floor, not a quote for the SDK's settlement path.
function feePlan(open, timeout, finalize) {
  if (open <= 0n || timeout <= 0n || finalize <= 0n) throw Error('Invalid chain fee estimate');
  const recovery = timeout > finalize ? timeout : finalize;
  const followup = SETTLEMENT_ALLOWANCE + recovery;
  return { open, timeout, finalize, settlementAllowance: SETTLEMENT_ALLOWANCE,
    total: open + (followup > FOLLOWUP_FLOOR ? followup : FOLLOWUP_FLOOR) };
}

// Normal signed-offer opening cost.
// Recovery transactions require independent authorization.
function normalPaymentCheck(view, escrow, openingFee, cap = openingFee) {
  const max = (1n << 128n) - 1n;

  if ([escrow, openingFee, cap].some(
    value => typeof value !== 'bigint' ||
      value <= 0n || value > max
  )) {
    throw Error('Invalid normal payment amount');
  }

  if ([view.free, view.frozen, view.ed].some(
    value => typeof value !== 'bigint' ||
      value < 0n || value > max
  )) {
    throw Error('Invalid chain balance');
  }

  const floor = view.frozen > view.ed
    ? view.frozen : view.ed;

  const spendable = view.free > floor
    ? view.free - floor : 0n;

  const required = escrow + openingFee;

  if (required > max) {
    throw Error('Normal payment amount overflow');
  }

  const reasons = [];

  if (openingFee > cap) {
    reasons.push('opening fee > approved cap');
  }

  if (spendable < required) {
    reasons.push('spendable < required');
  }

  return {
    ok: reasons.length === 0,
    reasons,
    details: {
      escrow,
      open: openingFee,
      total: openingFee,
      cap,
      spendable,
      required,
      missing: required > spendable
        ? required - spendable : 0n
    }
  };
}

// Recovery has a separate cumulative spending authorization.
function normalApprovalFeeCap(view, escrow, openingFee) {
  const check = normalPaymentCheck(
    view, escrow, openingFee
  );

  if (!check.ok) {
    throw payFailure(
      'Normal payment balance insufficient', check
    );
  }

  const headroom =
    check.details.spendable -
    check.details.required;

  const tolerance = openingFee / 10n;

  return openingFee + (
    tolerance < headroom
      ? tolerance : headroom
  );
}

function recoveryPaymentCheck(view, fee, approvedCap, committedFees) {
  const max = (1n << 128n) - 1n;

  if ([fee, approvedCap, committedFees, view.free,
      view.frozen, view.ed].some(
    value => typeof value !== 'bigint' ||
      value < 0n || value > max
  )) {
    throw Error('Invalid recovery payment amount');
  }

  if (fee === 0n) {
    throw Error('Invalid recovery fee estimate');
  }

  const floor = view.frozen > view.ed
    ? view.frozen : view.ed;

  const spendable = view.free > floor
    ? view.free - floor : 0n;

  const remaining = approvedCap > committedFees
    ? approvedCap - committedFees : 0n;

  const reasons = [];

  if (fee > remaining) {
    reasons.push('recovery approval required');
  }

  if (fee > spendable) {
    reasons.push('insufficient recovery balance');
  }

  return {
    ok: reasons.length === 0,
    reasons,
    details: {
      fee,
      approvedCap,
      committedFees,
      remaining,
      spendable
    }
  };
}

function canPay(view, escrow, fees, cap = fees.total) {
  return payCheck(view, escrow, fees, cap).ok;
}

// The same decision as canPay, with every quantity behind it. Spendable is the
// free balance above the account floor (frozen funds or the existential
// deposit). Required spendable is escrow plus the larger of the fee estimate
// and the minimum balance reserve less the floor; this equals the canPay inequality.
function payCheck(view, escrow, fees, cap = fees.total) {
  const floor = view.frozen > view.ed ? view.frozen : view.ed;
  const reserveAboveFloor = MIN_BALANCE_RESERVE > floor ? MIN_BALANCE_RESERVE - floor : 0n;
  const details = {
    open: fees.open, total: fees.total, cap,
    spendable: view.free - floor, required: escrow + (fees.total > reserveAboveFloor ? fees.total : reserveAboveFloor),
  };
  const reasons = [];
  const fields = ['open', 'timeout', 'finalize', 'settlementAllowance', 'total'];
  if (fields.some(k => typeof fees[k] !== 'bigint' || fees[k] <= 0n) ||
      fees.total !== feePlan(fees.open, fees.timeout, fees.finalize).total ||
      fees.settlementAllowance !== SETTLEMENT_ALLOWANCE ||
      typeof cap !== 'bigint' || cap <= 0n) {
    throw Error('Invalid chain fee plan');
  }
  // No global maximum: the exact quoted fees and per-plan approval cap apply.
  if (fees.total > cap) reasons.push('fee estimate > approved cap');
  if (!affordable(view.free, view.frozen, view.ed, escrow, fees.total, MIN_BALANCE_RESERVE)) reasons.push('spendable < required');
  return { ok: reasons.length === 0, reasons, details };
}

function payFailure(prefix, check) {
  const d = check.details;
  const neg = value => (value < 0n ? '-' + fmt(-value) : fmt(value));
  return Object.assign(Error(`${prefix} (${check.reasons.join(', ')}): opening fee ${fmt(d.open)}, ` +
    `fee estimate ${fmt(d.total)}, approved cap ${fmt(d.cap)}, spendable ${neg(d.spendable)}, required ${fmt(d.required)} FLOP`),
  { code: 'GUIDE_FEE_OR_BALANCE', feeCheck: Object.fromEntries(Object.entries(d).map(([k, v]) => [k, String(v)])) });
}

// The proposal displays a reserve of up to 10% above the current fee estimate,
// limited by current spendable headroom. YES fixes that exact reserve.
function approvalFeeCap(view, escrow, fees) {
  const check = payCheck(view, escrow, fees);
  if (!check.ok) throw payFailure('Fee or balance check failed', check);
  const balanceFloor = view.frozen > view.ed ? view.frozen : view.ed;
  const headroom = view.free - escrow - balanceFloor - fees.total;
  const tolerance = fees.total / 10n;
  return fees.total + (tolerance < headroom ? tolerance : headroom);
}

module.exports = { STARTER, REGULAR, CAP, MIN_BALANCE_RESERVE, tiers, searchCeilings, webSearchCeilings, feePlan, normalPaymentCheck, normalApprovalFeeCap, recoveryPaymentCheck, canPay, payCheck, payFailure, approvalFeeCap };
