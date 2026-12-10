// Strict base64 / base64url codecs.
//
// "Strict" means: every character must be in the alphabet (no whitespace, no skipping), the length
// must be a valid encoding length, padding (when allowed) must be exactly right, and the unused
// trailing bits must be zero. Together these make the encoding canonical: one byte string has exactly
// one accepted text form, so an attacker cannot produce two different inputs that decode identically.

const STD = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function table(alphabet: string): Int16Array {
  const t = new Int16Array(128).fill(-1);
  for (let i = 0; i < alphabet.length; i++) t[alphabet.charCodeAt(i)] = i;
  return t;
}
const STD_T = table(STD);
const URL_T = table(URL);

export type PaddingRule = 'forbidden' | 'optional' | 'required';

function decodeWith(input: string, t: Int16Array, padding: PaddingRule): Uint8Array | null {
  let len = input.length;
  let pad = 0;
  while (pad < 2 && len > 0 && input.charCodeAt(len - 1) === 0x3d /* = */) {
    len--;
    pad++;
  }
  if (pad > 0) {
    if (padding === 'forbidden') return null;
    if ((len + pad) % 4 !== 0) return null;
  } else if (padding === 'required' && len % 4 !== 0) {
    return null;
  }
  const rem = len % 4;
  if (rem === 1) return null;
  if (pad > 0 && pad !== (4 - rem) % 4) return null;

  const outLen = Math.floor(len / 4) * 3 + (rem === 0 ? 0 : rem - 1);
  const out = new Uint8Array(outLen);
  let o = 0;
  let i = 0;
  for (; i + 4 <= len; i += 4) {
    const a = val(input, i, t), b = val(input, i + 1, t), c = val(input, i + 2, t), d = val(input, i + 3, t);
    if ((a | b | c | d) < 0) return null;
    const n = (a << 18) | (b << 12) | (c << 6) | d;
    out[o++] = (n >> 16) & 0xff;
    out[o++] = (n >> 8) & 0xff;
    out[o++] = n & 0xff;
  }
  if (rem === 2) {
    const a = val(input, i, t), b = val(input, i + 1, t);
    if ((a | b) < 0 || (b & 0x0f) !== 0) return null;
    out[o++] = ((a << 2) | (b >> 4)) & 0xff;
  } else if (rem === 3) {
    const a = val(input, i, t), b = val(input, i + 1, t), c = val(input, i + 2, t);
    if ((a | b | c) < 0 || (c & 0x03) !== 0) return null;
    out[o++] = ((a << 2) | (b >> 4)) & 0xff;
    out[o++] = ((b << 4) | (c >> 2)) & 0xff;
  }
  return out;
}

function val(s: string, i: number, t: Int16Array): number {
  const c = s.charCodeAt(i);
  return c < 128 ? (t[c] as number) : -1;
}

/** Strict base64url decode (RFC 4648 §5). Returns null on any deviation. */
export function base64UrlDecode(input: string, padding: PaddingRule = 'forbidden'): Uint8Array | null {
  return decodeWith(input, URL_T, padding);
}

/** Strict standard base64 decode (RFC 4648 §4). Returns null on any deviation. */
export function base64Decode(input: string, padding: PaddingRule = 'required'): Uint8Array | null {
  return decodeWith(input, STD_T, padding);
}

function encodeWith(b: Uint8Array, alphabet: string, pad: boolean): string {
  let s = '';
  let i = 0;
  for (; i + 3 <= b.length; i += 3) {
    const n = ((b[i] as number) << 16) | ((b[i + 1] as number) << 8) | (b[i + 2] as number);
    s += alphabet[(n >> 18) & 63]! + alphabet[(n >> 12) & 63]! + alphabet[(n >> 6) & 63]! + alphabet[n & 63]!;
  }
  const rem = b.length - i;
  if (rem === 1) {
    const n = (b[i] as number) << 16;
    s += alphabet[(n >> 18) & 63]! + alphabet[(n >> 12) & 63]! + (pad ? '==' : '');
  } else if (rem === 2) {
    const n = ((b[i] as number) << 16) | ((b[i + 1] as number) << 8);
    s += alphabet[(n >> 18) & 63]! + alphabet[(n >> 12) & 63]! + alphabet[(n >> 6) & 63]! + (pad ? '=' : '');
  }
  return s;
}

/** Unpadded base64url, as used in JWS. */
export function base64UrlEncode(b: Uint8Array): string {
  return encodeWith(b, URL, false);
}

/** Padded standard base64. */
export function base64Encode(b: Uint8Array): string {
  return encodeWith(b, STD, true);
}
