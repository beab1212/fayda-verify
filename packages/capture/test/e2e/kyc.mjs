// End-to-end test of <fayda-kyc> and startFaydaKyc(): headless Chrome with a fake camera playing the
// synthetic card, against a real FaydaKyc (fayda-verify) whose face engine follows a script instead of
// looking at faces. It checks the flow from the outside: consent, the card scan, the face check, the
// decision as the server makes it, retries, resuming, and that nothing leaves the origin under a
// strict Content-Security-Policy.
//
//   node test/e2e/kyc.mjs [--only <substring>] [--shots <dir>]
//
// Needs Chrome or Chromium (CHROME_BIN), Node 22 or newer, and both packages built (`npm run build`
// at the repository root); skipped without a browser.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findChrome, launch } from './cdp.mjs';
import { cardBack, footage, PAYLOAD_VALID, TEST_KEY_PEM } from './synthetic.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const pkg = join(here, '..', '..');
const argv = process.argv.slice(2);
const arg = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : null);
const only = arg('--only');
const shots = arg('--shots');
if (shots) mkdirSync(shots, { recursive: true });

const chrome = findChrome();
if (!chrome || typeof WebSocket === 'undefined') {
  console.log('skipped: needs Chrome or Chromium (set CHROME_BIN) and Node 22 or newer');
  process.exit(0);
}
const bundle = join(pkg, 'dist/standalone/fayda-capture.js');
let server;
try {
  server = await import('fayda-verify');
} catch {
  server = null;
}
if (!existsSync(bundle) || server === null) {
  console.error('the builds are missing: run `npm run build` at the repository root first');
  process.exit(1);
}
const { FaydaKyc } = server;
const { faydaKycExpress } = await import('fayda-verify/express');

// ---- fixtures ------------------------------------------------------------------------------------

const work = mkdtempSync(join(tmpdir(), 'fayda-kyc-e2e-'));
const cardVideo = join(work, 'card.mjpeg');
writeFileSync(cardVideo, await footage({ card: await cardBack(PAYLOAD_VALID), kind: 'steady', width: 1280, height: 720 }));

/** A face engine that follows a script: a few frames, then done, live or not, matching or not. */
function scriptedEngine(script) {
  let n = 0;
  const frames = new Map();
  return {
    async card() {
      return { card: 'card-1' };
    },
    async start() {
      const session = `engine-${++n}`;
      frames.set(session, 0);
      return { session, state: 'baseline', step: 0, total: 1, hint: 'NO_FACE' };
    },
    async frame(session) {
      const f = (frames.get(session) ?? 0) + 1;
      frames.set(session, f);
      if (f < 3) return { state: 'baseline', step: 0, total: 1, hint: null, progress: f / 3 };
      if (f < 8) return { state: 'challenge', step: 0, total: 1, hint: null, challenge: { id: 'turn_left' }, progress: (f - 3) / 5, remaining_ms: 6000 };
      return { state: 'done', step: 1, total: 1, hint: null };
    },
    async finish() {
      const live = script.live ?? true;
      return {
        live,
        checks: [{ id: 'completed', ok: live, detail: live ? {} : { reason: 'NO_RETURN' } }],
        challenges: ['turn_left'],
        duration_ms: 3000,
        card_match: { level: script.level ?? 'strong', score: 0.5, reliable: true },
      };
    },
  };
}

