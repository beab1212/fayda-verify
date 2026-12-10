// node:crypto key backend (Node, Bun, Deno).

import { Buffer } from 'node:buffer';
import { constants, createHash, createPublicKey, KeyObject, verify as cryptoVerify } from 'node:crypto';
import { FaydaUsageError } from '../errors.js';
import { algorithmForFamily, keyPolicyViolation, parseSpki, pemToSpkiDer } from '../internal/spki.js';
import type { PublicKeyInput, SignatureAlgorithm } from '../types.js';
import { BUNDLED_KEYS } from './bundled.js';
import { assertNotPrivatePem, keyShape, type CandidateKey } from './common.js';

export type NodeKey = CandidateKey<KeyObject>;

/** Validates and imports one caller key. Throws FaydaUsageError for unusable keys. */
export function normalizeNodeKey(input: PublicKeyInput, where: string, source: 'caller' | 'bundled' = 'caller'): NodeKey {
  const shape = keyShape(input, where);
  let der: Uint8Array;
  if (typeof shape.key === 'string') {
    assertNotPrivatePem(shape.key, where);
    const d = pemToSpkiDer(shape.key);
    if (d === null) throw new FaydaUsageError(`${where} is not a PEM SubjectPublicKeyInfo (-----BEGIN PUBLIC KEY-----)`);
    der = d;
  } else if (shape.key instanceof KeyObject) {
    if (shape.key.type !== 'public') throw new FaydaUsageError(`${where} must be a public KeyObject`);
    der = new Uint8Array(shape.key.export({ format: 'der', type: 'spki' }));
  } else {
    throw new FaydaUsageError(`${where}.key must be a PEM string or a public KeyObject`);
  }
  const family = parseSpki(der);
  if (family === null) throw new FaydaUsageError(`${where} is not a supported public key (RSA, EC P-256/384/521 or Ed25519)`);
  const violation = keyPolicyViolation(family);
  if (violation !== null) throw new FaydaUsageError(`${where}: ${violation}`);
  let handle: KeyObject;
  try {
    handle = createPublicKey({ key: Buffer.from(der), format: 'der', type: 'spki' });
  } catch {
    throw new FaydaUsageError(`${where} could not be imported as a public key`);
  }
  return {
    handle,
    family,
    algorithm: algorithmForFamily(family),
    fingerprint: createHash('sha256').update(der).digest('hex'),
    source,
    label: shape.label,
    versions: shape.versions,
    formats: shape.formats,
  };
}

let bundledCache: readonly NodeKey[] | null = null;

/** The bundled NIDP keys, imported once. Their fingerprints are re-checked against the pinned values. */
export function bundledNodeKeys(): readonly NodeKey[] {
  if (bundledCache === null) {
    bundledCache = Object.freeze(
      BUNDLED_KEYS.map((b, i) => {
        const k = normalizeNodeKey({ key: b.pem, versions: b.versions, formats: b.formats, label: b.label }, `bundled key ${i}`, 'bundled');
        if (k.fingerprint !== b.spkiSha256) throw new Error(`bundled key ${b.label} does not match its pinned fingerprint; the package is corrupted`);
        return k;
      }),
    );
  }
  return bundledCache;
}

const EC_HASH: Record<string, { hash: string; sigLen: number }> = {
  ES256: { hash: 'sha256', sigLen: 64 },
  ES384: { hash: 'sha384', sigLen: 96 },
  ES512: { hash: 'sha512', sigLen: 132 },
};

/** Verifies with exactly the algorithm the key permits. Any error is a failed verification. */
export function nodeVerify(key: NodeKey, algorithm: SignatureAlgorithm, data: Uint8Array, signature: Uint8Array): boolean {
  if (key.algorithm !== algorithm) return false;
  try {
    if (algorithm === 'RS256') {
      const f = key.family;
      if (f.kind !== 'rsa' || signature.length !== Math.ceil(f.modulusBits / 8)) return false;
      return cryptoVerify('sha256', data, { key: key.handle, padding: constants.RSA_PKCS1_PADDING }, signature);
    }
    if (algorithm === 'EdDSA') {
      if (signature.length !== 64) return false;
      return cryptoVerify(null, data, key.handle, signature);
    }
    const ec = EC_HASH[algorithm];
    if (!ec || signature.length !== ec.sigLen) return false;
    return cryptoVerify(ec.hash, data, { key: key.handle, dsaEncoding: 'ieee-p1363' }, signature);
  } catch {
    return false;
  }
}
