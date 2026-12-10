// Marks dist/esm as ESM and dist/cjs as CommonJS so one package can ship both builds, and swaps in the
// CommonJS form of module-url.js (import.meta.url is a syntax error in CommonJS).
import { writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
const dist = process.argv[2] ?? 'dist';
for (const [dir, type] of [['esm', 'module'], ['cjs', 'commonjs']]) {
  if (existsSync(join(dist, dir))) writeFileSync(join(dist, dir, 'package.json'), JSON.stringify({ type }) + '\n');
}
const cjsModuleUrl = join(dist, 'cjs', 'module-url.js');
if (existsSync(cjsModuleUrl)) {
  writeFileSync(
    cjsModuleUrl,
    '"use strict";\nObject.defineProperty(exports, "__esModule", { value: true });\nexports.moduleUrl = require("node:url").pathToFileURL(__filename).href;\n',
  );
}
