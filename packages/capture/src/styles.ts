// Shadow-DOM styles and static markup of <fayda-capture>. The markup contains no data: every text is
// filled in later with textContent, from the string table. BASE_STYLES (the tokens and the chrome
// below) is shared with <fayda-liveness>, so both screens look the same.
//
// Layout, top to bottom, on one white screen: a navigation bar (back, centred title), a thin step
// progress bar, a left-aligned description that carries the live guidance, the camera in a rounded
// grey box with blue corner brackets, a row of round controls (upload, shutter, light), and a
// full-width button at the bottom when there is something to confirm. The done screen replaces the
// middle with a shield. Colours come from the theme tokens in theme.ts.

// Themeable tokens: [internal name, custom property suffix]. Each resolves, in order, to the
// mode-specific override (dark mode only), the shared override, then the built-in default.
const THEMED: ReadonlyArray<readonly [string, string]> = [
  ['bg', 'background'], ['surface', 'surface'], ['text', 'text'], ['muted', 'muted'], ['progress-color', 'progress'],
  ['border', 'border'], ['accent', 'accent'], ['on-accent', 'on-accent'], ['shutter', 'shutter'], ['on-shutter', 'on-shutter'],
  ['success', 'success'], ['warning', 'warning'], ['danger', 'danger'], ['highlight', 'highlight'], ['frame', 'frame'],
  ['card', 'card'], ['dim', 'dim'],
];
const overrides = (dark: boolean): string =>
  THEMED.map(([token, prop]) => `--_o-${token}: ${dark ? `var(--fayda-dark-${prop}, var(--fayda-${prop}))` : `var(--fayda-${prop})`};`).join('\n  ');

const LIGHT = `
  --_d-bg: #ffffff; --_d-surface: #e7e7e7; --_d-text: #000000; --_d-muted: #221f25;
  --_d-border: #cecece; --_d-accent: #4c0082; --_d-on-accent: #ffffff;
  --_d-shutter: color-mix(in srgb, var(--_accent) 14%, #070209); --_d-on-shutter: #ffffff;
  --_d-success: #18d266; --_d-warning: #f5a524; --_d-danger: #e5484d;
  ${overrides(false)}
  color-scheme: light;`;
const DARK = `
  --_d-bg: #000000; --_d-surface: #1c1c1e; --_d-text: #ffffff; --_d-muted: rgb(235 235 245 / 0.78);
  --_d-border: #3a3a3c; --_d-accent: #9b6dff; --_d-on-accent: #ffffff;
  --_d-shutter: #f2f2f7; --_d-on-shutter: #000000;
  --_d-success: #22d66e; --_d-warning: #ffb340; --_d-danger: #ff6369;
  ${overrides(true)}
  color-scheme: dark;`;

