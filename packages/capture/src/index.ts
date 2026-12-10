// @fayda-verify/capture — camera capture for Fayda ID cards, for browsers.
//
// A web component that photographs the card by itself, and only once the card's QR code has been
// located, decoded and recognised as a Fayda credential in that very frame. Everything runs on the
// device: the QR decoder (zxing-cpp, WebAssembly) is embedded in this package and no network request
// is made. Not affiliated with or endorsed by the National ID Program (NIDP).

import { FaydaCaptureElement } from './element.js';
import type { CaptureError, CaptureState, FaydaCapture, HintCode } from './types.js';

export { FaydaCaptureElement } from './element.js';
export { captureFaydaCard } from './modal.js';
export type { CaptureCardOptions } from './modal.js';
export { FaydaCaptureError } from './errors.js';
export { CaptureGate, DEFAULT_GATE_OPTIONS } from './gate.js';
export type { GateFrame, GateOptions, GateOutput, GateSymbol, SymbolStatus } from './gate.js';
export { BUILT_IN_STRINGS, languageFor, resolveStrings } from './strings.js';
export type { StringOverrides, Strings } from './strings.js';
export { cameraBlocker } from './camera.js';
export { darkProperty, parseComputedColor, readableOn, ThemeError, THEME_PROPERTIES, themeDeclarations } from './theme.js';
export type { CaptureColors, CaptureTheme, CssSupports } from './theme.js';
// The browser-safe parts of @fayda-verify/core, so pages using only the single-file build have them.
export { parseFayda, redact, toPredicates, verifyFaydaAsync } from '@fayda-verify/core';
export type { FaydaResult, RedactedResult, VerifyOptions } from '@fayda-verify/core';
export type * from './types.js';

/**
 * Registers the element, by default as `<fayda-capture>`. Safe to call more than once, and a no-op
 * where custom elements do not exist (server-side rendering).
 */
export function defineFaydaCapture(tagName = 'fayda-capture'): void {
  if (typeof customElements === 'undefined') return;
  if (customElements.get(tagName) === undefined) {
    // A class can be registered once; other tag names get a subclass.
    customElements.define(tagName, tagName === 'fayda-capture' ? FaydaCaptureElement : class extends FaydaCaptureElement {});
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'fayda-capture': FaydaCaptureElement;
  }
  interface HTMLElementEventMap {
    'fayda-capture': CustomEvent<FaydaCapture>;
    'fayda-done': CustomEvent<undefined>;
    'fayda-cancel': CustomEvent<undefined>;
    'fayda-error': CustomEvent<CaptureError>;
    'fayda-state': CustomEvent<{ state: CaptureState }>;
    'fayda-hint': CustomEvent<{ hint: HintCode }>;
  }
}
