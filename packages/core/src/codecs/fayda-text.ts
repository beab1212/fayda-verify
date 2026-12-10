// Codec for the Fayda text QR format (versions 2, 3 and 4):
//
//   <base64url WebP face>:DLT:<full name>:V:<version>:G:<M|F>:A:<FAN>:D:<yyyy/mm/dd>:SIGN:<detached JWS>
//
// NIDP has not published this format. See SPEC.md for which rules are verified, observed or assumed.
// All positions are found on the bytes, so the signed region is always the original byte range and is
// never re-serialised from parsed fields.

import type { FaydaFields, FaydaIssue, IssueCode } from '../generated/result-schema.js';
import { ERROR_MESSAGES } from '../errors.js';
import { base64UrlDecode, base64UrlEncode } from '../internal/base64.js';
import { asciiBytes, concatBytes, indexOfAscii, utf8DecodeStrict } from '../internal/bytes.js';
import { parseSlashDate } from '../internal/dates.js';
import { isWebp, webpDimensions } from '../internal/image.js';
import type { CodecInput, CodecOutput, DecodeContext, DecodedFace, FaydaCodec, SignatureEnvelope } from './types.js';

const DLT = ':DLT:';
const SIGN = ':SIGN:';

/** Versions whose layout this codec models (V=4 observed on cards; V=2/3 observed in NIDP's scanner code). */
export const FAYDA_TEXT_KNOWN_VERSIONS: readonly number[] = Object.freeze([2, 3, 4]);

/** Keys that terminate the positional name segment, and that this codec interprets. */
const KNOWN_KEYS = ['V', 'G', 'A', 'D'] as const;

const KEY_RE = /^[A-Za-z][A-Za-z0-9_]{0,15}$/;
const VERSION_RE = /^(?:0|[1-9][0-9]{0,3})$/;
const GENDER_RE = /^[MF]$/;
const FAN_RE = /^[0-9]{10,20}$/;
const B64URL_CHARS_RE = /^[A-Za-z0-9_=-]*$/;
// The signature segment may be empty here so that `alg: none` tokens are reported as an unsupported
// algorithm; an empty signature is rejected after the algorithm check.
const JWS_SHAPE_RE = /^[A-Za-z0-9_-]{1,512}\.[A-Za-z0-9_-]{0,4096}\.[A-Za-z0-9_-]{0,2048}$/;
// C0 controls, DEL and C1 controls are never legitimate in a printed name.
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]/;

const MAX_NAME_LENGTH = 512;
const MAX_VALUE_LENGTH = 64;
const MAX_JWS_LENGTH = 4096;
const MIN_RSA_SIGNATURE_BYTES = 256; // RSA-2048
const MAX_RSA_SIGNATURE_BYTES = 1024; // RSA-8192

const FIELD_NAMES: Record<string, string> = { V: 'payloadVersion', G: 'gender', A: 'fan', D: 'dateOfBirth' };

const EMPTY_FIELDS: FaydaFields = Object.freeze({ fullName: null, gender: null, fan: null, dateOfBirth: null });

function detect(input: CodecInput): boolean {
  return indexOfAscii(input.bytes, DLT) >= 0 && indexOfAscii(input.bytes, SIGN) >= 0;
}

