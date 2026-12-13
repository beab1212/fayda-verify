// The ONNX runtime: the two shipped models against ONNX Runtime's outputs, and small graphs built here
// against plain arithmetic, for every convolution path, the fusions and the memory bookkeeping.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Kernels } from '../src/kernels.js';
import { OnnxModel, type Tensor } from '../src/onnx.js';

const MODELS = new URL('../../models/', import.meta.url);
const reference = JSON.parse(readFileSync(new URL('../../test/fixtures/onnx-reference.json', import.meta.url), 'utf8')) as Record<
  'yunet' | 'sface',
  { seed: number; shape: number[]; outputs: Record<string, { length: number; sum: number; sumAbs: number; samples: Array<[number, number]> }> }
>;

/** The seeded inputs the reference outputs were made from (mulberry32, values 0-255). */
function seeded(seed: number, n: number): Float32Array {
  let a = seed >>> 0;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    out[i] = (((t ^ (t >>> 14)) >>> 0) / 4294967296) * 255;
  }
  return out;
}

for (const name of ['yunet', 'sface'] as const) {
  test(`${name} gives what ONNX Runtime gives`, () => {
    const ref = reference[name];
    const k = new Kernels();
    const m = OnnxModel.parse(readFileSync(new URL(`${name}.onnx`, MODELS)), k);
    const out = m.run({ [m.inputs[0] as string]: { shape: ref.shape, data: seeded(ref.seed, ref.shape.reduce((a, b) => a * b, 1)) } });
    assert.deepEqual(Object.keys(out).sort(), Object.keys(ref.outputs).sort());
    for (const [o, r] of Object.entries(ref.outputs)) {
      const d = (out[o] as Tensor).data;
      assert.equal(d.length, r.length, o);
      const scale = Math.max(1e-3, ...r.samples.map(([, v]) => Math.abs(v)));
      for (const [i, v] of r.samples) assert.ok(Math.abs((d[i] as number) - v) <= 1e-4 * scale, `${o}[${i}]: ${d[i]} vs ${v}`);
      let sum = 0;
      let abs = 0;
      for (const v of d) {
        sum += v;
        abs += Math.abs(v);
      }
      assert.ok(Math.abs(abs - r.sumAbs) <= 1e-4 * r.sumAbs + 1e-3, `${o}: sum of |x| ${abs} vs ${r.sumAbs}`);
      assert.ok(Math.abs(sum - r.sum) <= 1e-4 * r.sumAbs + 1e-3, `${o}: sum ${sum} vs ${r.sum}`);
    }
  });
}

// ---- small graphs, written here ---------------------------------------------------------------------------

/** Just enough protobuf writing for ONNX models. */
const pb = {
  varint(n: number): number[] {
    const out: number[] = [];
    let v = BigInt.asUintN(64, BigInt(n));
    do {
      let b = Number(v & 0x7fn);
      v >>= 7n;
      if (v) b |= 0x80;
      out.push(b);
    } while (v);
    return out;
  },
  int: (field: number, n: number): number[] => [field << 3, ...pb.varint(n)],
  bytes: (field: number, b: ArrayLike<number>): number[] => [(field << 3) | 2, ...pb.varint(b.length), ...Array.from(b)],
  str: (field: number, s: string): number[] => pb.bytes(field, new TextEncoder().encode(s)),
  float: (field: number, f: number): number[] => [(field << 3) | 5, ...new Uint8Array(new Float32Array([f]).buffer)],
};
type Attr = [string, number | number[] | string];
const attr = ([name, v]: Attr): number[] =>
  pb.bytes(5, [
    ...pb.str(1, name),
    ...(typeof v === 'string' ? pb.str(4, v) : Array.isArray(v) ? v.flatMap((x) => pb.int(8, x)) : Number.isInteger(v) ? pb.int(3, v) : pb.float(2, v)),
  ]);
const node = (op: string, inputs: string[], outputs: string[], attrs: Attr[] = []): number[] =>
  pb.bytes(1, [...inputs.flatMap((i) => pb.str(1, i)), ...outputs.flatMap((o) => pb.str(2, o)), ...pb.str(4, op), ...attrs.flatMap(attr)]);
const floats = (name: string, dims: number[], data: ArrayLike<number>): number[] =>
  pb.bytes(5, [...dims.flatMap((d) => pb.int(1, d)), ...pb.int(2, 1), ...pb.str(8, name), ...pb.bytes(9, new Uint8Array(Float32Array.from(data).buffer))]);
