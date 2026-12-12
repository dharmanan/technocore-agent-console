import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  parseFaucetResponse,
} from '../../lib/flop/faucet/transport.ts';

const RECEIPT = '0x' + 'ab'.repeat(16);
const TX = '0x' + 'cd'.repeat(32);

function response(status, body, retry = 30) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Retry-After': String(retry),
    },
  });
}

test('HTTP 202 preserves queue receipt', async () => {
  const result = await parseFaucetResponse(
    response(202, {
      status: 'pending',
      success: false,
      receipt: RECEIPT,
    }, 5)
  );

  assert.equal(result.outcome, 'pending');
  assert.equal(result.receipt, RECEIPT);
  assert.equal(result.retryInSeconds, 5);
});

test('Invalid receipt is rejected', async () => {
  const result = await parseFaucetResponse(
    response(202, {
      status: 'pending',
      success: false,
      receipt: 'invalid',
    })
  );

  assert.equal(result.outcome, 'unknown');
  assert.equal(result.receipt, null);
});

test('Existing receipt cannot be replaced', async () => {
  const result = await parseFaucetResponse(
    response(202, {
      status: 'pending',
      success: false,
      receipt: '0x' + 'ef'.repeat(16),
    }),
    RECEIPT
  );

  assert.equal(result.outcome, 'unknown');
  assert.equal(result.receipt, RECEIPT);
});

test('Edge busy preserves retry classification', async () => {
  const result = await parseFaucetResponse(
    response(503, {
      reason: 'faucet_busy',
      action: 'retry_later',
      queue: 'busy',
    })
  );

  assert.equal(result.outcome, 'refused');
  assert.equal(result.queue, 'busy');
  assert.equal(result.reason, 'faucet_busy');
});

test('Origin busy is distinguished from edge busy', async () => {
  const result = await parseFaucetResponse(
    response(503, {
      reason: 'faucet_busy',
      action: 'retry_later',
    })
  );

  assert.equal(result.outcome, 'refused');
  assert.equal(result.queue, null);
});

test('Unknown HTTP 503 is not a definitive refusal', async () => {
  const result = await parseFaucetResponse(
    response(503, {
      reason: 'unexpected_failure',
    })
  );

  assert.equal(result.outcome, 'unknown');
});

test('Busy status read preserves reserved claim', async () => {
  const result = await parseFaucetResponse(
    response(503, {
      reason: 'faucet_busy',
      queue: 'busy',
    }),
    RECEIPT
  );

  assert.equal(result.outcome, 'unknown');
  assert.equal(result.receipt, RECEIPT);
});

test('HTTP 429 status read preserves receipt', async () => {
  const result = await parseFaucetResponse(
    response(429, {
      reason: 'rate_limited',
    }, 120),
    RECEIPT
  );

  assert.equal(result.outcome, 'unknown');
  assert.equal(result.receipt, RECEIPT);
  assert.equal(result.retryInSeconds, 120);
});

test('HTTP 502 transfer failure is definitive', async () => {
  const result = await parseFaucetResponse(
    response(502, {
      reason: 'transfer_failed',
    }),
    RECEIPT
  );

  assert.equal(result.outcome, 'refused');
  assert.equal(result.reason, 'transfer_failed');
});

test('Included transfer preserves transaction hash', async () => {
  const result = await parseFaucetResponse(
    response(200, {
      success: true,
      status: 'included',
      amount: 1,
      txHash: TX,
    }),
    RECEIPT
  );

  assert.equal(result.outcome, 'accepted');
  assert.equal(result.txHash, TX);
  assert.equal(result.reportedAmount, 1);
  assert.equal(result.reportedTransferStatus, 'included');
});

test('Reported finalized transfer remains a report', async () => {
  const result = await parseFaucetResponse(
    response(200, {
      success: true,
      status: 'finalized',
      amount: 10,
      txHash: TX,
    }),
    RECEIPT
  );

  assert.equal(result.outcome, 'accepted');
  assert.equal(result.reportedTransferStatus, 'finalized');
  assert.equal(result.reportedAmount, 10);
  assert.equal(result.finalizedVerified, undefined);
});

test('Incomplete successful response remains unknown', async () => {
  const result = await parseFaucetResponse(
    response(200, {
      success: true,
      status: 'finalized',
      amount: 1,
    }),
    RECEIPT
  );

  assert.equal(result.outcome, 'unknown');
  assert.equal(result.receipt, RECEIPT);
});

test('Daily cap preserves eligibility time', async () => {
  const nextFreeAt = '2026-12-12T12:00:00.000Z';

  const result = await parseFaucetResponse(
    response(429, {
      reason: 'daily_cap',
      details: { nextFreeAt },
    })
  );

  assert.equal(result.outcome, 'refused');
  assert.equal(result.nextFreeAt, nextFreeAt);
});

test('Non-JSON gateway response remains unknown', async () => {
  const result = await parseFaucetResponse(
    new Response('<html>Gateway unavailable</html>', {
      status: 503,
    }),
    RECEIPT
  );

  assert.equal(result.outcome, 'unknown');
  assert.equal(result.receipt, RECEIPT);
});

test('HTTP 408 does not authorize a new nonce', async () => {
  const result = await parseFaucetResponse(
    response(408, {
      reason: 'timeout',
    })
  );

  assert.equal(result.outcome, 'unknown');
});
