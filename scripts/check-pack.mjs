// Checks the exact file list npm would publish for each package: built code and docs only — never
// tests, test keys, fixtures, vectors, scripts or source maps — and no install-time scripts.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const FORBIDDEN = [/(^|\/)test\//, /\.test\./, /testdata/, /\.pem$/, /fixtures/, /\.map$/, /scripts\//, /\.test-build/, /(^|\/)src\//];
let bad = false;

const NODE_FILES = ['package.json', 'LICENSE', 'README.md', 'dist/esm/index.js', 'dist/cjs/index.js', 'dist/esm/index.d.ts', 'dist/cjs/index.d.ts'];
// The capture package is browser-only: ESM, plus the single-file build. No CommonJS.
const BROWSER_FILES = ['package.json', 'LICENSE', 'README.md', 'dist/esm/index.js', 'dist/esm/index.d.ts', 'dist/esm/define.js', 'dist/standalone/fayda-capture.js', 'dist/standalone/fayda-capture.worker.js'];
// The liveness engine is ESM only (worker threads), and ships its models and WebAssembly kernels.
const LIVENESS_FILES = ['package.json', 'LICENSE', 'README.md', 'dist/esm/index.js', 'dist/esm/index.d.ts', 'dist/esm/worker.js', 'models/README.md', 'models/yunet.onnx', 'models/sface.onnx', 'wasm/kernels.wasm'];
const PACKAGES = [
  ['@fayda-verify/core', 'packages/core', NODE_FILES],
  ['@fayda-verify/scan', 'packages/scan', NODE_FILES],
  ['@fayda-verify/capture', 'packages/capture', BROWSER_FILES],
  ['@fayda-verify/liveness', 'packages/liveness', LIVENESS_FILES],
  ['fayda-verify', 'packages/fayda-verify', NODE_FILES],
];

for (const [ws, dir, required] of PACKAGES) {
  const out = execFileSync(npm, ['pack', '--dry-run', '--json', '-w', ws], { encoding: 'utf8', shell: process.platform === 'win32' });
  const files = JSON.parse(out)[0].files.map((f) => f.path);
  for (const f of files) {
    if (FORBIDDEN.some((re) => re.test(f))) {
      console.error(`${ws}: must not publish ${f}`);
      bad = true;
    }
  }
  for (const need of required) {
    if (!files.includes(need)) {
      console.error(`${ws}: missing ${need}`);
      bad = true;
    }
  }
  const pkg = JSON.parse(readFileSync(`${dir}/package.json`, 'utf8'));
  for (const s of ['preinstall', 'install', 'postinstall', 'prepare']) {
    if (pkg.scripts?.[s]) {
      console.error(`${ws}: has a ${s} script`);
      bad = true;
    }
  }
  console.log(`${ws}: ${files.length} files`);
}
process.exit(bad ? 1 : 0);
