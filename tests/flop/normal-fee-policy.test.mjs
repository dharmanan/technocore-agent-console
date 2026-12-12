import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { feePlan as webPlan } from '../../lib/flop/fee-policy.mjs';
const require = createRequire(import.meta.url);
const {feePlan, payCheck, approvalFeeCap, recoveryPaymentCheck} = require('../../lib/flop/v2/session-policy.cjs');
test('normal payment requires only escrow and opening fee above account floor', () => {
  const plan = feePlan(20n, 500n, 900n);
  assert.equal(plan.total, 20n);
  assert.equal(webPlan(20n, 500n, 900n).total, 20n);
  const view = {free: 830n, frozen: 0n, ed: 10n};
  assert.equal(payCheck(view, 800n, plan).ok, true);
  assert.equal(payCheck({...view, free:829n}, 800n, plan).ok, false);
  assert.equal(approvalFeeCap(view, 800n, plan), 20n);
  assert.equal(recoveryPaymentCheck(view, 500n, 0n, 0n).ok, false);
});
