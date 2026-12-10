// Fails unless the release tag (vX.Y.Z) equals the version of every published package.
import { readFileSync } from 'node:fs';
const tag = process.argv[2] ?? '';
const want = tag.replace(/^v/, '');
let bad = false;
for (const dir of ['packages/core', 'packages/scan', 'packages/capture', 'packages/fayda-verify']) {
  const v = JSON.parse(readFileSync(`${dir}/package.json`, 'utf8')).version;
  if (v !== want) {
    console.error(`${dir} is ${v}, tag is ${tag}`);
    bad = true;
  }
}
process.exit(bad ? 1 : 0);
