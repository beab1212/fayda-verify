import { readFile, stat } from 'node:fs/promises';
import {
  createErrorResult,
  FaydaUsageError,
  FaydaVerifier as CoreVerifier,
  type ErrorCode,
  type FaydaResult,
  type VerifyOptions,
} from '@fayda-verify/core';
import { DEFAULT_MAX_PDF_PAGES, isPdf, pdfRasters } from './pdf.js';
import { cappedScale, decodeImage, fromRgba, transform } from './raster.js';
import { READER_A, READER_B, readSymbols, type Raster } from './zxing.js';

export const DEFAULT_MAX_INPUT_BYTES = 25 * 1024 * 1024;

/** Options for image/PDF scanning: every {@link VerifyOptions} member plus input limits. */
export interface ScanOptions extends VerifyOptions {
  /** Verify the signature (default) or only parse. */
  verify?: boolean;
  /** Maximum encoded input size in bytes. Default 25 MiB. */
  maxInputBytes?: number;
  /**
   * Scan PDFs (such as the eFayda PDF). Off by default: a PDF then comes back as `PDF_NOT_ALLOWED`
   * without pdf.js being loaded. Turning it on needs the optional peer dependency `pdfjs-dist`.
   */
  allowPdf?: boolean;
  /** Maximum number of PDF pages examined when `allowPdf` is on. Default 4. */
  maxPdfPages?: number;
}

/** Image or PDF bytes, a file path, or a `data:` URL. */
export type ScanInput = Uint8Array | string;

interface Limits {
  verify: boolean;
  allowPdf: boolean;
  maxInputBytes: number;
  maxPdfPages: number;
}

function resolveLimits(opts: ScanOptions | undefined): Limits {
  const o = (opts ?? {}) as Record<string, unknown>;
  const int = (name: string, dflt: number, max: number): number => {
    const v = o[name];
    if (v === undefined) return dflt;
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > max) throw new FaydaUsageError(`option ${name} must be an integer between 1 and ${max}`);
    return v;
  };
  for (const name of ['verify', 'allowPdf']) {
    if (o[name] !== undefined && typeof o[name] !== 'boolean') throw new FaydaUsageError(`option ${name} must be a boolean`);
  }
  return {
    verify: o['verify'] !== false,
    allowPdf: o['allowPdf'] === true,
    maxInputBytes: int('maxInputBytes', DEFAULT_MAX_INPUT_BYTES, 256 * 1024 * 1024),
    maxPdfPages: int('maxPdfPages', DEFAULT_MAX_PDF_PAGES, 50),
  };
}

const DATA_URL_RE = /^data:([a-z]+\/[a-z0-9.+-]+)?(;[a-z0-9=.+-]+)*;base64,/i;

type Loaded = { kind: 'bytes'; bytes: Uint8Array } | { kind: 'error'; code: ErrorCode; message: string };

async function load(input: unknown, maxBytes: number): Promise<Loaded> {
  if (input instanceof Uint8Array) {
    if (input.length > maxBytes) return { kind: 'error', code: 'INPUT_TOO_LARGE', message: 'image or PDF exceeds maxInputBytes' };
    return { kind: 'bytes', bytes: input };
  }
  if (typeof input !== 'string') throw new FaydaUsageError('scan input must be a Buffer/Uint8Array, a file path or a data: URL');
  if (input.startsWith('data:')) {
    const m = DATA_URL_RE.exec(input.slice(0, 200));
    if (!m) throw new FaydaUsageError('only base64 data: URLs are supported');
    const b64 = input.slice(m[0].length);
    if (b64.length > Math.ceil((maxBytes * 4) / 3) + 4) return { kind: 'error', code: 'INPUT_TOO_LARGE', message: 'image or PDF exceeds maxInputBytes' };
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64) || b64.length % 4 !== 0) throw new FaydaUsageError('the data: URL is not valid base64');
    return { kind: 'bytes', bytes: new Uint8Array(Buffer.from(b64, 'base64')) };
  }
  let size: number;
  try {
    size = (await stat(input)).size;
  } catch {
    throw new FaydaUsageError('the input file does not exist or cannot be read');
  }
  if (size > maxBytes) return { kind: 'error', code: 'INPUT_TOO_LARGE', message: 'image or PDF exceeds maxInputBytes' };
  return { kind: 'bytes', bytes: new Uint8Array(await readFile(input)) };
}

/** What the decoder saw across all attempts, to pick the most useful error when nothing matched. */
interface Seen {
  attempts: number;
  unreadable: boolean;
  foreign: boolean;
}

/**
 * The preprocessing escalation ladder. Stops at the first variant whose decoded content is a
 * Fayda-shaped payload:
 *   1. as-is
 *   2. greyscale + increased contrast
 *   3. 2x bilinear upscale + greyscale, with both decoder configurations
 *   4. 3x bilinear upscale + greyscale, with both decoder configurations
 * The long edge is capped at 4500 px; a step whose capped scale repeats the previous one is skipped.
 */
