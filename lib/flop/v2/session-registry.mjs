import {
  randomBytes,
  randomUUID,
  timingSafeEqual
} from 'node:crypto';

import {
  cryptoWaitReady,
  decodeAddress,
  encodeAddress,
  signatureVerify
} from '@polkadot/util-crypto';

import {
  createExternalSignerBridge
} from './external-signer-bridge.mjs';
import { mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fork } from 'node:child_process';
import { createSignedSession } from './signed-session.mjs';
import observation from './signed-observation.cjs';

const sessions = new Map();
const MAX_SESSIONS = 8;
const UNSIGNED_SESSION_TTL = 10 * 60_000;
const challenges = new Map();
const CHALLENGE_TTL = 60_000;
let mockAdapters = null;

// Injected adapters are only available to local tests. They are never read
// from an HTTP request and must supply their own SDK and HTTP transports.
export function setMockAdaptersForTests(adapters) {
  if (process.env.NODE_ENV !== 'test') throw Error('TEST_ADAPTERS_DISABLED');
  if (adapters !== null && (typeof adapters?.sdkFactory !== 'function' ||
      typeof adapters?.http?.connect !== 'function' || typeof adapters?.http?.resolve !== 'function')) {
    throw Error('INVALID_TEST_ADAPTERS');
  }
  mockAdapters = adapters;
}

export function createWalletChallenge(address) {
  const wallet = encodeAddress(decodeAddress(address), 42);
  const now = Date.now();
  for (const [id, challenge] of challenges) {
    if (challenge.expiresAt <= now) challenges.delete(id);
  }
  if (challenges.size >= 32) throw Error('CHALLENGE_CAPACITY_REACHED');
  const id = randomBytes(32).toString('hex');
  const expiresAt = now + CHALLENGE_TTL;
  const message = `technocore-inference-session-v1\n${wallet}\n${id}\n${expiresAt}`;
  challenges.set(id, { wallet, message, expiresAt });
  return { id, wallet, message, expiresAt };
}

export async function createSessionWithProof(id, signature) {
  if (typeof id !== 'string' || !/^[0-9a-f]{64}$/.test(id)) throw Error('INVALID_WALLET_PROOF');
  const challenge = challenges.get(id);
  challenges.delete(id);
  if (!challenge || Date.now() >= challenge.expiresAt ||
      typeof signature !== 'string' || !/^0x(?:00|01)[0-9a-f]{128}$/i.test(signature)) {
    throw Error('INVALID_WALLET_PROOF');
  }
  if (!await cryptoWaitReady() || Date.now() >= challenge.expiresAt ||
      !signatureVerify(challenge.message, signature, challenge.wallet).isValid) {
    throw Error('INVALID_WALLET_PROOF');
  }
  return createSession(challenge.wallet);
}

function expireUnsignedSessions(now = Date.now()) {
  for (const [id, session] of sessions) {
    if (!session.signatureReleased && ['created', 'failed'].includes(session.status) &&
        now - session.createdAt >= UNSIGNED_SESSION_TTL) {
      session.bridge.close();
      sessions.delete(id);
    }
  }
}

export function createSession(address) {
  expireUnsignedSessions();
  const wallet = encodeAddress(
    decodeAddress(address), 42
  );

  if (sessions.size >= MAX_SESSIONS) {
    throw Error('SESSION_CAPACITY_REACHED');
  }

  for (const session of sessions.values()) {
    if (session.wallet === wallet) {
      throw Error('WALLET_SESSION_ALREADY_EXISTS');
    }
  }

  const id = randomUUID();
  const token = randomBytes(32).toString('hex');

  const session = {
    id,
    wallet,
    token,
    createdAt: Date.now(),
    status: 'created',
    bridge: createExternalSignerBridge(wallet),
    signatureReleased: false,
    evidenceRequest: null
  };

  // A released signature may have reached the network. Never silently evict
  // such a session; it requires explicit reconciliation.
  const bridge = session.bridge;
  session.bridge = Object.freeze({
    signer: bridge.signer,
    getRequest: bridge.getRequest,
    close: bridge.close,
    async submitSignature(requestId, signature) {
      await bridge.submitSignature(requestId, signature);
      session.signatureReleased = true;
    }
  });

  sessions.set(id, session);

  return {
    session,
    credentials: Object.freeze({
      id,
      token
    })
  };
}

