// A small ONNX runtime: exactly enough for the two face models this package ships (YuNet, which finds
// faces, and SFace, which compares them), with no native code and no dependency. The graph is parsed
// here; the arithmetic runs in the WebAssembly SIMD kernels of kernels.ts, on tensors kept in their
// memory. Float32, batch 1, NCHW. Batch normalisation is folded into the convolution before it, and
// a ReLU or PReLU after a convolution is applied as its results are stored.
//
// Supported operators: Conv (any group; any kernel through im2col, depthwise 3x3 directly), Relu,
// PRelu, Sigmoid, MaxPool, Resize/Upsample (nearest), Add, Sub, Mul (broadcasting), Transpose,
// Reshape, Flatten, Gemm, BatchNormalization, Dropout (inference: identity) and Constant. A model
// using anything else is refused when it is loaded, never half-run.

import { ACT_NONE, ACT_PRELU, ACT_RELU, type Kernels } from './kernels.js';

export interface Tensor {
  readonly shape: readonly number[];
  readonly data: Float32Array;
}

// ---- protobuf --------------------------------------------------------------------------------------

interface Field {
  readonly field: number;
  readonly wire: number;
  /** Varint value (wire 0). */
  readonly value: bigint;
  /** Byte range of a length-delimited or fixed-size value. */
  readonly start: number;
  readonly end: number;
}

function* fields(buf: Uint8Array, start = 0, end = buf.length): Generator<Field> {
  let p = start;
  const varint = (): bigint => {
    let v = 0n;
    let shift = 0n;
    for (;;) {
      if (p >= end) throw new Error('truncated varint');
      const b = buf[p++] as number;
      v |= BigInt(b & 0x7f) << shift;
      if ((b & 0x80) === 0) return v;
      shift += 7n;
      if (shift > 70n) throw new Error('varint too long');
    }
  };
  while (p < end) {
    const key = Number(varint());
    const field = key >>> 3;
    const wire = key & 7;
    if (wire === 0) {
      yield { field, wire, value: varint(), start: 0, end: 0 };
    } else if (wire === 1 || wire === 5) {
      const n = wire === 1 ? 8 : 4;
      if (p + n > end) throw new Error('truncated field');
      yield { field, wire, value: 0n, start: p, end: p + n };
      p += n;
    } else if (wire === 2) {
      const n = Number(varint());
      if (n < 0 || p + n > end) throw new Error('truncated field');
      yield { field, wire, value: 0n, start: p, end: p + n };
      p += n;
    } else {
      throw new Error(`unsupported protobuf wire type ${wire}`);
    }
  }
}

const text = (buf: Uint8Array, f: Field): string => new TextDecoder().decode(buf.subarray(f.start, f.end));
const int64 = (v: bigint): number => Number(BigInt.asIntN(64, v));

/** Repeated varints, packed or not. */
function varints(buf: Uint8Array, f: Field, out: number[]): void {
  if (f.wire === 0) {
    out.push(int64(f.value));
    return;
  }
  let p = f.start;
  while (p < f.end) {
    let v = 0n;
    let shift = 0n;
    for (;;) {
      if (p >= f.end) throw new Error('truncated packed varint');
      const b = buf[p++] as number;
      v |= BigInt(b & 0x7f) << shift;
      if ((b & 0x80) === 0) break;
      shift += 7n;
    }
    out.push(int64(v));
  }
}

/** Repeated 32-bit floats, packed or not. */
function floats(buf: Uint8Array, f: Field, out: number[]): void {
  const view = new DataView(buf.buffer, buf.byteOffset);
  if (f.wire === 5) {
    out.push(view.getFloat32(f.start, true));
    return;
  }
  for (let p = f.start; p + 4 <= f.end; p += 4) out.push(view.getFloat32(p, true));
}

function half(h: number): number {
  const s = h & 0x8000 ? -1 : 1;
  const e = (h >> 10) & 0x1f;
  const m = h & 0x3ff;
  if (e === 0) return s * m * 2 ** -24;
  if (e === 31) return m ? NaN : s * Infinity;
  return s * (1 + m / 1024) * 2 ** (e - 15);
}