async function ladder(raster: Raster, isFayda: (b: Uint8Array) => boolean, seen: Seen): Promise<Uint8Array | null> {
  const attempt = async (r: Raster, reader: typeof READER_A): Promise<Uint8Array | null> => {
    seen.attempts++;
    const symbols = await readSymbols(r, reader);
    for (const s of symbols) {
      if (!s.valid) {
        seen.unreadable = true;
        continue;
      }
      if (isFayda(s.bytes)) return s.bytes;
      seen.foreign = true;
    }
    return null;
  };

  let hit = await attempt(raster, READER_A);
  if (hit) return hit;
  hit = await attempt(await transform(raster, 1, true, true), READER_A);
  if (hit) return hit;
  let lastScale = 1;
  for (const want of [2, 3]) {
    const scale = cappedScale(raster, want);
    if (scale <= lastScale + 0.05) continue;
    lastScale = scale;
    const up = await transform(raster, scale, true, false);
    for (const reader of [READER_A, READER_B]) {
      hit = await attempt(up, reader);
      if (hit) return hit;
    }
  }
  return null;
}

/**
 * A {@link CoreVerifier} that can also read images and PDFs. Configure once at boot:
 *
 * ```ts
 * const verifier = new FaydaVerifier({ publicKeys: [pinnedPem], includeFace: false });
 * const result = await verifier.scan(uploadBuffer);
 * ```
 */
export class FaydaVerifier extends CoreVerifier {
  readonly #limits: Limits;

  constructor(opts?: ScanOptions) {
    super(opts);
    this.#limits = resolveLimits(opts);
  }

  /**
   * Finds the Fayda QR code in an image or PDF, decodes it offline and (by default) verifies it.
   * PDFs are scanned only with `allowPdf: true`; otherwise they return `PDF_NOT_ALLOWED`.
   * Never throws for bad images; throws {@link FaydaUsageError} for a missing file or bad options.
   * `result.meta.attempts` counts decoder attempts, to help tune capture UX.
   *
   * PRIVACY: the result contains personal data. Use `redact` before logging.
   */
  async scan(input: ScanInput): Promise<FaydaResult> {
    const started = performance.now();
    const loaded = await load(input, this.#limits.maxInputBytes);
    if (loaded.kind === 'error') return withAttempts(createErrorResult(loaded.code, loaded.message, started), 0);

    const seen: Seen = { attempts: 0, unreadable: false, foreign: false };
    const isFayda = (b: Uint8Array): boolean => this.parse(b).document === 'fayda';
    let payload: Uint8Array | null = null;
    let decodedAnything = false;

    if (isPdf(loaded.bytes)) {
      // Checked before pdf.js is loaded: with PDFs off, a PDF never reaches a PDF parser.
      if (!this.#limits.allowPdf) return withAttempts(createErrorResult('PDF_NOT_ALLOWED', undefined, started), 0);
      for await (const raster of pdfRasters(loaded.bytes, this.#limits.maxPdfPages)) {
        decodedAnything = true;
        payload = await ladder(await fromRgba(raster), isFayda, seen);
        if (payload) break;
      }
    } else {
      const raster = await decodeImage(loaded.bytes);
      if (raster) {
        decodedAnything = true;
        payload = await ladder(raster, isFayda, seen);
      }
    }

    if (!payload) {
      // A cleanly decoded QR that is not Fayda means the wrong document or side was presented; stray
      // undecodable detections from other ladder steps are then noise, so NOT_FAYDA takes precedence.
      const code: ErrorCode = seen.foreign ? 'NOT_FAYDA' : seen.unreadable ? 'QR_UNREADABLE' : 'NO_QR_FOUND';
      const message = !decodedAnything
        ? 'input could not be decoded as an image or PDF'
        : code === 'NOT_FAYDA'
          ? 'QR codes were decoded but none is a Fayda credential'
          : undefined;
      return withAttempts(createErrorResult(code, message, started), seen.attempts);
    }
    const result = this.#limits.verify ? this.verify(payload) : this.parse(payload);
    result.meta.durationMs = Math.round((performance.now() - started) * 1000) / 1000;
    return withAttempts(result, seen.attempts);
  }
}

function withAttempts(r: FaydaResult, attempts: number): FaydaResult {
  r.meta.attempts = attempts;
  return r;
}

/**
 * Layer 3: finds, decodes and verifies the Fayda QR code in a photo, scan or PDF of the card.
 * Fully offline. See {@link FaydaVerifier.scan}.
 */
export function scanFayda(input: ScanInput, opts?: ScanOptions): Promise<FaydaResult> {
  return new FaydaVerifier(opts).scan(input);
}

/**
 * The one-liner: `const { signature, fields } = await verifyFaydaImage('./card.jpg')`.
 * Identical to {@link scanFayda} with verification on.
 */
export function verifyFaydaImage(input: ScanInput, opts?: Omit<ScanOptions, 'verify'>): Promise<FaydaResult> {
  return new FaydaVerifier({ ...(opts ?? {}), verify: true }).scan(input);
}