export function requireSession(id, token) {
  expireUnsignedSessions();
  const session = sessions.get(id);

  if (
    !session ||
    typeof token !== 'string' ||
    !/^[0-9a-f]{64}$/.test(token)
  ) {
    throw Error('SESSION_ACCESS_DENIED');
  }

  if (!timingSafeEqual(
    Buffer.from(token, 'hex'),
    Buffer.from(session.token, 'hex')
  )) {
    throw Error('SESSION_ACCESS_DENIED');
  }

  return session;
}

export function discardUnsignedSession(id, token) {
  const session = requireSession(id, token);

  if (
    session.signatureReleased ||
    !['created', 'failed'].includes(session.status)
  ) {
    throw Error('SESSION_REQUIRES_RECONCILIATION');
  }

  session.bridge.close();
  sessions.delete(id);
}

// The production payment gate in createSignedSession remains authoritative.
// Each invocation owns a private journal and the signer for this session.
export function startSession(session, { plan, prompt, duration, multiplier }) {
  if (session.status !== 'created' || session.signatureReleased) throw Error('SESSION_ALREADY_STARTED');
  const attemptId = randomBytes(16).toString('hex');
  const dir = mkdtempSync(join(tmpdir(), 'flop-web-session-'));
  const approvedPlan = { ...plan, wallet: session.wallet, attemptId, channelDuration: duration, journalVersion: 4 };
  try {
    observation.privateWrite(dir, 'session.json', { status: 'running', plan: approvedPlan });
    if (process.env.NODE_ENV !== 'test' && process.env.FLOP_TESTNET_ACCEPTANCE === '1' && process.env.VERCEL !== '1') {
      startIsolatedAcceptance(session, { plan, prompt, duration, multiplier, attemptId, dir }, approvedPlan);
      return;
    }
    const worker = createSignedSession({
      args: { wallet: session.wallet, duration, plan, prompt, attemptId, approvedMultiplierRaw: multiplier },
      mode: 'pay', dir, approvedToPay: true, externalSigner: session.bridge.signer,
      persistVerifiedEvidence: evidence => new Promise((resolve, reject) => {
        if (session.evidenceRequest || session.status !== 'running') {
          reject(Error('EVIDENCE_REQUEST_NOT_ALLOWED'));
          return;
        }
        const requestId = randomBytes(32).toString('hex');
        const timer = setTimeout(() => {
          session.evidenceRequest = null;
          reject(Error('BROWSER_EVIDENCE_TIMEOUT'));
        }, 90000);
        session.evidenceRequest = { requestId, evidence, resolve, reject, timer };
      }),
      ...(process.env.NODE_ENV === 'test' && mockAdapters ? mockAdapters : {}),
    });
    session.status = 'running';
    void worker.run().then(({ code, result }) => {
      if (code === 0 && result.channel) {
        const verified = observation.readVerified(dir, session.wallet, approvedPlan, result.channel);
        if (verified) {
          session.status = 'verified';
          session.result = { channel: verified.channel, reply: verified.reply,
            settlement: result.settlement ?? null, settleTx: result.settle_tx ?? null,
            settlementScanFrom: result.settlementScanFrom ?? null,
            voucherVerified: false };
          return;
        }
      }
      session.status = 'failed';
      session.error = typeof result?.message === 'string' ? result.message : 'SESSION_FAILED';
    }).catch(() => {
      session.status = 'failed';
      session.error = 'SESSION_FAILED';
    }).finally(() => {
      session.bridge.close();
      if (session.evidenceRequest) {
        clearTimeout(session.evidenceRequest.timer);
        session.evidenceRequest = null;
      }
      if (!session.signatureReleased) {
        try { rmSync(dir, { recursive: true, force: true }); } catch { /* Preserve the failure status. */ }
      }
    });
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

export function acknowledgeEvidence(session, requestId) {
  const pending = session.evidenceRequest;
  if (!pending || typeof requestId !== 'string' || requestId !== pending.requestId) {
    throw Error('EVIDENCE_ACK_INVALID');
  }
  session.evidenceRequest = null;
  clearTimeout(pending.timer);
  pending.resolve();
}

export function rejectEvidence(session, requestId) {
  const pending = session.evidenceRequest;
  if (!pending || typeof requestId !== 'string' || requestId !== pending.requestId) throw Error('EVIDENCE_ACK_INVALID');
  session.evidenceRequest = null;
  clearTimeout(pending.timer);
  pending.reject(Error('BROWSER_EVIDENCE_PERSISTENCE_FAILED'));
}

function startIsolatedAcceptance(session, input, approvedPlan) {
  // Resolve the on-disk entry at runtime, as this is a separate Node process,
  // not a module to be bundled by Turbopack.
  const workerEntry = realpathSync(join(process.cwd(), 'lib/flop/v2/acceptance-session-worker.mjs'));
  const child = fork(workerEntry, [], {
    cwd: process.cwd(), execArgv: [],
    env: { PATH: process.env.PATH, HOME: process.env.HOME,
      NODE_ENV: 'production', FLOP_TESTNET_ACCEPTANCE: '1' },
    stdio: ['ignore', 'ignore', 'ignore', 'ipc']
  });
  let request = null, completed = false, pending = null;
  session.status = 'running';
  const timeout = setTimeout(() => child.kill(), 240000);
  const fail = () => {
    clearTimeout(timeout);
    if (pending) { pending.reject(Error('SESSION_WORKER_EXITED')); pending = null; }
    request = null;
    if (session.evidenceRequest) clearTimeout(session.evidenceRequest.timer);
    session.evidenceRequest = null;
    if (!completed) { session.status = 'failed'; session.error = 'SESSION_WORKER_EXITED'; }
    if (!session.signatureReleased) {
      try { rmSync(input.dir, {recursive:true,force:true}); } catch {}
    }
  };
  session.bridge = Object.freeze({
    getRequest: () => request,
    close: () => { if (child.connected) child.disconnect(); },
    submitSignature(requestId, signature) {
      if (!request || request.requestId !== requestId || pending || !child.connected ||
          Date.now() >= request.expiresAt ||
          typeof signature !== 'string' || !/^0x01[0-9a-f]{128}$/i.test(signature)) throw Error('SIGNATURE_REQUEST_INVALID');
      session.signatureReleased = true;
      return new Promise((resolve,reject) => {
        pending = {resolve,reject};
        child.send({type:'signature',requestId,signature}, error => {
          if (error && pending) { pending = null; reject(error); }
        });
      });
    }
  });
  child.on('message', msg => {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'request') request = msg.request;
    if (msg.type === 'signature_result' && pending) {
      const p = pending; pending = null;
      if (msg.ok) { request = null; p.resolve(); }
      else p.reject(Error('SIGNATURE_REQUEST_INVALID'));
    }
    if (msg.type === 'evidence' && !session.evidenceRequest) {
      session.evidenceRequest = {
        requestId: msg.requestId, evidence: msg.evidence,
        timer: setTimeout(() => { session.evidenceRequest = null; }, 90000),
        resolve: () => { if (child.connected) child.send({type:'evidence_result',requestId:msg.requestId,ok:true}); },
        reject: () => { if (child.connected) child.send({type:'evidence_result',requestId:msg.requestId,ok:false}); }
      };
    }
    if (msg.type === 'result') {
      const {code,result} = msg;
      try {
        const verified = code === 0 && result?.channel &&
          observation.readVerified(input.dir, session.wallet, approvedPlan, result.channel);
        if (verified) {
          session.status = 'verified';
          session.result = {channel:verified.channel,reply:verified.reply,settlement:result.settlement ?? null,
            settleTx:result.settle_tx ?? null,settlementScanFrom:result.settlementScanFrom ?? null,voucherVerified:false};
        } else {
          session.status = 'failed';
          session.error = typeof result?.message === 'string' ? result.message : 'SESSION_FAILED';
        }
      } catch { session.status = 'failed'; session.error = 'SESSION_RESULT_UNVERIFIED'; }
      completed = true;
    }
  });
  child.once('error', fail);
  child.once('exit', fail);
  child.send({type:'start', wallet:session.wallet, ...input}, error => { if (error) child.kill(); });
}
