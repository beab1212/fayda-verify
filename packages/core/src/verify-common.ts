// Runtime-independent parts of signature verification, shared by the node:crypto and WebCrypto paths.

import type { DecodedCredential, SignatureEnvelope } from './codecs/types.js';
import { FaydaUsageError } from './errors.js';
import type { FaydaSignature, VerifyReason } from './generated/result-schema.js';
import type { CandidateKey } from './keys/common.js';
import type { FaydaResult, KeyResolverContext } from './types.js';

export type ReadyEnvelope = Extract<SignatureEnvelope, { status: 'ready' }>;

export type Prepared =
  | { readonly kind: 'final'; readonly signature: FaydaSignature }
  | { readonly kind: 'ready'; readonly envelope: ReadyEnvelope; readonly ctx: KeyResolverContext };

/** Decides everything that does not need a key: missing, malformed, unsupported, version-gated. */
export function prepareSignature(cred: DecodedCredential): Prepared {
  const env = cred.envelope;
  const present = env.status !== 'missing';
  const declared = env.status === 'ready' ? env.algorithm : env.status === 'missing' ? null : env.declaredAlgorithm;
  if (cred.error?.code === 'UNSUPPORTED_VERSION') return final(present, declared, 'UNSUPPORTED_VERSION');
  switch (env.status) {
    case 'missing':
      return final(false, null, 'SIGNATURE_MISSING');
    case 'malformed':
      return final(true, declared, env.reason);
    case 'unsupported':
      return final(true, declared, 'UNSUPPORTED_ALGORITHM');
    case 'ready':
      return { kind: 'ready', envelope: env, ctx: { format: cred.format, payloadVersion: cred.payloadVersion, algorithm: env.algorithm } };
  }
}

function final(present: boolean, algorithm: string | null, reason: VerifyReason): Prepared {
  return { kind: 'final', signature: failed(present, algorithm, reason) };
}

export function failed(present: boolean, algorithm: string | null, reason: VerifyReason): FaydaSignature {
  return {
    checked: true,
    present,
    signatureValid: false,
    algorithm,
    keySource: null,
    keyFingerprint: null,
    keyLabel: null,
    reason,
  };
}

export function succeeded<H>(key: CandidateKey<H>): FaydaSignature {
  return {
    checked: true,
    present: true,
    signatureValid: true,
    algorithm: key.algorithm,
    keySource: key.source,
    keyFingerprint: key.fingerprint,
    keyLabel: key.label,
    reason: null,
  };
}

/**
 * Accepts the `string | Uint8Array | FaydaResult` input of the verify entry points. A previous result
 * can only be re-verified from its original text, so it must have been produced with includeRaw.
 */
export function payloadOf(input: unknown): unknown {
  if (typeof input === 'object' && input !== null && !(input instanceof Uint8Array) && 'raw' in input && 'meta' in input) {
    const raw = (input as FaydaResult).raw;
    if (typeof raw?.payload !== 'string') {
      throw new FaydaUsageError('a FaydaResult can be verified only if it was parsed with includeRaw: true');
    }
    return raw.payload;
  }
  return input;
}