// The page as a site with a strict policy would serve it: no inline script or style, nothing from
// another origin. The components need 'wasm-unsafe-eval' (the QR decoder) and blob: images (the photo).
const CSP = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; worker-src 'self'; frame-ancestors 'none'";
const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>fayda-kyc e2e</title><link rel="stylesheet" href="/page.css"><script type="module" src="/page.js"></script></head><body></body></html>`;
const PAGE_CSS = 'html,body{margin:0;height:100%;background:#111}fayda-kyc{width:100%;height:100%;aspect-ratio:auto;min-height:0;border-radius:0}';
const PAGE_JS = `
import { startFaydaKyc } from '/fayda-capture.js';
const q = new URLSearchParams(location.search);
const log = (window.__log = { steps: [], results: [], errors: [], dones: 0, cancels: 0 });
const key = await fetch('/test-key.pem').then((r) => r.text());
const options = {
  endpoint: '/kyc',
  headers: { 'x-csrf': 'token-1' },
  privacyUrl: '/privacy',
  capture: { verifyOptions: { publicKeys: [key], useBundledKeys: true }, workerUrl: '/fayda-capture.worker.js' },
  ...(q.get('mode') ? { theme: { mode: q.get('mode') } } : {}),
  ...(q.get('lang') ? { lang: q.get('lang') } : {}),
};
const listen = (el) => {
  el.addEventListener('fayda-step', (e) => log.steps.push(e.detail.screen));
  el.addEventListener('fayda-kyc', (e) => log.results.push(e.detail.status));
  el.addEventListener('fayda-error', (e) => log.errors.push(e.detail.code));
  el.addEventListener('fayda-done', () => log.dones++);
  el.addEventListener('fayda-cancel', () => log.cancels++);
  // Events of the steps inside must not reach the page.
  for (const t of ['fayda-capture', 'fayda-liveness', 'fayda-state', 'fayda-hint']) el.addEventListener(t, () => log.errors.push('LEAKED ' + t));
};
if (q.has('modal')) {
  window.__modal = 'open';
  startFaydaKyc({ ...options, onStep: (s) => log.steps.push(s) }).then((r) => { window.__modal = r === null ? 'null' : r.status; });
  window.__el = await new Promise((r) => requestAnimationFrame(() => r(document.querySelector('dialog fayda-kyc'))));
  listen(window.__el);
} else {
  const el = document.createElement('fayda-kyc');
  listen(el);
  el.configure(options);
  document.body.append(el);
  window.__el = el;
}
const visible = (root, sel) => [...root.querySelectorAll(sel)].find((x) => x.offsetParent !== null && !x.disabled);
/** The element of the current step inside <fayda-kyc>, or the element itself. */
const inner = (tag) => (tag ? window.__el.shadowRoot.querySelector(tag) : window.__el);
window.__click = (act, tag) => {
  const el = inner(tag);
  const b = el && visible(el.shadowRoot, '[data-act="' + act + '"]');
  if (!b) return false;
  b.click();
  return true;
};
window.__text = (sel, tag) => inner(tag)?.shadowRoot.querySelector(sel)?.textContent ?? null;
window.__consent = () => {
  const box = window.__el.shadowRoot.querySelector('.consent input');
  box.click();
  return box.checked;
};
window.__fan = (value) => {
  const input = window.__el.shadowRoot.querySelector('#fan');
  input.value = value;
  input.dispatchEvent(new Event('input'));
  return input.value;
};
window.__ready = true;
`;

let kyc = null;
let seen = { posts: [] };
const middleware = () => faydaKycExpress(kyc);
const STATIC = {
  '/page.js': [PAGE_JS, 'text/javascript'],
  '/page.css': [PAGE_CSS, 'text/css'],
  '/fayda-capture.js': [readFileSync(bundle), 'text/javascript'],
  '/fayda-capture.worker.js': [readFileSync(join(pkg, 'dist/standalone/fayda-capture.worker.js')), 'text/javascript'],
  '/test-key.pem': [TEST_KEY_PEM, 'text/plain'],
};
const http = createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const headers = { 'cache-control': 'no-store', 'content-security-policy': CSP, 'x-content-type-options': 'nosniff' };
  if (url.pathname === '/') return res.writeHead(200, { ...headers, 'content-type': 'text/html; charset=utf-8' }).end(PAGE);
  if (STATIC[url.pathname]) return res.writeHead(200, { ...headers, 'content-type': STATIC[url.pathname][1] }).end(STATIC[url.pathname][0]);
  if (url.pathname.startsWith('/kyc/')) {
    if (req.method === 'POST') seen.posts.push({ path: url.pathname, kyc: req.headers['x-fayda-kyc'], csrf: req.headers['x-csrf'] });
    req.url = url.pathname.slice(4) + url.search; // as mounted at /kyc
    return middleware()(req, res, () => res.writeHead(404).end());
  }
  res.writeHead(404, headers).end('not found');
});
await new Promise((resolve) => http.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${http.address().port}`;

// ---- helpers -------------------------------------------------------------------------------------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const PHONE = { width: 390, height: 844, scale: 2 };

async function scenario(name, options, script, fn) {
  if (only && !name.includes(only)) return;
  kyc = new FaydaKyc({ ...options, card: { verify: { publicKeys: [TEST_KEY_PEM] }, ...(options.card ?? {}) }, liveness: { engine: scriptedEngine(script), ...(options.liveness ?? {}) } });
  seen = { posts: [] };
  const started = Date.now();
  let page = null;
  try {
    page = await launch({ chrome, ...PHONE, video: cardVideo });
    await fn(page);
    const foreign = page.requests.filter((u) => !u.startsWith(origin) && !/^(blob|data|about):/.test(u));
    assert.deepEqual(foreign, [], 'requests to other origins');
    assert.deepEqual(page.consoleErrors, [], 'console errors');
    assert.ok(!(await log(page)).errors.some((e) => e.startsWith('LEAKED')), 'events of the inner steps reached the page');
    for (const p of seen.posts) {
      assert.equal(p.kyc, '1', `${p.path} carries x-fayda-kyc`);
      assert.equal(p.csrf, 'token-1', `${p.path} carries the page's headers`);
    }
    results.push(true);
    console.log(`✔ ${name} (${((Date.now() - started) / 1000).toFixed(1)} s)`);
  } catch (err) {
    results.push(false);
    console.log(`✖ ${name}\n    ${String(err?.message ?? err).split('\n').join('\n    ')}`);
    if (page && shots) await page.screenshot(join(shots, `FAILED-kyc-${name.replace(/\W+/g, '-')}.png`)).catch(() => undefined);
  } finally {
    await page?.close().catch(() => undefined);
  }
}

