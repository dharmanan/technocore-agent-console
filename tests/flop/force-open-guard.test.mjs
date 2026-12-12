import test from 'node:test';
import assert from 'node:assert/strict';
import { assertApprovedForceOpen } from '../../lib/flop/inference/force-open-guard.ts';

test('force-open is rejected before approval or arguments are examined', () => {
  assert.throws(() => assertApprovedForceOpen(null, 'forceOpen', [], 0n), /FORCE_OPEN_DISABLED/);
});
