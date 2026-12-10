// EXPERIMENTAL codec for MOSIP PixelPass QR credentials:
//   Base45( zlib-level-9( CBOR(JSON) or JSON text ) ) carrying a JSON-LD Verifiable Credential.
// Decode-only: verifying the credential's Linked Data proof needs JSON-LD canonicalisation and a
// context loader, which cannot be done offline with zero dependencies. The proof is therefore always
// reported as UNSUPPORTED_ALGORITHM and signatureValid is never true for this format.

import { ERROR_MESSAGES } from '../errors.js';
import type { FaydaFields } from '../generated/result-schema.js';
import { CborMap, cborDecode, type CborValue } from '../internal/cbor.js';
import { parseDashDate, parseSlashDate } from '../internal/dates.js';
import { cleanName, detectBase45, EMPTY_FIELDS, faceFrom, Issues, unwrap } from './mosip-common.js';
import type { CodecInput, CodecOutput, FaydaCodec, SignatureEnvelope } from './types.js';

type Json = string | number | boolean | null | Json[] | { [k: string]: Json };

function toJson(v: CborValue, depth = 0): Json | undefined {
  if (depth > 16) return undefined;
  if (typeof v === 'string' || typeof v === 'boolean' || v === null) return v;
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  if (Array.isArray(v)) return v.map((x) => toJson(x, depth + 1) ?? null);
  if (v instanceof CborMap) {
    const o: { [k: string]: Json } = {};
    for (const [k, val] of v.entries) {
      if (typeof k !== 'string' || k === '__proto__') continue;
      const j = toJson(val, depth + 1);
      if (j !== undefined) o[k] = j;
    }
    return o;
  }
  return undefined;
}

function isObject(v: unknown): v is { [k: string]: Json } {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** MOSIP language-tagged values: a string, or [{ language, value }]; English preferred. */
function text(v: Json | undefined): string | null {
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) {
    const entries = v.filter(isObject);
    const eng = entries.find((e) => e['language'] === 'eng' || e['language'] === 'en');
    const pick = eng ?? entries[0];
    return pick && typeof pick['value'] === 'string' ? pick['value'] : null;
  }
  return null;
}

function seconds(v: Json | undefined): number | null {
  if (typeof v !== 'string' || v.length > 40) return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : Math.floor(t / 1000);
}

function decode(input: CodecInput): CodecOutput {
  const u = unwrap(input);
  if ('kind' in u) return u;
  let doc: Json | undefined;
  if (u.bytes[0] === 0x7b /* { */) {
    try {
      doc = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(u.bytes)) as Json;
    } catch {
      doc = undefined;
    }
  } else {
    const c = cborDecode(u.bytes);
    doc = c === null ? undefined : toJson(c.value);
  }
  if (!isObject(doc) || !isObject(doc['credentialSubject'])) {
    return { kind: 'error', code: 'NOT_FAYDA', message: ERROR_MESSAGES.vcShape };
  }
  const s = doc['credentialSubject'];
  const issues = new Issues();

  const fullName = cleanName(text(s['fullName']) ?? text(s['name']));
  if (fullName === null) issues.add('fullName', s['fullName'] === undefined && s['name'] === undefined ? 'MISSING' : 'MALFORMED');
  const g = (text(s['gender']) ?? '').toLowerCase();
  const gender = g === 'male' || g === 'm' ? 'M' : g === 'female' || g === 'f' ? 'F' : g === 'other' || g === 'o' ? 'O' : null;
  if (gender === null) issues.add('gender', s['gender'] === undefined ? 'MISSING' : 'MALFORMED');
  const d = text(s['dateOfBirth']);
  const dateOfBirth = d !== null && d.length === 10 ? (parseSlashDate(d) ?? parseDashDate(d)) : null;
  if (dateOfBirth === null) issues.add('dateOfBirth', s['dateOfBirth'] === undefined ? 'MISSING' : 'MALFORMED');
  const fields: FaydaFields = { ...EMPTY_FIELDS, fullName, gender, dateOfBirth };

  const rawMap: Record<string, string> = {};
  for (const [k, v] of Object.entries(s)) {
    if (k === 'face' || k === 'photo') continue;
    const t = typeof v === 'number' ? String(v) : text(v);
    if (t !== null && t.length <= 1024) rawMap[k] = t;
  }

  const faceValue = s['face'] ?? s['photo'];
  const face = faceFrom(faceValue === undefined ? undefined : faceValue, issues);

  const proof = doc['proof'];
  const envelope: SignatureEnvelope = isObject(proof) || Array.isArray(proof)
    ? { status: 'unsupported', declaredAlgorithm: isObject(proof) && typeof proof['type'] === 'string' ? proof['type'].slice(0, 64) : null }
    : { status: 'missing' };

  return {
    kind: 'decoded',
    credential: {
      format: 'mosip-pixelpass',
      payloadVersion: null,
      fields,
      issues: issues.list,
      face,
      rawMap,
      validity: {
        issuedAt: seconds(doc['issuanceDate'] ?? doc['validFrom']),
        notBefore: seconds(doc['validFrom']),
        expiresAt: seconds(doc['expirationDate'] ?? doc['validUntil']),
      },
      envelope,
      error: null,
    },
  };
}

/**
 * MOSIP PixelPass codec. EXPERIMENTAL and DECODE-ONLY: the Linked Data proof is not verified, so
 * `signatureValid` is always false (reason UNSUPPORTED_ALGORITHM). Never accept identity data from
 * this format on the strength of this library alone.
 */
export const pixelPassCodec: FaydaCodec = Object.freeze({
  id: 'mosip-pixelpass',
  experimental: true,
  detect: detectBase45,
  decode,
});