const open = async (page, query = '') => {
  await page.goto(`${origin}/?${query}`);
  await page.waitFor('window.__ready === true', 15_000, 'the test page');
};
const log = (page) => page.evaluate('window.__log');
const screen = (page) => page.evaluate('window.__el.screen');
const shot = async (page, name) => {
  if (shots) {
    await sleep(600);
    await page.screenshot(join(shots, `${name}.png`));
  }
};

/** Consent, then Start. */
async function begin(page) {
  await page.waitFor(`window.__el.screen === 'intro'`, 15_000, 'the intro');
  assert.equal(await page.evaluate(`window.__el.shadowRoot.querySelector('.btn[data-act=next]').disabled`), true, 'Start waits for consent');
  assert.equal(await page.evaluate('window.__consent()'), true);
  assert.equal(await page.evaluate(`window.__click('next')`), true, 'Start');
}

/** The card scan: the camera reads the card, the photo is confirmed and sent. */
async function scanCard(page) {
  await page.waitFor(`window.__el.screen === 'card'`, 15_000, 'the card scan');
  await page.waitFor(`window.__click('start', 'fayda-capture')`, 10_000, 'the camera button');
  await page.waitFor(`window.__el.shadowRoot.querySelector('fayda-capture')?.state === 'review'`, 30_000, 'the photo, taken by itself');
  assert.equal(await page.evaluate(`window.__click('confirm', 'fayda-capture')`), true, 'Use Photo');
}

/** The face check: Start, then the scripted engine's frames until it ends. */
async function faceCheck(page) {
  await page.waitFor(`window.__el.screen === 'face'`, 30_000, 'the face check');
  await page.waitFor(`window.__click('start', 'fayda-liveness')`, 10_000, 'the face check’s start button');
}

// ---- scenarios -----------------------------------------------------------------------------------

await scenario('approved: consent, the card, the face, the decision, Done', {}, {}, async (page) => {
  await open(page, 'mode=light');
  await page.waitFor(`window.__el.screen === 'intro'`, 15_000, 'the intro');
  assert.equal(await page.evaluate(`window.__text('.lead-title')`), 'Let’s verify your identity');
  assert.equal(await page.evaluate(`window.__el.shadowRoot.querySelector('.privacy').getAttribute('href')`), '/privacy');
  await shot(page, 'kyc-intro-light');
  await begin(page);
  await scanCard(page);
  await faceCheck(page);
  await page.waitFor(`window.__el.screen === 'result'`, 30_000, 'the decision');
  assert.equal(await page.evaluate(`window.__text('.done-title')`), 'You’re Verified!');
  assert.equal(await page.evaluate(`window.__el.shadowRoot.querySelector('fayda-liveness')`), null, 'the face check is gone, its camera with it');
  await shot(page, 'kyc-approved-light');
  const l = await log(page);
  assert.deepEqual(l.steps, ['intro', 'card', 'face', 'result']);
  assert.deepEqual(l.results, ['approved']);
  assert.deepEqual(seen.posts.map((p) => p.path.replace(/^\/kyc/, '')).filter((p) => p !== '/liveness/frame'), ['/application', '/card', '/liveness/start', '/liveness/finish']);
  const [app] = await kyc.list();
  assert.equal(app.status, 'approved');
  assert.equal(app.person.fan, '9000000000000001');
  assert.equal(await page.evaluate(`window.__click('next')`), true, 'Done');
  await page.waitFor('window.__log.dones === 1', 3000, 'fayda-done');
});

await scenario('a face that does not match: review, and the page never says why', {}, { level: 'none' }, async (page) => {
  await open(page, 'mode=dark');
  await begin(page);
  await scanCard(page);
  await faceCheck(page);
  await page.waitFor(`window.__el.screen === 'result'`, 30_000, 'the decision');
  assert.equal(await page.evaluate(`window.__text('.done-title')`), 'We’re Reviewing Your Details');
  const all = await page.evaluate(`window.__el.shadowRoot.textContent + JSON.stringify(window.__el.application)`);
  assert.ok(!/match|FACE_MISMATCH/i.test(all), 'nothing about the match');
  await shot(page, 'kyc-review-dark');
  assert.equal((await kyc.list())[0].decision.code, 'FACE_MISMATCH', 'the reviewer sees why');
});

