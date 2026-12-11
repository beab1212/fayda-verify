// Runs every compiled *.test.js under a directory with the built-in node:test runner.
// Passes an explicit file list, so it does not depend on shell or `node --test` glob expansion.
//   run-tests.mjs <dir> [--coverage] [--only <substring>] [--env KEY=VALUE]
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const args = process.argv.slice(2);
const dir = args[0];
const coverage = args.includes('--coverage');
const onlyIdx = args.indexOf('--only');
const only = onlyIdx >= 0 ? args[onlyIdx + 1] : null;
const env = { ...process.env };
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--env') {
    const [k, ...v] = args[i + 1].split('=');
    env[k] = v.join('=');
  }
}

function walk(d) {
  const out = [];
  for (const name of readdirSync(d)) {
    const p = join(d, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (name.endsWith('.test.js')) out.push(p);
  }
  return out;
}

const files = walk(dir).filter((f) => (only ? f.includes(only) : true)).sort();
if (files.length === 0) {
  console.error(`no test files found under ${dir}`);
  process.exit(1);
}
const nodeArgs = ['--test', '--test-reporter=spec'];
if (coverage) {
  nodeArgs.push(
    '--experimental-test-coverage',
    '--test-coverage-include=.test-build/src/**',
    '--test-coverage-exclude=.test-build/src/generated/**',
    '--test-coverage-lines=90',
    '--test-coverage-branches=85',
    '--test-coverage-functions=90',
  );
}
const r = spawnSync(process.execPath, [...nodeArgs, ...files], { stdio: 'inherit', env });
process.exit(r.status ?? 1);
