// @fayda-verify/core — browser entry point (selected by the "browser" export condition).
//
// Identical semantics to the Node entry, minus anything that needs node: modules. Verification is
// WebCrypto-only and therefore asynchronous: use verifyFaydaAsync / checkFaydaAsync.

export { parseFayda } from './parse.js';
export { verifyFaydaAsync } from './verify-async.js';
export { toPredicates } from './predicates.js';
export { redact } from './redact.js';
export type { RedactedResult } from './redact.js';
export { createErrorResult, serializeResult, toResultJson } from './result.js';
export type { SerializeOptions } from './result.js';
export { ERROR_CODES, ERROR_HINTS, FaydaUsageError, VERIFY_REASON_HINTS, VERIFY_REASONS } from './errors.js';
export { BUNDLED_KEYS } from './keys/bundled.js';
export type { BundledKey } from './keys/bundled.js';
export { faydaTextCodec, FAYDA_TEXT_KNOWN_VERSIONS } from './codecs/fayda-text.js';
export type * from './codecs/types.js';
export type * from './types.js';
export { DEFAULT_ACCEPT_VERSIONS, DEFAULT_MAX_PAYLOAD_LENGTH, HARD_MAX_PAYLOAD_LENGTH } from './internal/options.js';
export { LIBRARY_VERSION } from './version.js';

import { resolveExpectations } from './internal/options.js';
import { toPredicates } from './predicates.js';
import type { Expectations, FaydaPredicates, VerifyOptions } from './types.js';
import { verifyFaydaAsync } from './verify-async.js';

/** Predicate mode (WebCrypto). Returns no personal data. */
export async function checkFaydaAsync(input: string | Uint8Array, expect?: Expectations, opts?: VerifyOptions): Promise<FaydaPredicates> {
  const e = resolveExpectations(expect);
  return toPredicates(await verifyFaydaAsync(input, { ...(opts ?? {}), includeFace: false, includeRaw: false }), e);
}
