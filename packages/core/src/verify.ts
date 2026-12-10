// Layer 2, synchronous: verification with node:crypto (Node, Bun, Deno).

import type { DecodedCredential } from './codecs/types.js';
import type { FaydaSignature } from './generated/result-schema.js';
import { applicableKeys, resolvedKeyInputs, staticKeyInputs } from './keys/common.js';
import { bundledNodeKeys, normalizeNodeKey, nodeVerify, type NodeKey } from './keys/node.js';
import { resolveVerifyOptions, type ResolvedVerifyOptions } from './internal/options.js';
import { decodeInput } from './parse.js';
import { clock, credentialResult, errorResult } from './result.js';
import type { FaydaResult, PublicKeysOption, VerifyOptions } from './types.js';
import { failed, payloadOf, prepareSignature, succeeded } from './verify-common.js';

/** Imports the static part of a key configuration. Throws FaydaUsageError for unusable keys. */
export function staticNodeKeys(publicKeys: PublicKeysOption | undefined, useBundledKeys: boolean): readonly NodeKey[] {
  const caller = staticKeyInputs(publicKeys).map((k, i) => normalizeNodeKey(k, `publicKeys[${i}]`));
  return useBundledKeys ? [...caller, ...bundledNodeKeys()] : caller;
}

/** Verifies a decoded credential's signature against the configured keys. */
export function verifyCredentialNode(cred: DecodedCredential, staticKeys: readonly NodeKey[], publicKeys: PublicKeysOption | undefined): FaydaSignature {
  const prep = prepareSignature(cred);
  if (prep.kind === 'final') return prep.signature;
  const { envelope, ctx } = prep;
  // Resolver keys come first: they are the caller's most specific answer for this credential.
  const dynamic = resolvedKeyInputs(publicKeys, ctx).map((k, i) => normalizeNodeKey(k, `resolver key ${i}`));
  const candidates = applicableKeys([...dynamic, ...staticKeys], ctx.format, ctx.payloadVersion, envelope.algorithm);
  if (candidates.length === 0) return failed(true, envelope.algorithm, 'NO_TRUSTED_KEY');
  for (const key of candidates) {
    if (nodeVerify(key, envelope.algorithm, envelope.signingInput, envelope.signature)) return succeeded(key);
  }
  return failed(true, envelope.algorithm, 'INVALID_SIGNATURE');
}

export function verifyWithResolved(input: unknown, o: ResolvedVerifyOptions, staticKeys: readonly NodeKey[], start: number): FaydaResult {
  const d = decodeInput(payloadOf(input), o);
  if (d.kind === 'error') return errorResult(d.code, d.message, start);
  const signature = verifyCredentialNode(d.credential, staticKeys, o.publicKeys);
  return credentialResult(
    d.credential,
    signature,
    { includeFace: o.includeFace, includeRaw: o.includeRaw, rawPayload: d.rawPayload, evaluateAt: o.now ?? new Date() },
    start,
  );
}

/**
 * Layer 2: parses and cryptographically verifies a credential, synchronously, offline.
 *
 * Read `result.signature.signatureValid`. When true, the credential was signed by a trusted key and
 * has not been altered. That does NOT prove the card is still valid, unrevoked or unexpired, nor
 * that the person presenting it is its subject: no liveness or face matching is performed.
 *
 * Keys: by default the bundled NIDP keys, each bound to its payload version. `publicKeys` replaces
 * them (unless `useBundledKeys: true`). Keys are tried in order; the first success is reported.
 *
 * Never throws for bad data; throws {@link FaydaUsageError} for invalid options or unusable keys.
 *
 * PRIVACY: the result contains personal data. Use {@link redact} before logging.
 */
export function verifyFayda(input: string | Uint8Array | FaydaResult, opts?: VerifyOptions): FaydaResult {
  const start = clock();
  const o = resolveVerifyOptions(opts);
  return verifyWithResolved(input, o, staticNodeKeys(o.publicKeys, o.useBundledKeys), start);
}