function decode(input: CodecInput, ctx: DecodeContext): CodecOutput {
  const b = input.bytes;

  // 1-3. Locate the delimiters on the bytes. Base64url cannot contain ':', so the first :DLT: ends the
  // face and the first :SIGN: begins the signature: there is no ambiguity in a well-formed payload.
  const dlt = indexOfAscii(b, DLT);
  const sign = indexOfAscii(b, SIGN);
  if (dlt < 0 || sign < 0) return notFayda(ERROR_MESSAGES.missingMarkers);
  if (sign < dlt + DLT.length) return notFayda(ERROR_MESSAGES.markerOrder);

  // A ':' before :DLT: cannot come from a base64url face, so the payload is not this format. Any other
  // stray character only makes the face unusable (reported as an issue); the signature still decides.
  const faceSegment = b.subarray(0, dlt);
  if (faceSegment.includes(0x3a)) return notFayda(ERROR_MESSAGES.faceSegmentShape);
  const faceText = latin1(faceSegment);

  // The signed region: every byte before :SIGN:, exactly as received.
  const external = b.subarray(0, sign);
  const fieldText = utf8DecodeStrict(b.subarray(dlt + DLT.length, sign));
  if (fieldText === null) return notFayda(ERROR_MESSAGES.notUtf8);
  const jwsText = latin1(b.subarray(sign + SIGN.length));

  // 4. The full name is positional: everything up to the first ":<known key>:" marker. A name may
  // therefore contain ':' as long as it does not contain one of those four markers.
  let nameEnd = fieldText.length;
  for (const k of KNOWN_KEYS) {
    const i = fieldText.indexOf(`:${k}:`);
    if (i >= 0 && i < nameEnd) nameEnd = i;
  }
  const name = fieldText.slice(0, nameEnd);
  if (name.length === 0) return notFayda(ERROR_MESSAGES.emptyName);

  const issues: FaydaIssue[] = [];
  const addIssue = (field: string, code: IssueCode): void => {
    if (!issues.some((x) => x.field === field && x.code === code)) issues.push({ field, code });
  };

  // 5. Key/value pairs after the name, read by key (order is not significant).
  const rawMap: Record<string, string> = {};
  const duplicates = new Set<string>();
  const kv = fieldText.slice(nameEnd);
  if (kv.length > 0) {
    const tokens = kv.slice(1).split(':');
    if (tokens.length % 2 !== 0) addIssue('fields', 'MALFORMED');
    for (let i = 0; i + 1 < tokens.length; i += 2) {
      const key = tokens[i] as string;
      const value = tokens[i + 1] as string;
      if (!KEY_RE.test(key)) {
        addIssue('fields', 'MALFORMED');
        continue;
      }
      if (Object.prototype.hasOwnProperty.call(rawMap, key)) {
        duplicates.add(key);
        addIssue(FIELD_NAMES[key] ?? 'fields', 'DUPLICATE');
        continue;
      }
      rawMap[key] = value;
    }
  }

  const envelope = parseJws(jwsText, external);

  // 6. Version gates everything else: data from a version this codec does not model is not interpreted.
  const versionRaw = rawMap['V'];
  let payloadVersion: number | null = null;
  let versionError: string | null = null;
  if (duplicates.has('V')) {
    versionError = ERROR_MESSAGES.versionDuplicate;
  } else if (versionRaw === undefined) {
    addIssue('payloadVersion', 'MISSING');
    versionError = ERROR_MESSAGES.versionMissing;
  } else if (!VERSION_RE.test(versionRaw)) {
    addIssue('payloadVersion', 'MALFORMED');
    versionError = ERROR_MESSAGES.versionMalformed;
  } else {
    payloadVersion = Number(versionRaw);
    if (!FAYDA_TEXT_KNOWN_VERSIONS.includes(payloadVersion) || !ctx.acceptVersions.includes(payloadVersion)) {
      versionError = ERROR_MESSAGES.versionNotAccepted;
    }
  }
  if (versionError !== null) {
    return {
      kind: 'decoded',
      credential: {
        format: 'fayda-text',
        payloadVersion,
        fields: EMPTY_FIELDS,
        issues,
        face: null,
        rawMap,
        validity: null,
        envelope,
        error: { code: 'UNSUPPORTED_VERSION', message: versionError },
      },
    };
  }

  // 7. Each field validated independently; a bad field is null, never fatal.
  const fullName = name.length <= MAX_NAME_LENGTH && !CONTROL_RE.test(name) ? name : null;
  if (fullName === null) addIssue('fullName', 'MALFORMED');
  const fields: FaydaFields = {
    fullName,
    gender: pick(rawMap, duplicates, 'G', (v) => (GENDER_RE.test(v) ? (v as 'M' | 'F') : null), addIssue),
    fan: pick(rawMap, duplicates, 'A', (v) => (FAN_RE.test(v) ? v : null), addIssue),
    dateOfBirth: pick(rawMap, duplicates, 'D', parseSlashDate, addIssue),
  };

  const face = decodeFace(faceText, addIssue);

  return {
    kind: 'decoded',
    credential: { format: 'fayda-text', payloadVersion, fields, issues, face, rawMap, validity: null, envelope, error: null },
  };
}

