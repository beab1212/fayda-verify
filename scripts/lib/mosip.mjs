// TEST-ONLY minting of synthetic MOSIP Claim 169 and PixelPass QR payloads for the conformance
// vectors. Never published; signs only with the test keys in testdata/keys.
import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

// ECDSA signatures from node:crypto are randomised. To keep vector generation byte-stable, ECDSA
// signatures are cached by the SHA-256 of the signed bytes, and a cached one is reused only after it
// verifies. Ed25519 and RSA PKCS#1 v1.5 are deterministic and need no cache.
let cachePath = null;
let cache = {};
let cacheDirty = false;
export function useSignatureCache(path) {
  cachePath = path;
  cache = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
}
export function saveSignatureCache() {
  if (cachePath && cacheDirty) writeFileSync(cachePath, JSON.stringify(cache, null, 2) + '\n');
}

function signCose(privatePem, data) {
  const key = createPrivateKey(privatePem);
  if (key.asymmetricKeyType === 'ed25519') return sign(null, data, key);
  const id = createHash('sha256').update(data).digest('hex');
  const cached = cache[id] ? Buffer.from(cache[id], 'hex') : null;
  if (cached && verify('sha256', data, { key: createPublicKey(key), dsaEncoding: 'ieee-p1363' }, cached)) return cached;
  const fresh = sign('sha256', data, { key, dsaEncoding: 'ieee-p1363' });
  cache[id] = fresh.toString('hex');
  cacheDirty = true;
  return fresh;
}

export class Tag {
  constructor(tag, value) {
    this.tag = tag;
    this.value = value;
  }
}

function head(major, n) {
  if (n < 24) return Buffer.from([(major << 5) | n]);
  if (n < 0x100) return Buffer.from([(major << 5) | 24, n]);
  if (n < 0x10000) return Buffer.from([(major << 5) | 25, n >> 8, n & 0xff]);
  const b = Buffer.alloc(5);
  b[0] = (major << 5) | 26;
  b.writeUInt32BE(n, 1);
  return b;
}

/** Deterministic CBOR encoder: ints, strings, bytes, arrays, Map / plain-object maps, tags. */
export function cbor(v) {
  if (typeof v === 'number' && Number.isInteger(v)) return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (typeof v === 'string') {
    const b = Buffer.from(v, 'utf8');
    return Buffer.concat([head(3, b.length), b]);
  }
  if (v instanceof Uint8Array) return Buffer.concat([head(2, v.length), v]);
  if (typeof v === 'boolean') return Buffer.from([v ? 0xf5 : 0xf4]);
  if (v === null) return Buffer.from([0xf6]);
  if (v instanceof Tag) return Buffer.concat([head(6, v.tag), cbor(v.value)]);
  if (Array.isArray(v)) return Buffer.concat([head(4, v.length), ...v.map(cbor)]);
  const entries = v instanceof Map ? [...v.entries()] : Object.entries(v);
  return Buffer.concat([head(5, entries.length), ...entries.flatMap(([k, x]) => [cbor(k), cbor(x)])]);
}

const B45 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';
export function base45(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 2) {
    if (i + 1 < bytes.length) {
      let n = bytes[i] * 256 + bytes[i + 1];
      const c = n % 45; n = (n - c) / 45;
      const d = n % 45; const e = (n - d) / 45;
      s += B45[c] + B45[d] + B45[e];
    } else {
      const n = bytes[i];
      s += B45[n % 45] + B45[Math.floor(n / 45)];
    }
  }
  return s;
}

export const zlib9 = (b) => deflateSync(b, { level: 9 });

/**
 * Builds Base45(zlib(61(18([protected, {}, payload, signature])))) and returns it with the
 * Sig_structure bytes that were signed.
 */
export function claim169({ attributes, claims = {}, coseAlg, privatePem, protectedHeader, unprotected = new Map(), tag61 = true, tag18 = true, mutatePayload }) {
  const claimMap = new Map(Object.entries(claims).map(([k, v]) => [Number(k), v]));
  claimMap.set(169, attributes);
  const payload = cbor(claimMap);
  const prot = protectedHeader ?? cbor(new Map([[1, coseAlg]]));
  const sigStructure = cbor(['Signature1', prot, new Uint8Array(0), payload]);
  const signature = signCose(privatePem, sigStructure);
  const finalPayload = mutatePayload ? mutatePayload(payload) : payload;
  let cose = [prot, unprotected, finalPayload, signature];
  if (tag18) cose = new Tag(18, cose);
  if (tag61) cose = new Tag(61, cose);
  return { text: base45(zlib9(cbor(cose))), sigStructure };
}