interface Constant {
  readonly shape: number[];
  /** Float data (float, float16 and double tensors). */
  readonly f32: Float32Array | null;
  /** Integer data (int32 and int64 tensors). */
  readonly ints: number[] | null;
}

function parseTensor(buf: Uint8Array, start: number, end: number): { name: string; c: Constant } {
  const shape: number[] = [];
  let type = 0;
  let name = '';
  let raw: Field | null = null;
  const fl: number[] = [];
  const it: number[] = [];
  for (const f of fields(buf, start, end)) {
    if (f.field === 1) varints(buf, f, shape);
    else if (f.field === 2) type = Number(f.value);
    else if (f.field === 4) floats(buf, f, fl);
    else if (f.field === 5 || f.field === 7) varints(buf, f, it);
    else if (f.field === 8) name = text(buf, f);
    else if (f.field === 9) raw = f;
    else if (f.field === 13 || f.field === 14) throw new Error('external tensor data is not supported');
  }
  const size = shape.reduce((a, b) => a * b, 1);
  // Copied (a Node Buffer's slice() would share memory): starts at offset 0, aligned for typed arrays.
  const bytes = raw === null ? null : new Uint8Array(buf.subarray(raw.start, raw.end));
  if (type === 1) {
    const f32 = bytes !== null ? new Float32Array(bytes.buffer, 0, size) : Float32Array.from(fl);
    return { name, c: { shape, f32, ints: null } };
  }
  if (type === 10) {
    const f32 = new Float32Array(size);
    if (bytes !== null) {
      const h = new Uint16Array(bytes.buffer, 0, size);
      for (let i = 0; i < size; i++) f32[i] = half(h[i] as number);
    } else {
      for (let i = 0; i < size; i++) f32[i] = half(it[i] as number);
    }
    return { name, c: { shape, f32, ints: null } };
  }
  if (type === 11) {
    const d = bytes !== null ? new Float64Array(bytes.buffer, 0, size) : new Float64Array(0);
    return { name, c: { shape, f32: Float32Array.from(d), ints: null } };
  }
  if (type === 7 || type === 6) {
    if (bytes === null) return { name, c: { shape, f32: null, ints: it } };
    const ints = type === 7 ? Array.from(new BigInt64Array(bytes.buffer, 0, size), Number) : Array.from(new Int32Array(bytes.buffer, 0, size));
    return { name, c: { shape, f32: null, ints } };
  }
  throw new Error(`tensor ${name}: data type ${type} is not supported`);
}

type Attr = number | string | number[] | Constant;

interface Node {
  readonly op: string;
  readonly inputs: string[];
  readonly outputs: string[];
  readonly attrs: Map<string, Attr>;
}

function parseNode(buf: Uint8Array, start: number, end: number): Node {
  const node: { op: string; inputs: string[]; outputs: string[]; attrs: Map<string, Attr> } = { op: '', inputs: [], outputs: [], attrs: new Map() };
  for (const f of fields(buf, start, end)) {
    if (f.field === 1) node.inputs.push(text(buf, f));
    else if (f.field === 2) node.outputs.push(text(buf, f));
    else if (f.field === 4) node.op = text(buf, f);
    else if (f.field === 7 && f.end > f.start) throw new Error(`operator domain ${text(buf, f)} is not supported`);
    else if (f.field === 5) {
      let name = '';
      let value: Attr | undefined;
      const list: number[] = [];
      let listKind = false;
      for (const a of fields(buf, f.start, f.end)) {
        if (a.field === 1) name = text(buf, a);
        else if (a.field === 2) value = new DataView(buf.buffer, buf.byteOffset).getFloat32(a.start, true);
        else if (a.field === 3) value = int64(a.value);
        else if (a.field === 4) value = text(buf, a);
        else if (a.field === 5) value = parseTensor(buf, a.start, a.end).c;
        else if (a.field === 7) {
          floats(buf, a, list);
          listKind = true;
        } else if (a.field === 8) {
          varints(buf, a, list);
          listKind = true;
        }
      }
      node.attrs.set(name, listKind ? list : (value ?? list));
    }
  }
  return node;
}

