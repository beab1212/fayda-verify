import type {
  CredentialFormat,
  FaydaError,
  FaydaIssue,
  FaydaSignature,
  ValidityReason,
} from './generated/result-schema.js';
import type { FaydaResult } from './types.js';

/**
 * A log-safe summary of a result: codes, booleans, versions, timings and key fingerprints only.
 * Contains no name, card number, date of birth, face, raw payload or raw map.
 */
export interface RedactedResult {
  readonly parsed: boolean;
  readonly document: 'fayda' | null;
  readonly format: CredentialFormat;
  readonly payloadVersion: number | null;
  readonly error: FaydaError | null;
  readonly issues: readonly FaydaIssue[];
  readonly signature: FaydaSignature;
  readonly validity: { readonly temporallyValid: boolean | null; readonly reason: ValidityReason | null };
  readonly fieldsPresent: {
    readonly fullName: boolean;
    readonly gender: boolean;
    readonly fan: boolean;
    readonly dateOfBirth: boolean;
  };
  readonly facePresent: boolean;
  readonly meta: { readonly library: string; readonly version: string; readonly durationMs?: number; readonly attempts?: number };
}

/** Returns a copy of `result` that is safe to log. See {@link RedactedResult}. */
export function redact(result: FaydaResult): RedactedResult {
  const s = result.signature;
  return {
    parsed: result.parsed,
    document: result.document,
    format: result.format,
    payloadVersion: result.payloadVersion,
    error: result.error ? { code: result.error.code, message: result.error.message } : null,
    issues: result.issues.map((i) => ({ field: i.field, code: i.code })),
    signature: {
      checked: s.checked,
      present: s.present,
      signatureValid: s.signatureValid,
      algorithm: s.algorithm,
      keySource: s.keySource,
      keyFingerprint: s.keyFingerprint,
      keyLabel: s.keyLabel,
      reason: s.reason,
    },
    validity: { temporallyValid: result.validity.temporallyValid, reason: result.validity.reason },
    fieldsPresent: {
      fullName: result.fields.fullName !== null,
      gender: result.fields.gender !== null,
      fan: result.fields.fan !== null,
      dateOfBirth: result.fields.dateOfBirth !== null,
    },
    facePresent: result.face !== undefined,
    meta: {
      library: result.meta.library,
      version: result.meta.version,
      ...(result.meta.durationMs !== undefined ? { durationMs: result.meta.durationMs } : {}),
      ...(result.meta.attempts !== undefined ? { attempts: result.meta.attempts } : {}),
    },
  };
}
