import { captureFaydaCard, darkProperty, redact, THEME_PROPERTIES } from '/fayda-capture.js';

const $ = (id) => document.getElementById(id);
const cap = $('cap');
const PRESETS = [
  { name: 'Purple (default)', accent: '' },
  { name: 'Green', accent: '#0a7c55' },
  { name: 'Blue', accent: '#2563eb' },
  { name: 'Amber', accent: '#f5a524' },
  { name: 'Violet', accent: '#6d28d9' },
  { name: 'Crimson', accent: '#c2185b' },
];
const FIELDS = ['accent', 'onAccent', 'shutter', 'background', 'surface', 'text', 'progress', 'frame', 'highlight', 'card', 'success'];
const DARK_FIELDS = ['accent', 'background', 'surface'];
let mode = 'auto';
let codeStyle = 'js';
let shotUrl = null;

// In --test-card mode the server offers the repository's TEST key; trust it so the synthetic card verifies.
let verifyOptions;
const testKey = await fetch('/test-key.pem').then((r) => (r.ok ? r.text() : null));
verifyOptions = testKey ? { publicKeys: [testKey], useBundledKeys: true } : undefined;
$('keyNote').textContent = testKey
  ? 'Test mode: the repository TEST key is trusted next to the bundled keys. Show /test-card to the camera.'
  : 'Signatures are checked against the bundled NIDP keys.';
cap.verifyOptions = verifyOptions;

function currentTheme() {
  const theme = { mode };
  for (const f of FIELDS) {
    const v = $(f).value.trim();
    if (v) theme[f] = v;
  }
  const dark = {};
  for (const f of DARK_FIELDS) {
    const v = $(`dark-${f}`).value.trim();
    if (v) dark[f] = v;
  }
  if (Object.keys(dark).length > 0) theme.dark = dark;
  if ($('radius').value !== '16') theme.radius = Number($('radius').value);
  if ($('buttonRadius').value) theme.buttonRadius = Number($('buttonRadius').value);
  if ($('font').value) theme.font = $('font').value;
  return theme;
}

function apply() {
  const theme = currentTheme();
  for (const f of FIELDS) $(f).style.borderColor = '';
  for (const f of DARK_FIELDS) $(`dark-${f}`).style.borderColor = '';
  try {
    cap.theme = theme;
  } catch (e) {
    // ThemeError names the member, e.g. "theme.dark.accent": mark that field.
    const path = /theme\.([\w.]+)/.exec(e.message)?.[1] ?? '';
    const field = path.startsWith('dark.') ? $(`dark-${path.slice(5)}`) : $(path);
    if (field) field.style.borderColor = '#d93025';
    return;
  }
  renderCode(theme);
  for (const b of $('presets').children) b.setAttribute('aria-pressed', String(b.dataset.accent === $('accent').value));
}

function renderCode(theme) {
  const entries = Object.entries(theme).filter(([k, v]) => !(k === 'mode' && v === 'auto'));
  const literal = (v) => (typeof v === 'number' ? v : `'${String(v).replaceAll("'", "\\'")}'`);
  if (codeStyle === 'js') {
    const body = entries
      .map(([k, v]) => (k === 'dark' ? `  dark: {\n${Object.entries(v).map(([dk, dv]) => `    ${dk}: ${literal(dv)},`).join('\n')}\n  },` : `  ${k}: ${literal(v)},`))
      .join('\n');
    const nested = body.replace(/^/gm, '  ');
    $('code').textContent = entries.length === 0
      ? '// The default theme: nothing to set.\nconst shot = await captureFaydaCard();'
      : `// <fayda-capture>\nel.theme = {\n${body}\n};\n\n// or the full-screen flow\nconst shot = await captureFaydaCard({\n  theme: {\n${nested}\n  },\n});`;
  } else {
    const value = (k, v) => (typeof v === 'number' && k !== 'dim' ? `${v}px` : v);
    const css = entries
      .filter(([k]) => k !== 'mode')
      .flatMap(([k, v]) => (k === 'dark' ? Object.entries(v).map(([dk, dv]) => `  ${darkProperty(dk)}: ${value(dk, dv)};`) : [`  ${THEME_PROPERTIES[k]}: ${value(k, v)};`]));
    const attr = theme.mode && theme.mode !== 'auto' ? `<fayda-capture theme="${theme.mode}"></fayda-capture>\n\n` : '';
    $('code').textContent = css.length === 0 && !attr ? '/* The default theme: nothing to set. */' : `${attr}fayda-capture {\n${css.join('\n')}\n}`;
  }
}