const int64s = (name: string, data: number[]): number[] =>
  pb.bytes(5, [...pb.int(1, data.length), ...pb.int(2, 7), ...pb.str(8, name), ...pb.bytes(9, new Uint8Array(BigInt64Array.from(data.map(BigInt)).buffer))]);
function model(nodes: number[][], inits: number[][], inputs: string[], outputs: string[]): Uint8Array {
  const graph = [...nodes.flat(), ...inits.flat(), ...inputs.flatMap((i) => pb.bytes(11, pb.str(1, i))), ...outputs.flatMap((o) => pb.bytes(12, pb.str(1, o)))];
  return new Uint8Array([...pb.int(1, 7), ...pb.bytes(8, pb.int(2, 11)), ...pb.bytes(7, graph)]);
}

const rand = (n: number, seed: number): Float32Array => seeded(seed, n).map((v) => v / 128 - 1);

/** Plain convolution, for comparison. */
function convRef(x: Float32Array, [, H, W]: [number, number, number], w: Float32Array, [M, Cg, KH, KW]: [number, number, number, number], b: Float32Array, group: number, stride: number, pad: number): { data: Float32Array; OH: number; OW: number } {
  const OH = Math.floor((H + 2 * pad - KH) / stride) + 1;
  const OW = Math.floor((W + 2 * pad - KW) / stride) + 1;
  const out = new Float32Array(M * OH * OW);
  const Mg = M / group;
  for (let m = 0; m < M; m++) {
    const g = Math.floor(m / Mg);
    for (let oy = 0; oy < OH; oy++) {
      for (let ox = 0; ox < OW; ox++) {
        let s = b[m] as number;
        for (let cg = 0; cg < Cg; cg++) {
          for (let ky = 0; ky < KH; ky++) {
            for (let kx = 0; kx < KW; kx++) {
              const iy = oy * stride + ky - pad;
              const ix = ox * stride + kx - pad;
              if (iy < 0 || ix < 0 || iy >= H || ix >= W) continue;
              s += (w[((m * Cg + cg) * KH + ky) * KW + kx] as number) * (x[((g * Cg + cg) * H + iy) * W + ix] as number);
            }
          }
        }
        out[(m * OH + oy) * OW + ox] = s;
      }
    }
  }
  return { data: out, OH, OW };
}

const close = (a: Float32Array, b: Float32Array, what: string): void => {
  assert.equal(a.length, b.length, what);
  for (let i = 0; i < a.length; i++) assert.ok(Math.abs((a[i] as number) - (b[i] as number)) <= 1e-4 * (1 + Math.abs(b[i] as number)), `${what}[${i}]: ${a[i]} vs ${b[i]}`);
};

test('every convolution path matches plain arithmetic: 1x1, 3x3, grouped, depthwise at strides 1 and 2', () => {
  const k = new Kernels();
  const cases = [
    { C: 6, M: 10, K: 1, group: 1, stride: 1, pad: 0, H: 9, W: 13 }, // matrix product, with a ragged tail
    { C: 3, M: 16, K: 3, group: 1, stride: 2, pad: 1, H: 20, W: 20 }, // im2col
    { C: 8, M: 8, K: 3, group: 4, stride: 1, pad: 1, H: 7, W: 11 }, // grouped
    { C: 12, M: 12, K: 3, group: 12, stride: 1, pad: 1, H: 10, W: 9 }, // depthwise
    { C: 12, M: 12, K: 3, group: 12, stride: 2, pad: 1, H: 15, W: 17 }, // depthwise, stride 2
    { C: 4, M: 6, K: 1, group: 1, stride: 2, pad: 0, H: 8, W: 8 }, // strided 1x1, through im2col
  ];
  for (const [i, c] of cases.entries()) {
    const Cg = c.C / c.group;
    const w = rand(c.M * Cg * c.K * c.K, 10 + i);
    const b = rand(c.M, 20 + i);
    const x = rand(c.C * c.H * c.W, 30 + i);
    const bytes = model(
      [node('Conv', ['x', 'w', 'b'], ['y'], [['group', c.group], ['strides', [c.stride, c.stride]], ['pads', [c.pad, c.pad, c.pad, c.pad]], ['kernel_shape', [c.K, c.K]]])],
      [floats('w', [c.M, Cg, c.K, c.K], w), floats('b', [c.M], b)],
      ['x'],
      ['y'],
    );
    const y = OnnxModel.parse(bytes, k).run({ x: { shape: [1, c.C, c.H, c.W], data: x } })['y'] as Tensor;
    const ref = convRef(x, [c.C, c.H, c.W], w, [c.M, Cg, c.K, c.K], b, c.group, c.stride, c.pad);
    assert.deepEqual(y.shape, [1, c.M, ref.OH, ref.OW]);
    close(y.data, ref.data, `case ${i}`);
  }
});