await scenario('the wrong card: guidance, tries left, and Try again scans again', { card: { askFan: true } }, {}, async (page) => {
  await open(page, 'mode=light');
  await page.waitFor(`window.__el.screen === 'intro'`, 15_000, 'the intro');
  assert.equal(await page.evaluate(`window.__fan('11112222333344449')`), '1111 2222 3333 4444', 'grouped, 16 digits at most');
  await page.evaluate('window.__fan("1234")');
  await page.evaluate('window.__consent()');
  await page.evaluate(`window.__click('next')`);
  assert.equal(await page.evaluate(`window.__text('#fan-err')`), 'Enter the 16 digits of your FAN.');
  await page.evaluate('window.__fan("1111222233334444")');
  await page.evaluate(`window.__click('next')`);
  await scanCard(page);
  await page.waitFor(`window.__el.screen === 'message'`, 30_000, 'the card error');
  assert.equal(await page.evaluate(`window.__text('.done-title')`), 'A Different Card');
  assert.equal(await page.evaluate(`window.__text('.note')`), '4 tries left');
  await shot(page, 'kyc-card-error');
  assert.equal(await page.evaluate(`window.__click('next')`), true, 'Try again');
  await page.waitFor(`window.__el.screen === 'card'`, 10_000, 'the card scan again');
});

await scenario('not live: guidance and another face check', {}, { live: false }, async (page) => {
  await open(page, 'lang=am&mode=light');
  await begin(page);
  await scanCard(page);
  await faceCheck(page);
  await page.waitFor(`window.__el.screen === 'message'`, 30_000, 'the retry screen');
  assert.equal(await page.evaluate(`window.__text('.done-title')`), 'እንደገና እንሞክር');
  assert.equal(await page.evaluate(`window.__text('.done-body')`), 'በእንቅስቃሴዎች መካከል ወደ ካሜራው መልሰው ይመልከቱ።');
  await shot(page, 'kyc-face-again-am');
  await page.evaluate(`window.__click('next')`);
  await faceCheck(page);
  await page.waitFor(`window.__el.screen === 'message'`, 30_000, 'the retry screen again');
  assert.equal((await kyc.list())[0].liveness.attempts.length, 2);
});

await scenario('resuming: a reload picks the application up where it was', {}, {}, async (page) => {
  await open(page, 'mode=light');
  await begin(page);
  await scanCard(page);
  await page.waitFor(`window.__el.screen === 'face'`, 30_000, 'the face check');
  await open(page, 'mode=light');
  await page.waitFor(`window.__el.screen === 'face'`, 15_000, 'straight back to the face check');
  assert.deepEqual((await log(page)).steps, ['face']);
});

await scenario('startFaydaKyc: full screen, and the promise resolves with the decision', {}, {}, async (page) => {
  await open(page, 'modal&mode=light');
  await begin(page);
  await scanCard(page);
  await faceCheck(page);
  await page.waitFor(`window.__el.screen === 'result'`, 30_000, 'the decision');
  assert.equal(await page.evaluate(`window.__modal`), 'open');
  await page.evaluate(`window.__click('next')`);
  await page.waitFor(`window.__modal === 'approved'`, 3000, 'the promise');
  assert.equal(await page.evaluate(`document.querySelector('dialog')`), null, 'the dialog is gone');
});

await scenario('leaving: Back on the card scan cancels, and the promise has the application under way', {}, {}, async (page) => {
  await open(page, 'modal&mode=light');
  await begin(page);
  await page.waitFor(`window.__el.screen === 'card'`, 15_000, 'the card scan');
  await page.waitFor(`window.__click('cancel', 'fayda-capture')`, 5000, 'Back');
  await page.waitFor(`window.__modal === 'in-progress'`, 3000, 'the promise');
});

await scenario('the server is down: an error screen, and Try again recovers', {}, {}, async (page) => {
  const saved = kyc;
  kyc = { limitFor: () => 1024, handle: async () => ({ status: 503, headers: { 'content-type': 'application/json' }, body: { error: 'BUSY' } }) };
  await open(page, 'mode=light');
  await page.waitFor(`window.__el.screen === 'error'`, 20_000, 'the error');
  assert.equal(await page.evaluate(`window.__text('.done-title')`), 'We’re a Little Busy');
  assert.deepEqual((await log(page)).errors, ['BUSY']);
  kyc = saved;
  await page.evaluate(`window.__click('next')`);
  await page.waitFor(`window.__el.screen === 'intro'`, 10_000, 'the intro after Try again');
});

console.log(`\n${results.filter(Boolean).length}/${results.length} kyc scenarios passed`);
http.close();
process.exit(results.every(Boolean) ? 0 : 1);