/** Tokens and the screen's chrome, shared by <fayda-capture> and <fayda-liveness>. */
export const BASE_STYLES: string = `
:host {
  display: block;
  position: relative;
  inline-size: 100%;
  aspect-ratio: 3 / 4;
  min-block-size: 520px;
  overflow: hidden;
  border-radius: var(--fayda-radius, 16px);
  -webkit-tap-highlight-color: transparent;
  isolation: isolate;
}
@media (pointer: fine) { :host { aspect-ratio: 4 / 3; } }
:host([hidden]) { display: none; }
*, *::before, *::after { box-sizing: border-box; }
[hidden] { display: none !important; }

.root {${LIGHT}
}
:host([theme='dark']) .root {${DARK}
}
@media (prefers-color-scheme: dark) {
  :host(:not([theme='light'])) .root {${DARK}
  }
}
.root {
  --_bg: var(--_o-bg, var(--_d-bg));
  --_surface: var(--_o-surface, var(--_d-surface));
  --_text: var(--_o-text, var(--_d-text));
  --_muted: var(--_o-muted, var(--_d-muted));
  --_soft: color-mix(in srgb, var(--_muted) 62%, var(--_bg));
  --_progress-color: var(--_o-progress-color, var(--_text));
  --_border: var(--_o-border, var(--_d-border));
  --_accent: var(--_o-accent, var(--_d-accent));
  /* The *-auto values are set by the element from the colours in effect: black or white text. */
  --_on-accent: var(--_o-on-accent, var(--_on-accent-auto, var(--_d-on-accent)));
  --_shutter: var(--_o-shutter, var(--_d-shutter));
  --_shutter-ink: var(--_o-on-shutter, var(--_on-shutter-auto, var(--_d-on-shutter)));
  --_success: var(--_o-success, var(--_d-success));
  --_warning: var(--_o-warning, var(--_d-warning));
  --_danger: var(--_o-danger, var(--_d-danger));
  --_highlight: var(--_o-highlight, #3f7de8);
  --_frame: var(--_o-frame, #3f7de8);
  --_card: var(--_o-card, linear-gradient(160deg, #5fafe6 0%, #48bf9d 55%, #0f8f78 100%));
  --_dim: var(--_o-dim, 0.18);
  --_haze: color-mix(in srgb, var(--_bg) 55%, transparent);
  --_btn-radius: var(--fayda-button-radius, 10px);
  --_progress: 0.2;
  --_hold: 0;

  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  background: var(--_bg);
  color: var(--_text);
  font: 400 15px/1.4 var(--fayda-font, -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Inter', 'Helvetica Neue', system-ui, 'Segoe UI', Roboto, 'Noto Sans Ethiopic', 'Nyala', sans-serif);
  letter-spacing: -0.01em;
  -webkit-font-smoothing: antialiased;
  container-type: size;
  overflow: hidden;
}
/* One centred column, so wide containers look like the phone layout, not a stretched one. */
.root > .col { inline-size: min(100%, 520px); align-self: center; }

/* ---- navigation bar ---------------------------------------------------------------------------- */
.nav {
  flex: none;
  display: grid;
  grid-template-columns: 44px minmax(0, 1fr) 44px;
  align-items: center;
  min-block-size: 52px;
  padding: env(safe-area-inset-top) 8px 0;
}
.nav h1 { grid-column: 2; margin: 0; text-align: center; font-size: 17px; line-height: 1.3; font-weight: 600; letter-spacing: -0.02em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.nav .end { grid-column: 3; display: flex; justify-content: flex-end; }
.icon-btn {
  inline-size: 40px;
  block-size: 40px;
  display: grid;
  place-items: center;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: none;
  color: var(--_text);
  cursor: pointer;
}
.icon-btn svg { inline-size: 22px; block-size: 22px; }
.icon-btn:active { opacity: 0.5; }

/* ---- step progress ----------------------------------------------------------------------------- */
.progress {
  flex: none;
  inline-size: min(72cqw, 340px) !important;
  block-size: 4px;
  margin-block-start: 6px;
  border-radius: 2px;
  background: var(--_border);
  overflow: hidden;
}
.progress i { display: block; block-size: 100%; inline-size: 100%; border-radius: 2px; background: var(--_progress-color); transform-origin: left; transform: scaleX(var(--_progress)); transition: transform 0.35s cubic-bezier(0.32, 0.72, 0, 1); }

/* ---- description: carries the live guidance ---------------------------------------------------- */
.desc {
  flex: none;
  margin: 20px 0 0;
  padding: 0 20px;
  min-block-size: calc(3 * 1.4em);
  color: var(--_muted);
  text-wrap: pretty;
}
.desc strong { color: var(--_text); font-weight: 600; }
.root[data-tone='bad'] .desc { color: var(--_danger); }

/* ---- camera box and controls ------------------------------------------------------------------- */
.center {
  flex: 1 1 auto;
  min-block-size: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 24px;
  padding: 12px 0;
}
.stage {
  position: relative;
  flex: none;
  inline-size: min(80cqw, 380px, max(180px, (100cqh - 360px) * 1.25));
  aspect-ratio: 5 / 4;
  border-radius: 16px;
  overflow: hidden;
  background: var(--_surface);
}
.root[data-state='starting'] .stage, .root[data-state='scanning'] .stage, .root[data-state='review'] .stage { background: #000; }
video, .still { position: absolute; inset: 0; inline-size: 100%; block-size: 100%; opacity: 0; transition: opacity 0.3s ease; }
video { object-fit: cover; }
.still { object-fit: contain; }
.root[data-state='scanning'] video { opacity: 1; }
.root[data-state='review'] .still { opacity: 1; }
.root[data-mirror] video { transform: scaleX(-1); }
.overlay { position: absolute; inset: 0; inline-size: 100%; block-size: 100%; pointer-events: none; }

.flash { position: absolute; inset: 0; background: #fff; opacity: 0; pointer-events: none; }

.controls { flex: none; display: flex; align-items: center; justify-content: center; gap: 28px; }
.round {
  inline-size: 40px;
  block-size: 40px;
  display: grid;
  place-items: center;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: var(--_surface);
  color: var(--_text);
  cursor: pointer;
  transition: transform 0.12s ease, background-color 0.15s ease;
}
.round svg { inline-size: 18px; block-size: 18px; }
.round:active { transform: scale(0.92); }
.round[aria-pressed='true'] { background: var(--_text); color: var(--_bg); }
.round.placeholder { visibility: hidden; }
.shutter {
  position: relative;
  inline-size: 68px;
  block-size: 68px;
  display: grid;
  place-items: center;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: var(--_shutter);
  color: var(--_shutter-ink);
  cursor: pointer;
  box-shadow: 0 6px 16px -6px color-mix(in srgb, var(--_shutter) 70%, transparent);
  transition: transform 0.12s ease;
}
.shutter:active:not(:disabled) { transform: scale(0.94); }
.shutter:disabled { cursor: default; }
.shutter svg.glyph { inline-size: 26px; block-size: 26px; }
.shutter .dot { inline-size: 22px; block-size: 22px; border-radius: 50%; background: currentColor; transition: transform 0.2s ease; }
.shutter .glyph, .shutter .dot { display: none; }
.root[data-shutter='start'] .shutter .dot, .root[data-shutter='auto'] .shutter .dot { display: block; }
.root[data-shutter='auto'] .shutter .dot { transform: scale(0.72); opacity: 0.85; }
.root[data-shutter='again'] .shutter .glyph { display: block; }
/* Hold-still progress around the shutter while capturing automatically. */
.shutter .ring { position: absolute; inset: -6px; inline-size: calc(100% + 12px); block-size: calc(100% + 12px); transform: rotate(-90deg); pointer-events: none; }
.shutter .ring circle { fill: none; stroke-width: 3; }
.shutter .ring .track { stroke: var(--_border); opacity: 0; transition: opacity 0.2s ease; }
.shutter .ring .fill { stroke: var(--_accent); stroke-linecap: round; stroke-dasharray: calc(var(--_hold) * 100) 100; transition: stroke-dasharray 0.15s linear; }
.shutter .ring .fill { opacity: 0; }
.root[data-shutter='auto'] .shutter .ring .track { opacity: 1; }
.root[data-shutter='auto'] .shutter .ring .fill { opacity: 1; }

/* ---- bottom ------------------------------------------------------------------------------------ */
.bottom { flex: none; display: grid; gap: 8px; padding: 8px 20px max(20px, env(safe-area-inset-bottom)); min-block-size: 76px; align-content: end; }
.btn {
  min-block-size: 48px;
  padding: 0 20px;
  border: 0;
  border-radius: var(--_btn-radius);
  font: inherit;
  font-size: 16px;
  font-weight: 600;
  letter-spacing: -0.01em;
  cursor: pointer;
}
.btn.primary { background: var(--_accent); color: var(--_on-accent); transition: background-color 0.15s ease, transform 0.12s ease; }
.btn.primary:active { transform: scale(0.99); background: color-mix(in srgb, var(--_accent) 82%, #000); }
@media (hover: hover) { .btn.primary:hover { background: color-mix(in srgb, var(--_accent) 90%, #000); } }
.btn[data-for] { display: none; }
.root[data-state='review'] .btn[data-for='review'], .root[data-state='done'] .btn[data-for='done'] { display: block; }
.footnote { display: none; margin: 0; font-size: 12px; line-height: 1.4; color: var(--_soft); text-align: center; text-wrap: pretty; }
.root[data-state='idle'] .footnote { display: block; }

/* ---- done -------------------------------------------------------------------------------------- */
.done { display: none; flex: 1 1 auto; flex-direction: column; align-items: center; justify-content: center; gap: 6px; padding: 0 28px; text-align: center; }
.root[data-state='done'] .done { display: flex; }
.root[data-state='done'] .desc, .root[data-state='done'] .center { display: none; }
.done h2 { margin: 18px 0 0; font-size: 18px; line-height: 1.3; font-weight: 700; letter-spacing: -0.02em; }
.done p { margin: 0; max-inline-size: 32ch; color: var(--_soft); }
.shield { inline-size: 112px; block-size: auto; overflow: visible; animation: pop 0.5s cubic-bezier(0.34, 1.56, 0.64, 1) both; }
.shield .edge { fill: color-mix(in srgb, var(--_tone) 78%, #000); }
.shield .face { fill: var(--_tone); }
.shield .shine { fill: #fff; opacity: 0.14; }
.shield .mark { fill: none; stroke: #fff; stroke-width: 9; stroke-linecap: round; stroke-linejoin: round; stroke-dasharray: 60; stroke-dashoffset: 60; animation: draw 0.35s 0.3s ease-out forwards; }
.shield { --_tone: var(--_success); }
.root[data-verified='false'] .shield { --_tone: var(--_warning); }
.shield .check, .shield .bang, .shield .clock { display: none; }
.root:not([data-verified='false']) .shield .check, .root[data-verified='false'] .shield .bang { display: inline; }

/* ---- busy haze: starting, checking an upload, verifying a capture ------------------------------ */
.haze {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  background: var(--_haze);
  -webkit-backdrop-filter: blur(8px);
  backdrop-filter: blur(8px);
  opacity: 0;
  visibility: hidden;
  transition: opacity 0.25s ease, visibility 0s 0.25s;
}
.root[data-state='starting'] .haze, .root[data-state='processing'] .haze, .root[data-verifying] .haze { opacity: 1; visibility: visible; transition-delay: 0s; }
.spinner { inline-size: 40px; block-size: 40px; color: var(--_accent); animation: spin 0.9s steps(8) infinite; }
.spinner circle { fill: currentColor; }

button:focus-visible { outline: 3px solid color-mix(in srgb, var(--_accent) 50%, transparent); outline-offset: 2px; }
svg.i { fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.sr { position: absolute; inline-size: 1px; block-size: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }

@keyframes spin { to { transform: rotate(360deg); } }
@keyframes draw { to { stroke-dashoffset: 0; } }
@keyframes pop { from { transform: scale(0.6); opacity: 0; } }
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { animation-duration: 0.01ms !important; animation-iteration-count: 1 !important; transition-duration: 0.01ms !important; }
  .spinner { animation: spin 0.9s steps(8) infinite !important; }
}
@media (forced-colors: active) {
  .btn, .round, .shutter { border: 1px solid CanvasText; }
}
`;

