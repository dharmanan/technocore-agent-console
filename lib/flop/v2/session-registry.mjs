import {
  randomBytes,
  randomUUID,
  timingSafeEqual
} from 'node:crypto';

import {
  decodeAddress,
  encodeAddress
} from '@polkadot/util-crypto';

import {
  createExternalSignerBridge
} from './external-signer-bridge.mjs';

const sessions = new Map();
const MAX_SESSIONS = 8;

export function createSession(address) {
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
    signatureReleased: false
  };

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
    session.status !== 'created'
  ) {
    throw Error('SESSION_REQUIRES_RECONCILIATION');
  }

  session.bridge.close();
  sessions.delete(id);
}
