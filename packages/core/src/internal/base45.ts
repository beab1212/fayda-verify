// Strict Base45 (RFC 9285). Rejects characters outside the alphabet, a dangling single character,
// and triples/pairs whose value overflows, so each byte string has exactly one accepted encoding.

const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';
const TABLE = (() => {
  const t = new Int8Array(128).fill(-1);
  for (let i = 0; i < ALPHABET.length; i++) t[ALPHABET.charCodeAt(i)] = i;
  return t;
})();

export function isBase45Text(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 128 || (TABLE[c] as number) < 0) return false;
  }
  return true;
}

export function base45Decode(s: string): Uint8Array | null {
  if (s.length % 3 === 1) return null;
  const out = new Uint8Array(Math.floor(s.length / 3) * 2 + (s.length % 3 === 2 ? 1 : 0));
  let o = 0;
  for (let i = 0; i < s.length; i += 3) {
    const v = (j: number): number => {
      const c = s.charCodeAt(i + j);
      return c < 128 ? (TABLE[c] as number) : -1;
    };
    if (i + 2 < s.length) {
      const a = v(0), b = v(1), c = v(2);
      if ((a | b | c) < 0) return null;
      const n = a + b * 45 + c * 45 * 45;
      if (n > 0xffff) return null;
      out[o++] = n >> 8;
      out[o++] = n & 0xff;
    } else {
      const a = v(0), b = v(1);
      if ((a | b) < 0) return null;
      const n = a + b * 45;
      if (n > 0xff) return null;
      out[o++] = n;
    }
  }
  return out;
}
