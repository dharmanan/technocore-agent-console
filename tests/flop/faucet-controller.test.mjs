import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  createWallet,
} from '../../lib/flop/wallet/keystore.ts';

import {
  loadClaim,
  updateClaim,
} from '../../lib/flop/faucet/storage.ts';

import {
  requestFaucet,
} from '../../lib/flop/faucet/controller.ts';

const PASSWORD = 'test-only-password-2026';
const storage = new Map();
const locks = new Set();
const requests = [];

globalThis.window = {
  localStorage: {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
  },
};

Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: {
    locks: {
      async request(name, options, callback) {
        if (locks.has(name)) return callback(null);

        locks.add(name);

        try {
          return await callback({ name });
        } finally {
          locks.delete(name);
        }
      },
    },
  },
});

const wallet = await createWallet(PASSWORD);

function reset() {
  storage.clear();
  requests.length = 0;
  locks.clear();
}

function mockResponse(outcome, extra = {}) {
  globalThis.fetch = async (url, options) => {
    assert.equal(url, '/api/flop/faucet/claim');

    const body = JSON.parse(options.body);
    requests.push(body);

    const saved = loadClaim(body.address);

    assert.equal(saved.nonce, body.nonce);
    assert.equal(saved.signature, body.signature);
    assert.equal(saved.status, 'unknown');

    return new Response(JSON.stringify({
      address: body.address,
      nonce: body.nonce,
      outcome,
      retryInSeconds: 30,
      ...extra,
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
}

function expireRetry() {
  const claim = loadClaim(wallet.address);

  updateClaim(wallet.address, claim.nonce, {
    status: claim.status,
    attempts: claim.attempts,
    retryAt: 0,
    txHash: claim.txHash,
  });
}

test('New claim requires password', async () => {
  reset();

  await assert.rejects(
    requestFaucet(wallet),
    /PASSWORD_REQUIRED/
  );

  assert.equal(loadClaim(wallet.address), null);
});

test('Claim persisted before submission', async () => {
  reset();
  mockResponse('accepted');

  const result = await requestFaucet(wallet, PASSWORD);

  assert.equal(result.status, 'accepted');
  assert.equal(result.attempts, 1);
  assert.equal(requests.length, 1);

  assert.deepEqual(
    Object.keys(requests[0]).sort(),
    ['address', 'nonce', 'signature']
  );
});

test('HTTP 503 preserves exact signed payload', async () => {
  reset();

  mockResponse('refused', {
    reason: 'faucet_busy',
    action: 'retry_later',
    upstreamStatus: 503,
  });

  const first = await requestFaucet(wallet, PASSWORD);

  assert.equal(first.status, 'retry_later');

  expireRetry();
  mockResponse('accepted');

  const second = await requestFaucet(wallet);

  assert.equal(second.nonce, first.nonce);
  assert.equal(second.signature, first.signature);
  assert.equal(second.attempts, 2);

  assert.deepEqual(requests[0], requests[1]);
});

test('Cooldown prevents duplicate submission', async () => {
  reset();

  mockResponse('refused', {
    upstreamStatus: 429,
    action: 'retry_later',
  });

  await requestFaucet(wallet, PASSWORD);

  await assert.rejects(
    requestFaucet(wallet),
    /FAUCET_COOLDOWN/
  );

  assert.equal(requests.length, 1);
});

test('Network failure preserves pending claim', async () => {
  reset();

  globalThis.fetch = async (url, options) => {
    requests.push(JSON.parse(options.body));
    throw new Error('Connection interrupted');
  };

  const first = await requestFaucet(wallet, PASSWORD);

  assert.equal(first.status, 'unknown');

  expireRetry();
  mockResponse('accepted');

  await requestFaucet(wallet);

  assert.deepEqual(requests[0], requests[1]);
});

test('Accepted claim cannot be blindly repeated', async () => {
  reset();
  mockResponse('accepted');

  await requestFaucet(wallet, PASSWORD);

  await assert.rejects(
    requestFaucet(wallet),
    /CLAIM_RECONCILIATION_REQUIRED/
  );

  assert.equal(requests.length, 1);
});

test('Wrong password prevents submission', async () => {
  reset();
  mockResponse('accepted');

  await assert.rejects(
    requestFaucet(wallet, 'incorrect-password')
  );

  assert.equal(requests.length, 0);
  assert.equal(loadClaim(wallet.address), null);
});

test('Concurrent claims are blocked', async () => {
  reset();
  mockResponse('accepted');

  const first = requestFaucet(wallet, PASSWORD);

  await assert.rejects(
    requestFaucet(wallet, PASSWORD),
    /FAUCET_OPERATION_IN_PROGRESS/
  );

  await first;

  assert.equal(requests.length, 1);
});

test('Mismatched response preserves unknown state', async () => {
  reset();

  mockResponse('accepted', {
    nonce: '999',
  });

  const result = await requestFaucet(wallet, PASSWORD);

  assert.equal(result.status, 'unknown');
  assert.notEqual(result.nonce, '999');
});

test('Transaction hash is preserved', async () => {
  reset();

  const hash = '0x' + 'ab'.repeat(32);

  mockResponse('accepted', {
    txHash: hash,
  });

  await requestFaucet(wallet, PASSWORD);

  assert.equal(
    loadClaim(wallet.address).txHash,
    hash
  );
});

const RECEIPT = '0x' + 'ab'.repeat(16);

test('Queued claim persists receipt', async () => {
  reset();

  mockResponse('pending', {
    receipt: RECEIPT,
    upstreamStatus: 202,
  });

  const result = await requestFaucet(wallet, PASSWORD);

  assert.equal(result.status, 'pending');
  assert.equal(result.receipt, RECEIPT);
  assert.equal(loadClaim(wallet.address).receipt, RECEIPT);
  assert.equal(result.attempts, 1);
});

test('Queued claim uses GET instead of another POST', async () => {
  reset();

  mockResponse('pending', {
    receipt: RECEIPT,
    upstreamStatus: 202,
  });

  const first = await requestFaucet(wallet, PASSWORD);
  expireRetry();

  let polls = 0;

  globalThis.fetch = async (url, options) => {
    assert.equal(url, '/api/flop/faucet/claim/status');
    assert.equal(options.method, 'GET');
    assert.equal(
      options.headers.Authorization,
      'Bearer ' + RECEIPT
    );
    assert.equal(options.body, undefined);

    polls++;

    return new Response(JSON.stringify({
      outcome: 'pending',
      receipt: RECEIPT,
      upstreamStatus: 202,
      retryInSeconds: 5,
    }), { status: 200 });
  };

  const second = await requestFaucet(wallet);

  assert.equal(polls, 1);
  assert.equal(requests.length, 1);
  assert.equal(second.status, 'pending');
  assert.equal(second.attempts, 1);
  assert.equal(second.nonce, first.nonce);
  assert.equal(second.signature, first.signature);
  assert.equal(second.receipt, RECEIPT);
});

test('Status network failure preserves receipt', async () => {
  reset();

  mockResponse('pending', {
    receipt: RECEIPT,
    upstreamStatus: 202,
  });

  await requestFaucet(wallet, PASSWORD);
  expireRetry();

  globalThis.fetch = async () => {
    throw new Error('Connection interrupted');
  };

  const result = await requestFaucet(wallet);

  assert.equal(result.receipt, RECEIPT);
  assert.equal(result.attempts, 1);
  assert.equal(requests.length, 1);
});

test('Status rate limit preserves queued claim', async () => {
  reset();

  mockResponse('pending', {
    receipt: RECEIPT,
    upstreamStatus: 202,
  });

  await requestFaucet(wallet, PASSWORD);
  expireRetry();

  globalThis.fetch = async (url, options) => {
    assert.equal(options.method, 'GET');

    return new Response(JSON.stringify({
      outcome: 'unknown',
      upstreamStatus: 429,
      retryInSeconds: 120,
    }), { status: 200 });
  };

  const result = await requestFaucet(wallet);

  assert.equal(result.status, 'pending');
  assert.equal(result.receipt, RECEIPT);
  assert.ok(result.retryAt > Date.now() + 110000);
});

test('Queued claim can resolve to accepted transfer', async () => {
  reset();

  mockResponse('pending', {
    receipt: RECEIPT,
    upstreamStatus: 202,
  });

  await requestFaucet(wallet, PASSWORD);
  expireRetry();

  const hash = '0x' + 'cd'.repeat(32);

  globalThis.fetch = async (url, options) => {
    assert.equal(options.method, 'GET');

    return new Response(JSON.stringify({
      outcome: 'accepted',
      receipt: RECEIPT,
      txHash: hash,
      reportedAmount: 1,
      reportedTransferStatus: 'finalized',
      upstreamStatus: 200,
      retryInSeconds: 30,
    }), { status: 200 });
  };

  const result = await requestFaucet(wallet);

  assert.equal(result.status, 'accepted');
  assert.equal(result.txHash, hash);
  assert.equal(result.reportedAmount, 1);
  assert.equal(result.receipt, RECEIPT);
  assert.equal(result.attempts, 1);
  assert.equal(requests.length, 1);

  await assert.rejects(
    requestFaucet(wallet),
    /CLAIM_RECONCILIATION_REQUIRED/
  );
});

test('Status response cannot replace receipt', async () => {
  reset();

  mockResponse('pending', {
    receipt: RECEIPT,
    upstreamStatus: 202,
  });

  await requestFaucet(wallet, PASSWORD);
  expireRetry();

  globalThis.fetch = async () => {
    return new Response(JSON.stringify({
      outcome: 'pending',
      receipt: '0x' + 'ef'.repeat(16),
      retryInSeconds: 5,
    }), { status: 200 });
  };

  const result = await requestFaucet(wallet);

  assert.equal(result.receipt, RECEIPT);
  assert.equal(loadClaim(wallet.address).receipt, RECEIPT);
  assert.equal(requests.length, 1);
});

test('Definitive origin busy requires password for rotation', async () => {
  reset();

  mockResponse('refused', {
    reason: 'faucet_busy',
    action: 'retry_later',
    upstreamStatus: 503,
    queue: null,
  });

  const first = await requestFaucet(wallet, PASSWORD);
  expireRetry();

  await assert.rejects(
    requestFaucet(wallet),
    /NONCE_ROTATION_PASSWORD_REQUIRED/
  );

  assert.equal(loadClaim(wallet.address).nonce, first.nonce);
  assert.equal(requests.length, 1);
});

test('Wrong password preserves failed claim during rotation', async () => {
  reset();

  mockResponse('refused', {
    reason: 'faucet_busy',
    action: 'retry_later',
    upstreamStatus: 503,
    queue: null,
  });

  const first = await requestFaucet(wallet, PASSWORD);
  expireRetry();

  await assert.rejects(
    requestFaucet(wallet, 'wrong-password')
  );

  const saved = loadClaim(wallet.address);

  assert.equal(saved.nonce, first.nonce);
  assert.equal(saved.signature, first.signature);
  assert.equal(requests.length, 1);
});

test('Definitive refusal allows higher signed nonce', async () => {
  reset();

  mockResponse('refused', {
    reason: 'faucet_busy',
    action: 'retry_later',
    upstreamStatus: 503,
    queue: null,
  });

  const first = await requestFaucet(wallet, PASSWORD);
  expireRetry();

  mockResponse('pending', {
    receipt: RECEIPT,
    upstreamStatus: 202,
  });

  const second = await requestFaucet(wallet, PASSWORD);

  assert.ok(BigInt(second.nonce) > BigInt(first.nonce));
  assert.notEqual(second.signature, first.signature);
  assert.equal(second.status, 'pending');
  assert.equal(second.receipt, RECEIPT);
  assert.equal(second.attempts, 1);
  assert.equal(requests.length, 2);
});

test('Edge busy never rotates nonce', async () => {
  reset();

  mockResponse('refused', {
    reason: 'faucet_busy',
    action: 'retry_later',
    upstreamStatus: 503,
    queue: 'busy',
  });

  const first = await requestFaucet(wallet, PASSWORD);
  expireRetry();

  mockResponse('pending', {
    receipt: RECEIPT,
    upstreamStatus: 202,
  });

  const second = await requestFaucet(wallet, PASSWORD);

  assert.equal(second.nonce, first.nonce);
  assert.equal(second.signature, first.signature);
  assert.deepEqual(requests[0], requests[1]);
});

test('Unknown outcome never rotates nonce', async () => {
  reset();

  mockResponse('unknown', {
    upstreamStatus: 503,
  });

  const first = await requestFaucet(wallet, PASSWORD);
  expireRetry();

  mockResponse('pending', {
    receipt: RECEIPT,
    upstreamStatus: 202,
  });

  const second = await requestFaucet(wallet, PASSWORD);

  assert.equal(second.nonce, first.nonce);
  assert.equal(second.signature, first.signature);
});

test('Previous unknown POST blocks rotation after origin busy', async () => {
  reset();

  mockResponse('unknown', {
    upstreamStatus: 503,
  });

  const first = await requestFaucet(wallet, PASSWORD);
  expireRetry();

  mockResponse('refused', {
    reason: 'faucet_busy',
    action: 'retry_later',
    upstreamStatus: 503,
    queue: null,
  });

  const second = await requestFaucet(wallet);

  assert.equal(second.priorUncertainty, true);
  assert.equal(second.nonce, first.nonce);

  expireRetry();

  mockResponse('pending', {
    receipt: RECEIPT,
    upstreamStatus: 202,
  });

  const third = await requestFaucet(wallet, PASSWORD);

  assert.equal(third.nonce, first.nonce);
  assert.equal(third.signature, first.signature);
  assert.deepEqual(requests[0], requests[2]);
});

test('Missing queue metadata cannot authorize rotation', async () => {
  reset();

  mockResponse('refused', {
    reason: 'faucet_busy',
    action: 'retry_later',
    upstreamStatus: 503,
  });

  const first = await requestFaucet(wallet, PASSWORD);

  assert.equal(first.queue, undefined);

  expireRetry();

  mockResponse('pending', {
    receipt: RECEIPT,
    upstreamStatus: 202,
  });

  const second = await requestFaucet(wallet);

  assert.equal(second.nonce, first.nonce);
  assert.equal(second.signature, first.signature);
});

test('Uncertainty survives subsequent retries', async () => {
  reset();

  mockResponse('unknown', {
    upstreamStatus: 503,
  });

  await requestFaucet(wallet, PASSWORD);
  expireRetry();

  mockResponse('refused', {
    reason: 'faucet_busy',
    action: 'retry_later',
    upstreamStatus: 503,
    queue: 'busy',
  });

  const second = await requestFaucet(wallet);
  assert.equal(second.priorUncertainty, true);

  expireRetry();

  mockResponse('refused', {
    reason: 'faucet_busy',
    action: 'retry_later',
    upstreamStatus: 503,
    queue: null,
  });

  const third = await requestFaucet(wallet);
  assert.equal(third.priorUncertainty, true);

  assert.equal(
    loadClaim(wallet.address).priorUncertainty,
    true
  );

  assert.deepEqual(requests[0], requests[2]);
});

test('Nonce rotation archives previous claim without credentials', async () => {
  reset();

  mockResponse('refused', {
    reason: 'faucet_busy',
    action: 'retry_later',
    upstreamStatus: 503,
    queue: null,
  });

  const first = await requestFaucet(wallet, PASSWORD);
  expireRetry();

  mockResponse('pending', {
    receipt: RECEIPT,
    upstreamStatus: 202,
  });

  const second = await requestFaucet(wallet, PASSWORD);

  const archiveKey =
    'technocore.flop.testnet.claim.archive.v1.' +
    wallet.address + '.' + first.nonce;

  const archived = JSON.parse(storage.get(archiveKey));

  assert.equal(archived.nonce, first.nonce);
  assert.equal(archived.address, first.address);
  assert.equal(archived.reason, 'faucet_busy');
  assert.equal(archived.upstreamStatus, 503);
  assert.equal(archived.attempts, 1);
  assert.ok(BigInt(second.nonce) > BigInt(first.nonce));

  for (const field of [
    'signature',
    'receipt',
    'password',
    'privateKey',
    'phrase',
    'keystore',
  ]) {
    assert.equal(Object.hasOwn(archived, field), false);
  }
});

test('Archive failure preserves active claim', async () => {
  reset();

  mockResponse('refused', {
    reason: 'faucet_busy',
    action: 'retry_later',
    upstreamStatus: 503,
    queue: null,
  });

  const first = await requestFaucet(wallet, PASSWORD);
  expireRetry();

  const originalSetItem = window.localStorage.setItem;

  window.localStorage.setItem = (key, value) => {
    if (key.includes('.claim.archive.')) {
      throw new Error('STORAGE_QUOTA_EXCEEDED');
    }

    originalSetItem(key, value);
  };

  try {
    await assert.rejects(
      requestFaucet(wallet, PASSWORD),
      /STORAGE_QUOTA_EXCEEDED/
    );
  } finally {
    window.localStorage.setItem = originalSetItem;
  }

  const saved = loadClaim(wallet.address);

  assert.equal(saved.nonce, first.nonce);
  assert.equal(saved.signature, first.signature);
  assert.equal(requests.length, 1);
});

test('Active record write failure preserves previous nonce', async () => {
  reset();

  mockResponse('refused', {
    reason: 'faucet_busy',
    action: 'retry_later',
    upstreamStatus: 503,
    queue: null,
  });

  const first = await requestFaucet(wallet, PASSWORD);
  expireRetry();

  const originalSetItem = window.localStorage.setItem;

  window.localStorage.setItem = (key, value) => {
    if (key.startsWith('technocore.flop.testnet.claim.v1.')) {
      throw new Error('ACTIVE_RECORD_WRITE_FAILED');
    }

    originalSetItem(key, value);
  };

  try {
    await assert.rejects(
      requestFaucet(wallet, PASSWORD),
      /ACTIVE_RECORD_WRITE_FAILED/
    );
  } finally {
    window.localStorage.setItem = originalSetItem;
  }

  assert.equal(loadClaim(wallet.address).nonce, first.nonce);
  assert.equal(requests.length, 1);

  const archiveKey =
    'technocore.flop.testnet.claim.archive.v1.' +
    wallet.address + '.' + first.nonce;

  assert.ok(storage.has(archiveKey));
});