/** <fayda-capture> only: the card brackets, the sample card and the review status. */
const CARD_STYLES = `
.guide {
  position: absolute;
  left: var(--gx, 7%);
  top: var(--gy, 25%);
  inline-size: var(--gw, 86%);
  block-size: var(--gh, 50%);
  border-radius: var(--gr, 8px);
  box-shadow: 0 0 0 200vmax rgb(0 0 0 / var(--_dim));
  opacity: 0;
  transition: opacity 0.25s ease;
  pointer-events: none;
}
.root[data-state='scanning'] .guide { opacity: 1; }
.frame { position: absolute; inset: 0; inline-size: 100%; block-size: 100%; overflow: visible; }
.frame .corners { fill: none; stroke: var(--_frame); stroke-width: 3; stroke-linecap: round; stroke-linejoin: round; transition: stroke 0.2s ease; }
.root[data-tone='good'] .frame .corners { stroke: var(--_highlight); }
.root[data-tone='bad'] .frame .corners { stroke: var(--_danger); }

/* The sample card shown before the camera starts: the back of an ID-1 card, in brackets. */
.art { position: absolute; inset: 0; display: grid; place-items: center; transition: opacity 0.25s ease; }
.root[data-state='starting'] .art, .root[data-state='scanning'] .art, .root[data-state='review'] .art { opacity: 0; }
.root[data-state='error'] .art { opacity: 0.45; filter: grayscale(1); }
.art .card {
  position: relative;
  inline-size: 70%;
  aspect-ratio: 85.6 / 53.98;
  border-radius: 3.7% / 5.9%;
  background: var(--_card);
  box-shadow: 0 1px 2px rgb(0 0 0 / 0.12), 0 8px 18px -8px rgb(0 0 0 / 0.35);
}
.art .card::after { content: ''; position: absolute; inset: 0; border-radius: inherit; background: color-mix(in srgb, var(--_highlight) 18%, transparent); }
.art .lines { position: absolute; left: 8%; top: 24%; inline-size: 40%; display: grid; gap: 7px; }
.art .lines i { display: block; block-size: 4px; border-radius: 2px; background: rgb(255 255 255 / 0.75); }
.art .lines i:nth-child(2n) { inline-size: 68%; background: rgb(255 255 255 / 0.5); }
.art .qr { position: absolute; right: 7%; top: 50%; inline-size: 38%; aspect-ratio: 1; transform: translateY(-50%); padding: 3%; border-radius: 3px; background: #fff; }
.art .qr svg { display: block; inline-size: 100%; block-size: 100%; }
.art .qr rect { fill: #0b1a2a; }
.art .brackets { position: absolute; inset: -6px; inline-size: calc(100% + 12px); block-size: calc(100% + 12px); overflow: visible; }
.art .brackets path { fill: none; stroke: var(--_frame); stroke-width: 3; stroke-linecap: round; stroke-linejoin: round; }

.review-status { display: none; gap: 6px; font-size: 13px; color: var(--_soft); margin-block-start: -12px; }
.root[data-state='review'] .review-status { display: flex; }
.check-signature[data-ok='true'] { color: color-mix(in srgb, var(--_success) 70%, var(--_text)); font-weight: 600; }
.check-signature[data-ok='false'] { color: color-mix(in srgb, var(--_warning) 75%, var(--_text)); font-weight: 600; }
@media (forced-colors: active) {
  .frame .corners, .art .brackets path { stroke: Highlight; }
}
`;

