// Builds wasm/kernels.wasm from csrc/kernels.c with clang (any recent version with the wasm32 target;
// no wasm-ld needed: the object file is itself a module that imports its memory and exports the
// kernels). The result is committed, so installing or building the package never needs clang.
//
//   node scripts/build-wasm.mjs [--check]     --check: fail if the committed file is out of date
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const pkg = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(pkg, 'wasm/kernels.wasm');
const work = mkdtempSync(join(tmpdir(), 'fayda-liveness-wasm-'));
const obj = join(work, 'kernels.o');
const clang = process.env.CLANG ?? 'clang';
const r = spawnSync(clang, ['--target=wasm32', '-O3', '-msimd128', '-nostdlib', '-fno-builtin', '-ffp-contract=off', '-c', join(pkg, 'csrc/kernels.c'), '-o', obj], { encoding: 'utf8' });
if (r.status !== 0) {
  console.error(r.error ? `${clang} not found: install clang with the wasm32 target, or set CLANG` : r.stderr);
  process.exit(1);
}
const bytes = readFileSync(obj);
rmSync(work, { recursive: true, force: true });
const exports = WebAssembly.Module.exports(new WebAssembly.Module(bytes)).map((e) => e.name).sort();
const want = ['activate', 'add', 'dense', 'dw3x3', 'gemm', 'im2col', 'maxpool', 'upsample'];
if (want.some((n) => !exports.includes(n))) {
  console.error(`missing exports: got ${exports}`);
  process.exit(1);
}
const sha = createHash('sha256').update(bytes).digest('hex');
if (process.argv.includes('--check')) {
  const committed = readFileSync(out);
  if (!committed.equals(bytes)) {
    console.error('wasm/kernels.wasm is out of date: run node scripts/build-wasm.mjs');
    process.exit(1);
  }
  console.log(`wasm/kernels.wasm is up to date (sha256 ${sha.slice(0, 12)}…)`);
} else {
  writeFileSync(out, bytes);
  console.log(`wrote wasm/kernels.wasm: ${bytes.length} bytes, sha256 ${sha.slice(0, 12)}…, exports ${exports.join(', ')}`);
}