for (const p of PRESETS) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'swatch';
  b.title = p.name;
  b.setAttribute('aria-label', `${p.name} accent`);
  b.dataset.accent = p.accent;
  b.style.background = p.accent || '#4c0082';
  b.addEventListener('click', () => {
    $('accent').value = p.accent;
    if (p.accent) $('accentPick').value = p.accent;
    apply();
  });
  $('presets').append(b);
}
$('accentPick').addEventListener('input', () => {
  $('accent').value = $('accentPick').value;
  apply();
});
for (const id of [...FIELDS, ...DARK_FIELDS.map((f) => `dark-${f}`), 'radius', 'buttonRadius', 'font']) $(id).addEventListener('input', apply);
$('darkAccentPick').addEventListener('input', () => {
  $('dark-accent').value = $('darkAccentPick').value;
  apply();
});
$('mode').addEventListener('click', (e) => {
  const b = e.target.closest('[data-mode]');
  if (!b) return;
  mode = b.dataset.mode;
  for (const x of $('mode').children) x.setAttribute('aria-pressed', String(x === b));
  apply();
});
$('codeStyle').addEventListener('click', (e) => {
  const b = e.target.closest('[data-style]');
  if (!b) return;
  codeStyle = b.dataset.style;
  for (const x of $('codeStyle').children) x.setAttribute('aria-pressed', String(x === b));
  renderCode(currentTheme());
});
$('copy').addEventListener('click', async () => {
  await navigator.clipboard.writeText($('code').textContent);
  $('copy').textContent = 'Copied';
  setTimeout(() => ($('copy').textContent = 'Copy'), 1200);
});
$('reset').addEventListener('click', () => {
  for (const f of FIELDS) $(f).value = '';
  for (const f of DARK_FIELDS) $(`dark-${f}`).value = '';
  $('radius').value = '16';
  $('buttonRadius').value = '';
  $('font').value = '';
  mode = 'auto';
  for (const x of $('mode').children) x.setAttribute('aria-pressed', String(x.dataset.mode === 'auto'));
  apply();
});
document.querySelector('header .seg').addEventListener('click', (e) => {
  const b = e.target.closest('[data-size]');
  if (!b) return;
  $('device').dataset.size = b.dataset.size;
  for (const x of b.parentElement.children) x.setAttribute('aria-pressed', String(x === b));
});
$('lang').addEventListener('change', () => (cap.lang = $('lang').value));
$('requireValid').addEventListener('change', () => (cap.requireValidSignature = $('requireValid').checked));
$('noReview').addEventListener('change', () => (cap.review = !$('noReview').checked));
$('restart').addEventListener('click', () => {
  cap.stop();
  void cap.start();
});

function show(shot) {
  if (shotUrl) URL.revokeObjectURL(shotUrl);
  shotUrl = URL.createObjectURL(shot.image);
  $('shot').src = shotUrl;
  const sig = shot.result.signature;
  $('summary').textContent = `${shot.source === 'camera' ? 'Camera' : 'Upload'}, ${shot.width}×${shot.height}, ${(shot.image.size / 1024).toFixed(0)} kB. ` +
    (sig.signatureValid ? `Signature valid (${sig.keyLabel ?? 'caller key'}).` : `Signature not valid: ${sig.reason}.`) +
    ' A server must verify the image or payload again before trusting it.';
  $('json').textContent = JSON.stringify(redact(shot.result), null, 2); // no name, FAN or face
  $('out').hidden = false;
}
cap.addEventListener('fayda-capture', (e) => show(e.detail));
$('modal').addEventListener('click', async () => {
  cap.stop();
  const shot = await captureFaydaCard({
    theme: currentTheme(),
    lang: $('lang').value,
    verifyOptions,
    requireValidSignature: $('requireValid').checked,
    review: !$('noReview').checked,
  });
  if (shot) show(shot);
});

apply();
window.__demoReady = true;
