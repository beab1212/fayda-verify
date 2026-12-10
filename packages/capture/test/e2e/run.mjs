// End-to-end test of <fayda-capture>: headless Chrome with a fake camera playing synthetic footage.
//
//   node test/e2e/run.mjs [--only <substring>] [--shots <dir>]
//
// It checks the one promise the component makes, from the outside: a photo is handed out only when
// a Fayda QR code was decoded, and that photo decodes again in a different decoder (the Node scanner).
// It also checks that nothing is requested from another origin, the fallbacks (no worker, strict
// Content-Security-Policy, denied camera, upload) and the decoder's integrity check.
//
// Needs Chrome or Chromium (set CHROME_BIN to choose one) and Node 22 or newer. Without a browser the
// test is skipped, not failed. Run `npm run build` at the repository root first.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyFaydaImage } from '@fayda-verify/scan';
import { findChrome, launch } from './cdp.mjs';
import { cardBack, cardFront, footage, FOREIGN_TEXT, PAYLOAD_TAMPERED, PAYLOAD_VALID, TEST_KEY_PEM } from './synthetic.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const pkg = join(here, '..', '..');
const argv = process.argv.slice(2);
const arg = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : null);
const only = arg('--only');
const shots = arg('--shots');
if (shots) mkdirSync(shots, { recursive: true });

const chrome = findChrome();
if (!chrome) {
  console.log('skipped: no Chrome or Chromium found (set CHROME_BIN)');
  process.exit(0);
}
if (typeof WebSocket === 'undefined') {
  console.log('skipped: needs Node 22 or newer');
  process.exit(0);
}
const bundle = join(pkg, 'dist/standalone/fayda-capture.js');
if (!existsSync(bundle)) {
  console.error('dist/standalone/fayda-capture.js is missing: run `npm run build` first');
  process.exit(1);
}

// ---- fixtures ------------------------------------------------------------------------------------

const CARDS = {
  valid: await cardBack(PAYLOAD_VALID),
  tampered: await cardBack(PAYLOAD_TAMPERED),
  foreign: await cardBack(FOREIGN_TEXT, null),
  front: await cardFront(),
};
const work = mkdtempSync(join(tmpdir(), 'fayda-capture-e2e-'));
const footageFiles = new Map();
async function video(card, kind, width, height) {
  const key = `${card}-${kind}-${width}x${height}`;
  if (!footageFiles.has(key)) {
    const file = join(work, `${key}.mjpeg`);
    writeFileSync(file, await footage({ card: CARDS[card], kind, width, height }));
    footageFiles.set(key, file);
  }
  return footageFiles.get(key);
}