test('BatchNormalization is folded into the convolution, and PRelu and Relu applied as it stores', () => {
  const k = new Kernels();
  const [C, M, H, W] = [3, 5, 6, 6];
  const w = rand(M * C * 9, 1);
  const b = rand(M, 2);
  const [gamma, beta, mean] = [rand(M, 3), rand(M, 4), rand(M, 5)];
  const variance = rand(M, 6).map((v) => v * v + 0.5);
  const slope = rand(M, 7);
  const x = rand(C * H * W, 8);
  const bytes = model(
    [
      node('Conv', ['x', 'w', 'b'], ['c'], [['pads', [1, 1, 1, 1]], ['kernel_shape', [3, 3]]]),
      node('BatchNormalization', ['c', 'g', 'be', 'mu', 'var'], ['n'], [['epsilon', 0.001]]),
      node('PRelu', ['n', 'slope'], ['p']),
      node('Conv', ['p', 'w2', 'b2'], ['q']),
      node('Relu', ['q'], ['y']),
    ],
    [floats('w', [M, C, 3, 3], w), floats('b', [M], b), floats('g', [M], gamma), floats('be', [M], beta), floats('mu', [M], mean), floats('var', [M], variance), floats('slope', [M, 1, 1], slope), floats('w2', [2, M, 1, 1], rand(2 * M, 9)), floats('b2', [2], rand(2, 10))],
    ['x'],
    ['y'],
  );
  const y = OnnxModel.parse(bytes, k).run({ x: { shape: [1, C, H, W], data: x } })['y'] as Tensor;
  const c = convRef(x, [C, H, W], w, [M, C, 3, 3], b, 1, 1, 1).data;
  const p = c.map((v, i) => {
    const m = Math.floor(i / (H * W));
    const n = ((v - (mean[m] as number)) / Math.sqrt((variance[m] as number) + 0.001)) * (gamma[m] as number) + (beta[m] as number);
    return n > 0 ? n : n * (slope[m] as number);
  });
  const q = convRef(p, [M, H, W], rand(2 * M, 9), [2, M, 1, 1], rand(2, 10), 1, 1, 0).data.map((v) => Math.max(0, v));
  close(y.data, q, 'fused');
});

test('a value reshaped and still read is not overwritten by an activation on the view; pooling, upsampling and adding work', () => {
  const k = new Kernels();
  const x = rand(2 * 4 * 4, 11);
  const bytes = model(
    [
      node('Reshape', ['x', 'shape'], ['v']),
      node('Relu', ['v'], ['r']),
      node('MaxPool', ['x'], ['mp'], [['kernel_shape', [2, 2]], ['strides', [2, 2]]]),
      node('Resize', ['mp', 'roi', 'scales'], ['up'], [['mode', 'nearest'], ['coordinate_transformation_mode', 'asymmetric'], ['nearest_mode', 'floor']]),
      node('Add', ['up', 'x'], ['sum']),
    ],
    [int64s('shape', [1, -1]), floats('roi', [0], []), floats('scales', [4], [1, 1, 2, 2])],
    ['x'],
    ['r', 'sum'],
  );
  const m = OnnxModel.parse(bytes, k);
  const before = k.used;
  const out = m.run({ x: { shape: [1, 2, 4, 4], data: x } });
  assert.equal(k.used, before, 'every tensor of the run is given back');
  close((out['r'] as Tensor).data, x.map((v) => Math.max(0, v)), 'relu of the view');
  const sum = new Float32Array(32);
  for (let c = 0; c < 2; c++) {
    for (let y = 0; y < 4; y++) {
      for (let v = 0; v < 4; v++) {
        const at = (yy: number, vv: number): number => x[(c * 4 + yy) * 4 + vv] as number;
        const py = Math.floor(y / 2) * 2;
        const pv = Math.floor(v / 2) * 2;
        sum[(c * 4 + y) * 4 + v] = Math.max(at(py, pv), at(py, pv + 1), at(py + 1, pv), at(py + 1, pv + 1)) + at(y, v);
      }
    }
  }
  close((out['sum'] as Tensor).data, sum, 'maxpool + upsample + x');
});

test('a model using an operator outside the supported set is refused when loaded', () => {
  const bytes = model([node('Softmax', ['x'], ['y'])], [], ['x'], ['y']);
  assert.throws(() => OnnxModel.parse(bytes, new Kernels()), /operator Softmax is not supported/);
  assert.throws(() => OnnxModel.parse(new Uint8Array([1, 2, 3]), new Kernels()));
});