export const STYLES: string = BASE_STYLES + CARD_STYLES;

// A QR-code-like pattern for the sample card: three finder patterns, timing lines and a fixed
// pseudo-random fill. It encodes nothing.
const QR_SVG = (() => {
  const n = 21;
  const dark = (x: number, y: number): boolean => {
    for (const [fx, fy] of [[0, 0], [n - 7, 0], [0, n - 7]] as const) {
      const dx = x - fx;
      const dy = y - fy;
      if (dx >= -1 && dy >= -1 && dx <= 7 && dy <= 7) {
        if (dx === -1 || dy === -1 || dx === 7 || dy === 7) return false;
        return Math.max(Math.abs(dx - 3), Math.abs(dy - 3)) !== 2;
      }
    }
    if (y === 6) return x % 2 === 0;
    if (x === 6) return y % 2 === 0;
    let h = (x * 73856093) ^ (y * 19349663);
    h = (h ^ (h >>> 13)) * 1274126177;
    return ((h >>> 7) & 7) < 4;
  };
  let rects = '';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (dark(x, y)) rects += `<rect x="${x}" y="${y}" width="1.02" height="1.02"/>`;
  return `<svg viewBox="0 0 ${n} ${n}" shape-rendering="crispEdges" aria-hidden="true">${rects}</svg>`;
})();

