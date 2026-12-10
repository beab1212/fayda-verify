// Bounded zlib inflate for attacker-controlled input (node:zlib; Node, Bun and Deno).
// Never inflates without an output cap: output is limited both absolutely and as a ratio of the
// compressed size, and any trailing bytes after the zlib stream are rejected.

import { inflateSync } from 'node:zlib';

export const MAX_INFLATED_BYTES = 64 * 1024;
export const MAX_INFLATE_RATIO = 50;

export type InflateOutcome = { ok: true; bytes: Uint8Array } | { ok: false; reason: 'malformed' | 'too-large' };

export function inflateBounded(input: Uint8Array): InflateOutcome {
  // zlib header: CM=8 (deflate), CINFO<=7, FCHECK valid, no preset dictionary.
  if (input.length < 6) return { ok: false, reason: 'malformed' };
  const cmf = input[0] as number;
  const flg = input[1] as number;
  if ((cmf & 0x0f) !== 8 || cmf >> 4 > 7 || ((cmf << 8) | flg) % 31 !== 0 || flg & 0x20) return { ok: false, reason: 'malformed' };
  const cap = Math.min(MAX_INFLATED_BYTES, input.length * MAX_INFLATE_RATIO);
  try {
    const r = inflateSync(input, { maxOutputLength: cap, info: true }) as unknown as { buffer: Uint8Array; engine: { bytesWritten: number } };
    if (r.engine.bytesWritten !== input.length) return { ok: false, reason: 'malformed' };
    return { ok: true, bytes: new Uint8Array(r.buffer) };
  } catch (e) {
    const code = (e as { code?: string }).code;
    return { ok: false, reason: code === 'ERR_BUFFER_TOO_LARGE' || e instanceof RangeError ? 'too-large' : 'malformed' };
  }
}
