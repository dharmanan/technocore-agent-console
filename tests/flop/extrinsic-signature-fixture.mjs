import { TypeRegistry } from '@polkadot/types/create';

export function signatureFixture(address, method='0x1234') {
  const registry = new TypeRegistry();

  registry.setSignedExtensions([
    'CheckNonZeroSender',
    'CheckSpecVersion',
    'CheckTxVersion',
    'CheckGenesis',
    'CheckMortality',
    'CheckNonce',
    'CheckWeight',
    'ChargeTransactionPayment',
    'CheckMetadataHash'
  ]);

  const payload = {
    address,
    method,
    blockHash: '0x'+'11'.repeat(32),
    blockNumber: '0x00000064',
    era: '0x4502',
    genesisHash: '0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800',
    nonce: '0x00000001',
    specVersion: '0x000f78f9',
    transactionVersion: '0x00000001',
    tip: '0x0000000000000000',
    signedExtensions: registry.signedExtensions,
    version: 4,
    mode: 0
  };

  return {
    registry,
    payload,
    sign: pair => registry.createType(
      'ExtrinsicPayload',
      payload,
      {version:4}
    ).sign(pair).signature
  };
}