/** Corner brackets for a w x h box: `arm` long, with corner radius r. */
export function bracketPath(w: number, h: number, r: number, arm: number): string {
  return (
    `M0 ${r + arm}V${r}A${r} ${r} 0 0 1 ${r} 0H${r + arm}` +
    `M${w - r - arm} 0H${w - r}A${r} ${r} 0 0 1 ${w} ${r}V${r + arm}` +
    `M${w} ${h - r - arm}V${h - r}A${r} ${r} 0 0 1 ${w - r} ${h}H${w - r - arm}` +
    `M${r + arm} ${h}H${r}A${r} ${r} 0 0 1 0 ${h - r}V${h - r - arm}`
  );
}

// Eight dots of growing size, turned in eight steps.
export const SPINNER: string = `<svg class="spinner" viewBox="0 0 40 40" aria-hidden="true">${Array.from({ length: 8 }, (_, i) => {
  const a = (i / 8) * Math.PI * 2;
  return `<circle cx="${(20 + 14 * Math.sin(a)).toFixed(2)}" cy="${(20 - 14 * Math.cos(a)).toFixed(2)}" r="${(1.6 + i * 0.32).toFixed(2)}" opacity="${(0.35 + i * 0.09).toFixed(2)}"/>`;
}).join('')}</svg>`;

