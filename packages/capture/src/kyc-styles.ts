// Shadow-DOM styles and static markup of <fayda-kyc>: the chrome of <fayda-capture> and
// <fayda-liveness> (BASE_STYLES, the same tokens, navigation bar, progress bar, done screen and
// theming) around its own screens. The markup contains no data; every text is filled in later with
// textContent, from the string table.
//
// Screens (`data-screen` on the root): intro (what is needed, the steps, the FAN when asked, consent),
// message (a card or face check to do again: the shield in amber), result (the decision), error (the
// server could not be reached), and card/face, where <fayda-capture> or <fayda-liveness> covers
// everything. `data-state` maps them onto the shared chrome: done for the shield screens, processing
// while waiting for the server.

import { BASE_STYLES, ICONS, SHIELD, SPINNER } from './styles.js';

const CARD_ICON = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><rect x="2.5" y="5" width="19" height="14" rx="2.5"/><path d="M6 15h5M6 11.5h3"/><rect x="14" y="9" width="4.5" height="4.5" rx="0.8"/></svg>';
const FACE_ICON = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2"/><path d="M9 10v.5M15 10v.5M9.5 15a3.5 3.5 0 0 0 5 0"/></svg>';

export const KYC_STYLES: string =
  BASE_STYLES +
  `
:host { aspect-ratio: 3 / 4; min-block-size: 600px; }
@media (pointer: fine) { :host { aspect-ratio: 3 / 4; } }

/* ---- intro ------------------------------------------------------------------------------------- */
.intro { display: none; flex: 1 1 auto; min-block-size: 0; overflow-y: auto; flex-direction: column; gap: 18px; padding: 22px 20px 8px; }
.root[data-screen='intro'] .intro { display: flex; }
.intro h2 { margin: 0; font-size: clamp(22px, 6.6cqw, 28px); line-height: 1.2; font-weight: 700; letter-spacing: -0.025em; text-wrap: balance; }
.intro .lead { margin: -8px 0 0; color: var(--_muted); text-wrap: pretty; }
.steps { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; }
.steps li { display: grid; grid-template-columns: 44px minmax(0, 1fr); gap: 14px; align-items: center; padding: 14px; border-radius: 14px; background: var(--_surface); }
.steps .ico { inline-size: 44px; block-size: 44px; display: grid; place-items: center; border-radius: 12px; background: var(--_bg); color: var(--_accent); }
.steps .ico svg { inline-size: 24px; block-size: 24px; }
.steps strong { display: block; font-weight: 600; letter-spacing: -0.015em; }
.steps span { display: block; font-size: 13px; color: var(--_soft); }
.field { display: grid; gap: 6px; }
.field label { font-weight: 600; font-size: 14px; }
.field input {
  min-block-size: 48px;
  padding: 0 14px;
  border: 1.5px solid var(--_border);
  border-radius: var(--_btn-radius);
  background: var(--_bg);
  color: var(--_text);
  font: inherit;
  font-size: 17px;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.04em;
}
.field input:focus { outline: none; border-color: var(--_accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--_accent) 22%, transparent); }
.field input[aria-invalid='true'] { border-color: var(--_danger); }
.field small { font-size: 13px; color: var(--_soft); }
.field .err { font-size: 13px; color: var(--_danger); }
.field .err:empty { display: none; }
.consent { display: grid; grid-template-columns: 22px minmax(0, 1fr); gap: 12px; align-items: start; font-size: 14px; color: var(--_muted); cursor: pointer; }
.consent input { inline-size: 20px; block-size: 20px; margin: 1px 0 0; accent-color: var(--_accent); cursor: pointer; }
.privacy { justify-self: start; font-size: 14px; color: var(--_accent); text-underline-offset: 3px; }
.privacy:not([href]) { display: none; }
input:focus-visible, .privacy:focus-visible { outline: 3px solid color-mix(in srgb, var(--_accent) 50%, transparent); outline-offset: 2px; }

/* ---- message and result: the shared done screen ------------------------------------------------ */
.done .note { margin-block-start: 8px; font-size: 13px; font-weight: 600; color: var(--_muted); }
.done .note:empty { display: none; }
.root[data-tone='review'] .shield { --_tone: var(--_accent); }
.root[data-tone='review'] .shield .bang { display: none; }
.root[data-tone='review'] .shield .clock { display: inline; } /* pending, not wrong */
.root[data-tone='rejected'] .shield { --_tone: var(--_danger); }
.root[data-tone='warn'] .shield { --_tone: var(--_warning); }
.root[data-state='done'] .btn[data-act='next'], .root[data-screen='intro'] .btn[data-act='next'] { display: block; }
.btn[data-act='next'] { display: none; }
.btn:disabled { opacity: 0.45; cursor: default; }

/* ---- the card scan and the face check cover everything --------------------------------------- */
.child { position: absolute; inset: 0; z-index: 2; display: none; background: var(--_bg); }
.root[data-screen='card'] .child, .root[data-screen='face'] .child { display: block; }
.child > * { inline-size: 100%; block-size: 100%; }

/* ---- waiting for the server --------------------------------------------------------------------- */
.haze { z-index: 3; }
.haze .wait { display: grid; justify-items: center; gap: 14px; }
.haze p { margin: 0; font-weight: 600; color: var(--_muted); }
.haze p:empty { display: none; }
.root[data-screen='loading'] .bottom { visibility: hidden; }

@media (forced-colors: active) {
  .steps li { border: 1px solid CanvasText; }
}
`;

export const KYC_MARKUP: string = `
<div class="root" part="root" data-screen="loading" data-state="processing">
  <div class="nav col" part="nav">
    <button type="button" class="icon-btn" part="back-button" data-act="cancel" hidden>${ICONS.back}</button>
    <h1 data-t="title"></h1>
    <div class="end"></div>
  </div>
  <div class="progress col" part="progress" role="progressbar" aria-valuemin="0" aria-valuemax="100"><i></i></div>

  <form class="intro col" part="intro" novalidate>
    <div>
      <h2 class="lead-title" tabindex="-1"></h2>
    </div>
    <p class="lead"></p>
    <ol class="steps">
      <li data-step="card"><span class="ico">${CARD_ICON}</span><div><strong></strong><span></span></div></li>
      <li data-step="liveness"><span class="ico">${FACE_ICON}</span><div><strong></strong><span></span></div></li>
    </ol>
    <div class="field" data-field="fan" hidden>
      <label for="fan" data-t="fanLabel"></label>
      <input id="fan" name="fan" inputmode="numeric" autocomplete="off" spellcheck="false" maxlength="19" aria-describedby="fan-hint fan-err" part="input">
      <small id="fan-hint" data-t="fanHint"></small>
      <span class="err" id="fan-err" role="alert"></span>
    </div>
    <label class="consent" data-field="consent" hidden>
      <input type="checkbox" name="consent" part="checkbox">
      <span data-t="consent"></span>
    </label>
    <a class="privacy" target="_blank" rel="noopener noreferrer" data-t="privacyLink"></a>
  </form>

  <div class="done col" role="status">
    ${SHIELD}
    <h2 class="done-title" tabindex="-1"></h2>
    <p class="done-body"></p>
    <p class="note"></p>
  </div>

  <div class="bottom col">
    <button type="button" class="btn primary" part="button primary-button" data-act="next"></button>
    <slot name="footer"></slot>
  </div>

  <div class="child"></div>
  <div class="haze" aria-hidden="true"><div class="wait">${SPINNER}<p class="haze-text"></p></div></div>
  <div class="sr" role="status" aria-live="polite"></div>
</div>
`;
