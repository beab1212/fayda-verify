// WebCrypto key backend (browsers, workers, and every server runtime with globalThis.crypto.subtle).
// Deliberately free of node: imports so it can ship in the browser build.

import { FaydaUsageError } from '../errors.js';
import { toHex } from '../internal/bytes.js';
import { algorithmForFamily, keyPolicyViolation, parseSpki, pemToSpkiDer, type KeyFamily } from '../internal/spki.js';
import type { PublicKeyInput, SignatureAlgorithm } from '../types.js';
import { BUNDLED_KEYS } from './bundled.js';
import { assertNotPrivatePem, keyShape, type CandidateKey } from './common.js';

/** The subset of SubtleCrypto used here, typed structurally so no DOM lib is required. */
interface SubtleLike {
  importKey(format: 'spki', keyData: Uint8Array, algorithm: object, extractable: boolean, usages: string[]): Promise<unknown>;
  verify(algorithm: object, key: unknown, signature: Uint8Array, data: Uint8Array): Promise<boolean>;
  digest(algorithm: string, data: Uint8Array): Promise<ArrayBuffer>;
}

export type WebKey = CandidateKey<unknown>;

function subtle(): SubtleLike {
  const s = (globalThis as { crypto?: { subtle?: SubtleLike } }).crypto?.subtle;
  if (!s) throw new FaydaUsageError('WebCrypto (globalThis.crypto.subtle) is not available in this environment');
  return s;
}

function importParams(f: KeyFamily): object {
  if (f.kind === 'rsa') return { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
  if (f.kind === 'ed25519') return { name: 'Ed25519' };
  return { name: 'ECDSA', namedCurve: f.curve };
}

export async function normalizeWebKey(input: PublicKeyInput, where: string, source: 'caller' | 'bundled' = 'caller'): Promise<WebKey> {
  const shape = keyShape(input, where);
  if (typeof shape.key !== 'string') throw new FaydaUsageError(`${where}.key must be a PEM string in this environment`);
  assertNotPrivatePem(shape.key, where);
  const der = pemToSpkiDer(shape.key);
  if (der === null) throw new FaydaUsageError(`${where} is not a PEM SubjectPublicKeyInfo (-----BEGIN PUBLIC KEY-----)`);
  const family = parseSpki(der);
  if (family === null) throw new FaydaUsageError(`${where} is not a supported public key (RSA, EC P-256/384/521 or Ed25519)`);
  const violation = keyPolicyViolation(family);
  if (violation !== null) throw new FaydaUsageError(`${where}: ${violation}`);
  const s = subtle();
  let handle: unknown;
  try {
    handle = await s.importKey('spki', der, importParams(family), false, ['verify']);
  } catch {
    throw new FaydaUsageError(`${where} could not be imported by WebCrypto`);
  }
  const fingerprint = toHex(new Uint8Array(await s.digest('SHA-256', der)));
  return {
    handle,
    family,
    algorithm: algorithmForFamily(family),
    fingerprint,
    source,
    label: shape.label,
    versions: shape.versions,
    formats: shape.formats,
  };
}

let bundledPromise: Promise<readonly WebKey[]> | null = null;

export function bundledWebKeys(): Promise<readonly WebKey[]> {
  if (bundledPromise === null) {
    bundledPromise = Promise.all(
      BUNDLED_KEYS.map(async (b, i) => {
        const k = await normalizeWebKey({ key: b.pem, versions: b.versions, formats: b.formats, label: b.label }, `bundled key ${i}`, 'bundled');
        if (k.fingerprint !== b.spkiSha256) throw new Error(`bundled key ${b.label} does not match its pinned fingerprint; the package is corrupted`);
        return k;
      }),
    ).then((keys) => Object.freeze(keys));
    // Do not memoise a failure (e.g. WebCrypto unavailable at first call).
    bundledPromise.catch(() => {
      bundledPromise = null;
    });
  }
  return bundledPromise;
}

const EC: Record<string, { hash: string; sigLen: number }> = {
  ES256: { hash: 'SHA-256', sigLen: 64 },
  ES384: { hash: 'SHA-384', sigLen: 96 },
  ES512: { hash: 'SHA-512', sigLen: 132 },
};

export async function webVerify(key: WebKey, algorithm: SignatureAlgorithm, data: Uint8Array, signature: Uint8Array): Promise<boolean> {
  if (key.algorithm !== algorithm) return false;
  try {
    const s = subtle();
    if (algorithm === 'RS256') {
      const f = key.family;
      if (f.kind !== 'rsa' || signature.length !== Math.ceil(f.modulusBits / 8)) return false;
      return await s.verify({ name: 'RSASSA-PKCS1-v1_5' }, key.handle, signature, data);
    }
    if (algorithm === 'EdDSA') {
      if (signature.length !== 64) return false;
      return await s.verify({ name: 'Ed25519' }, key.handle, signature, data);
    }
    const ec = EC[algorithm];
    if (!ec || signature.length !== ec.sigLen) return false;
    return await s.verify({ name: 'ECDSA', hash: ec.hash }, key.handle, signature, data);
  } catch {
    return false;
  }
}
