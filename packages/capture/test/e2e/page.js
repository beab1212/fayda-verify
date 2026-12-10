// Test page for run.mjs. Options come from the query string; everything the element reports is
// recorded on window.__log for the test runner to read.
import '/fayda-capture.js';

const q = new URLSearchParams(location.search);
const el = document.createElement('fayda-capture');
const log = (window.__log = { states: [], hints: [], errors: [], captures: 0, cancels: 0, dones: 0 });
el.addEventListener('fayda-state', (e) => log.states.push(e.detail.state));
el.addEventListener('fayda-hint', (e) => log.hints.push(e.detail.hint));
el.addEventListener('fayda-error', (e) => log.errors.push(e.detail));
el.addEventListener('fayda-cancel', () => log.cancels++);
el.addEventListener('fayda-done', () => log.dones++);
el.addEventListener('fayda-capture', (e) => {
  log.captures++;
  window.__capture = e.detail;
});

if (q.has('key')) el.verifyOptions = { publicKeys: [await (await fetch('/test-key.pem')).text()], useBundledKeys: false };
if (q.has('requireValid')) el.requireValidSignature = true;
if (q.has('noReview')) el.review = false;
if (q.has('noUpload')) el.allowUpload = false;
if (q.has('closable')) el.closable = true;
if (q.has('holdMs')) el.holdMs = Number(q.get('holdMs'));
if (q.has('lang')) el.lang = q.get('lang');
if (q.has('crop')) el.crop = q.get('crop');
if (q.has('workerUrl')) el.workerUrl = q.get('workerUrl');
if (q.has('wasmUrl')) el.wasmUrl = q.get('wasmUrl');
const theme = {};
if (q.has('accent')) theme.accent = q.get('accent');
if (q.has('mode')) theme.mode = q.get('mode');
if (q.has('radius')) theme.radius = Number(q.get('radius'));
if (q.has('buttonRadius')) theme.buttonRadius = Number(q.get('buttonRadius'));
if (Object.keys(theme).length > 0) el.theme = theme;
if (q.has('modal')) {
  // The promise API: everything above except the element itself, which captureFaydaCard creates.
  const { captureFaydaCard } = await import('/fayda-capture.js');
  window.__modal = 'open';
  void captureFaydaCard({ verifyOptions: el.verifyOptions, review: el.review, holdMs: el.holdMs, onState: (s) => log.states.push(s) }).then((shot) => {
    window.__capture = shot ?? undefined;
    window.__modal = shot === null ? 'cancelled' : 'captured';
  });
  window.__el = await new Promise((resolve) => requestAnimationFrame(() => resolve(document.querySelector('dialog fayda-capture'))));
} else {
  if (!q.has('manual')) el.autostart = true;
  document.body.append(el);
  window.__el = el;
}

/** The last capture in a form that survives JSON: the image as base64, the result reduced to what is asserted. */
window.__captureInfo = async () => {
  const c = window.__capture;
  if (!c) return null;
  const bytes = new Uint8Array(await c.image.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return {
    type: c.image.type,
    size: c.image.size,
    width: c.width,
    height: c.height,
    source: c.source,
    payload: c.payload,
    payloadBytes: c.payloadBytes.length,
    parsed: c.result.parsed,
    document: c.result.document,
    signatureValid: c.result.signature.signatureValid,
    reason: c.result.signature.reason,
    qr: c.qr,
    imageBase64: btoa(bin),
  };
};

/** Clicks a button inside the element's shadow DOM by its action name. */
window.__click = (act) => {
  const button = [...window.__el.shadowRoot.querySelectorAll(`[data-act="${act}"]`)].find((b) => b.offsetParent !== null && getComputedStyle(b).visibility !== 'hidden');
  if (!button) return false;
  button.click();
  return true;
};
window.__ready = true;
