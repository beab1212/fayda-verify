// Shared front end of the MOSIP QR formats: Base45 text -> zlib -> bytes, with every step bounded.
// EXPERIMENTAL: see SPEC.md.

import { ERROR_MESSAGES } from '../errors.js';
import type { FaydaFields, FaydaIssue, IssueCode } from '../generated/result-schema.js';
import { base45Decode, isBase45Text } from '../internal/base45.js';
import { base64Decode } from '../internal/base64.js';
import { inflateBounded } from '../internal/inflate.js';
import { sniffImage } from '../internal/image.js';
import type { CodecInput, CodecOutput, DecodedFace } from './types.js';

export function detectBase45(input: CodecInput): boolean {
  const t = input.text;
  return t !== null && t.length >= 16 && isBase45Text(t);
}

/** Base45 -> zlib inflate. Returns the inflated bytes or a codec error. */
export function unwrap(input: CodecInput): { bytes: Uint8Array } | Extract<CodecOutput, { kind: 'error' }> {
  if (input.text === null) return { kind: 'error', code: 'NOT_FAYDA', message: ERROR_MESSAGES.base45 };
  const compressed = base45Decode(input.text);
  if (compressed === null) return { kind: 'error', code: 'NOT_FAYDA', message: ERROR_MESSAGES.base45 };
  const inflated = inflateBounded(compressed);
  if (!inflated.ok) {
    return inflated.reason === 'too-large'
      ? { kind: 'error', code: 'INPUT_TOO_LARGE', message: ERROR_MESSAGES.inflateTooLarge }
      : { kind: 'error', code: 'NOT_FAYDA', message: ERROR_MESSAGES.inflate };
  }
  return { bytes: inflated.bytes };
}

export class Issues {
  readonly list: FaydaIssue[] = [];
  add(field: string, code: IssueCode): void {
    if (!this.list.some((x) => x.field === field && x.code === code)) this.list.push({ field, code });
  }
}

export const EMPTY_FIELDS: FaydaFields = Object.freeze({ fullName: null, gender: null, fan: null, dateOfBirth: null });

const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]/;

export function cleanName(s: unknown): string | null {
  if (typeof s !== 'string') return null;
  const t = s.trim();
  return t.length > 0 && t.length <= 512 && !CONTROL_RE.test(t) ? t : null;
}

/** Face bytes from raw bytes or a base64 / data-URL string; the container is identified by magic bytes. */
export function faceFrom(value: unknown, issues: Issues): DecodedFace | null {
  let bytes: Uint8Array | null = null;
  if (value instanceof Uint8Array) {
    bytes = value;
  } else if (typeof value === 'string') {
    const m = /^data:image\/[a-z0-9.+-]+;base64,/i.exec(value.slice(0, 64));
    const b64 = m ? value.slice(m[0].length) : value;
    bytes = base64Decode(b64, 'optional');
  }
  if (bytes === null || bytes.length === 0) {
    issues.add('face', value === undefined ? 'MISSING' : 'MALFORMED');
    return null;
  }
  const info = sniffImage(bytes);
  if (!info) {
    issues.add('face', 'UNSUPPORTED_FORMAT');
    return null;
  }
  return { bytes, ...info };
}
