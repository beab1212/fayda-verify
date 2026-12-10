// Local demo of <fayda-capture>.
//
//   npm run demo:capture            (at the repository root: builds, then serves)
//   node demo/serve.mjs [--port 5174] [--test-card]
//
// Open http://127.0.0.1:5174 and point the webcam at the QR side of a Fayda card. Browsers allow the
// camera on http://127.0.0.1 without HTTPS.
//
// --test-card also serves a SYNTHETIC card at /test-card (show it on a phone or a second screen and
// hold that up to the webcam) and makes the page trust the repository's TEST key, so the synthetic
// card verifies. Never use that mode for real decisions.
//
// Listens on 127.0.0.1 only and logs nothing. The page shows only redact()ed results.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const port = Number(argv.includes('--port') ? argv[argv.indexOf('--port') + 1] : 5174);
const testCard = argv.includes('--test-card');

const files = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/demo.js': ['demo.js', 'text/javascript'],
  '/fayda-capture.js': ['../dist/standalone/fayda-capture.js', 'text/javascript'],
};
const body = {};
for (const [route, [file, type]] of Object.entries(files)) body[route] = [readFileSync(join(here, file)), type];
if (testCard) {
  const synthetic = await import('../test/e2e/synthetic.mjs');
  body['/test-card'] = [await synthetic.cardBack(), 'image/png'];
  body['/test-key.pem'] = [Buffer.from(synthetic.TEST_KEY_PEM), 'text/plain'];
}

createServer((req, res) => {
  const route = new URL(req.url, 'http://x').pathname;
  const hit = body[route];
  const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
  if (!hit) return res.writeHead(404, headers).end('not found');
  res.writeHead(200, { ...headers, 'content-type': hit[1] }).end(hit[0]);
}).listen(port, '127.0.0.1', () => {
  console.log(`fayda-capture demo on http://127.0.0.1:${port}`);
  if (testCard) console.log(`synthetic test card on http://127.0.0.1:${port}/test-card (TEST key trusted)`);
});
