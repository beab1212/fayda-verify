// Framework-independent request handling shared by the Express, Fastify and Next.js adapters.

import type { IncomingMessage } from 'node:http';
import Busboy from 'busboy';
import {
  createErrorResult,
  FaydaUsageError,
  redact,
  toPredicates,
  type Expectations,
  type FaydaPredicates,
  type FaydaResult,
  type RedactedResult,
} from '@fayda-verify/core';
import { FaydaVerifier, type ScanOptions } from '@fayda-verify/scan';

/**
 * What an adapter produces:
 * - `predicate` (default for HTTP responses): `{ signatureValid, isOver18, genderMatches, fanMatchesExpected, code }`, no personal data
 * - `redacted`: the log-safe {@link RedactedResult}
 * - `result`: the full {@link FaydaResult}, personal data included. Keep it server-side.
 */
export type AdapterMode = 'predicate' | 'redacted' | 'result';

export type AdapterOutput = FaydaPredicates | RedactedResult | FaydaResult;

export interface AdapterOptions extends ScanOptions {
  /** Multipart field carrying the card photo (or PDF, with `allowPdf: true`). Default `card`. */
  fileField?: string;
  /** Multipart (or JSON) field carrying already-decoded QR text. Default `payload`. */
  payloadField?: string;
  /** Maximum upload size in bytes. Default 10 MiB. */
  maxFileSize?: number;
  /** Output shape. */
  mode?: AdapterMode;
  /** A pre-configured verifier to reuse (its options win over the ones above). */
  verifier?: FaydaVerifier;
}

export const DEFAULT_MAX_FILE_SIZE = 10 * 1024 * 1024;

export interface Upload {
  file: Uint8Array | null;
  payload: string | null;
  tooLarge: boolean;
}

export function resolveAdapter(opts: AdapterOptions | undefined, defaultMode: AdapterMode) {
  const o = opts ?? {};
  const mode = o.mode ?? defaultMode;
  if (mode !== 'predicate' && mode !== 'redacted' && mode !== 'result') throw new FaydaUsageError("mode must be 'predicate', 'redacted' or 'result'");
  const maxFileSize = o.maxFileSize ?? DEFAULT_MAX_FILE_SIZE;
  if (!Number.isInteger(maxFileSize) || maxFileSize < 1) throw new FaydaUsageError('maxFileSize must be a positive integer');
  const { verifier: given, fileField = 'card', payloadField = 'payload', mode: _m, maxFileSize: _s, ...scanOpts } = o;
  const verifier = given ?? new FaydaVerifier({ ...scanOpts, maxInputBytes: Math.max(maxFileSize, 1) });
  return { mode, maxFileSize, fileField, payloadField, verifier };
}

/** Streams a multipart/form-data body, keeping only the two expected fields, within the size limit. */
export function readMultipart(req: IncomingMessage, fileField: string, payloadField: string, maxFileSize: number): Promise<Upload> {
  return new Promise((resolve, reject) => {
    const out: Upload = { file: null, payload: null, tooLarge: false };
    let bb: Busboy.Busboy;
    try {
      bb = Busboy({ headers: req.headers, limits: { fileSize: maxFileSize, files: 1, fields: 4, fieldSize: 16384, parts: 6 } });
    } catch {
      resolve(out); // not multipart, or a malformed content-type
      return;
    }
    bb.on('file', (name, stream) => {
      if (name !== fileField) {
        stream.resume();
        return;
      }
      const chunks: Buffer[] = [];
      stream.on('data', (c: Buffer) => chunks.push(c));
      stream.on('limit', () => {
        out.tooLarge = true;
      });
      stream.on('end', () => {
        if (!out.tooLarge) out.file = new Uint8Array(Buffer.concat(chunks));
      });
    });
    bb.on('field', (name, value, info) => {
      if (name === payloadField) {
        if (info.valueTruncated) out.tooLarge = true;
        else out.payload = value;
      }
    });
    bb.on('close', () => resolve(out));
    bb.on('error', reject);
    req.pipe(bb);
  });
}

/**
 * Expectations in adapters usually come from request headers or form fields, i.e. client input.
 * Invalid values are dropped rather than thrown, so the matching predicate is null ("not satisfied")
 * instead of the request failing with a server error.
 */
export function sanitizeExpectations(e: unknown): Expectations | undefined {
  if (typeof e !== 'object' || e === null) return undefined;
  const x = e as Record<string, unknown>;
  const out: Expectations = {};
  if (x['gender'] === 'M' || x['gender'] === 'F' || x['gender'] === 'O') out.gender = x['gender'];
  if (typeof x['fan'] === 'string' && x['fan'].length <= 64) out.fan = x['fan'];
  if (x['now'] instanceof Date && !Number.isNaN(x['now'].getTime())) out.now = x['now'];
  return out;
}

/** Runs verification on an upload and shapes the output. Never throws for bad uploads. */
export async function handleUpload(
  upload: Upload,
  ctx: { verifier: FaydaVerifier; mode: AdapterMode },
  rawExpect: unknown,
): Promise<AdapterOutput> {
  const expect = sanitizeExpectations(rawExpect);
  let result: FaydaResult;
  if (upload.tooLarge) result = createErrorResult('INPUT_TOO_LARGE', 'upload exceeds the configured maxFileSize');
  else if (upload.file) result = await ctx.verifier.scan(upload.file);
  else if (upload.payload !== null) result = ctx.verifier.verify(upload.payload);
  else result = createErrorResult('NO_QR_FOUND', 'no card image, PDF or QR payload was uploaded');
  if (ctx.mode === 'predicate') return toPredicates(result, expect);
  if (ctx.mode === 'redacted') return redact(result);
  return result;
}

/**
 * HTTP status for a predicate/redacted/full output: 200 when verified, 422 otherwise, 413 when too
 * large, 415 for a PDF when `allowPdf` is off.
 */
export function statusFor(out: AdapterOutput): number {
  const code = 'code' in out ? out.code : 'error' in out ? out.error?.code ?? out.signature.reason : null;
  if (code === 'INPUT_TOO_LARGE') return 413;
  if (code === 'PDF_NOT_ALLOWED') return 415;
  const valid = 'signatureValid' in out ? out.signatureValid : out.signature.signatureValid;
  return valid ? 200 : 422;
}
