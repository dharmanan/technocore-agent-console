import { randomUUID } from 'node:crypto';
import {
  assertExternalSignature
} from './external-signature-verifier.mjs';

export function createExternalSignerBridge(address) {
  let pending = null;
  let requested = false;
  let closed = false;

  const signer = {
    address,
    signer: {
      async signPayload(payload, registry) {
        if (closed || requested || pending || !registry) {
          throw Error('SIGNATURE_REQUEST_NOT_ALLOWED');
        }

        requested = true;

        const requestId = randomUUID();
        const expiresAt = Date.now() + 90000;

        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            pending = null;
            closed = true;
            reject(Error('SIGNATURE_REQUEST_EXPIRED'));
          }, 90000);

          pending = {
            requestId,
            payload: structuredClone(payload),
            registry,
            expiresAt,
            resolve,
            reject,
            timer
          };
        });
      }
    }
  };

  function getRequest() {
    if (!pending || closed) return null;

    return structuredClone({
      requestId: pending.requestId,
      payload: pending.payload,
      expiresAt: pending.expiresAt
    });
  }

  async function submitSignature(requestId, signature) {
    if (
      closed ||
      !pending ||
      pending.requestId !== requestId ||
      Date.now() >= pending.expiresAt
    ) {
      throw Error('SIGNATURE_REQUEST_INVALID');
    }

    if (
      typeof signature !== 'string' ||
      !/^0x01[0-9a-fA-F]{128}$/.test(signature)
    ) {
      throw Error('SIGNATURE_FORMAT_INVALID');
    }

    const request = pending;

    await assertExternalSignature(
      request.registry,
      address,
      request.payload,
      signature
    );

    if (
      closed ||
      pending !== request ||
      Date.now() >= request.expiresAt
    ) throw Error('SIGNATURE_REQUEST_INVALID');

    pending = null;
    closed = true;

    clearTimeout(request.timer);

    request.resolve({
      id: 1,
      signature
    });
  }

  function close() {
    closed = true;

    if (!pending) return;

    const request = pending;
    pending = null;

    clearTimeout(request.timer);
    request.reject(Error('SIGNATURE_REQUEST_CANCELLED'));
  }

  return Object.freeze({
    signer,
    getRequest,
    submitSignature,
    close
  });
}