// ---- the model ---------------------------------------------------------------------------------------

const ints = (v: Attr | undefined, d: number[]): number[] => (Array.isArray(v) ? v : d);
const num = (v: Attr | undefined, d: number): number => (typeof v === 'number' ? v : d);
const size = (shape: readonly number[]): number => shape.reduce((a, b) => a * b, 1);

/** A tensor in kernel memory. */
interface Value {
  readonly shape: number[];
  /** Byte address. */
  readonly at: number;
}

/** Per-channel parameter of an NCHW tensor (shape [C], [C,1,1] or [1,C,1,1]), or a scalar. */
function perChannel(t: Float32Array, C: number, what: string): Float32Array {
  if (t.length === C) return t;
  if (t.length === 1) return new Float32Array(C).fill(t[0] as number);
  throw new Error(`${what}: ${t.length} values for ${C} channels`);
}

/** Elementwise a (op) b with numpy broadcasting, on plain arrays (small tensors only). */
function broadcast(a: Float32Array, as: readonly number[], b: Float32Array, bs: readonly number[], f: (x: number, y: number) => number): { shape: number[]; data: Float32Array } {
  const rank = Math.max(as.length, bs.length);
  const pad = (s: readonly number[]): number[] => [...new Array<number>(rank - s.length).fill(1), ...s];
  const pa = pad(as);
  const pb = pad(bs);
  const shape = pa.map((v, i) => {
    const w = pb[i] as number;
    if (v !== w && v !== 1 && w !== 1) throw new Error(`shapes ${as} and ${bs} do not broadcast`);
    return Math.max(v, w);
  });
  const strides = (s: number[]): number[] => {
    const st = new Array<number>(rank).fill(0);
    let acc = 1;
    for (let i = rank - 1; i >= 0; i--) {
      st[i] = (s[i] as number) === 1 ? 0 : acc;
      acc *= s[i] as number;
    }
    return st;
  };
  const sa = strides(pa);
  const sb = strides(pb);
  const out = new Float32Array(size(shape));
  const idx = new Array<number>(rank).fill(0);
  for (let i = 0; i < out.length; i++) {
    let ia = 0;
    let ib = 0;
    for (let d = 0; d < rank; d++) {
      ia += (idx[d] as number) * (sa[d] as number);
      ib += (idx[d] as number) * (sb[d] as number);
    }
    out[i] = f(a[ia] as number, b[ib] as number);
    for (let d = rank - 1; d >= 0; d--) {
      idx[d] = (idx[d] as number) + 1;
      if ((idx[d] as number) < (shape[d] as number)) break;
      idx[d] = 0;
    }
  }
  return { shape, data: out };
}

function transposed(x: Float32Array, shape: readonly number[], perm: number[]): { shape: number[]; data: Float32Array } {
  const rank = shape.length;
  const outShape = perm.map((p) => shape[p] as number);
  const inStride = new Array<number>(rank).fill(1);
  for (let i = rank - 2; i >= 0; i--) inStride[i] = (inStride[i + 1] as number) * (shape[i + 1] as number);
  const step = perm.map((p) => inStride[p] as number);
  const out = new Float32Array(x.length);
  const idx = new Array<number>(rank).fill(0);
  let src = 0;
  for (let i = 0; i < out.length; i++) {
    out[i] = x[src] as number;
    for (let d = rank - 1; d >= 0; d--) {
      idx[d] = (idx[d] as number) + 1;
      src += step[d] as number;
      if ((idx[d] as number) < (outShape[d] as number)) break;
      src -= (step[d] as number) * (outShape[d] as number);
      idx[d] = 0;
    }
  }
  return { shape: outShape, data: out };
}

type Step = (run: Run) => void;

/** The values of one run, and the memory they hold: each address is released when its last name goes. */
class Run {
  readonly k: Kernels;
  readonly values = new Map<string, Value>();
  readonly #refs = new Map<number, number>();
  readonly #consts: Map<string, Value>;

