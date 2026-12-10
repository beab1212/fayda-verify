// EXPERIMENTAL codec for MOSIP Claim 169 QR credentials:
//   Base45( zlib( CWT = tag 61( COSE_Sign1 = tag 18([protected, unprotected, payload, signature]) ) ) )
// The CWT payload is a CBOR map of standard claims (1 iss, 2 sub, 4 exp, 5 nbf, 6 iat) with the
// identity attributes under claim 169. Signatures are EdDSA (Ed25519) or ECDSA (P-256/384/521) per
// RFC 8152 (COSE); the bytes verified are the COSE Sig_structure built from the original protected
// header and payload byte strings, never from re-encoded values.

import { ERROR_MESSAGES } from '../errors.js';
import type { FaydaFields } from '../generated/result-schema.js';
import { CborMap, CborTag, cborDecode, cborEncode, type CborValue } from '../internal/cbor.js';
import { parseCompactDate } from '../internal/dates.js';
import type { SignatureAlgorithm } from '../types.js';
import { cleanName, detectBase45, EMPTY_FIELDS, faceFrom, Issues, unwrap } from './mosip-common.js';
import type { CodecInput, CodecOutput, DecodedFace, FaydaCodec, SignatureEnvelope } from './types.js';

export const CWT_TAG = 61;
export const COSE_SIGN1_TAG = 18;
export const CLAIM_169 = 169;

/** COSE algorithm identifiers on the allow-list (RFC 9053). */
const COSE_ALGS: Record<number, SignatureAlgorithm> = { [-8]: 'EdDSA', [-7]: 'ES256', [-35]: 'ES384', [-36]: 'ES512' };
const SIG_LEN: Record<SignatureAlgorithm, number> = { EdDSA: 64, ES256: 64, ES384: 96, ES512: 132, RS256: 0 };

/** Claim 169 attribute keys (MOSIP specification). */
export const CLAIM169_KEYS = Object.freeze({
  id: 1, version: 2, language: 3, fullName: 4, firstName: 5, middleName: 6, lastName: 7, dateOfBirth: 8, gender: 9,
  address: 10, email: 11, phone: 12, nationality: 13, maritalStatus: 14, guardian: 15, binaryImage: 16, binaryImageFormat: 17,
  bestQualityFingers: 18, fullNameSecondaryLanguage: 19, secondaryLanguage: 20, locationCode: 21, legalStatus: 22,
  countryOfIssuance: 23, faceBiometric: 62,
});

function notFayda(message: string): CodecOutput {
  return { kind: 'error', code: 'NOT_FAYDA', message };
}

function num(v: CborValue | undefined): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function decode(input: CodecInput): CodecOutput {
  const u = unwrap(input);
  if ('kind' in u) return u;
  const top = cborDecode(u.bytes);
  if (top === null) return notFayda(ERROR_MESSAGES.cbor);

  // Accept 61(18([...])) or 18([...]). Anything else is not this format.
  let v = top.value;
  if (v instanceof CborTag && v.tag === CWT_TAG) v = v.value;
  if (!(v instanceof CborTag) || v.tag !== COSE_SIGN1_TAG || !Array.isArray(v.value) || v.value.length !== 4) {
    return notFayda(ERROR_MESSAGES.cwtShape);
  }
  const [protectedBytes, unprotected, payloadBytes, signature] = v.value;
  if (!(protectedBytes instanceof Uint8Array) || !(unprotected instanceof CborMap) || !(payloadBytes instanceof Uint8Array)) {
    return notFayda(ERROR_MESSAGES.cwtShape);
  }
  const claims = cborDecode(payloadBytes);
  if (claims === null || !(claims.value instanceof CborMap)) return notFayda(ERROR_MESSAGES.cwtShape);
  const attrs = claims.value.get(CLAIM_169);
  if (!(attrs instanceof CborMap)) return notFayda(ERROR_MESSAGES.cwtShape);

  const envelope = coseEnvelope(protectedBytes, payloadBytes, signature);
  const issues = new Issues();
  const rawMap: Record<string, string> = {};
  for (const [k, val] of attrs.entries) {
    if (typeof val === 'string') rawMap[String(k)] = val;
    else if (typeof val === 'number') rawMap[String(k)] = String(val);
  }
  for (const [name, key] of [['iss', 1], ['sub', 2]] as const) {
    const c = claims.value.get(key);
    if (typeof c === 'string') rawMap[`cwt.${name}`] = c;
  }

  const fields = mapFields(attrs, issues);
  const face = faceOf(attrs, issues);
  return {
    kind: 'decoded',
    credential: {
      format: 'mosip-claim169',
      payloadVersion: null,
      fields,
      issues: issues.list,
      face,
      rawMap,
      validity: {
        expiresAt: num(claims.value.get(4)),
        notBefore: num(claims.value.get(5)),
        issuedAt: num(claims.value.get(6)),
      },
      envelope,
      error: null,
    },
  };
}

