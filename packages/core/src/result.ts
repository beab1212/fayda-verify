import type { DecodedCredential } from './codecs/types.js';
import type {
  ErrorCode,
  FaydaResultJson,
  FaydaSignature,
  FaydaValidity,
} from './generated/result-schema.js';
import { base64Encode } from './internal/base64.js';
import { copyBytes } from './internal/bytes.js';
import { epochSecondsToIso } from './internal/dates.js';
import { FACE_MIME } from './internal/image.js';
import type { FaydaFace, FaydaResult } from './types.js';
import { LIBRARY_NAME, LIBRARY_VERSION } from './version.js';

export function clock(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

export const UNCHECKED_SIGNATURE: FaydaSignature = Object.freeze({
  checked: false,
  present: false,
  signatureValid: false,
  algorithm: null,
  keySource: null,
  keyFingerprint: null,
  keyLabel: null,
  reason: null,
});

const NO_VALIDITY: FaydaValidity = Object.freeze({
  issuedAt: null,
  notBefore: null,
  expiresAt: null,
  temporallyValid: null,
  reason: null,
});

function meta(start: number): FaydaResult['meta'] {
  return {
    library: LIBRARY_NAME,
    version: LIBRARY_VERSION,
    parsedAt: new Date().toISOString(),
    durationMs: Math.round((clock() - start) * 1000) / 1000,
  };
}

const DEFAULT_MESSAGES: Record<ErrorCode, string> = {
  NO_QR_FOUND: 'no QR code was found in the image',
  QR_UNREADABLE: 'a QR code was located but could not be decoded',
  NOT_FAYDA: 'input does not have the structure of any enabled credential format',
  UNSUPPORTED_VERSION: 'the payload version is not accepted',
  INPUT_TOO_LARGE: 'input exceeds the maximum accepted size',
  PDF_NOT_ALLOWED: 'PDF input is disabled; set allowPdf: true to scan PDFs',
};

/**
 * Builds a complete error result. For input adapters (such as image scanners) that fail before any
 * payload exists, so every entry point returns the same shape. `message` must be structural and
 * must never contain input data.
 */
export function createErrorResult(code: ErrorCode, message: string = DEFAULT_MESSAGES[code], startedAt?: number): FaydaResult {
  return errorResult(code, message, startedAt ?? clock());
}

/** A result for input that yielded no credential at all. */
export function errorResult(code: ErrorCode, message: string, start: number): FaydaResult {
  return {
    parsed: false,
    document: null,
    format: null,
    payloadVersion: null,
    fields: { fullName: null, gender: null, fan: null, dateOfBirth: null },
    issues: [],
    signature: { ...UNCHECKED_SIGNATURE },
    validity: { ...NO_VALIDITY },
    raw: { map: {} },
    meta: meta(start),
    error: { code, message },
  };
}

export interface BuildOptions {
  readonly includeFace: boolean;
  readonly includeRaw: boolean;
  readonly rawPayload: string | null;
  /** When set, validity windows are evaluated against this time. */
  readonly evaluateAt: Date | null;
}

/** A result for a decoded credential, with a signature outcome (unchecked for parse-only). */
export function credentialResult(cred: DecodedCredential, signature: FaydaSignature, opts: BuildOptions, start: number): FaydaResult {
  let face: FaydaFace | undefined;
  if (opts.includeFace && cred.face && cred.error === null) {
    const bytes = copyBytes(cred.face.bytes);
    const b64 = base64Encode(bytes);
    face = {
      format: cred.face.format,
      bytes,
      base64: b64,
      dataUrl: `data:${FACE_MIME[cred.face.format]};base64,${b64}`,
      ...(cred.face.width !== undefined ? { width: cred.face.width } : {}),
      ...(cred.face.height !== undefined ? { height: cred.face.height } : {}),
      byteLength: bytes.length,
    };
  }
  const result: FaydaResult = {
    parsed: cred.error === null,
    document: 'fayda',
    format: cred.format,
    payloadVersion: cred.payloadVersion,
    fields: { ...cred.fields },
    issues: cred.issues.map((i) => ({ ...i })),
    signature,
    validity: validityOf(cred, opts.evaluateAt),
    ...(face ? { face } : {}),
    raw: opts.includeRaw && opts.rawPayload !== null ? { map: { ...cred.rawMap }, payload: opts.rawPayload } : { map: { ...cred.rawMap } },
    meta: meta(start),
    error: cred.error ? { ...cred.error } : null,
  };
  return result;
}

function validityOf(cred: DecodedCredential, at: Date | null): FaydaValidity {
  const v = cred.validity;
  if (!v) return { ...NO_VALIDITY };
  const out: FaydaValidity = {
    issuedAt: v.issuedAt === null ? null : epochSecondsToIso(v.issuedAt),
    notBefore: v.notBefore === null ? null : epochSecondsToIso(v.notBefore),
    expiresAt: v.expiresAt === null ? null : epochSecondsToIso(v.expiresAt),
    temporallyValid: null,
    reason: null,
  };
  if (at !== null && (v.notBefore !== null || v.expiresAt !== null)) {
    const t = at.getTime() / 1000;
    if (v.expiresAt !== null && t >= v.expiresAt) {
      out.temporallyValid = false;
      out.reason = 'EXPIRED';
    } else if (v.notBefore !== null && t < v.notBefore) {
      out.temporallyValid = false;
      out.reason = 'NOT_YET_VALID';
    } else {
      out.temporallyValid = true;
    }
  }
  return out;
}

export interface SerializeOptions {
  /** Omit volatile members (meta.parsedAt, meta.durationMs) so equal inputs give byte-identical JSON. */
  stable?: boolean;
  /** JSON indentation, as for JSON.stringify. Default: none. */
  space?: number;
}

/**
 * The JSON form of a result (see schema/result.schema.json): `face.bytes` is dropped and, with
 * `stable: true`, so are the volatile timing members. Member order is fixed.
 *
 * PRIVACY: the output contains personal data unless the result came from {@link redact}.
 */
export function toResultJson(result: FaydaResult, opts: SerializeOptions = {}): FaydaResultJson {
  const m = result.meta;
  const json: FaydaResultJson = {
    parsed: result.parsed,
    document: result.document,
    format: result.format,
    payloadVersion: result.payloadVersion,
    fields: {
      fullName: result.fields.fullName,
      gender: result.fields.gender,
      fan: result.fields.fan,
      dateOfBirth: result.fields.dateOfBirth,
    },
    issues: result.issues.map((i) => ({ field: i.field, code: i.code })),
    signature: {
      checked: result.signature.checked,
      present: result.signature.present,
      signatureValid: result.signature.signatureValid,
      algorithm: result.signature.algorithm,
      keySource: result.signature.keySource,
      keyFingerprint: result.signature.keyFingerprint,
      keyLabel: result.signature.keyLabel,
      reason: result.signature.reason,
    },
    validity: {
      issuedAt: result.validity.issuedAt,
      notBefore: result.validity.notBefore,
      expiresAt: result.validity.expiresAt,
      temporallyValid: result.validity.temporallyValid,
      reason: result.validity.reason,
    },
    raw: result.raw.payload !== undefined ? { map: sortedMap(result.raw.map), payload: result.raw.payload } : { map: sortedMap(result.raw.map) },
    meta: {
      library: m.library,
      version: m.version,
      ...(opts.stable ? {} : { parsedAt: m.parsedAt, durationMs: m.durationMs }),
      ...(m.attempts !== undefined ? { attempts: m.attempts } : {}),
    } as FaydaResultJson['meta'],
    error: result.error ? { code: result.error.code, message: result.error.message } : null,
  };
  if (result.face) {
    const f = result.face;
    const faceJson: NonNullable<FaydaResultJson['face']> = {
      format: f.format,
      base64: f.base64,
      dataUrl: f.dataUrl,
      ...(f.width !== undefined ? { width: f.width } : {}),
      ...(f.height !== undefined ? { height: f.height } : {}),
      byteLength: f.byteLength,
    };
    // Re-insert face before raw to keep schema member order.
    const { raw, meta: metaJson, error, ...head } = json;
    return { ...head, face: faceJson, raw, meta: metaJson, error };
  }
  return json;
}

function sortedMap(map: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of Object.keys(map).sort()) {
    const v = map[k];
    if (v !== undefined) out[k] = v;
  }
  return out;
}

/** Serialises a result to JSON text. See {@link toResultJson}. */
export function serializeResult(result: FaydaResult, opts: SerializeOptions = {}): string {
  return JSON.stringify(toResultJson(result, opts), null, opts.space);
}
