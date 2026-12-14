// Shadow-DOM styles and static markup of <fayda-liveness>: the chrome of <fayda-capture> (BASE_STYLES,
// the same tokens, navigation bar, progress bar, description, controls, done screen and theming) with
// a face guide instead of card brackets. The markup contains no data; every text is filled in later
// with textContent, from the string table.
//
// Layout, top to bottom: navigation bar, step progress, the instruction in large type over the line
// that says how it is going (with a small head acting the movement out), the camera in a square box
// with an oval guide, then the start button, or while checking, the step, the steps as dots and the
// time left. The done screen replaces the middle with the shield.

import { BASE_STYLES, ICONS, SHIELD, SPINNER } from './styles.js';

export const LIVENESS_STYLES: string =
  BASE_STYLES +
  `
:host { aspect-ratio: 3 / 4; min-block-size: 600px; }
@media (pointer: fine) { :host { aspect-ratio: 3 / 4; } }

/* ---- the instruction ---------------------------------------------------------------------------- */
.desc { display: flex; align-items: flex-start; gap: 14px; min-block-size: calc(2 * 1.25 * 22px + 2 * 1.4em + 4px); }
.say { flex: 1; min-inline-size: 0; }
.ask { display: block; margin-block-end: 4px; color: var(--_text); font-size: clamp(18px, 5.6cqw, 23px); font-weight: 650; line-height: 1.25; letter-spacing: -0.02em; text-wrap: balance; }
.ask:empty { display: none; }
.sub { display: block; transition: color 0.2s ease; }
.root[data-tone='good'] .sub { color: color-mix(in srgb, var(--_success) 70%, var(--_text)); }
.root[data-tone='warn'] .sub { color: color-mix(in srgb, var(--_warning) 75%, var(--_text)); }
.demo { display: none; flex: none; inline-size: 52px; block-size: 52px; border-radius: 14px; background: var(--_surface); }
.root[data-state='checking'] .demo { display: block; }

/* ---- camera box with the face guide ------------------------------------------------------------- */
.center { gap: 16px; }
.stage { inline-size: min(80cqw, 360px, max(160px, 100cqh - 360px)); aspect-ratio: 1; border-radius: 20px; }
.root[data-state='checking'] .stage, .root[data-state='verifying'] .stage { background: #000; }
.root[data-state='checking'] video, .root[data-state='verifying'] video { opacity: 1; }

/* The sample shown before the camera starts: a person, in the guide. */
.art { position: absolute; inset: 0; overflow: hidden; transition: opacity 0.25s ease; }
.root[data-state='starting'] .art, .root[data-state='checking'] .art, .root[data-state='verifying'] .art { opacity: 0; }
.root[data-state='error'] .art { opacity: 0.45; filter: grayscale(1); }
.art i { position: absolute; left: 50%; display: block; background: linear-gradient(color-mix(in srgb, var(--_highlight) 18%, transparent), color-mix(in srgb, var(--_highlight) 18%, transparent)), var(--_card); }
.art .head { top: 47%; inline-size: 34%; block-size: 44%; border-radius: 50%; transform: translate(-50%, -52%); box-shadow: 0 8px 18px -8px rgb(0 0 0 / 0.35); }
.art .shoulders { bottom: -8%; inline-size: 80%; block-size: 30%; border-radius: 50% 50% 0 0 / 85% 85% 0 0; transform: translateX(-50%); }
.art .guide-art { position: absolute; left: 50%; top: 47%; inline-size: 52%; block-size: 67.6%; border: 3px solid var(--_frame); border-radius: 50%; transform: translate(-50%, -50%); }

/* ---- start button, or the steps while checking -------------------------------------------------- */
.slot { flex: none; display: grid; place-items: center; block-size: 68px; }
.slot > * { grid-area: 1 / 1; }
.status { display: none; align-items: center; gap: 12px; font-size: 13px; color: var(--_soft); font-variant-numeric: tabular-nums; }
.root[data-state='checking'] .status, .root[data-state='verifying'] .status { display: flex; }
.root[data-state='checking'] .controls, .root[data-state='verifying'] .controls { display: none; }
.status .step:empty, .status .timer:empty { display: none; }
.dots { display: flex; gap: 7px; }
.dots i { inline-size: 8px; block-size: 8px; border-radius: 50%; background: var(--_border); transition: background-color 0.2s ease, transform 0.2s ease; }
.dots i.done { background: var(--_success); }
.dots i.now { background: var(--_accent); transform: scale(1.3); }
.timer { min-inline-size: 4ch; text-align: end; font-weight: 600; color: var(--_muted); }
.timer[data-low='true'] { color: color-mix(in srgb, var(--_warning) 75%, var(--_text)); }

/* ---- verdict ------------------------------------------------------------------------------------- */
.root[data-state='verifying'] .haze { opacity: 1; visibility: visible; transition-delay: 0s; }
.root[data-outcome='fail'] .shield { --_tone: var(--_danger); }
.root[data-outcome='complete'] .shield { --_tone: var(--_accent); }
.root[data-state='done']:not([data-outcome='pass']):not([data-outcome='complete']) .btn[data-for='done'] { display: none; }
.root[data-state='done']:not([data-outcome='pass']):not([data-outcome='complete']) .btn[data-for='retry'] { display: block; }

@media (forced-colors: active) {
  .art .guide-art { border-color: Highlight; }
  .dots i { border: 1px solid CanvasText; }
}
`;

export const LIVENESS_MARKUP: string = `
<div class="root" part="root" data-state="idle" data-shutter="start" data-mirror>
  <div class="nav col" part="nav">
    <button type="button" class="icon-btn" part="back-button" data-act="cancel" hidden>${ICONS.back}</button>
    <h1 data-t="title"></h1>
    <div class="end"></div>
  </div>
  <div class="progress col" part="progress" role="progressbar" aria-valuemin="0" aria-valuemax="100"><i></i></div>
  <div class="desc col" part="description" aria-hidden="true">
    <canvas class="demo"></canvas>
    <div class="say"><strong class="ask"></strong><span class="sub"></span></div>
  </div>

  <div class="center col">
    <div class="stage" part="stage">
      <div class="art" aria-hidden="true"><i class="shoulders"></i><i class="head"></i><span class="guide-art"></span></div>
      <video playsinline muted aria-hidden="true"></video>
      <canvas class="overlay" aria-hidden="true"></canvas>
    </div>
    <div class="slot">
      <div class="controls" part="controls">
        <button type="button" class="shutter" part="shutter" data-act="start"><span class="dot"></span>${ICONS.again}</button>
      </div>
      <div class="status" part="status" aria-hidden="true"><span class="step"></span><span class="dots"></span><span class="timer"></span></div>
    </div>
  </div>

  <div class="done col" role="status">
    ${SHIELD}
    <h2 class="done-title"></h2>
    <p class="done-body"></p>
  </div>

  <div class="bottom col">
    <button type="button" class="btn primary" part="button primary-button" data-for="done" data-act="done" data-t="done"></button>
    <button type="button" class="btn primary" part="button primary-button" data-for="retry" data-act="start" data-t="tryAgain"></button>
    <p class="footnote" data-t="privacyNote"></p>
    <slot name="footer"></slot>
  </div>

  <div class="haze" aria-hidden="true">${SPINNER}</div>
  <span class="probe" hidden></span>
  <div class="sr" role="status" aria-live="polite"></div>
</div>
`;
