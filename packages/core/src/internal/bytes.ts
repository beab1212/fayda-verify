// Byte helpers that work identically in Node, Bun, Deno and browsers (no Buffer).

const encoder = new TextEncoder();
const fatalDecoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export function utf8Encode(s: string): Uint8Array {
  return encoder.encode(s);
}

/** Strict UTF-8 decode. Returns null on any invalid sequence instead of substituting U+FFFD. */
export function utf8DecodeStrict(b: Uint8Array): string | null {
  try {
    return fatalDecoder.decode(b);
  } catch {
    return null;
  }
}

/** True when the string contains an unpaired UTF-16 surrogate (it would not round-trip through UTF-8). */
export function hasLoneSurrogate(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const n = i + 1 < s.length ? s.charCodeAt(i + 1) : 0;
      if (n >= 0xdc00 && n <= 0xdfff) {
        i++;
        continue;
      }
      return true;
    }
    if (c >= 0xdc00 && c <= 0xdfff) return true;
  }
  return false;
}

/** Bytes of an ASCII-only string. Callers guarantee the input is ASCII. */
export function asciiBytes(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0x7f;
  return out;
}

/** Index of an ASCII needle in a byte array, or -1. O(n * needle.length); needles here are <= 6 bytes. */
export function indexOfAscii(hay: Uint8Array, needle: string, from = 0): number {
  const n = needle.length;
  outer: for (let i = from; i + n <= hay.length; i++) {
    for (let j = 0; j < n; j++) {
      if (hay[i + j] !== needle.charCodeAt(j)) continue outer;
    }
    return i;
  }
  return -1;
}

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  let len = 0;
  for (const p of parts) len += p.length;
  const out = new Uint8Array(len);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function toHex(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i++) s += (b[i] as number).toString(16).padStart(2, '0');
  return s;
}

function isTrimmable(c: number): boolean {
  // NUL, TAB, LF, VT, FF, CR, SPACE. Scanners commonly append CR/LF or NUL.
  return c === 0x00 || c === 0x09 || c === 0x0a || c === 0x0b || c === 0x0c || c === 0x0d || c === 0x20;
}

/** Trims ASCII whitespace and NUL from both ends. Returns a view, not a copy. */
export function trimAsciiBytes(b: Uint8Array): Uint8Array {
  let start = 0;
  let end = b.length;
  while (start < end && isTrimmable(b[start] as number)) start++;
  while (end > start && isTrimmable(b[end - 1] as number)) end--;
  return b.subarray(start, end);
}

/** A copy that does not share the caller's buffer, so results never alias caller memory. */
export function copyBytes(b: Uint8Array): Uint8Array {
  return new Uint8Array(b);
}
