// TEST-ONLY minting of synthetic Fayda text payloads, for the conformance vectors. This file lives in
// scripts/, is never part of any published package, and only ever signs with the test keys in
// testdata/keys. It exists so the vectors are reproducible; it is not a credential issuer.
import { createHash, createHmac, createPrivateKey, sign } from 'node:crypto';

export const b64url = (buf) => Buffer.from(buf).toString('base64url');
export const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

/** external = <b64url face>:DLT:<name>[:<K>:<V>]... — returned exactly as it is signed. */
export function external({ face, name, fields }) {
  const faceText = typeof face === 'string' ? face : b64url(face);
  return `${faceText}:DLT:${name}${fields.map(([k, v]) => `:${k}:${v}`).join('')}`;
}

export function headerSegment(header) {
  return b64url(Buffer.from(typeof header === 'string' ? header : JSON.stringify(header), 'utf8'));
}

/** Signing input exactly as the spec defines it: header segment, '.', base64url(utf8(external)). */
export function signingInput(h, ext) {
  return Buffer.from(`${h}.${b64url(Buffer.from(ext, 'utf8'))}`, 'ascii');
}

export function rs256(privatePem, h, ext) {
  return sign('sha256', signingInput(h, ext), createPrivateKey(privatePem));
}

export function hs256(secret, h, ext) {
  return createHmac('sha256', secret).update(signingInput(h, ext)).digest();
}

export function payload(ext, h, sig) {
  return `${ext}:SIGN:${h}..${typeof sig === 'string' ? sig : b64url(sig)}`;
}