export const SHIELD: string = `<svg class="shield" viewBox="0 0 120 136" aria-hidden="true">
  <path class="edge" d="M60 4c14 10 31 15 50 16 2 0 4 2 4 4v38c0 33-21 58-52 70a5 5 0 0 1-4 0C27 120 6 95 6 62V24c0-2 2-4 4-4 19-1 36-6 50-16z"/>
  <path class="face" d="M60 14c12 8 27 13 43 14v34c0 28-17 49-43 60-26-11-43-32-43-60V28c16-1 31-6 43-14z"/>
  <path class="shine" d="M60 14c12 8 27 13 43 14v12C80 40 55 52 17 78V28c16-1 31-6 43-14z"/>
  <path class="mark check" d="M40 68l14 14 27-29"/>
  <path class="mark bang" d="M60 44v28M60 88v1"/>
  <path class="mark clock" d="M60 46v24l14 9"/>
</svg>`;

export const ICONS = {
  back: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>',
  flip: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 10a8 8 0 0 1 14.3-4.3L20 8M20 4v4h-4M20 14a8 8 0 0 1-14.3 4.3L4 16M4 20v-4h4"/></svg>',
  gallery: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="4.5" width="17" height="15" rx="3"/><circle cx="9" cy="10" r="1.6"/><path d="M20.5 15.5l-5-5-8.5 9"/></svg>',
  again: '<svg class="i glyph" viewBox="0 0 24 24" aria-hidden="true"><path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3"/><path d="M19.5 4.5v4.2h-4.2"/></svg>',
  bolt: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M13.5 2.5L5 13.5h6l-1 8 8.5-11h-6z" fill="currentColor" stroke-width="1.2"/></svg>',
};

export const MARKUP: string = `
<div class="root" part="root" data-state="idle" data-shutter="start">
  <div class="nav col" part="nav">
    <button type="button" class="icon-btn" part="back-button" data-act="cancel" hidden>${ICONS.back}</button>
    <h1 data-t="title"></h1>
    <div class="end"><button type="button" class="icon-btn" part="icon-button" data-act="flip" hidden>${ICONS.flip}</button></div>
  </div>
  <div class="progress col" part="progress" role="progressbar" aria-valuemin="0" aria-valuemax="100"><i></i></div>
  <p class="desc col" part="description" aria-hidden="true"></p>

  <div class="center col">
    <div class="stage" part="stage">
      <div class="art" aria-hidden="true">
        <div class="card">
          <div class="lines"><i></i><i></i><i></i><i></i></div>
          <div class="qr">${QR_SVG}</div>
          <svg class="brackets"><path/></svg>
        </div>
      </div>
      <video playsinline muted aria-hidden="true"></video>
      <img class="still" alt="" aria-hidden="true">
      <canvas class="overlay" aria-hidden="true"></canvas>
      <div class="guide" part="guide" aria-hidden="true"><svg class="frame"><path class="corners"/></svg></div>
      <div class="flash" aria-hidden="true"></div>
    </div>
    <div class="review-status"><span data-t="reviewQr"></span><span aria-hidden="true">·</span><span class="check-signature" data-ok="true"></span></div>
    <div class="controls" part="controls">
      <button type="button" class="round" part="round-button" data-act="upload">${ICONS.gallery}</button>
      <button type="button" class="shutter" part="shutter" data-act="start">
        <span class="dot"></span>${ICONS.again}
        <svg class="ring" viewBox="0 0 80 80" aria-hidden="true"><circle class="track" cx="40" cy="40" r="38"/><circle class="fill" cx="40" cy="40" r="38" pathLength="100"/></svg>
      </button>
      <button type="button" class="round" part="round-button" data-act="torch" aria-pressed="false">${ICONS.bolt}</button>
    </div>
  </div>

  <div class="done col" role="status">
    ${SHIELD}
    <h2 class="done-title"></h2>
    <p class="done-body"></p>
  </div>

  <div class="bottom col">
    <button type="button" class="btn primary" part="button primary-button" data-for="review" data-act="confirm" data-t="usePhoto"></button>
    <button type="button" class="btn primary" part="button primary-button" data-for="done" data-act="done" data-t="done"></button>
    <p class="footnote" data-t="privacyNote"></p>
    <slot name="footer"></slot>
  </div>

  <div class="haze" aria-hidden="true">${SPINNER}</div>
  <span class="probe" hidden></span>
  <input type="file" accept="image/*" hidden tabindex="-1" aria-hidden="true">
  <div class="sr" role="status" aria-live="polite"></div>
</div>
`;
