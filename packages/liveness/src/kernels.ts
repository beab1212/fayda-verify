// The WebAssembly SIMD kernels (csrc/kernels.c, built to wasm/kernels.wasm) and the memory they work
// in: one linear memory per thread, holding the models' weights for good and the tensors of a run,
// handed out and taken back by a first-fit allocator.

import { readFileSync } from 'node:fs';

interface Exports {
  gemm(x: number, w: number, bias: number, out: number, K: number, M: number, N: number, act: number, slope: number): void;
  im2col(x: number, col: number, C: number, H: number, W: number, KH: number, KW: number, sh: number, sw: number, pt: number, pl: number, OH: number, OW: number): void;
  dw3x3(x: number, w: number, bias: number, out: number, pad: number, C: number, H: number, W: number, stride: number, pt: number, pl: number, pb: number, pr: number, OH: number, OW: number, act: number, slope: number): void;
  maxpool(x: number, out: number, C: number, H: number, W: number, KH: number, KW: number, sh: number, sw: number, OH: number, OW: number): void;
  upsample(x: number, out: number, C: number, H: number, W: number, OH: number, OW: number): void;
  add(a: number, b: number, out: number, n: number): void;
  activate(x: number, C: number, plane: number, act: number, slope: number): void;
  dense(a: number, B: number, c: number, out: number, K: number, N: number): void;
}

export const ACT_NONE = 0;
export const ACT_RELU = 1;
export const ACT_PRELU = 2;

const PAGE = 65536;
/** The first bytes stay unused, so no tensor sits at address 0 (the kernels take 0 as "none"). */
const BASE = 1024;

let wasmModule: WebAssembly.Module | null = null;

function kernelModule(): WebAssembly.Module {
  wasmModule ??= new WebAssembly.Module(readFileSync(new URL('../../wasm/kernels.wasm', import.meta.url)));
  return wasmModule;
}

export class Kernels {
  readonly memory: WebAssembly.Memory;
  readonly k: Exports;
  readonly #sizes = new Map<number, number>();
  /** Free blocks, sorted by address: [address, bytes]. */
  #free: Array<[number, number]> = [];
  #top = BASE;
  #view: Float32Array;

  constructor() {
    this.memory = new WebAssembly.Memory({ initial: 16 });
    const table = new WebAssembly.Table({ initial: 0, element: 'anyfunc' });
    const instance = new WebAssembly.Instance(kernelModule(), { env: { __linear_memory: this.memory, __indirect_function_table: table } });
    this.k = instance.exports as unknown as Exports;
    this.#view = new Float32Array(this.memory.buffer);
  }

  /** A view of all of memory as floats. Taken afresh after any allocation: growing memory detaches the old one. */
  get f32(): Float32Array {
    if (this.#view.buffer !== this.memory.buffer) this.#view = new Float32Array(this.memory.buffer);
    return this.#view;
  }

  /** Reserves room for `floats` floats; returns its byte address (16-byte aligned). */
  alloc(floats: number): number {
    const bytes = Math.max(16, Math.ceil((floats * 4) / 16) * 16);
    for (let i = 0; i < this.#free.length; i++) {
      const [at, size] = this.#free[i] as [number, number];
      if (size < bytes) continue;
      if (size === bytes) this.#free.splice(i, 1);
      else this.#free[i] = [at + bytes, size - bytes];
      this.#sizes.set(at, bytes);
      return at;
    }
    const at = this.#top;
    this.#top += bytes;
    const need = this.#top - this.memory.buffer.byteLength;
    if (need > 0) this.memory.grow(Math.ceil(need / PAGE));
    this.#sizes.set(at, bytes);
    return at;
  }

  release(at: number): void {
    const bytes = this.#sizes.get(at);
    if (bytes === undefined) throw new Error('release of an address not allocated');
    this.#sizes.delete(at);
    // Insert in address order and merge with the neighbours.
    let i = 0;
    while (i < this.#free.length && (this.#free[i] as [number, number])[0] < at) i++;
    this.#free.splice(i, 0, [at, bytes]);
    const next = this.#free[i + 1];
    if (next !== undefined && at + bytes === next[0]) this.#free.splice(i, 2, [at, bytes + next[1]]);
    const prev = this.#free[i - 1];
    const cur = this.#free[i] as [number, number];
    if (prev !== undefined && prev[0] + prev[1] === cur[0]) this.#free.splice(i - 1, 2, [prev[0], prev[1] + cur[1]]);
    // A free block at the top gives its room back to the top.
    const last = this.#free[this.#free.length - 1];
    if (last !== undefined && last[0] + last[1] === this.#top) {
      this.#top = last[0];
      this.#free.pop();
    }
  }

  /** Copies floats into newly reserved memory. */
  put(data: ArrayLike<number>): number {
    const at = this.alloc(data.length);
    this.f32.set(data, at / 4);
    return at;
  }

  /** A copy of `n` floats at `at`. */
  read(at: number, n: number): Float32Array {
    return this.f32.slice(at / 4, at / 4 + n);
  }

  /** Bytes in use (weights included), for tests and capacity planning. */
  get used(): number {
    let n = 0;
    for (const b of this.#sizes.values()) n += b;
    return n;
  }
}