function pick<T>(
  map: Record<string, string>,
  duplicates: Set<string>,
  key: string,
  validate: (v: string) => T | null,
  addIssue: (field: string, code: IssueCode) => void,
): T | null {
  const field = FIELD_NAMES[key] as string;
  if (duplicates.has(key)) return null; // already reported as DUPLICATE
  const v = map[key];
  if (v === undefined) {
    addIssue(field, 'MISSING');
    return null;
  }
  const out = v.length <= MAX_VALUE_LENGTH ? validate(v) : null;
  if (out === null) addIssue(field, 'MALFORMED');
  return out;
}

function decodeFace(faceText: string, addIssue: (field: string, code: IssueCode) => void): DecodedFace | null {
  if (faceText.length === 0) {
    addIssue('face', 'MISSING');
    return null;
  }
  const bytes = B64URL_CHARS_RE.test(faceText) ? base64UrlDecode(faceText, 'optional') : null;
  if (bytes === null || bytes.length === 0) {
    addIssue('face', 'MALFORMED');
    return null;
  }
  if (!isWebp(bytes)) {
    addIssue('face', 'UNSUPPORTED_FORMAT');
    return null;
  }
  const dims = webpDimensions(bytes);
  return dims ? { format: 'webp', bytes, width: dims.width, height: dims.height } : { format: 'webp', bytes };
}

/**
 * Parses the detached compact JWS `header..signature`. The header is read only to REJECT anything other
 * than RS256; it never selects the algorithm. The signing input uses the header segment verbatim.
 */
function parseJws(jws: string, external: Uint8Array): SignatureEnvelope {
  if (jws.length === 0) return { status: 'missing' };
  if (jws.length > MAX_JWS_LENGTH || !JWS_SHAPE_RE.test(jws)) return malformed(null);
  const [headerSeg, payloadSeg, sigSeg] = jws.split('.') as [string, string, string];
  // Detached: the payload travels outside the token. A non-empty payload segment is not this format.
  if (payloadSeg.length !== 0) return malformed(null);

  const headerBytes = base64UrlDecode(headerSeg);
  const headerText = headerBytes === null ? null : utf8DecodeStrict(headerBytes);
  if (headerText === null) return malformed(null);
  let header: unknown;
  try {
    header = JSON.parse(headerText);
  } catch {
    return malformed(null);
  }
  if (typeof header !== 'object' || header === null || Array.isArray(header)) return malformed(null);
  const h = header as Record<string, unknown>;
  const alg = typeof h['alg'] === 'string' ? (h['alg'] as string) : null;
  const declared = alg !== null && /^[A-Za-z0-9+_-]{1,32}$/.test(alg) ? alg : null;
  if (alg === null) return malformed(null);
  // Extensions we do not implement (crit), and RFC 7797's unencoded-payload mode (b64), change the
  // meaning of the signature. Refuse rather than verify something different from what was signed.
  if ('crit' in h || 'b64' in h) return malformed(declared);
  if (alg !== 'RS256') return { status: 'unsupported', declaredAlgorithm: declared };

  const signature = base64UrlDecode(sigSeg);
  if (signature === null || signature.length < MIN_RSA_SIGNATURE_BYTES || signature.length > MAX_RSA_SIGNATURE_BYTES) {
    return malformed('RS256');
  }
  const signingInput = concatBytes(asciiBytes(headerSeg), asciiBytes('.'), asciiBytes(base64UrlEncode(external)));
  return { status: 'ready', algorithm: 'RS256', signingInput, signature };
}

function malformed(declaredAlgorithm: string | null): SignatureEnvelope {
  return { status: 'malformed', reason: 'MALFORMED_JWS', declaredAlgorithm };
}

function notFayda(message: string): CodecOutput {
  return { kind: 'error', code: 'NOT_FAYDA', message };
}

/** Byte-per-char view used only for segments that must be ASCII; non-ASCII bytes fail the regexes. */
function latin1(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 4096) s += String.fromCharCode(...b.subarray(i, i + 4096));
  return s;
}

/** The Fayda text QR format, versions 2-4. Enabled by default. */
export const faydaTextCodec: FaydaCodec = Object.freeze({
  id: 'fayda-text',
  experimental: false,
  detect,
  decode,
});