// What a site with a strict policy would send. The component needs 'wasm-unsafe-eval' for the decoder
// and blob: images for the review preview; nothing else beyond 'self'.
const STRICT_CSP = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; worker-src 'self'";
const realWasm = readFileSync(createRequire(join(pkg, 'package.json')).resolve('zxing-wasm/reader/zxing_reader.wasm'));
const STATIC = {
  '/page.js': [readFileSync(join(here, 'page.js')), 'text/javascript'],
  '/page.css': [readFileSync(join(here, 'page.css')), 'text/css'],
  '/fayda-capture.js': [readFileSync(bundle), 'text/javascript'],
  '/fayda-capture.worker.js': [readFileSync(join(pkg, 'dist/standalone/fayda-capture.worker.js')), 'text/javascript'],
  '/test-key.pem': [Buffer.from(TEST_KEY_PEM), 'text/plain'],
  '/card-valid.png': [CARDS.valid, 'image/png'],
  '/card-tampered.png': [CARDS.tampered, 'image/png'],
  '/card-foreign.png': [CARDS.foreign, 'image/png'],
  '/card-front.png': [CARDS.front, 'image/png'],
  '/zxing_reader.wasm': [realWasm, 'application/wasm'],
  // One flipped byte: must be refused by the integrity check.
  '/zxing_tampered.wasm': [Buffer.from(realWasm).fill(realWasm[5000] ^ 1, 5000, 5001), 'application/wasm'],
};
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const headers = { 'cache-control': 'no-store' };
  if (url.pathname === '/') {
    if (url.searchParams.has('csp')) headers['content-security-policy'] = STRICT_CSP;
    res.writeHead(200, { ...headers, 'content-type': 'text/html; charset=utf-8' }).end(readFileSync(join(here, 'page.html')));
  } else if (STATIC[url.pathname]) {
    res.writeHead(200, { ...headers, 'content-type': STATIC[url.pathname][1] }).end(STATIC[url.pathname][0]);
  } else {
    res.writeHead(404, headers).end('not found');
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

// ---- helpers -------------------------------------------------------------------------------------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];

/** Runs one scenario in its own browser. A failure is recorded and the run continues. */
async function scenario(name, browser, fn) {
  if (only && !name.includes(only)) return;
  const started = Date.now();
  let page = null;
  try {
    page = await launch({ chrome, scale: 1, ...browser, video: browser.video ? await video(...browser.video) : null });
    await fn(page);
    results.push({ name, ok: true });
    console.log(`✔ ${name} (${((Date.now() - started) / 1000).toFixed(1)} s)`);
  } catch (err) {
    results.push({ name, ok: false });
    console.log(`✖ ${name}\n    ${String(err?.message ?? err).split('\n').join('\n    ')}`);
    if (page && shots) await page.screenshot(join(shots, `FAILED-${name.replace(/\W+/g, '-')}.png`)).catch(() => undefined);
  } finally {
    await page?.close().catch(() => undefined);
  }
}

const open = async (page, query = '') => {
  await page.goto(`${origin}/?${query}`);
  await page.waitFor('window.__ready === true', 15_000, 'the test page to load');
};
const state = (page) => page.evaluate('window.__el.state');
const log = (page) => page.evaluate('window.__log');
const shot = async (page, name) => {
  if (shots) await page.screenshot(join(shots, `${name}.png`));
};

/** Asserts that scanning goes on for `ms` without a capture, and returns the hints seen. */
async function expectNoCapture(page, ms) {
  await page.waitFor(`window.__el.state === 'scanning'`, 15_000, 'scanning to start');
  await sleep(ms);
  const l = await log(page);
  assert.equal(await state(page), 'scanning', 'still scanning');
  assert.equal(l.captures, 0, 'no capture event');
  assert.equal(await page.evaluate('window.__capture === undefined'), true, 'no capture detail');
  assert.ok(!l.states.includes('review') && !l.states.includes('done'), `never left scanning: ${l.states}`);
  return l.hints;
}

/** Decodes the captured image again with the Node scanner: a different decoder pipeline. */
async function reverify(info, expectValid = true) {
  const r = await verifyFaydaImage(Buffer.from(info.imageBase64, 'base64'), { publicKeys: TEST_KEY_PEM, useBundledKeys: false });
  assert.equal(r.error, null, `the captured image must decode again in Node (got ${r.error?.code})`);
  assert.equal(r.document, 'fayda');
  assert.equal(r.signature.signatureValid, expectValid);
  return r;
}

function expectSameOrigin(page) {
  const foreign = page.requests.filter((u) => !u.startsWith(origin) && !u.startsWith('blob:') && !u.startsWith('data:') && u !== 'about:blank');
  assert.deepEqual(foreign, [], 'requests to other origins');
}

const PHONE = { width: 390, height: 844, scale: 2 };
const DESKTOP = { width: 1280, height: 720 };

// ---- scenarios -----------------------------------------------------------------------------------

await scenario('phone: card approaches, is captured after the QR decodes, image re-verifies in Node', { ...PHONE, video: ['valid', 'approach', 1080, 1920] }, async (page) => {
  await open(page, 'key=1&mode=light');
  await page.waitFor(`window.__el.state === 'scanning'`, 15_000, 'scanning to start');
  assert.equal(await page.evaluate('window.__el.decoderMode'), 'worker', 'decoding runs in the worker');
  await shot(page, '02-scanning');
  await page.waitFor(`window.__el.state === 'review'`, 30_000, 'the photo to be taken');
  let l = await log(page);
  assert.deepEqual(l.states, ['starting', 'scanning', 'review']);
  assert.equal(l.captures, 0, 'nothing is handed out before the user confirms');
  assert.ok(l.hints.includes('searching'), `searched first: ${l.hints}`);
  assert.ok(l.hints.includes('hold-steady'), `asked to hold steady: ${l.hints}`);
  assert.equal(await page.evaluate(`window.__el.shadowRoot.querySelector('video').srcObject`), null, 'the camera is released once the photo is taken');
  assert.equal(await page.evaluate(`window.__el.shadowRoot.querySelector('.check-signature').dataset.ok`), 'true');
  await sleep(1100);
  await shot(page, '04-review');
  assert.equal(await page.evaluate(`window.__click('confirm')`), true);
  await page.waitFor('window.__log.captures === 1', 5000, 'the capture event');
  assert.equal(await state(page), 'done');
  const info = await page.evaluate('window.__captureInfo()');
  assert.equal(info.type, 'image/jpeg');
  assert.equal(info.source, 'camera');
  assert.deepEqual([info.width, info.height], [1080, 1920], 'the full camera frame');
  assert.equal(info.payload, PAYLOAD_VALID, 'the QR content, byte for byte');
  assert.equal(info.signatureValid, true);
  for (const p of info.qr) assert.ok(p.x >= 0 && p.x <= info.width && p.y >= 0 && p.y <= info.height, 'QR corners lie inside the image');
  const r = await reverify(info);
  assert.equal(r.fields.fan, '9000000000000001');
  expectSameOrigin(page);
  assert.deepEqual(page.consoleErrors, []);
  console.log(`    hints: ${l.hints.join(' → ')}; image ${info.width}×${info.height}, ${(info.size / 1024).toFixed(0)} kB`);
  await sleep(900); // the shield's entrance
  await shot(page, '06-done');
});

await scenario('phone: hold-still ring and step progress advance; Escape cancels', { ...PHONE, video: ['valid', 'steady', 1080, 1920] }, async (page) => {
  await open(page, 'key=1&holdMs=4000&closable=1&mode=light');
  await page.waitFor(`window.__el.hint === 'hold-steady'`, 15_000, 'the hold-steady hint');
  const vars = () => page.evaluate(`(() => { const s = getComputedStyle(window.__el.shadowRoot.querySelector('.root')); return [Number(s.getPropertyValue('--_hold')), Number(s.getPropertyValue('--_progress'))]; })()`);
  const [hold1, progress1] = await vars();
  await sleep(1500);
  const [hold2, progress2] = await vars();
  assert.ok(hold2 > hold1 && progress2 > progress1, `the ring (${hold1} -> ${hold2}) and the bar (${progress1} -> ${progress2}) advance while holding still`);
  assert.equal(await page.evaluate(`window.__el.shadowRoot.querySelector('.shutter').disabled`), true, 'no manual shutter: it captures by itself');
  await shot(page, '03-hold-steady');
  await page.evaluate(`window.__el.shadowRoot.querySelector('[data-act=cancel]').focus()`);
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await page.waitFor(`window.__log.cancels === 1`, 3000, 'the cancel event');
  assert.equal(await state(page), 'idle');
  assert.equal((await log(page)).captures, 0);
});

await scenario('a QR code that is not a Fayda credential is never captured', { ...DESKTOP, video: ['foreign', 'steady', 1280, 720] }, async (page) => {
  await open(page, 'key=1');
  const hints = await expectNoCapture(page, 5000);
  assert.ok(hints.includes('not-fayda'), `told the user why: ${hints}`);
  await shot(page, '08-not-fayda-desktop');
});

await scenario('the side of the card without a QR code is never captured', { ...DESKTOP, video: ['front', 'steady', 1280, 720] }, async (page) => {
  await open(page, 'key=1');
  const hints = await expectNoCapture(page, 5500);
  assert.deepEqual([...new Set(hints)], ['searching', 'show-qr-side'], 'only searching hints');
});

await scenario('an empty picture is never captured', { ...DESKTOP, video: ['front', 'empty', 1280, 720] }, async (page) => {
  await open(page, '');
  await expectNoCapture(page, 3000);
});

await scenario('require-valid-signature: a tampered card is refused', { ...DESKTOP, video: ['tampered', 'steady', 1280, 720] }, async (page) => {
  await open(page, 'key=1&requireValid=1');
  const hints = await expectNoCapture(page, 5000);
  assert.ok(hints.includes('signature-invalid'), `told the user why: ${hints}`);
});

await scenario('without require-valid-signature a tampered card is captured and reported as not valid', { ...DESKTOP, video: ['tampered', 'steady', 1280, 720] }, async (page) => {
  await open(page, 'key=1');
  await page.waitFor(`window.__el.state === 'review'`, 20_000, 'the photo to be taken');
  assert.equal(await page.evaluate(`window.__el.shadowRoot.querySelector('.check-signature').dataset.ok`), 'false', 'the review step warns');
  await sleep(900);
  await shot(page, '09-review-not-valid-desktop');
  await page.evaluate(`window.__click('confirm')`);
  await page.waitFor('window.__log.captures === 1', 5000, 'the capture event');
  const info = await page.evaluate('window.__captureInfo()');
  assert.equal(info.signatureValid, false);
  assert.equal(info.reason, 'INVALID_SIGNATURE');
  await reverify(info, false);
});

await scenario('retake discards the photo and scans again', { ...DESKTOP, video: ['valid', 'steady', 1280, 720] }, async (page) => {
  await open(page, 'key=1');
  await page.waitFor(`window.__el.state === 'review'`, 20_000, 'the photo to be taken');
  await page.evaluate(`window.__click('retake')`);
  await page.waitFor(`window.__log.states.filter((s) => s === 'review').length === 2`, 20_000, 'a second photo');
  assert.equal((await log(page)).captures, 0);
  await page.evaluate(`window.__click('confirm')`);
  await page.waitFor('window.__log.captures === 1', 5000, 'the capture event');
  await reverify(await page.evaluate('window.__captureInfo()'));
});

await scenario('no-review delivers the capture at once; crop=visible crops to what was on screen', { width: 1280, height: 640, video: ['valid', 'steady', 1280, 720] }, async (page) => {
  await open(page, 'key=1&noReview=1&crop=visible');
  await page.waitFor(`window.__el.state === 'scanning'`, 15_000, 'scanning to start');
  // The camera box decides what is visible of the 1280×720 frame.
  const [sw, sh] = await page.evaluate(`[window.__el.shadowRoot.querySelector('.stage').clientWidth, window.__el.shadowRoot.querySelector('.stage').clientHeight]`);
  await page.waitFor('window.__log.captures === 1', 20_000, 'the capture event');
  assert.deepEqual((await log(page)).states, ['starting', 'scanning', 'done']);
  const info = await page.evaluate('window.__captureInfo()');
  const fit = Math.min(1280 / sw, 720 / sh);
  assert.ok(info.width < 1280 || info.height < 720, `cropped: ${info.width}×${info.height}`);
  assert.ok(Math.abs(info.width - sw * fit) <= 2 && Math.abs(info.height - sh * fit) <= 2, `${info.width}×${info.height} matches the ${sw}×${sh} camera window`);
  for (const p of info.qr) assert.ok(p.x >= 0 && p.x <= info.width && p.y >= 0 && p.y <= info.height, 'QR corners were moved with the crop');
  await reverify(info);
});

await scenario('a QR code outside the visible part of the picture is not captured', { width: 620, height: 720, video: ['valid', 'aside', 1280, 720] }, async (page) => {
  // The camera box shows only the middle of the 1280×720 frame; the card's QR code lies to the right of it.
  await open(page, 'key=1');
  const hints = await expectNoCapture(page, 4000);
  assert.ok(hints.includes('keep-in-frame'), `told the user why: ${hints}`);
});

await scenario('captureFaydaCard(): resolves with the capture; Escape resolves with null', { ...DESKTOP, video: ['valid', 'steady', 1280, 720] }, async (page) => {
  await open(page, 'key=1&modal=1');
  await page.waitFor(`window.__el.state === 'review'`, 20_000, 'the photo to be taken');
  assert.equal(await page.evaluate(`document.querySelector('dialog').open`), true);
  await page.evaluate(`window.__click('confirm')`);
  await page.waitFor(`window.__el.state === 'done'`, 5000, 'the success screen');
  assert.equal(await page.evaluate(`window.__modal`), 'open', 'the dialog stays for the success screen');
  await page.evaluate(`window.__click('done')`);
  await page.waitFor(`window.__modal === 'captured'`, 5000, 'the promise to resolve');
  assert.equal(await page.evaluate(`document.querySelector('dialog')`), null, 'the dialog is removed');
  await reverify(await page.evaluate('window.__captureInfo()'));

  await open(page, 'key=1&modal=1&holdMs=5000');
  await page.waitFor(`window.__el.state === 'scanning'`, 15_000, 'scanning to start');
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await page.waitFor(`window.__modal === 'cancelled'`, 5000, 'the promise to resolve with null');
  assert.equal(await page.evaluate(`document.querySelector('dialog')`), null);
});

await scenario('worker cannot be created: decoding falls back to the main thread', { ...DESKTOP, video: ['valid', 'steady', 1280, 720] }, async (page) => {
  await open(page, 'key=1&noReview=1&holdMs=1500&workerUrl=/no-such-worker.js');
  await page.waitFor(`window.__el.state === 'scanning'`, 20_000, 'scanning to start');
  assert.equal(await page.evaluate('window.__el.decoderMode'), 'main');
  await page.waitFor('window.__log.captures === 1', 20_000, 'the capture event');
  await reverify(await page.evaluate('window.__captureInfo()'));
});

await scenario('strict Content-Security-Policy: works on the main thread, and in a worker via workerUrl', { ...DESKTOP, video: ['valid', 'steady', 1280, 720] }, async (page) => {
  await open(page, 'csp=1&key=1&noReview=1&holdMs=1500');
  await page.waitFor(`window.__el.state === 'scanning'`, 20_000, 'scanning to start');
  assert.equal(await page.evaluate('window.__el.decoderMode'), 'main', 'blob: workers are forbidden, so the main thread decodes');
  assert.ok(await page.evaluate(`getComputedStyle(window.__el.shadowRoot.querySelector('.root')).position === 'absolute'`), 'styles apply under style-src self');
  await page.waitFor('window.__log.captures === 1', 20_000, 'the capture event');
  await reverify(await page.evaluate('window.__captureInfo()'));

  await open(page, 'csp=1&key=1&holdMs=1500&workerUrl=/fayda-capture.worker.js');
  await page.waitFor(`window.__el.state === 'scanning'`, 20_000, 'scanning to start');
  assert.equal(await page.evaluate('window.__el.decoderMode'), 'worker');
  await page.waitFor(`window.__el.state === 'review'`, 20_000, 'the photo to be taken');
  await sleep(600);
  assert.ok(await page.evaluate(`window.__el.shadowRoot.querySelector('.still').naturalWidth > 0`), 'the review preview loads under img-src blob:');
  expectSameOrigin(page);
});

await scenario('decoder integrity: a modified WebAssembly file is refused, the genuine one accepted', { ...DESKTOP, video: ['valid', 'steady', 1280, 720] }, async (page) => {
  await open(page, 'key=1&wasmUrl=/zxing_tampered.wasm');
  await page.waitFor(`window.__el.state === 'error'`, 20_000, 'the error state');
  const l = await log(page);
  assert.equal(l.errors[0].code, 'ENGINE_FAILED');
  assert.match(l.errors[0].message, /checksum/);
  assert.equal(l.captures, 0);
  await shot(page, '10-error-engine-desktop');

  await open(page, 'key=1&noReview=1&wasmUrl=/zxing_reader.wasm');
  await page.waitFor('window.__log.captures === 1', 20_000, 'the capture event');
});

await scenario('camera refused: error sheet, then upload with the same QR rule', { ...PHONE, camera: 'denied' }, async (page) => {
  await page.setPermission(origin, 'camera', 'denied').catch(() => page.setPermission(origin, 'videoCapture', 'denied'));
  await open(page, 'key=1');
  await page.waitFor(`window.__el.state === 'error'`, 20_000, 'the error state');
  assert.equal((await log(page)).errors[0].code, 'CAMERA_DENIED');
  await sleep(700);
  await shot(page, '05-camera-denied');

  const upload = (file, type) => page.evaluate(`fetch('${file}').then((r) => r.blob()).then((b) => window.__el.captureFromFile(new Blob([b], { type: '${type}' })))`);
  await upload('/card-front.png', 'image/png');
  assert.equal(await state(page), 'error');
  assert.equal((await log(page)).errors.at(-1).code, 'NO_QR_IN_PHOTO', 'a photo without a QR code is refused');
  await upload('/card-foreign.png', 'image/png');
  assert.equal((await log(page)).errors.at(-1).code, 'NO_QR_IN_PHOTO', 'a photo with some other QR code is refused');
  await upload('/test-key.pem', 'image/png');
  assert.equal((await log(page)).errors.at(-1).code, 'PHOTO_UNREADABLE');
  assert.equal((await log(page)).captures, 0);

  await upload('/card-valid.png', 'image/png');
  assert.equal(await state(page), 'review');
  await page.evaluate(`window.__click('confirm')`);
  await page.waitFor('window.__log.captures === 1', 5000, 'the capture event');
  const info = await page.evaluate('window.__captureInfo()');
  assert.equal(info.source, 'upload');
  assert.equal(info.type, 'image/png', 'the uploaded file is handed out unchanged');
  assert.equal(info.payload, PAYLOAD_VALID);
  await reverify(info);

  await open(page, 'key=1&requireValid=1&manual=1');
  await page.evaluate(`fetch('/card-tampered.png').then((r) => r.blob()).then((b) => window.__el.captureFromFile(b))`);
  assert.equal((await log(page)).errors.at(-1).code, 'SIGNATURE_INVALID');
  assert.equal((await log(page)).captures, 0);
});

await scenario('start screen: English, Amharic, dark mode and a brand theme', { ...PHONE }, async (page) => {
  await open(page, 'manual=1&mode=light');
  assert.equal(await state(page), 'idle');
  assert.equal(await page.evaluate(`getComputedStyle(window.__el.shadowRoot.querySelector('.root')).backgroundColor`), 'rgb(255, 255, 255)', 'light mode');
  assert.equal(await page.evaluate('window.__el.getAttribute("aria-label")'), 'Fayda ID card scanner');
  await sleep(500);
  await shot(page, '01-start');
  await open(page, 'manual=1&lang=am&mode=dark');
  assert.equal(await page.evaluate('window.__el.getAttribute("aria-label")'), 'የፋይዳ መታወቂያ ካርድ መቃኛ');
  assert.equal(await page.evaluate(`getComputedStyle(window.__el.shadowRoot.querySelector('.root')).backgroundColor`), 'rgb(0, 0, 0)', 'dark mode');
  await sleep(500);
  await shot(page, '11-start-amharic-dark');
  // Only the accent is given: text on it is chosen for contrast (white on dark green, black on amber).
  await open(page, 'manual=1&accent=%230a7c55&radius=24&buttonRadius=999');
  const onGreen = `getComputedStyle(window.__el.shadowRoot.querySelector('.btn.primary'))`;
  assert.equal(await page.evaluate(`${onGreen}.backgroundColor`), 'rgb(10, 124, 85)');
  assert.equal(await page.evaluate(`${onGreen}.color`), 'rgb(255, 255, 255)');
  assert.equal(await page.evaluate(`${onGreen}.borderTopLeftRadius`), '999px');
  await sleep(500);
  await shot(page, '12-start-brand-green');
  await open(page, 'manual=1&accent=%23ffc24a');
  assert.equal(await page.evaluate(`${onGreen}.color`), 'rgb(0, 0, 0)', 'black text on amber');
  // CSS custom properties work as well as the theme property.
  await page.evaluate(`window.__el.style.setProperty('--fayda-accent', 'rgb(37, 99, 235)'); window.__el.refreshTheme()`);
  await sleep(400); // the button's colour transition
  assert.equal(await page.evaluate(`${onGreen}.backgroundColor`), 'rgb(37, 99, 235)');
  assert.equal(await page.evaluate(`${onGreen}.color`), 'rgb(255, 255, 255)');
  // A bad value is refused with the member named, and the old theme stays.
  const refused = await page.evaluate(`(() => { try { window.__el.theme = { accent: 'red; x' }; return 'accepted'; } catch (e) { return e.name + ': ' + e.message; } })()`);
  assert.match(refused, /^ThemeError: theme\.accent/);
  assert.deepEqual(page.requests.filter((u) => !u.startsWith(origin)), [], 'idle makes no request at all beyond the page');
});

await scenario('wide layout: a centred column, dark brand theme while scanning', { width: 1280, height: 720, video: ['valid', 'steady', 1280, 720] }, async (page) => {
  await open(page, 'key=1&holdMs=60000&mode=dark&accent=%2334d399');
  await page.waitFor(`window.__el.hint === 'hold-steady'`, 15_000, 'the hold-steady hint');
  // The description sits above the camera box, fully on screen, and does not overlap it.
  const [text, frame] = await page.evaluate(`[window.__el.shadowRoot.querySelector('.desc'), window.__el.shadowRoot.querySelector('.stage')].map((e) => { const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; })`);
  assert.ok(text.top >= 0 && text.bottom <= frame.top, `instructions ${JSON.stringify(text)} above the frame ${JSON.stringify(frame)}`);
  await sleep(1200);
  await shot(page, '13-wide-dark-scanning');
});

await scenario('colours: every themed colour reaches the screen, in both modes, from the property or from page CSS', { ...PHONE }, async (page) => {
  await open(page, 'manual=1&mode=light');
  const css = (selector, property) => page.evaluate(`getComputedStyle(window.__el.shadowRoot.querySelector(${JSON.stringify(selector)})).${property}`);
  const settle = () => sleep(400); // colour transitions

  await page.evaluate(`window.__el.theme = { mode: 'light', accent: '#0a7c55', progress: '#0a7c55', surface: '#eef6f2', text: '#0b2a20', background: '#fbfffd',
    frame: '#0a7c55', card: 'linear-gradient(135deg, #0a7c55, #064d35)', buttonRadius: 999 }`);
  await settle();
  assert.equal(await css('.btn.primary', 'backgroundColor'), 'rgb(10, 124, 85)', 'button');
  assert.equal(await css('.btn.primary', 'color'), 'rgb(255, 255, 255)', 'white text on dark green, chosen automatically');
  assert.equal(await css('.btn.primary', 'borderTopLeftRadius'), '999px');
  assert.equal(await css('.progress i', 'backgroundColor'), 'rgb(10, 124, 85)', 'progress bar');
  assert.equal(await css('.stage', 'backgroundColor'), 'rgb(238, 246, 242)', 'camera box');
  assert.equal(await css('.root', 'backgroundColor'), 'rgb(251, 255, 253)', 'background');
  assert.equal(await css('.nav h1', 'color'), 'rgb(11, 42, 32)', 'title');
  assert.equal(await css('.art .brackets path', 'stroke'), 'rgb(10, 124, 85)', 'brackets');
  assert.match(await css('.art .card', 'backgroundImage'), /linear-gradient\(135deg, rgb\(10, 124, 85\), rgb\(6, 77, 53\)\)/, 'sample card');
  assert.equal(await css('.shutter', 'color'), 'rgb(255, 255, 255)', 'white symbol on the dark shutter derived from the accent');
  await shot(page, '14-theme-green');

  // A light shutter gets a black symbol, by itself.
  await page.evaluate(`window.__el.theme = { mode: 'light', shutter: '#f4f4f4' }`);
  await settle();
  assert.equal(await css('.shutter', 'backgroundColor'), 'rgb(244, 244, 244)');
  assert.equal(await css('.shutter', 'color'), 'rgb(0, 0, 0)', 'black symbol on a light shutter');

  // A theme without `mode` follows the system again.
  await page.evaluate(`window.__el.theme = { accent: '#0a7c55' }`);
  assert.equal(await page.evaluate(`window.__el.getAttribute('theme')`), null);

  // Separate dark-mode colours, and the automatic text colour follows the mode.
  await page.evaluate(`window.__el.theme = { mode: 'dark', accent: '#4c0082', dark: { accent: '#c4a7ff', background: '#0b0613' } }`);
  await settle();
  assert.equal(await css('.btn.primary', 'backgroundColor'), 'rgb(196, 167, 255)', 'dark-mode accent');
  assert.equal(await css('.btn.primary', 'color'), 'rgb(0, 0, 0)', 'black text on light purple');
  assert.equal(await css('.root', 'backgroundColor'), 'rgb(11, 6, 19)', 'dark-mode background');
  await shot(page, '15-theme-dark-overrides');
  await page.evaluate(`window.__el.setAttribute('theme', 'light')`);
  await settle();
  assert.equal(await css('.btn.primary', 'backgroundColor'), 'rgb(76, 0, 130)', 'the shared accent in light mode');
  assert.equal(await css('.btn.primary', 'color'), 'rgb(255, 255, 255)', 'white text on deep purple');

  // Page CSS alone, with no call into the element: an inline custom property on <html>...
  await page.evaluate(`window.__el.theme = undefined; document.documentElement.style.setProperty('--fayda-accent', '#ffd400')`);
  await settle();
  assert.equal(await css('.btn.primary', 'backgroundColor'), 'rgb(255, 212, 0)');
  assert.equal(await css('.btn.primary', 'color'), 'rgb(0, 0, 0)', 'black text on yellow, recomputed without refreshTheme()');
  // ...and a theme switch by class name.
  await page.evaluate(`document.head.append(Object.assign(document.createElement('style'), { textContent: '.brand-b fayda-capture { --fayda-accent: #1d4ed8 }' }));
    document.documentElement.style.removeProperty('--fayda-accent'); document.documentElement.classList.add('brand-b')`);
  await settle();
  assert.equal(await css('.btn.primary', 'backgroundColor'), 'rgb(29, 78, 216)');
  assert.equal(await css('.btn.primary', 'color'), 'rgb(255, 255, 255)', 'white text on blue');
});

await scenario('colours: changing the theme while scanning recolours the brackets, the ring and the QR tint at once', { ...PHONE, video: ['valid', 'steady', 1080, 1920] }, async (page) => {
  await open(page, 'key=1&holdMs=60000&mode=light');
  await page.waitFor(`window.__el.hint === 'hold-steady'`, 15_000, 'the hold-steady hint');
  await page.evaluate(`window.__el.theme = { mode: 'light', highlight: 'rgb(255, 0, 255)', accent: '#ff6a00' }`);
  await sleep(600);
  const css = (selector, property) => page.evaluate(`getComputedStyle(window.__el.shadowRoot.querySelector(${JSON.stringify(selector)})).${property}`);
  assert.equal(await css('.frame .corners', 'stroke'), 'rgb(255, 0, 255)', 'brackets around a detected code');
  assert.equal(await css('.shutter .ring .fill', 'stroke'), 'rgb(255, 106, 0)', 'hold-still ring');
  const magenta = await page.evaluate(`(() => {
    const c = window.__el.shadowRoot.querySelector('.overlay');
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] > 200 && d[i + 1] < 80 && d[i + 2] > 200 && d[i + 3] > 150) n++;
    return n;
  })()`);
  assert.ok(magenta > 100, `the QR outline on the camera picture is drawn in the new colour (${magenta} pixels)`);
  await shot(page, '16-live-recolour');
});

// ---- summary -------------------------------------------------------------------------------------

server.close();
rmSync(work, { recursive: true, force: true });
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
process.exit(failed.length === 0 ? 0 : 1);
