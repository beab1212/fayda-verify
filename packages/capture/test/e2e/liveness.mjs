// End-to-end test of <fayda-liveness>: headless Chrome with its fake camera, against a scripted server
// that speaks the LivenessGateway protocol. No face is looked at here (fayda-verify's tests and the
// engine's own cover that); this checks the element: what it sends, what it shows for each answer,
// its failures and retries, and checkFaydaLiveness().
//
//   node test/e2e/liveness.mjs [--only <substring>] [--shots <dir>]
//
// Needs Chrome or Chromium (CHROME_BIN) and Node 22 or newer; skipped without them. Build first.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findChrome, launch } from './cdp.mjs';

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
if (!existsSync(bundle)) {
  console.error('dist/standalone/fayda-capture.js is missing: run `npm run build` first');
  process.exit(1);
}

// ---- the scripted server -------------------------------------------------------------------------

/** What the server does in the current scenario. */
let script = { start: 'ok', frameStatus: 200, outcome: { passed: true, live: true, match: null, reason: null }, framesPerStep: 4 };
let seen = { starts: 0, frames: [], finishes: [] };

/** The check's steps, as the gateway would send them: look straight, two movements, done. */
function viewAfter(n, per) {
  if (n < per) return { state: 'baseline', step: 0, total: 2, hint: n === 0 ? 'NO_FACE' : null, progress: n / per };
  if (n < 3 * per) return { state: 'challenge', step: 0, total: 2, hint: null, challenge: 'turn_left', progress: (n - per) / (2 * per), remainingMs: 8000 - (n - per) * 110 };
  if (n < 4 * per) return { state: 'neutral', step: 1, total: 2, hint: null, progress: (n - 3 * per) / per };
  if (n < 6 * per) return { state: 'challenge', step: 1, total: 2, hint: n === 4 * per + 1 ? 'OTHER_WAY' : null, challenge: 'closer', progress: (n - 4 * per) / (2 * per), remainingMs: 2500 };
  return { state: 'done', step: 2, total: 2, hint: null };
}

/** Width and height of a baseline JPEG, from its SOF0 marker. */
function jpegSize(b) {
  for (let i = 2; i < b.length - 9; ) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1];
    const len = b.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xc2) return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
    i += 2 + len;
  }
  return null;
}

