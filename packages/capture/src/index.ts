// @fayda-verify/capture — camera capture for Fayda ID cards, for browsers.
//
// <fayda-capture>: a web component that photographs the card by itself, and only once the card's QR
// code has been located, decoded and recognised as a Fayda credential in that very frame. Everything
// runs on the device: the QR decoder (zxing-cpp, WebAssembly) is embedded in this package and no
// network request is made.
//
// <fayda-liveness>: a face liveness check in the same look. Its frames go to your own server, which
// decides (fayda-verify's LivenessGateway, in front of a liveness engine); the element only shows
// what the server says.
//
// <fayda-kyc> (or startFaydaKyc()): the whole identity check, consent, card and face, in front of
// fayda-verify's FaydaKyc. The server decides the steps and the outcome; the element shows them.
//
// Not affiliated with or endorsed by the National ID Program (NIDP).

import { FaydaCaptureElement } from './element.js';
import { FaydaKycElement } from './kyc.js';
import { FaydaLivenessElement } from './liveness.js';
import type { CaptureError, CaptureState, FaydaCapture, HintCode, LivenessOutcome } from './types.js';

export { FaydaCaptureElement } from './element.js';
export { captureFaydaCard } from './modal.js';
export type { CaptureCardOptions } from './modal.js';
export { FaydaLivenessElement, SESSION_HEADER } from './liveness.js';
export type { FaydaLivenessEventMap } from './liveness.js';
export { checkFaydaLiveness } from './liveness-modal.js';
export type { CheckLivenessOptions } from './liveness-modal.js';
export { BUILT_IN_LIVENESS_STRINGS, resolveLivenessStrings } from './liveness-strings.js';
export { FaydaKycElement, KYC_HEADER } from './kyc.js';
export type { FaydaKycEventMap, KycError, KycOptions } from './kyc.js';
export { startFaydaKyc } from './kyc-modal.js';
export type { StartKycOptions } from './kyc-modal.js';
export { BUILT_IN_KYC_STRINGS, resolveKycStrings } from './kyc-strings.js';
export type { KycStringOverrides, KycStrings } from './kyc-strings.js';
export type { KycApplicationView, KycCardCode, KycConfig, KycOutcomeStatus, KycResult, KycStatus, KycStep } from './kyc-view.js';
export type { LivenessStringOverrides, LivenessStrings, Say } from './liveness-strings.js';
export { FaydaCaptureError, FaydaLivenessError } from './errors.js';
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

/**
 * Registers the face liveness element, by default as `<fayda-liveness>`. Safe to call more than once,
 * and a no-op where custom elements do not exist (server-side rendering).
 */
export function defineFaydaLiveness(tagName = 'fayda-liveness'): void {
  if (typeof customElements === 'undefined') return;
  if (customElements.get(tagName) === undefined) {
    customElements.define(tagName, tagName === 'fayda-liveness' ? FaydaLivenessElement : class extends FaydaLivenessElement {});
  }
}

/**
 * Registers the identity check element, by default as `<fayda-kyc>`, and the two it uses. Safe to
 * call more than once, and a no-op where custom elements do not exist (server-side rendering).
 */
export function defineFaydaKyc(tagName = 'fayda-kyc'): void {
  if (typeof customElements === 'undefined') return;
  defineFaydaCapture();
  defineFaydaLiveness();
  if (customElements.get(tagName) === undefined) {
    customElements.define(tagName, tagName === 'fayda-kyc' ? FaydaKycElement : class extends FaydaKycElement {});
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'fayda-capture': FaydaCaptureElement;
    'fayda-liveness': FaydaLivenessElement;
    'fayda-kyc': FaydaKycElement;
  }
  interface HTMLElementEventMap {
    'fayda-capture': CustomEvent<FaydaCapture>;
    'fayda-liveness': CustomEvent<LivenessOutcome>;
    'fayda-done': CustomEvent<undefined>;
    'fayda-cancel': CustomEvent<undefined>;
    // As sent by <fayda-capture>. <fayda-liveness> types its own (see FaydaLivenessEventMap).
    'fayda-error': CustomEvent<CaptureError>;
    'fayda-state': CustomEvent<{ state: CaptureState }>;
    'fayda-hint': CustomEvent<{ hint: HintCode }>;
  }
}