  constructor(k: Kernels, consts: Map<string, Value>) {
    this.k = k;
    this.#consts = consts;
  }

  get(name: string): Value {
    const v = this.values.get(name) ?? this.#consts.get(name);
    if (v === undefined) throw new Error(`no value for ${name}`);
    return v;
  }

  /** The only name holding this value's memory, so it may be overwritten. */
  sole(name: string): boolean {
    const v = this.values.get(name);
    return v !== undefined && this.#refs.get(v.at) === 1;
  }

  set(name: string, v: Value): void {
    this.values.set(name, v);
    this.#refs.set(v.at, (this.#refs.get(v.at) ?? 0) + 1);
  }

  /** A new value written by JS code. */
  put(name: string, shape: number[], data: Float32Array): void {
    this.set(name, { shape, at: this.k.put(data) });
  }

  drop(name: string): void {
    const v = this.values.get(name);
    if (v === undefined) return;
    this.values.delete(name);
    const n = (this.#refs.get(v.at) ?? 1) - 1;
    if (n > 0) this.#refs.set(v.at, n);
    else {
      this.#refs.delete(v.at);
      this.k.release(v.at);
    }
  }

  data(v: Value): Float32Array {
    return this.k.f32.subarray(v.at / 4, v.at / 4 + size(v.shape));
  }

  dispose(): void {
    for (const name of [...this.values.keys()]) this.drop(name);
  }
}

const SUPPORTED = new Set(['Conv', 'Relu', 'PRelu', 'Sigmoid', 'MaxPool', 'Resize', 'Upsample', 'Add', 'Sub', 'Mul', 'Transpose', 'Reshape', 'Flatten', 'Gemm', 'BatchNormalization', 'Dropout', 'Constant']);

/** A loaded model, ready to run in a thread's kernels. Runs are synchronous; one model may run at a time per thread. */
export class OnnxModel {
  /** The graph's input names (initializers excluded). */
  readonly inputs: readonly string[];
  readonly outputs: readonly string[];
  readonly #k: Kernels;
  readonly #consts: Map<string, Value>;
  readonly #steps: Step[];

  private constructor(k: Kernels, inputs: string[], outputs: string[], consts: Map<string, Value>, steps: Step[]) {
    this.#k = k;
    this.inputs = inputs;
    this.outputs = outputs;
    this.#consts = consts;
    this.#steps = steps;
  }

