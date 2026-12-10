// @fayda-verify/core — Node, Bun and Deno entry point.
//
// Offline verifier for Ethiopian Fayda national ID QR credentials. Not affiliated with or endorsed
// by the National ID Program (NIDP). Zero runtime dependencies; no network access, ever.

export { parseFayda } from './parse.js';
export { verifyFayda } from './verify.js';
export { verifyFaydaAsync } from './verify-async.js';
export { checkFayda, checkFaydaAsync } from './check.js';
export { toPredicates } from './predicates.js';
export { redact } from './redact.js';
export type { RedactedResult } from './redact.js';
export { createErrorResult, serializeResult, toResultJson } from './result.js';
export type { SerializeOptions } from './result.js';
export { FaydaVerifier } from './verifier.js';
export type { TrustedKeyInfo, VerifierOptions } from './verifier.js';
export { ERROR_CODES, ERROR_HINTS, FaydaUsageError, VERIFY_REASON_HINTS, VERIFY_REASONS } from './errors.js';
export { BUNDLED_KEYS } from './keys/bundled.js';
export type { BundledKey } from './keys/bundled.js';
export { faydaTextCodec, FAYDA_TEXT_KNOWN_VERSIONS } from './codecs/fayda-text.js';
/** @experimental */
export { claim169Codec, CLAIM169_KEYS } from './codecs/claim169.js';
/** @experimental Decode-only. */
export { pixelPassCodec } from './codecs/pixelpass.js';
export type * from './codecs/types.js';
export type * from './types.js';
export { DEFAULT_ACCEPT_VERSIONS, DEFAULT_MAX_PAYLOAD_LENGTH, HARD_MAX_PAYLOAD_LENGTH } from './internal/options.js';
export { LIBRARY_VERSION } from './version.js';
