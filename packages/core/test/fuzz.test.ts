// Fuzzing. Invariant: parsing and verification never throw and never hang, for any input.
// Default iterations keep `npm test` fast; `npm run fuzz` runs 300,000.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FaydaVerifier, parseFayda } from '../src/index.js';
import { faydaTextCodec } from '../src/codecs/fayda-text.js';
import { claim169Codec } from '../src/codecs/claim169.js';
import { pixelPassCodec } from '../src/codecs/pixelpass.js';
import { trimAsciiBytes, utf8DecodeStrict } from '../src/internal/bytes.js';
import { TEST_KEY_A, VECTORS } from './helpers.js';

const ITERATIONS = Number(process.env['FUZZ_ITERATIONS'] ?? 20000);
const MAX_SINGLE_MS = 50;

// Deterministic PRNG (mulberry32) so failures are reproducible from the printed seed.
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const seeds = VECTORS.vectors.filter((v) => v.input.text !== undefined).map((v) => Buffer.from(v.input.text!, 'utf8'));
const TOKENS = [':DLT:', ':SIGN:', ':V:', ':G:', ':A:', ':D:', ':', '.', '..', '=', '-', '_', '\u0000', '\r\n', '\ud800', 'RIFF', 'WEBP', 'eyJhbGciOiJSUzI1NiJ9', '{', '}', '9'.repeat(30), 'ሰ'];

function mutate(r: () => number): Uint8Array | string {
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
  const mode = r();
  if (mode < 0.08) {
    // Fully random bytes.
    const n = Math.floor(r() * 2000);
    const b = new Uint8Array(n);
    for (let i = 0; i < n; i++) b[i] = Math.floor(r() * 256);
    return b;
  }
  if (mode < 0.14) {
    // Random token soup as a string (may contain lone surrogates).
    let s = '';
    const n = Math.floor(r() * 60);
    for (let i = 0; i < n; i++) s += r() < 0.5 ? pick(TOKENS) : String.fromCharCode(Math.floor(r() * 0x10000));
    return s;
  }
  let b = Buffer.from(pick(seeds));
  const ops = 1 + Math.floor(r() * 4);
  for (let k = 0; k < ops; k++) {
    const op = Math.floor(r() * 7);
    const at = Math.floor(r() * (b.length + 1));
    if (op === 0 && b.length > 0) b[Math.min(at, b.length - 1)] = Math.floor(r() * 256);
    else if (op === 1) b = Buffer.concat([b.subarray(0, at), Buffer.from(pick(TOKENS), 'utf8'), b.subarray(at)]);
    else if (op === 2) b = Buffer.concat([b.subarray(0, at), b.subarray(Math.min(b.length, at + Math.floor(r() * 50)))]);
    else if (op === 3) b = b.subarray(0, at);
    else if (op === 4) b = Buffer.concat([b.subarray(0, at), b.subarray(Math.floor(r() * b.length))]);
    else if (op === 5) { const i = Math.floor(r() * b.length); const j = Math.floor(r() * b.length); const t = b[i]!; b[i] = b[j]!; b[j] = t; }
    else b = Buffer.concat([b, b.subarray(0, Math.floor(r() * 200))]);
  }
  return r() < 0.5 ? new Uint8Array(b) : b.toString('utf8');
}

test(`fuzz: ${ITERATIONS} mutated/random inputs never throw or hang`, () => {
  const seed = Number(process.env['FUZZ_SEED'] ?? 0x5eed);
  const r = rng(seed);
  const verifier = new FaydaVerifier({ publicKeys: TEST_KEY_A, includeFace: true, includeRaw: true });
  let slowest = 0;
  let valid = 0;
  for (let i = 0; i < ITERATIONS; i++) {
    const input = mutate(r);
    const t0 = performance.now();
    let result;
    try {
      // The codec itself is exercised without the public entry points' safety net.
      const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
      const trimmed = trimAsciiBytes(bytes);
      faydaTextCodec.decode({ bytes: trimmed, text: utf8DecodeStrict(trimmed) }, { acceptVersions: [2, 3, 4] });
      parseFayda(input, { includeFace: true });
      result = i % 4 === 0 ? verifier.verify(input) : verifier.parse(input);
    } catch (e) {
      assert.fail(`seed ${seed} iteration ${i} threw: ${(e as Error).message}`);
    }
    const dt = performance.now() - t0;
    if (dt > slowest) slowest = dt;
    assert.ok(dt < MAX_SINGLE_MS, `seed ${seed} iteration ${i} took ${dt.toFixed(1)}ms`);
    assert.equal(typeof result.parsed, 'boolean');
    if (result.signature.signatureValid) valid++;
  }
  // Mutations can only verify when they leave the signed region untouched (e.g. trailing trim).
  assert.ok(valid < ITERATIONS / 2);
});

test(`fuzz: MOSIP codecs (${Math.ceil(ITERATIONS / 4)} mutated Base45 inputs) never throw or hang`, () => {
  const seed = Number(process.env['FUZZ_SEED'] ?? 0xb45);
  const r = rng(seed);
  const all = [faydaTextCodec, claim169Codec, pixelPassCodec];
  const mosipSeeds = VECTORS.vectors.filter((v) => v.tags.includes('mosip') && v.input.text).map((v) => v.input.text!);
  const B45 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';
  for (let i = 0; i < Math.ceil(ITERATIONS / 4); i++) {
    const chars = [...mosipSeeds[Math.floor(r() * mosipSeeds.length)]!];
    const ops = 1 + Math.floor(r() * 3);
    for (let k = 0; k < ops; k++) {
      const at = Math.floor(r() * chars.length);
      const op = r();
      if (op < 0.6) chars[at] = B45[Math.floor(r() * 45)]!;
      else if (op < 0.8) chars.splice(at, 1 + Math.floor(r() * 3));
      else chars.splice(at, 0, B45[Math.floor(r() * 45)]!);
    }
    const input = chars.join('');
    const t0 = performance.now();
    try {
      parseFayda(input, { codecs: all });
    } catch (e) {
      assert.fail(`seed ${seed} iteration ${i} threw: ${(e as Error).message}`);
    }
    assert.ok(performance.now() - t0 < MAX_SINGLE_MS, `seed ${seed} iteration ${i} too slow`);
  }
});

test('fuzz: pathological shapes complete in linear time', () => {
  const big = 4096;
  const shapes = [
    ':'.repeat(big),
    ':DLT:'.repeat(big / 5),
    `A:DLT:${':V:'.repeat(1300)}:SIGN:x`,
    `A:DLT:N${':X:'.repeat(1300)}:SIGN:${'a'.repeat(100)}..${'b'.repeat(100)}`,
    `A:DLT:N:V:4:SIGN:${'a'.repeat(3000)}`,
    `A:DLT:N:V:4:SIGN:${'.'.repeat(3000)}`,
    `${'A'.repeat(4000)}:DLT:N:SIGN:`,
    `A:DLT:${'\u0001'.repeat(3000)}:V:4:SIGN:x..y`,
  ];
  for (const s of shapes) {
    const t0 = performance.now();
    parseFayda(s);
    assert.ok(performance.now() - t0 < MAX_SINGLE_MS, `shape of length ${s.length}`);
  }
});