const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>fayda-liveness e2e</title><style>html,body{margin:0;height:100%;background:#111}fayda-liveness{width:100%;height:100%;aspect-ratio:auto;min-height:0}</style></head>
<body><script type="module">
  import '/fayda-capture.js';
  const q = new URLSearchParams(location.search);
  const log = (window.__log = { states: [], hints: [], errors: [], outcomes: [], dones: 0, cancels: 0 });
  const listen = (el) => {
    el.addEventListener('fayda-state', (e) => log.states.push(e.detail.state));
    el.addEventListener('fayda-hint', (e) => log.hints.push(e.detail.hint));
    el.addEventListener('fayda-error', (e) => log.errors.push(e.detail.code));
    el.addEventListener('fayda-liveness', (e) => log.outcomes.push(e.detail));
    el.addEventListener('fayda-done', () => log.dones++);
    el.addEventListener('fayda-cancel', () => log.cancels++);
  };
  const theme = {};
  if (q.get('mode')) theme.mode = q.get('mode');
  if (q.get('accent')) theme.accent = q.get('accent');
  if (q.has('modal')) {
    const { checkFaydaLiveness } = await import('/fayda-capture.js');
    window.__modal = 'open';
    checkFaydaLiveness({ headers: { 'x-csrf': 'token-1' }, theme, onState: (s) => log.states.push(s) }).then((o) => {
      window.__modal = o === null ? 'null' : o.passed ? 'passed' : 'not passed';
    });
    window.__el = await new Promise((r) => requestAnimationFrame(() => r(document.querySelector('dialog fayda-liveness'))));
    listen(window.__el);
  } else {
    const el = document.createElement('fayda-liveness');
    listen(el);
    el.headers = { 'x-csrf': 'token-1' };
    if (Object.keys(theme).length) el.theme = theme;
    if (q.get('lang')) el.lang = q.get('lang');
    if (q.has('closable')) el.closable = true;
    if (q.has('noOutcome')) el.showOutcome = false;
    if (!q.has('manual')) el.autostart = true;
    document.body.append(el);
    window.__el = el;
  }
  window.__click = (act) => {
    const b = [...window.__el.shadowRoot.querySelectorAll('[data-act="' + act + '"]')].find((x) => x.offsetParent !== null && !x.disabled);
    if (!b) return false;
    b.click();
    return true;
  };
  window.__text = (sel) => window.__el.shadowRoot.querySelector(sel)?.textContent ?? null;
  window.__ready = true;
</script></body></html>`;

const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const body = Buffer.concat(chunks);
    const json = (status, obj) => res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(obj));
    if (url.pathname === '/') return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(PAGE);
    if (url.pathname === '/fayda-capture.js') return res.writeHead(200, { 'content-type': 'text/javascript' }).end(readFileSync(bundle));
    if (req.method !== 'POST') return json(404, { error: 'not found' });
    if (url.pathname === '/fayda/liveness/start') {
      seen.starts++;
      seen.frames = [];
      if (script.start === 'down') return json(503, { error: 'ENGINE_UNAVAILABLE' });
      return json(200, { session: `s${seen.starts}`, ...viewAfter(0, script.framesPerStep) });
    }
    if (url.pathname === '/fayda/liveness/frame') {
      seen.frames.push({ type: req.headers['content-type'], session: req.headers['x-fayda-session'], csrf: req.headers['x-csrf'], bytes: body.length, size: jpegSize(body) });
      if (script.frameStatus !== 200) return json(script.frameStatus, { error: 'NO_SESSION' });
      return json(200, viewAfter(seen.frames.length, script.framesPerStep));
    }
    if (url.pathname === '/fayda/liveness/finish') {
      seen.finishes.push({ session: req.headers['x-fayda-session'], body: JSON.parse(body.toString() || '{}') });
      return json(200, { session: req.headers['x-fayda-session'], ...script.outcome });
    }
    json(404, { error: 'UNKNOWN_STEP' });
  });
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

// ---- helpers -------------------------------------------------------------------------------------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const PHONE = { width: 390, height: 844, scale: 2 };

async function scenario(name, browser, setup, fn) {
  if (only && !name.includes(only)) return;
  script = { start: 'ok', frameStatus: 200, outcome: { passed: true, live: true, match: null, reason: null }, framesPerStep: 4, ...setup };
  seen = { starts: 0, frames: [], finishes: [] };
  const started = Date.now();
  let page = null;
  try {
    page = await launch({ chrome, ...PHONE, ...browser });
    await fn(page);
    const foreign = page.requests.filter((u) => !u.startsWith(origin) && !/^(blob|data|about):/.test(u));
    assert.deepEqual(foreign, [], 'requests to other origins');
    assert.deepEqual(page.consoleErrors, [], 'console errors');
    results.push(true);
    console.log(`✔ ${name} (${((Date.now() - started) / 1000).toFixed(1)} s)`);
  } catch (err) {
    results.push(false);
    console.log(`✖ ${name}\n    ${String(err?.message ?? err).split('\n').join('\n    ')}`);
    if (page && shots) await page.screenshot(join(shots, `FAILED-${name.replace(/\W+/g, '-')}.png`)).catch(() => undefined);
  } finally {
    await page?.close().catch(() => undefined);
  }
}

const open = async (page, query = '') => {
  await page.goto(`${origin}/?${query}`);
  await page.waitFor('window.__ready === true', 15_000, 'the test page');
};
const log = (page) => page.evaluate('window.__log');
const shot = async (page, name) => {
  if (shots) await page.screenshot(join(shots, `${name}.png`));
};

// ---- scenarios -----------------------------------------------------------------------------------

await scenario('a check that passes: frames cut to the box, instructions follow the server, outcome and Continue', {}, {}, async (page) => {
  await open(page, 'mode=light');
  await page.waitFor(`window.__el.view?.state === 'challenge'`, 15_000, 'the first movement');
  assert.equal(await page.evaluate(`window.__text('.ask')`), 'Turn your head to the left');
  assert.match(await page.evaluate(`window.__text('.status .step')`), /^Step 1 of 2$/);
  await page.waitFor(`window.__el.view?.state === 'challenge' && window.__el.view.challenge === 'closer'`, 15_000, 'the second movement');
  assert.equal(await page.evaluate(`window.__text('.ask')`), 'Move closer to the camera');
  assert.equal(await page.evaluate(`window.__el.shadowRoot.querySelector('.timer').dataset.low`), 'true', 'under 3 s left shows as low');
  await page.waitFor(`window.__el.state === 'done'`, 15_000, 'the verdict');
  const l = await log(page);
  assert.deepEqual(l.states, ['starting', 'checking', 'verifying', 'done']);
  assert.deepEqual(l.outcomes, [{ session: 's1', passed: true, live: true, match: null, reason: null }]);
  assert.ok(l.hints.includes('NO_FACE') && l.hints.includes('OTHER_WAY'), `hints: ${l.hints}`);
  // What was sent: JPEG frames of the square box, at most 480 px, with the check's id and the page's headers.
  assert.equal(seen.frames.length, 6 * 4);
  for (const f of seen.frames) {
    assert.equal(f.type, 'image/jpeg');
    assert.equal(f.session, 's1');
    assert.equal(f.csrf, 'token-1', 'extra headers on every call');
    assert.ok(f.size && Math.abs(f.size.width - f.size.height) <= 1 && f.size.width <= 480, `a square frame of at most 480 px: ${JSON.stringify(f.size)}`);
    assert.ok(f.bytes < 100 * 1024, `${f.bytes} bytes`);
  }
  assert.deepEqual(seen.finishes, [{ session: 's1', body: { session: 's1' } }]);
  assert.equal(await page.evaluate(`window.__el.shadowRoot.querySelector('video').srcObject`), null, 'the camera is released');
  assert.equal(await page.evaluate(`window.__text('.done-title')`), 'Liveness Confirmed!');
  await sleep(700);
  await shot(page, 'liveness-done-light');
  assert.equal(await page.evaluate(`window.__click('done')`), true, 'Continue is offered');
  await page.waitFor('window.__log.dones === 1', 3000, 'fayda-done');
  assert.equal(await page.evaluate('window.__el.state'), 'idle');
});

await scenario('a check that does not pass: the reason, and Try again starts a new check', {}, { outcome: { passed: false, live: false, match: null, reason: 'WRONG_MOVE' }, framesPerStep: 2 }, async (page) => {
  await open(page, 'mode=dark');
  await page.waitFor(`window.__el.state === 'done'`, 20_000, 'the verdict');
  assert.equal(await page.evaluate(`window.__el.shadowRoot.querySelector('.root').dataset.outcome`), 'fail');
  assert.equal(await page.evaluate(`window.__text('.done-body')`), 'Those weren’t the movements asked for.');
  await sleep(700);
  await shot(page, 'liveness-not-confirmed-dark');
  assert.equal(await page.evaluate(`window.__click('done')`), false, 'no Continue after a check that did not pass');
  assert.equal(await page.evaluate(`window.__click('start')`), true, 'Try again');
  await page.waitFor(`window.__log.states.filter((s) => s === 'checking').length === 2`, 10_000, 'a second check');
  assert.equal(seen.starts, 2);
});

await scenario('live but someone else: the mismatch screen', {}, { outcome: { passed: false, live: true, match: 'none', reason: 'NOT_CONFIRMED' }, framesPerStep: 2 }, async (page) => {
  await open(page, 'mode=light');
  await page.waitFor(`window.__el.state === 'done'`, 20_000, 'the verdict');
  assert.equal(await page.evaluate(`window.__text('.done-title')`), 'Face Doesn’t Match');
});

await scenario('showOutcome off: whatever happened, the check ends on a neutral screen with Continue', {}, { outcome: { passed: false, live: true, match: 'none', reason: 'NOT_CONFIRMED' }, framesPerStep: 2 }, async (page) => {
  await open(page, 'mode=light&noOutcome');
  await page.waitFor(`window.__el.state === 'done'`, 20_000, 'the end of the check');
  assert.equal(await page.evaluate(`window.__el.shadowRoot.querySelector('.root').dataset.outcome`), 'complete');
  assert.equal(await page.evaluate(`window.__text('.done-title')`), 'Face Check Complete', 'nothing about the match');
  assert.equal(await page.evaluate(`window.__click('start')`), false, 'no Try again: the page decides what comes next');
  assert.deepEqual((await log(page)).outcomes.map((o) => o.match), ['none'], 'the page still gets the outcome');
  await sleep(700);
  await shot(page, 'liveness-complete');
  assert.equal(await page.evaluate(`window.__click('done')`), true, 'Continue');
  await page.waitFor('window.__log.dones === 1', 3000, 'fayda-done');
});

await scenario('the server is down: an error the user can retry', {}, { start: 'down' }, async (page) => {
  await open(page, 'mode=light');
  await page.waitFor(`window.__el.state === 'error'`, 15_000, 'the error');
  assert.deepEqual((await log(page)).errors, ['SERVER_UNAVAILABLE']);
  assert.equal(await page.evaluate(`window.__text('.ask')`), 'The check couldn’t start.');
  assert.equal(await page.evaluate(`window.__el.shadowRoot.querySelector('video').srcObject`), null, 'the camera is released');
  await shot(page, 'liveness-server-down');
  script.start = 'ok';
  assert.equal(await page.evaluate(`window.__click('start')`), true, 'the shutter retries');
  await page.waitFor(`window.__el.state === 'checking'`, 10_000, 'a check after the retry');
});

await scenario('the session is lost mid-check', {}, { frameStatus: 410 }, async (page) => {
  await open(page);
  await page.waitFor(`window.__el.state === 'error'`, 15_000, 'the error');
  assert.deepEqual((await log(page)).errors, ['SESSION_LOST']);
  assert.equal(seen.frames.length, 1, 'no frames after the server refused one');
});

await scenario('camera refused: the camera error, nothing sent', { camera: 'denied' }, {}, async (page) => {
  await open(page);
  await page.waitFor(`window.__el.state === 'error'`, 15_000, 'the error');
  assert.deepEqual((await log(page)).errors, ['CAMERA_DENIED']);
  assert.equal(seen.starts, 0, 'no check is started without a camera');
});

await scenario('start screen: English and Amharic, light, dark and a brand theme', {}, {}, async (page) => {
  for (const [query, name] of [['manual&mode=light', 'liveness-start-light'], ['manual&mode=dark&lang=am', 'liveness-start-am-dark'], ['manual&mode=light&accent=%230a7c55', 'liveness-start-brand']]) {
    await open(page, query);
    await sleep(300);
    assert.equal(await page.evaluate('window.__el.state'), 'idle');
    assert.equal(seen.starts, 0, 'nothing happens before Start');
    await shot(page, name);
  }
  assert.equal(await page.evaluate(`window.__text('h1')`), 'Face Verification');
  const accent = await page.evaluate(`getComputedStyle(window.__el.shadowRoot.querySelector('.shutter')).backgroundColor`);
  assert.ok(accent.length > 0);
});

await scenario('checkFaydaLiveness(): resolves with the outcome on Continue; Escape resolves with null', {}, { framesPerStep: 2 }, async (page) => {
  await open(page, 'modal=1&mode=light');
  await page.waitFor(`window.__el.state === 'done'`, 20_000, 'the verdict');
  await page.evaluate(`window.__click('done')`);
  await page.waitFor(`window.__modal === 'passed'`, 3000, 'the promise');
  assert.equal(await page.evaluate(`document.querySelector('dialog')`), null, 'the dialog is gone');
  assert.equal(seen.frames[0].csrf, 'token-1');
  await open(page, 'modal=1');
  await page.waitFor(`window.__el.state === 'checking'`, 10_000, 'a check');
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await page.waitFor(`window.__modal === 'null'`, 3000, 'null after Escape');
});

server.close();
const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
