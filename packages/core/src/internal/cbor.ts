// A bounded CBOR (RFC 8949) decoder for untrusted input, plus the tiny encoder needed to build COSE
// Sig_structure. Limits: nesting depth, total item count, and lengths that must fit in the remaining
// input. Map keys must be integers or text, and duplicate keys are rejected (they make a credential
// ambiguous). Any violation returns null; nothing here throws to the caller.

export type CborValue =
  | number
  | bigint
  | string
  | Uint8Array
  | boolean
  | null
  | undefined
  | CborValue[]
  | CborMap
  | CborTag;

export class CborMap {
  constructor(readonly entries: Map<number | string, CborValue>) {}
  get(k: number | string): CborValue | undefined {
    return this.entries.get(k);
  }
}

export class CborTag {
  constructor(readonly tag: number, readonly value: CborValue) {}
}

const MAX_DEPTH = 16;
const MAX_ITEMS = 20000;
const BREAK = Symbol('break');

class Fail extends Error {}

class Reader {
  pos = 0;
  items = 0;
  private readonly text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  constructor(private readonly b: Uint8Array) {}

  private u8(): number {
    if (this.pos >= this.b.length) throw new Fail();
    return this.b[this.pos++] as number;
  }

  private bytes(n: number): Uint8Array {
    if (n > this.b.length - this.pos) throw new Fail();
    const out = this.b.slice(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }

  /** Reads the argument for additional info `ai`. Returns -1 for indefinite length. */
  private arg(ai: number): number | bigint {
    if (ai < 24) return ai;
    if (ai === 24) return this.u8();
    if (ai === 25) return (this.u8() << 8) | this.u8();
    if (ai === 26) return ((this.u8() << 24) >>> 0) + (this.u8() << 16) + (this.u8() << 8) + this.u8();
    if (ai === 27) {
      let v = 0n;
      for (let i = 0; i < 8; i++) v = (v << 8n) | BigInt(this.u8());
      return v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v;
    }
    if (ai === 31) return -1;
    throw new Fail(); // 28-30 reserved
  }

  private length(ai: number): number {
    const n = this.arg(ai);
    if (typeof n === 'bigint' || n > this.b.length) throw new Fail();
    return n;
  }

  item(depth: number): CborValue | typeof BREAK {
    if (depth > MAX_DEPTH || ++this.items > MAX_ITEMS) throw new Fail();
    const ib = this.u8();
    const major = ib >> 5;
    const ai = ib & 0x1f;
    switch (major) {
      case 0: {
        const v = this.arg(ai);
        if (v === -1) throw new Fail();
        return v;
      }
      case 1: {
        const v = this.arg(ai);
        if (v === -1) throw new Fail();
        return typeof v === 'bigint' ? -1n - v : -1 - v;
      }
      case 2:
      case 3: {
        let data: Uint8Array;
        if (ai === 31) {
          const parts: Uint8Array[] = [];
          for (;;) {
            const p = this.item(depth + 1);
            if (p === BREAK) break;
            if (major === 2 ? !(p instanceof Uint8Array) : typeof p !== 'string') throw new Fail();
            parts.push(major === 2 ? (p as Uint8Array) : new TextEncoder().encode(p as string));
          }
          let len = 0;
          for (const p of parts) len += p.length;
          data = new Uint8Array(len);
          let o = 0;
          for (const p of parts) {
            data.set(p, o);
            o += p.length;
          }
        } else {
          data = this.bytes(this.length(ai));
        }
        if (major === 2) return data;
        try {
          return this.text.decode(data);
        } catch {
          throw new Fail();
        }
      }
      case 4: {
        const out: CborValue[] = [];
        if (ai === 31) {
          for (;;) {
            const v = this.item(depth + 1);
            if (v === BREAK) break;
            out.push(v);
          }
        } else {
          const n = this.length(ai);
          for (let i = 0; i < n; i++) {
            const v = this.item(depth + 1);
            if (v === BREAK) throw new Fail();
            out.push(v);
          }
        }
        return out;
      }
      case 5: {
        const m = new Map<number | string, CborValue>();
        const n = ai === 31 ? Infinity : this.length(ai);
        for (let i = 0; i < n; i++) {
          const k = this.item(depth + 1);
          if (k === BREAK && n === Infinity) break;
          if (typeof k !== 'number' && typeof k !== 'string') throw new Fail();
          if (m.has(k)) throw new Fail();
          const v = this.item(depth + 1);
          if (v === BREAK) throw new Fail();
          m.set(k, v);
        }
        return new CborMap(m);
      }
      case 6: {
        const tag = this.arg(ai);
        if (tag === -1 || typeof tag === 'bigint') throw new Fail();
        const v = this.item(depth + 1);
        if (v === BREAK) throw new Fail();
        return new CborTag(tag, v);
      }
      default: {
        if (ai === 20) return false;
        if (ai === 21) return true;
        if (ai === 22) return null;
        if (ai === 23) return undefined;
        if (ai === 25) return half((this.u8() << 8) | this.u8());
        if (ai === 26) return new DataView(this.bytes(4).buffer).getFloat32(0);
        if (ai === 27) return new DataView(this.bytes(8).buffer).getFloat64(0);
        if (ai === 31) return BREAK;
        throw new Fail(); // unassigned simple values
      }
    }
  }
}

function half(h: number): number {
  const s = h & 0x8000 ? -1 : 1;
  const e = (h >> 10) & 0x1f;
  const f = h & 0x3ff;
  if (e === 0) return s * 2 ** -14 * (f / 1024);
  if (e === 31) return f ? NaN : s * Infinity;
  return s * 2 ** (e - 15) * (1 + f / 1024);
}

/** Decodes exactly one CBOR item spanning the whole input. Returns null on any violation. */
export function cborDecode(b: Uint8Array): { value: CborValue } | null {
  try {
    const r = new Reader(b);
    const v = r.item(0);
    if (v === BREAK || r.pos !== b.length) return null;
    return { value: v };
  } catch {
    return null;
  }
}

// ---- encoder (only what Sig_structure needs) ----

function head(major: number, n: number): Uint8Array {
  if (n < 24) return new Uint8Array([(major << 5) | n]);
  if (n < 0x100) return new Uint8Array([(major << 5) | 24, n]);
  if (n < 0x10000) return new Uint8Array([(major << 5) | 25, n >> 8, n & 0xff]);
  return new Uint8Array([(major << 5) | 26, (n >>> 24) & 0xff, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]);
}

export type Encodable = string | Uint8Array | Encodable[];

export function cborEncode(v: Encodable): Uint8Array {
  const parts: Uint8Array[] = [];
  const walk = (x: Encodable): void => {
    if (typeof x === 'string') {
      const t = new TextEncoder().encode(x);
      parts.push(head(3, t.length), t);
    } else if (x instanceof Uint8Array) {
      parts.push(head(2, x.length), x);
    } else {
      parts.push(head(4, x.length));
      x.forEach(walk);
    }
  };
  walk(v);
  let len = 0;
  for (const p of parts) len += p.length;
  const out = new Uint8Array(len);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