  static parse(bytes: Uint8Array, k: Kernels): OnnxModel {
    let graph: Field | undefined;
    for (const f of fields(bytes)) if (f.field === 7) graph = f;
    if (graph === undefined) throw new Error('not an ONNX model: no graph');
    const nodes: Node[] = [];
    const consts = new Map<string, Constant>();
    const inputs: string[] = [];
    const outputs: string[] = [];
    for (const f of fields(bytes, graph.start, graph.end)) {
      if (f.field === 1) nodes.push(parseNode(bytes, f.start, f.end));
      else if (f.field === 5) {
        const t = parseTensor(bytes, f.start, f.end);
        consts.set(t.name, t.c);
      } else if (f.field === 11 || f.field === 12) {
        for (const x of fields(bytes, f.start, f.end)) if (x.field === 1) (f.field === 11 ? inputs : outputs).push(text(bytes, x));
      }
    }
    for (const n of nodes) if (!SUPPORTED.has(n.op)) throw new Error(`operator ${n.op} is not supported`);
    for (const n of nodes) {
      const v = n.attrs.get('value');
      if (n.op === 'Constant' && typeof v === 'object' && !Array.isArray(v) && n.outputs[0] !== undefined) consts.set(n.outputs[0], v);
    }
    const live = nodes.filter((n) => n.op !== 'Constant');
    const readers = new Map<string, number>();
    for (const n of live) for (const i of n.inputs) readers.set(i, (readers.get(i) ?? 0) + 1);
    for (const o of outputs) readers.set(o, (readers.get(o) ?? 0) + 1);
    const only = (name: string, op: string): Node | null => {
      if (readers.get(name) !== 1 || outputs.includes(name)) return null;
      const r = live.find((m) => m.inputs.includes(name));
      return r !== undefined && r.op === op ? r : null;
    };

    const constF = (name: string | undefined, what: string): Float32Array => {
      const c = name === undefined ? undefined : consts.get(name);
      if (c?.f32 == null) throw new Error(`${what}: expected a constant float tensor`);
      return c.f32;
    };
    // Weights and other float constants live in kernel memory for good.
    const inKernel = new Map<string, Value>();
    const resident = (name: string, data: Float32Array, shape: number[]): Value => {
      const v = { shape, at: k.put(data) };
      inKernel.set(name, v);
      return v;
    };

    // Conv [-> BatchNormalization] [-> Relu | PRelu], when each link is read by the next one only.
    const skip = new Set<Node>();
    interface ConvPlan { node: Node; w: Value; b: Value; act: number; slope: number; out: string }
    const plans = new Map<Node, ConvPlan>();
    for (const n of live) {
      if (n.op !== 'Conv') continue;
      const [, wName = '', bName = ''] = n.inputs;
      const wc = consts.get(wName);
      if (wc?.f32 == null) throw new Error('Conv: constant weights are required');
      const M = wc.shape[0] ?? 0;
      let w = wc.f32;
      let b = bName ? constF(bName, 'Conv bias') : new Float32Array(M);
      let out = n.outputs[0] ?? '';
      const bn = only(out, 'BatchNormalization');
      if (bn !== null) {
        w = Float32Array.from(w);
        b = Float32Array.from(b);
        const [gamma, beta, mean, variance] = [1, 2, 3, 4].map((i) => perChannel(constF(bn.inputs[i], 'BatchNormalization'), M, 'BatchNormalization')) as [Float32Array, Float32Array, Float32Array, Float32Array];
        const eps = num(bn.attrs.get('epsilon'), 1e-5);
        const per = w.length / M;
        for (let m = 0; m < M; m++) {
          const s = (gamma[m] as number) / Math.sqrt((variance[m] as number) + eps);
          for (let i = 0; i < per; i++) w[m * per + i] = (w[m * per + i] as number) * s;
          b[m] = ((b[m] as number) - (mean[m] as number)) * s + (beta[m] as number);
        }
        skip.add(bn);
        out = bn.outputs[0] ?? '';
      }
      let act = ACT_NONE;
      let slope = 0;
      const relu = only(out, 'Relu');
      const prelu = relu === null ? only(out, 'PRelu') : null;
      if (relu !== null) {
        act = ACT_RELU;
        skip.add(relu);
        out = relu.outputs[0] ?? '';
      } else if (prelu !== null) {
        act = ACT_PRELU;
        slope = resident(`${prelu.outputs[0]}#slope`, perChannel(constF(prelu.inputs[1], 'PRelu slope'), M, 'PRelu'), [M]).at;
        skip.add(prelu);
        out = prelu.outputs[0] ?? '';
      }
      plans.set(n, { node: n, w: resident(`${out}#w`, w, wc.shape), b: resident(`${out}#b`, b, [M]), act, slope, out });
    }
    for (const [name, c] of consts) if (c.f32 !== null && !inKernel.has(name)) inKernel.set(name, { shape: c.shape, at: k.put(c.f32) });

    const steps: Step[] = [];
    const remaining = new Map(readers);
    for (const n of live) {
      if (skip.has(n)) continue;
      const [i0 = '', i1 = ''] = n.inputs;
      const out = plans.get(n)?.out ?? n.outputs[0] ?? '';
      // Inputs read here for the last time are forgotten once this step has run.
      const forget = n.inputs.filter((i) => {
        if (consts.has(i)) return false;
        const left = (remaining.get(i) ?? 0) - 1;
        remaining.set(i, left);
        return left === 0 && !outputs.includes(i);
      });
      const done = (r: Run): void => {
        for (const f of forget) r.drop(f);
      };
      const mayOverwrite = (r: Run): boolean => forget.includes(i0) && !inputs.includes(i0) && r.sole(i0);
      switch (n.op) {
        case 'Conv': {
          const p = plans.get(n) as ConvPlan;
          const ws = p.w.shape;
          const [M = 0, Cg = 0, KH = 0, KW = 0] = ws;
          const group = num(n.attrs.get('group'), 1);
          const [sh = 1, sw = 1] = ints(n.attrs.get('strides'), [1, 1]);
          const [pt = 0, pl = 0, pb = 0, pr = 0] = ints(n.attrs.get('pads'), [0, 0, 0, 0]);
          if (ints(n.attrs.get('dilations'), [1, 1]).some((d) => d !== 1)) throw new Error('dilated Conv is not supported');
          const ap = n.attrs.get('auto_pad');
          if (ap !== undefined && ap !== 'NOTSET') throw new Error('Conv auto_pad is not supported');
          const depthwise = Cg === 1 && group === M && KH === 3 && KW === 3 && (sh === 1 || sh === 2) && sh === sw;
          steps.push((r) => {
            const x = r.get(i0);
            const [, C = 0, H = 0, W = 0] = x.shape;
            if (C !== Cg * group) throw new Error(`Conv: ${C} input channels for ${Cg} x ${group}`);
            const OH = Math.floor((H + pt + pb - KH) / sh) + 1;
            const OW = Math.floor((W + pl + pr - KW) / sw) + 1;
            const plane = OH * OW;
            const o = r.k.alloc(M * plane);
            if (KH === 1 && KW === 1 && sh === 1 && sw === 1 && pt + pl + pb + pr === 0 && group === 1) {
              r.k.k.gemm(x.at, p.w.at, p.b.at, o, C, M, plane, p.act, p.slope);
            } else if (depthwise) {
              const pad = r.k.alloc((H + pt + pb) * (W + pl + pr) + 8);
              r.k.k.dw3x3(x.at, p.w.at, p.b.at, o, pad, C, H, W, sh, pt, pl, pb, pr, OH, OW, p.act, p.slope);
              r.k.release(pad);
            } else {
              const Kc = Cg * KH * KW;
              const Mg = M / group;
              const col = r.k.alloc(Kc * plane);
              for (let g = 0; g < group; g++) {
                r.k.k.im2col(x.at + g * Cg * H * W * 4, col, Cg, H, W, KH, KW, sh, sw, pt, pl, OH, OW);
                r.k.k.gemm(col, p.w.at + g * Mg * Kc * 4, p.b.at + g * Mg * 4, o + g * Mg * plane * 4, Kc, Mg, plane, p.act, p.act === ACT_PRELU ? p.slope + g * Mg * 4 : 0);
              }
              r.k.release(col);
            }
            done(r);
            r.set(out, { shape: [1, M, OH, OW], at: o });
          });
          continue;
        }
        case 'Relu':
        case 'PRelu': {
          const prelu = n.op === 'PRelu';
          const slopeData = prelu ? constF(i1, 'PRelu slope') : null;
          let slopeFor: { C: number; at: number } | null = null;
          steps.push((r) => {
            const x = r.get(i0);
            const C = x.shape.length >= 2 ? (x.shape[1] as number) : 1;
            if (prelu && (slopeFor === null || slopeFor.C !== C)) slopeFor = { C, at: r.k.put(perChannel(slopeData as Float32Array, C, 'PRelu')) };
            let v = x;
            if (!mayOverwrite(r)) {
              const at = r.k.alloc(size(x.shape));
              r.k.f32.copyWithin(at / 4, x.at / 4, x.at / 4 + size(x.shape));
              v = { shape: x.shape, at };
            }
            r.k.k.activate(v.at, C, size(x.shape) / C, prelu ? ACT_PRELU : ACT_RELU, slopeFor?.at ?? 0);
            if (v !== x) {
              done(r);
              r.set(out, v);
            } else {
              r.set(out, v);
              done(r);
            }
          });
          continue;
        }
        case 'Sigmoid':
          steps.push((r) => {
            const x = r.get(i0);
            const d = r.data(x);
            const res = new Float32Array(d.length);
            for (let i = 0; i < d.length; i++) res[i] = 1 / (1 + Math.exp(-(d[i] as number)));
            done(r);
            r.put(out, x.shape, res);
          });
          continue;
        case 'MaxPool': {
          const [KH = 1, KW = 1] = ints(n.attrs.get('kernel_shape'), [1, 1]);
          const [sh = 1, sw = 1] = ints(n.attrs.get('strides'), [1, 1]);
          if (ints(n.attrs.get('pads'), [0, 0, 0, 0]).some((v) => v !== 0)) throw new Error('MaxPool with padding is not supported');
          if (num(n.attrs.get('ceil_mode'), 0) !== 0) throw new Error('MaxPool ceil_mode is not supported');
          steps.push((r) => {
            const x = r.get(i0);
            const [, C = 0, H = 0, W = 0] = x.shape;
            const OH = Math.floor((H - KH) / sh) + 1;
            const OW = Math.floor((W - KW) / sw) + 1;
            const o = r.k.alloc(C * OH * OW);
            r.k.k.maxpool(x.at, o, C, H, W, KH, KW, sh, sw, OH, OW);
            done(r);
            r.set(out, { shape: [1, C, OH, OW], at: o });
          });
          continue;
        }
        case 'Resize':
        case 'Upsample': {
          if (n.attrs.get('mode') !== 'nearest') throw new Error(`${n.op} mode ${String(n.attrs.get('mode'))} is not supported`);
          const ct = n.attrs.get('coordinate_transformation_mode');
          if (n.op === 'Resize' && ct !== undefined && ct !== 'asymmetric') throw new Error(`Resize ${String(ct)} is not supported`);
          const nm = n.attrs.get('nearest_mode');
          if (nm !== undefined && nm !== 'floor') throw new Error(`Resize nearest_mode ${String(nm)} is not supported`);
          const scales = consts.get((n.op === 'Resize' ? n.inputs[2] : i1) ?? '')?.f32;
          const sizes = n.op === 'Resize' ? consts.get(n.inputs[3] ?? '')?.ints : undefined;
          if (!(scales?.length === 4) && !(sizes?.length === 4)) throw new Error(`${n.op}: constant scales or sizes are required`);
          steps.push((r) => {
            const x = r.get(i0);
            const [, C = 0, H = 0, W = 0] = x.shape;
            const [, , OH = 0, OW = 0] = sizes?.length === 4 ? sizes : x.shape.map((d, i) => Math.floor(d * (scales?.[i] as number)));
            const o = r.k.alloc(C * OH * OW);
            r.k.k.upsample(x.at, o, C, H, W, OH, OW);
            done(r);
            r.set(out, { shape: [1, C, OH, OW], at: o });
          });
          continue;
        }
        case 'Add':
        case 'Sub':
        case 'Mul': {
          const f = n.op === 'Add' ? (a: number, b: number) => a + b : n.op === 'Sub' ? (a: number, b: number) => a - b : (a: number, b: number) => a * b;
          steps.push((r) => {
            const a = r.get(i0);
            const b = r.get(i1);
            if (n.op === 'Add' && a.shape.length === b.shape.length && a.shape.every((v, i) => v === b.shape[i])) {
              const o = r.k.alloc(size(a.shape));
              r.k.k.add(a.at, b.at, o, size(a.shape));
              done(r);
              r.set(out, { shape: a.shape, at: o });
              return;
            }
            const res = broadcast(r.data(a), a.shape, r.data(b), b.shape, f);
            done(r);
            r.put(out, res.shape, res.data);
          });
          continue;
        }
        case 'Transpose': {
          const perm = ints(n.attrs.get('perm'), []);
          steps.push((r) => {
            const x = r.get(i0);
            const res = transposed(r.data(x), x.shape, perm.length ? perm : x.shape.map((_, i) => x.shape.length - 1 - i));
            done(r);
            r.put(out, res.shape, res.data);
          });
          continue;
        }
        case 'Reshape':
        case 'Flatten':
        case 'Dropout': {
          const target = n.op === 'Reshape' ? consts.get(i1)?.ints : undefined;
          if (n.op === 'Reshape' && !target) throw new Error('Reshape: a constant shape is required');
          const axis = num(n.attrs.get('axis'), 1);
          steps.push((r) => {
            const x = r.get(i0);
            let shape: number[];
            if (n.op === 'Reshape') {
              const t = (target as number[]).map((d, i) => (d === 0 ? (x.shape[i] as number) : d));
              const known = t.filter((d) => d !== -1).reduce((a, b) => a * b, 1);
              shape = t.map((d) => (d === -1 ? size(x.shape) / known : d));
            } else if (n.op === 'Flatten') {
              const head = size(x.shape.slice(0, axis));
              shape = [head, size(x.shape) / head];
            } else {
              shape = x.shape;
            }
            r.set(out, { shape, at: x.at }); // a view: the same memory under another name
            done(r);
          });
          continue;
        }
        case 'Gemm': {
          if (num(n.attrs.get('transA'), 0) !== 0 || num(n.attrs.get('transB'), 0) !== 1) throw new Error('Gemm: only transA=0, transB=1 is supported');
          if (num(n.attrs.get('alpha'), 1) !== 1 || num(n.attrs.get('beta'), 1) !== 1) throw new Error('Gemm: only alpha=1, beta=1 is supported');
          const B = inKernel.get(i1);
          const cName = n.inputs[2];
          if (B === undefined) throw new Error('Gemm: constant weights are required');
          const [N = 0, K = 0] = B.shape;
          const C = cName ? inKernel.get(cName) : undefined;
          if (C !== undefined && size(C.shape) !== N) throw new Error('Gemm: the bias must have one value per output');
          steps.push((r) => {
            const a = r.get(i0);
            if (size(a.shape) !== K) throw new Error(`Gemm: ${size(a.shape)} inputs for ${K}`);
            const o = r.k.alloc(N);
            r.k.k.dense(a.at, B.at, C?.at ?? 0, o, K, N);
            done(r);
            r.set(out, { shape: [1, N], at: o });
          });
          continue;
        }
        case 'BatchNormalization': {
          const [gamma, beta, mean, variance] = [1, 2, 3, 4].map((i) => constF(n.inputs[i], 'BatchNormalization')) as [Float32Array, Float32Array, Float32Array, Float32Array];
          const eps = num(n.attrs.get('epsilon'), 1e-5);
          steps.push((r) => {
            const x = r.get(i0);
            const C = x.shape.length >= 2 ? (x.shape[1] as number) : 1;
            const [g, b, m, s] = [gamma, beta, mean, variance].map((t) => perChannel(t, C, 'BatchNormalization')) as [Float32Array, Float32Array, Float32Array, Float32Array];
            const d = r.data(x);
            const plane = d.length / C;
            const res = new Float32Array(d.length);
            for (let c = 0; c < C; c++) {
              const k2 = (g[c] as number) / Math.sqrt((s[c] as number) + eps);
              const sh = (b[c] as number) - (m[c] as number) * k2;
              for (let i = c * plane; i < (c + 1) * plane; i++) res[i] = (d[i] as number) * k2 + sh;
            }
            done(r);
            r.put(out, x.shape, res);
          });
          continue;
        }
        default:
          throw new Error(`operator ${n.op} is not supported`);
      }
    }
    return new OnnxModel(k, inputs.filter((i) => !consts.has(i)), outputs, inKernel, steps);
  }

  /** Runs the model. `feeds` maps input names to tensors; the result maps every graph output (copies). */
  run(feeds: Record<string, Tensor>): Record<string, Tensor> {
    const r = new Run(this.#k, this.#consts);
    try {
      for (const [name, t] of Object.entries(feeds)) r.put(name, [...t.shape], t.data);
      for (const step of this.#steps) step(r);
      const out: Record<string, Tensor> = {};
      for (const name of this.outputs) {
        const v = r.get(name);
        out[name] = { shape: v.shape, data: this.#k.read(v.at, size(v.shape)) };
      }
      return out;
    } finally {
      r.dispose();
    }
  }
}
