// Layer 2, asynchronous: verification with WebCrypto. Works in browsers and every server runtime.

import { applicableKeys, resolvedKeyInputs, staticKeyInputs } from './keys/common.js';
import { bundledWebKeys, normalizeWebKey, webVerify, type WebKey } from './keys/web.js';
import { resolveVerifyOptions } from './internal/options.js';
import { decodeInput } from './parse.js';
import { clock, credentialResult, errorResult } from './result.js';
import type { FaydaResult, PublicKeysOption, VerifyOptions } from './types.js';
import { failed, payloadOf, prepareSignature, succeeded } from './verify-common.js';
import type { DecodedCredential } from './codecs/types.js';
import type { FaydaSignature } from './generated/result-schema.js';

export async function staticWebKeys(publicKeys: PublicKeysOption | undefined, useBundledKeys: boolean): Promise<readonly WebKey[]> {
  const caller = await Promise.all(staticKeyInputs(publicKeys).map((k, i) => normalizeWebKey(k, `publicKeys[${i}]`)));
  return useBundledKeys ? [...caller, ...(await bundledWebKeys())] : caller;
}

export async function verifyCredentialWeb(cred: DecodedCredential, staticKeys: readonly WebKey[], publicKeys: PublicKeysOption | undefined): Promise<FaydaSignature> {
  const prep = prepareSignature(cred);
  if (prep.kind === 'final') return prep.signature;
  const { envelope, ctx } = prep;
  const dynamic = await Promise.all(resolvedKeyInputs(publicKeys, ctx).map((k, i) => normalizeWebKey(k, `resolver key ${i}`)));
  const candidates = applicableKeys([...dynamic, ...staticKeys], ctx.format, ctx.payloadVersion, envelope.algorithm);
  if (candidates.length === 0) return failed(true, envelope.algorithm, 'NO_TRUSTED_KEY');
  for (const key of candidates) {
    if (await webVerify(key, envelope.algorithm, envelope.signingInput, envelope.signature)) return succeeded(key);
  }
  return failed(true, envelope.algorithm, 'INVALID_SIGNATURE');
}

/**
 * Layer 2 (asynchronous, WebCrypto): identical semantics to {@link verifyFayda}, for runtimes without
 * node:crypto such as browsers. In the browser build this is the only verification entry point.
 *
 * Read `result.signature.signatureValid`. A valid signature does NOT prove the card is current,
 * unrevoked or unexpired, nor that the presenter is its subject.
 *
 * PRIVACY: the result contains personal data. Use {@link redact} before logging.
 */
export async function verifyFaydaAsync(input: string | Uint8Array | FaydaResult, opts?: VerifyOptions): Promise<FaydaResult> {
  const start = clock();
  const o = resolveVerifyOptions(opts);
  const staticKeys = await staticWebKeys(o.publicKeys, o.useBundledKeys);
  const d = decodeInput(payloadOf(input), o);
  if (d.kind === 'error') return errorResult(d.code, d.message, start);
  const signature = await verifyCredentialWeb(d.credential, staticKeys, o.publicKeys);
  return credentialResult(
    d.credential,
    signature,
    { includeFace: o.includeFace, includeRaw: o.includeRaw, rawPayload: d.rawPayload, evaluateAt: o.now ?? new Date() },
    start,
  );
}
