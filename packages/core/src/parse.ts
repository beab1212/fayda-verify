import type { CodecInput, DecodedCredential } from './codecs/types.js';
import { ERROR_MESSAGES } from './errors.js';
import type { ErrorCode } from './generated/result-schema.js';
import { hasLoneSurrogate, trimAsciiBytes, utf8DecodeStrict, utf8Encode } from './internal/bytes.js';
import { resolveParseOptions, type ResolvedParseOptions } from './internal/options.js';
import { clock, credentialResult, errorResult, UNCHECKED_SIGNATURE } from './result.js';
import type { FaydaResult, ParseOptions } from './types.js';

export type DecodeOutcome =
  | { readonly kind: 'error'; readonly code: ErrorCode; readonly message: string }
  | { readonly kind: 'decoded'; readonly credential: DecodedCredential; readonly rawPayload: string | null };

/**
 * Size-checks, normalises and decodes input with the configured codecs. Never throws for any value of
 * `payload`: wrong types, oversize input and malformed content all become error outcomes.
 */
export function decodeInput(payload: unknown, o: ResolvedParseOptions): DecodeOutcome {
  // The size cap is applied before any other work, including UTF-8 encoding or decompression.
  let bytes: Uint8Array;
  let rawPayload: string | null;
  if (typeof payload === 'string') {
    if (payload.length > o.maxPayloadLength) return err('INPUT_TOO_LARGE', ERROR_MESSAGES.tooLarge);
    if (hasLoneSurrogate(payload)) return err('NOT_FAYDA', ERROR_MESSAGES.notWellFormedText);
    bytes = utf8Encode(payload);
    if (bytes.length > o.maxPayloadLength) return err('INPUT_TOO_LARGE', ERROR_MESSAGES.tooLarge);
    rawPayload = payload;
  } else if (payload instanceof Uint8Array) {
    if (payload.length > o.maxPayloadLength) return err('INPUT_TOO_LARGE', ERROR_MESSAGES.tooLarge);
    bytes = new Uint8Array(payload); // never alias (or let a later mutation of) the caller's buffer
    rawPayload = null;
  } else {
    return err('NOT_FAYDA', ERROR_MESSAGES.notFaydaShape);
  }

  const trimmed = trimAsciiBytes(bytes);
  const text = utf8DecodeStrict(trimmed);
  if (rawPayload === null) rawPayload = text;
  const input: CodecInput = { bytes: trimmed, text };

  let firstError: { code: ErrorCode; message: string } | null = null;
  for (const codec of o.codecs) {
    let out;
    try {
      if (!codec.detect(input)) continue;
      out = codec.decode(input, { acceptVersions: o.acceptVersions });
    } catch {
      // Codecs must not throw; if one does on hostile input, fail closed without exposing details.
      out = { kind: 'error' as const, code: 'NOT_FAYDA' as const, message: ERROR_MESSAGES.internal };
    }
    if (out.kind === 'decoded') return { kind: 'decoded', credential: out.credential, rawPayload };
    // Prefer a specific failure (e.g. INPUT_TOO_LARGE from a decompression bomb) over NOT_FAYDA.
    if (firstError === null || (firstError.code === 'NOT_FAYDA' && out.code !== 'NOT_FAYDA')) {
      firstError = { code: out.code, message: out.message };
    }
  }
  return firstError ? err(firstError.code, firstError.message) : err('NOT_FAYDA', ERROR_MESSAGES.notFaydaShape);
}

function err(code: ErrorCode, message: string): DecodeOutcome {
  return { kind: 'error', code, message };
}

/**
 * Layer 1: parses a credential without verifying it. Pure, synchronous, offline.
 *
 * The result has `signature.checked === false`: nothing about authenticity is established. Use
 * {@link verifyFayda} before trusting any field.
 *
 * Never throws for bad data; throws {@link FaydaUsageError} only for invalid options.
 *
 * PRIVACY: the result contains personal data. Use {@link redact} before logging.
 *
 * @param payload The decoded QR text, or its raw bytes (preferred when available: the signed bytes
 *   are then exactly the bytes in the symbol).
 */
export function parseFayda(payload: string | Uint8Array, opts?: ParseOptions): FaydaResult {
  const start = clock();
  const o = resolveParseOptions(opts);
  const d = decodeInput(payload, o);
  if (d.kind === 'error') return errorResult(d.code, d.message, start);
  const env = d.credential.envelope;
  const signature = {
    ...UNCHECKED_SIGNATURE,
    present: env.status !== 'missing',
    algorithm: env.status === 'ready' ? env.algorithm : env.status === 'missing' ? null : env.declaredAlgorithm,
  };
  return credentialResult(d.credential, signature, { includeFace: o.includeFace, includeRaw: o.includeRaw, rawPayload: d.rawPayload, evaluateAt: null }, start);
}
