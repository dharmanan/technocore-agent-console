import { hexToU8a } from '@polkadot/util';

import {
  cryptoWaitReady,
  decodeAddress,
  sr25519Verify,
  blake2AsU8a
} from '@polkadot/util-crypto';

export async function assertExternalSignature(
  registry,
  address,
  payload,
  signature
) {
  try {
    if (
      typeof signature !== 'string' ||
      !/^0x01[0-9a-f]{128}$/i.test(signature) ||
      !registry ||
      !payload ||
      payload.version !== 4 ||
      !Array.isArray(payload.signedExtensions) ||
      JSON.stringify(payload.signedExtensions) !==
        JSON.stringify(registry.signedExtensions) ||
      !await cryptoWaitReady()
    ) {
      throw Error('INVALID_SIGNATURE_INPUT');
    }

    const publicKey = decodeAddress(address);
    const payloadKey = decodeAddress(payload.address);

    if (!Buffer.from(publicKey).equals(
      Buffer.from(payloadKey)
    )) {
      throw Error('SIGNATURE_WALLET_MISMATCH');
    }

    const bytes = registry.createType(
      'ExtrinsicPayload',
      payload,
      {version: payload.version}
    ).toU8a({method:true});

    const message = bytes.length > 256
      ? blake2AsU8a(bytes, 256)
      : bytes;

    const raw = hexToU8a(
      '0x' + signature.slice(4)
    );

    if (!sr25519Verify(message, raw, publicKey)) {
      throw Error('SIGNATURE_VERIFICATION_FAILED');
    }

    return true;
  } catch {
    throw Error('INVALID_EXTERNAL_WALLET_SIGNATURE');
  }
}