function mapFields(a: CborMap, issues: Issues): FaydaFields {
  const K = CLAIM169_KEYS;
  let fullName = cleanName(a.get(K.fullName));
  if (fullName === null) {
    const parts = [K.firstName, K.middleName, K.lastName].map((k) => cleanName(a.get(k))).filter((x): x is string => x !== null);
    fullName = parts.length > 0 ? parts.join(' ') : null;
  }
  if (fullName === null) issues.add('fullName', a.get(K.fullName) === undefined && a.get(K.firstName) === undefined ? 'MISSING' : 'MALFORMED');

  const g = a.get(K.gender);
  const gender = g === 1 ? 'M' : g === 2 ? 'F' : g === 3 ? 'O' : null;
  if (gender === null) issues.add('gender', g === undefined ? 'MISSING' : 'MALFORMED');

  const d = a.get(K.dateOfBirth);
  const dateOfBirth = typeof d === 'string' && d.length === 8 ? parseCompactDate(d) : null;
  if (dateOfBirth === null) issues.add('dateOfBirth', d === undefined ? 'MISSING' : 'MALFORMED');

  // Claim 169's attribute 1 is a generic "unique ID" whose relation to the Fayda card number is not
  // established, so it is reported in raw.map['1'] and never presented as the FAN.
  return { ...EMPTY_FIELDS, fullName, gender, dateOfBirth };
}

function faceOf(a: CborMap, issues: Issues): DecodedFace | null {
  // Biometric entries are {0: data, 1: format, 2: subformat, 3: issuer}, singly or as an array.
  let bio = a.get(CLAIM169_KEYS.faceBiometric);
  if (Array.isArray(bio)) bio = bio[0];
  if (bio instanceof CborMap) return faceFrom(bio.get(0), issues);
  return faceFrom(a.get(CLAIM169_KEYS.binaryImage), issues);
}

function coseEnvelope(protectedBytes: Uint8Array, payload: Uint8Array, signature: CborValue): SignatureEnvelope {
  if (!(signature instanceof Uint8Array)) return { status: 'malformed', reason: 'MALFORMED_SIGNATURE', declaredAlgorithm: null };
  if (signature.length === 0) return { status: 'missing' };
  // The algorithm must be integrity-protected: read it from the protected header only.
  const ph = protectedBytes.length === 0 ? null : cborDecode(protectedBytes);
  if (ph === null || !(ph.value instanceof CborMap)) return { status: 'malformed', reason: 'MALFORMED_SIGNATURE', declaredAlgorithm: null };
  const algId = ph.value.get(1);
  const algorithm = typeof algId === 'number' ? COSE_ALGS[algId] : undefined;
  const declared = typeof algId === 'number' ? `COSE:${algId}` : typeof algId === 'string' ? algId.slice(0, 32) : null;
  if (ph.value.get(2) !== undefined) return { status: 'malformed', reason: 'MALFORMED_SIGNATURE', declaredAlgorithm: algorithm ?? declared };
  if (!algorithm) return { status: 'unsupported', declaredAlgorithm: declared };
  if (signature.length !== SIG_LEN[algorithm]) return { status: 'malformed', reason: 'MALFORMED_SIGNATURE', declaredAlgorithm: algorithm };
  // Sig_structure = ["Signature1", body_protected, external_aad = h'', payload] (RFC 8152 §4.4).
  const signingInput = cborEncode(['Signature1', protectedBytes, new Uint8Array(0), payload]);
  return { status: 'ready', algorithm, signingInput, signature };
}

/**
 * MOSIP Claim 169 (CWT/COSE_Sign1) codec. EXPERIMENTAL: built from the published MOSIP
 * specification, not yet validated against credentials issued by NIDP. No issuer key is bundled for
 * it; verification requires caller-supplied Ed25519 or ECDSA keys.
 */
export const claim169Codec: FaydaCodec = Object.freeze({
  id: 'mosip-claim169',
  experimental: true,
  detect: detectBase45,
  decode,
});
