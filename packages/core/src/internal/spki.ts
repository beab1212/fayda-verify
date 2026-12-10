// Minimal, strict DER reader for SubjectPublicKeyInfo. Used to validate a key's type and strength
// identically on every runtime before it is handed to node:crypto or WebCrypto.

import { base64Decode } from './base64.js';
import type { SignatureAlgorithm } from '../types.js';

export type KeyFamily =
  | { readonly kind: 'rsa'; readonly modulusBits: number; readonly exponent: bigint }
  | { readonly kind: 'ec'; readonly curve: 'P-256' | 'P-384' | 'P-521' }
  | { readonly kind: 'ed25519' };

const OID_RSA = '2a864886f70d010101';
const OID_EC = '2a8648ce3d0201';
const OID_ED25519 = '2b6570';
const CURVES: Record<string, 'P-256' | 'P-384' | 'P-521'> = {
  '2a8648ce3d030107': 'P-256',
  '2b81040022': 'P-384',
  '2b81040023': 'P-521',
};

interface Tlv {
  tag: number;
  start: number;
  end: number;
}

function readTlv(b: Uint8Array, off: number, limit: number): Tlv | null {
  if (off + 2 > limit) return null;
  const tag = b[off] as number;
  let len = b[off + 1] as number;
  let p = off + 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n === 0 || n > 3 || p + n > limit) return null; // no indefinite length; keys are small
    len = 0;
    for (let i = 0; i < n; i++) len = (len << 8) | (b[p + i] as number);
    if (len < 0x80 || (n > 1 && (b[p] as number) === 0)) return null; // non-minimal length encoding
    p += n;
  }
  if (p + len > limit) return null;
  return { tag, start: p, end: p + len };
}

function hex(b: Uint8Array, start: number, end: number): string {
  let s = '';
  for (let i = start; i < end; i++) s += (b[i] as number).toString(16).padStart(2, '0');
  return s;
}

/** Strictly decodes a `-----BEGIN PUBLIC KEY-----` PEM to DER. Returns null for anything else. */
export function pemToSpkiDer(pem: string): Uint8Array | null {
  const begin = '-----BEGIN PUBLIC KEY-----';
  const end = '-----END PUBLIC KEY-----';
  const t = pem.trim();
  if (!t.startsWith(begin) || !t.endsWith(end) || t.length > 20000) return null;
  const body = t.slice(begin.length, t.length - end.length).replace(/[ \t\r\n]+/g, '');
  return base64Decode(body, 'required');
}

/** Parses DER SubjectPublicKeyInfo into a key family. Returns null for unsupported or malformed keys. */
export function parseSpki(der: Uint8Array): KeyFamily | null {
  const outer = readTlv(der, 0, der.length);
  if (!outer || outer.tag !== 0x30 || outer.end !== der.length) return null;
  const algSeq = readTlv(der, outer.start, outer.end);
  if (!algSeq || algSeq.tag !== 0x30) return null;
  const oid = readTlv(der, algSeq.start, algSeq.end);
  if (!oid || oid.tag !== 0x06) return null;
  const bitStr = readTlv(der, algSeq.end, outer.end);
  if (!bitStr || bitStr.tag !== 0x03 || bitStr.end !== outer.end || bitStr.end - bitStr.start < 2) return null;
  if (der[bitStr.start] !== 0) return null; // unused-bits count must be zero
  const keyStart = bitStr.start + 1;
  const oidHex = hex(der, oid.start, oid.end);

  if (oidHex === OID_RSA) {
    const params = readTlv(der, oid.end, algSeq.end);
    if (!params || params.tag !== 0x05 || params.end !== params.start || params.end !== algSeq.end) return null;
    const seq = readTlv(der, keyStart, bitStr.end);
    if (!seq || seq.tag !== 0x30 || seq.end !== bitStr.end) return null;
    const n = readTlv(der, seq.start, seq.end);
    if (!n || n.tag !== 0x02) return null;
    const e = readTlv(der, n.end, seq.end);
    if (!e || e.tag !== 0x02 || e.end !== seq.end) return null;
    const modulusBits = integerBits(der, n.start, n.end);
    if (modulusBits === null) return null;
    if (e.end - e.start > 32 || der[e.start]! & 0x80) return null;
    let exponent = 0n;
    for (let i = e.start; i < e.end; i++) exponent = (exponent << 8n) | BigInt(der[i] as number);
    return { kind: 'rsa', modulusBits, exponent };
  }
  if (oidHex === OID_EC) {
    const curveOid = readTlv(der, oid.end, algSeq.end);
    if (!curveOid || curveOid.tag !== 0x06 || curveOid.end !== algSeq.end) return null;
    const curve = CURVES[hex(der, curveOid.start, curveOid.end)];
    if (!curve) return null;
    const expected = curve === 'P-256' ? 65 : curve === 'P-384' ? 97 : 133;
    if (bitStr.end - keyStart !== expected || der[keyStart] !== 0x04) return null; // uncompressed point
    return { kind: 'ec', curve };
  }
  if (oidHex === OID_ED25519) {
    if (oid.end !== algSeq.end) return null; // parameters must be absent
    if (bitStr.end - keyStart !== 32) return null;
    return { kind: 'ed25519' };
  }
  return null;
}

/** Bit length of a positive DER INTEGER, or null if it is negative or not minimally encoded. */
function integerBits(b: Uint8Array, start: number, end: number): number | null {
  if (end <= start) return null;
  if ((b[start] as number) & 0x80) return null;
  let i = start;
  if (b[i] === 0) {
    if (end - start === 1 || !((b[i + 1] as number) & 0x80)) return end - start === 1 ? 0 : null;
    i++;
  }
  const first = b[i] as number;
  return (end - i - 1) * 8 + (32 - Math.clz32(first));
}

export const MIN_RSA_BITS = 2048;
export const MAX_RSA_BITS = 16384;

/** Validates a key family against the strength policy. Returns a reason string, or null when acceptable. */
export function keyPolicyViolation(f: KeyFamily): string | null {
  if (f.kind === 'rsa') {
    if (f.modulusBits < MIN_RSA_BITS) return `RSA modulus is ${f.modulusBits} bits; at least ${MIN_RSA_BITS} required`;
    if (f.modulusBits > MAX_RSA_BITS) return `RSA modulus exceeds ${MAX_RSA_BITS} bits`;
    if (f.exponent < 65537n || (f.exponent & 1n) === 0n) return 'RSA public exponent must be odd and at least 65537';
  }
  return null;
}

/** The single algorithm a key of this family may verify. The key decides; the token never does. */
export function algorithmForFamily(f: KeyFamily): SignatureAlgorithm {
  if (f.kind === 'rsa') return 'RS256';
  if (f.kind === 'ed25519') return 'EdDSA';
  return f.curve === 'P-256' ? 'ES256' : f.curve === 'P-384' ? 'ES384' : 'ES512';
}
