// <fayda-capture>: a camera view that photographs a Fayda card by itself, and only once the card's
// QR code has been located, decoded and recognised as a Fayda credential in that very frame.
//
// Flow: idle -> starting -> scanning -> review -> done, with `error` reachable from anywhere and
// `processing` for an uploaded photo. The capture rule lives in gate.ts; this file is the camera
// loop and the user interface around it.
//
// PRIVACY: frames are analysed in memory on this device and nothing is sent anywhere. The captured
// image, the QR payload and the verification result exist only until they are handed to the page
// through the `fayda-capture` event; the component then drops its own references.

import { parseFayda, verifyFaydaAsync, type FaydaResult, type VerifyOptions } from '@fayda-verify/core';
import { cameraIds, openCamera, type Camera } from './camera.js';
import { createDecoder, type Decoder } from './decoder.js';
import type { RawSymbol } from './decoder-core.js';
import { FaydaCaptureError, toCaptureError } from './errors.js';
import { CaptureGate, type GateSymbol, type SymbolStatus } from './gate.js';
import { containTransform, coverTransform, guideRect, lerpQuad, quadCenter, quadOf, toView, translateQuad, type CoverTransform } from './geometry.js';
import { resolveStrings, type StringOverrides, type Strings } from './strings.js';
import { bracketPath, MARKUP, STYLES } from './styles.js';
import { parseComputedColor, readableOn, themeDeclarations, type CaptureTheme } from './theme.js';
import type { CaptureError, CaptureErrorCode, CaptureOptions, CaptureState, FaydaCapture, HintCode, Quad, Rect } from './types.js';

// Importing this module on a server (SSR) must not throw, so fall back to an empty base class there.
const Base: typeof HTMLElement = (globalThis as { HTMLElement?: typeof HTMLElement }).HTMLElement ?? (class {} as unknown as typeof HTMLElement);

/** At most this many frames per second are analysed; slower devices analyse as fast as they can. */
const MIN_FRAME_INTERVAL_MS = 70;
/** A hint stays up at least this long before another replaces it, so the text does not flicker. */
const HINT_MIN_MS = 380;
const SPEAK_MIN_MS = 1800;
const MAX_DECODE_FAILURES = 6;

type Tone = 'neutral' | 'good' | 'warn' | 'bad';
const HINT_TONE: Record<HintCode, Tone> = {
  searching: 'neutral',
  'show-qr-side': 'neutral',
  'too-dark': 'warn',
  'move-closer': 'warn',
  'keep-in-frame': 'warn',
  'hold-steady': 'good',
  reading: 'good',
  'not-fayda': 'bad',
  'signature-invalid': 'bad',
  captured: 'good',
};
/** The control that takes focus when a state begins because of the user. */
const FOCUS_IN: Partial<Record<CaptureState, string>> = {
  error: '.shutter',
  review: '.btn[data-for=review]',
  done: '.btn[data-for=done]',
};
/** How far the step progress bar is in each state. Scanning adds up to SCAN_SPAN while holding still. */
const PROGRESS: Record<CaptureState, number> = { idle: 0.2, starting: 0.35, scanning: 0.45, processing: 0.6, review: 0.85, done: 1, error: 0.2 };
const SCAN_SPAN = 0.3;
/** After an automatic capture, the "verifying" haze stays up at least this long, so the step is seen. */
const VERIFY_MS = 650;
const PHOTO_ERRORS: ReadonlySet<CaptureErrorCode> = new Set(['PHOTO_UNREADABLE', 'NO_QR_IN_PHOTO', 'SIGNATURE_INVALID']);

/** Properties that may have been set before the element class was defined (see #upgradeProperty). */
const PROPERTIES = [
  'strings', 'verifyOptions', 'jpegQuality', 'resolution', 'holdMs', 'haptics', 'wasmUrl', 'workerUrl',
  'review', 'allowUpload', 'requireValidSignature', 'closable', 'autostart', 'facing', 'crop', 'theme',
] as const;

interface Settings {
  strings: StringOverrides | undefined;
  verifyOptions: VerifyOptions | undefined;
  jpegQuality: number;
  resolution: number;
  holdMs: number;
  haptics: boolean;
  wasmUrl: string | undefined;
  workerUrl: string | undefined;
}

/** What is known about one decoded QR content. Personal data: cleared whenever scanning ends. */
interface Verdict {
  status: Exclude<SymbolStatus, 'unreadable'>;
  result: FaydaResult | null;
  readonly bytes: Uint8Array;
  readonly settled: Promise<void>;
}

let sharedSheet: CSSStyleSheet | null = null;

function adoptStyles(shadow: ShadowRoot): void {
  // A constructed stylesheet is not subject to a style-src Content-Security-Policy; <style> is the fallback.
  try {
    sharedSheet ??= new CSSStyleSheet();
    if (sharedSheet.cssRules.length === 0) sharedSheet.replaceSync(STYLES);
    shadow.adoptedStyleSheets = [sharedSheet];
  } catch {
    const style = document.createElement('style');
    style.textContent = STYLES;
    shadow.append(style);
  }
}

function keyOf(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 4096) s += String.fromCharCode(...bytes.subarray(i, i + 4096));
  return s;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Resolves when the video shows a new frame, or after a short while if it does not (hidden tab). */
function nextVideoFrame(video: HTMLVideoElement): Promise<void> {
  return new Promise((resolve) => {
    const v = video as HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number };
    if (typeof v.requestVideoFrameCallback !== 'function') {
      setTimeout(resolve, 50);
      return;
    }
    const timer = setTimeout(resolve, 250);
    v.requestVideoFrameCallback(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

let probe: CanvasRenderingContext2D | null | undefined;

/** Any CSS colour as sRGB channels, by letting a 1x1 canvas parse and paint it. Null if unparseable. */
function toRgb(color: string): [number, number, number] | null {
  const c = color.trim();
  if (c === '') return null;
  if (probe === undefined) {
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    probe = canvas.getContext('2d', { willReadFrequently: true });
  }
  if (probe === null) return null;
  probe.clearRect(0, 0, 1, 1);
  probe.fillStyle = '#000';
  probe.fillStyle = c; // an unparseable colour leaves the previous one in place
  probe.fillRect(0, 0, 1, 1);
  const [r = 0, g = 0, b = 0, a = 0] = probe.getImageData(0, 0, 1, 1).data;
  return a === 0 ? null : [r, g, b];
}

const clamp = (v: number, lo: number, hi: number, dflt: number): number => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : dflt);

/**
 * The `<fayda-capture>` custom element. Register it with `defineFaydaCapture()` or by importing
 * `@fayda-verify/capture/define`.
 *
 * Attributes: `autostart`, `closable`, `lang`, `facing`, `crop`, `no-review`, `no-upload`,
 * `require-valid-signature`. Everything in {@link CaptureOptions} is also a property.
 *
 * Events (all bubble): `fayda-capture` (detail: {@link FaydaCapture}), `fayda-done` (the user tapped
 * Done after a capture), `fayda-cancel`, `fayda-error` (detail: {@link CaptureError}),
 * `fayda-state` (detail: `{ state }`), `fayda-hint` (detail: `{ hint }`).
 */
export class FaydaCaptureElement extends Base {
  static readonly observedAttributes = ['lang', 'closable', 'no-upload', 'theme'];

  readonly #root: HTMLElement;
  readonly #video: HTMLVideoElement;
  readonly #still: HTMLImageElement;
  readonly #overlay: HTMLCanvasElement;
  readonly #file: HTMLInputElement;
  readonly #live: HTMLElement;
  readonly #stage: HTMLElement;
  readonly #desc: HTMLElement;

  readonly #s: Settings = {
    strings: undefined,
    verifyOptions: undefined,
    jpegQuality: 0.92,
    resolution: 1920,
    holdMs: 600,
    haptics: true,
    wasmUrl: undefined,
    workerUrl: undefined,
  };
  #t: Strings = resolveStrings('en');
  #ownLabel = false;
  #theme: CaptureTheme | undefined;
  #themeKeys: string[] = [];
  /** True when the `theme` attribute was written by the `theme` property (so a later theme may remove it). */
  #themeOwnsMode = false;
  #scheme: MediaQueryList | null = null;
  #styleWatch: MutationObserver | null = null;
  #refreshQueued = false;

  #state: CaptureState = 'idle';
  #error: CaptureError | null = null;
  /** Bumped whenever the current camera session ends; async work compares against it to bail out. */
  #run = 0;
  #camera: Camera | null = null;
  #cameraCount = 0;
  #deviceId: string | undefined;
  #decoderPromise: Promise<Decoder> | null = null;
  #decoder: Decoder | null = null;
  #gate = new CaptureGate();
  readonly #verdicts = new Map<string, Verdict>();
  #pending: FaydaCapture | null = null;
  #stillUrl: string | null = null;
  #mirror = false;
  #verifyTimer: ReturnType<typeof setTimeout> | undefined;
  #resumeOnVisible = false;
  #engaged = false;
  #resize: ResizeObserver | null = null;

  // QR outline
  #track: { view: Quad; status: SymbolStatus; t: number } | null = null;
  #shown: Quad | null = null;
  #raf = 0;
  #colors = { highlight: '#3f7de8', danger: '#e5484d' };
  /** The QR code's corners in the photo under review, for highlighting it. */
  #reviewQr: { quad: Quad; width: number; height: number } | null = null;

  // Hint
  #hintShown: HintCode | null = null;
  #hintWanted: HintCode | null = null;
  #hintSince = 0;
  #hintTimer: ReturnType<typeof setTimeout> | undefined;
  #spokenAt = 0;

  constructor() {
    super();
    const shadow = this.attachShadow({ mode: 'open' });
    adoptStyles(shadow);
    const template = document.createElement('template');
    template.innerHTML = MARKUP;
    shadow.append(template.content);
    const $ = <T extends Element>(selector: string): T => shadow.querySelector<T>(selector) as T;
    this.#root = $('.root');
    this.#video = $('video');
    this.#still = $('.still');
    this.#overlay = $('.overlay');
    this.#file = $('input[type=file]');
    this.#live = $('.sr');
    this.#stage = $('.stage');
    this.#desc = $('.desc');
    shadow.addEventListener('click', this.#onClick);
    this.#file.addEventListener('change', () => {
      const file = this.#file.files?.[0];
      this.#file.value = '';
      if (file !== undefined) void this.captureFromFile(file);
    });
  }

  // ---- lifecycle -------------------------------------------------------------------------------

  connectedCallback(): void {
    for (const name of PROPERTIES) this.#upgradeProperty(name);
    if (!this.hasAttribute('role')) this.setAttribute('role', 'group');
    this.#applyStrings();
    this.#syncChrome();
    this.#scheme = window.matchMedia('(prefers-color-scheme: dark)');
    this.#scheme.addEventListener('change', this.#onScheme);
    // Pages switch themes by changing a class, a data attribute or inline custom properties on the
    // element, <html> or <body>. Watching those keeps the computed colours (automatic text on the
    // accent and the shutter, the colours drawn on the camera picture) in step without any call.
    this.#styleWatch = new MutationObserver(this.#queueRefresh);
    const watched = { attributes: true, attributeFilter: ['style', 'class', 'theme', 'data-theme', 'data-mode', 'data-color-scheme'] };
    this.#styleWatch.observe(this, watched);
    this.#styleWatch.observe(document.documentElement, watched);
    if (document.body !== null) this.#styleWatch.observe(document.body, watched);
    this.refreshTheme();
    this.#resize = new ResizeObserver(() => this.#layout());
    this.#resize.observe(this);
    this.#layout();
    document.addEventListener('visibilitychange', this.#onVisibility);
    this.addEventListener('keydown', this.#onKeydown);
    if (this.autostart && this.#state === 'idle') void this.start();
  }

  disconnectedCallback(): void {
    this.#resize?.disconnect();
    this.#resize = null;
    document.removeEventListener('visibilitychange', this.#onVisibility);
    this.removeEventListener('keydown', this.#onKeydown);
    this.#scheme?.removeEventListener('change', this.#onScheme);
    this.#scheme = null;
    this.#styleWatch?.disconnect();
    this.#styleWatch = null;
    this.#resumeOnVisible = false;
    this.#halt();
    this.#disposeDecoder();
    this.#setState('idle');
  }

  attributeChangedCallback(name: string): void {
    if (name === 'lang') this.#applyStrings();
    else if (name === 'theme') this.refreshTheme();
    else this.#syncChrome();
  }

  /** A property set before the class was defined shadows the accessor; move its value through the setter. */
  #upgradeProperty(name: (typeof PROPERTIES)[number]): void {
    if (!Object.prototype.hasOwnProperty.call(this, name)) return;
    const self = this as unknown as Record<string, unknown>;
    const value = self[name];
    delete self[name];
    self[name] = value;
  }

  // ---- options ---------------------------------------------------------------------------------

  get strings(): StringOverrides | undefined {
    return this.#s.strings;
  }
  set strings(v: StringOverrides | undefined) {
    this.#s.strings = v ?? undefined;
    this.#applyStrings();
  }

  get verifyOptions(): VerifyOptions | undefined {
    return this.#s.verifyOptions;
  }
  set verifyOptions(v: VerifyOptions | undefined) {
    this.#s.verifyOptions = v ?? undefined;
    this.#verdicts.clear();
  }

  get jpegQuality(): number {
    return this.#s.jpegQuality;
  }
  set jpegQuality(v: number) {
    this.#s.jpegQuality = clamp(Number(v), 0.5, 1, 0.92);
  }

  get resolution(): number {
    return this.#s.resolution;
  }
  set resolution(v: number) {
    this.#s.resolution = Math.round(clamp(Number(v), 640, 4096, 1920));
  }

  get holdMs(): number {
    return this.#s.holdMs;
  }
  set holdMs(v: number) {
    this.#s.holdMs = clamp(Number(v), 0, 5000, 600);
  }

  get haptics(): boolean {
    return this.#s.haptics;
  }
  set haptics(v: boolean) {
    this.#s.haptics = Boolean(v);
  }

  get wasmUrl(): string | undefined {
    return this.#s.wasmUrl;
  }
  set wasmUrl(v: string | undefined) {
    this.#s.wasmUrl = v ?? undefined;
  }

  get workerUrl(): string | undefined {
    return this.#s.workerUrl;
  }
  set workerUrl(v: string | undefined) {
    this.#s.workerUrl = v ?? undefined;
  }

  get review(): boolean {
    return !this.hasAttribute('no-review');
  }
  set review(v: boolean) {
    this.toggleAttribute('no-review', !v);
  }

  get allowUpload(): boolean {
    return !this.hasAttribute('no-upload');
  }
  set allowUpload(v: boolean) {
    this.toggleAttribute('no-upload', !v);
  }

  get requireValidSignature(): boolean {
    return this.hasAttribute('require-valid-signature');
  }
  set requireValidSignature(v: boolean) {
    this.toggleAttribute('require-valid-signature', Boolean(v));
    this.#verdicts.clear();
  }

  /** Show a close button and let Escape cancel. `captureFaydaCard` sets this. */
  get closable(): boolean {
    return this.hasAttribute('closable');
  }
  set closable(v: boolean) {
    this.toggleAttribute('closable', Boolean(v));
  }

  /** Start the camera as soon as the element is connected, without the start sheet. */
  get autostart(): boolean {
    return this.hasAttribute('autostart');
  }
  set autostart(v: boolean) {
    this.toggleAttribute('autostart', Boolean(v));
  }

  get facing(): 'environment' | 'user' {
    return this.getAttribute('facing') === 'user' ? 'user' : 'environment';
  }
  set facing(v: 'environment' | 'user') {
    this.setAttribute('facing', v === 'user' ? 'user' : 'environment');
  }

  get crop(): 'frame' | 'visible' {
    return this.getAttribute('crop') === 'visible' ? 'visible' : 'frame';
  }
  set crop(v: 'frame' | 'visible') {
    this.setAttribute('crop', v === 'visible' ? 'visible' : 'frame');
  }

  /**
   * Colours, radii and font. Writes `--fayda-*` custom properties on the element and the `theme`
   * attribute (for `mode`). Throws a ThemeError for an unusable value, naming the member.
   */
  get theme(): CaptureTheme | undefined {
    return this.#theme;
  }
  set theme(v: CaptureTheme | undefined) {
    const supports = (property: string, value: string): boolean => typeof CSS !== 'undefined' && CSS.supports(property, value);
    // Validate everything before changing anything, so a bad theme leaves the current one in place.
    const declarations = v === undefined || v === null ? [] : themeDeclarations(v, supports);
    for (const key of this.#themeKeys) this.style.removeProperty(key);
    for (const [key, value] of declarations) this.style.setProperty(key, value);
    this.#themeKeys = declarations.map(([key]) => key);
    this.#theme = v ?? undefined;
    if (v?.mode !== undefined) {
      this.setAttribute('theme', v.mode);
      this.#themeOwnsMode = true;
    } else if (this.#themeOwnsMode) {
      this.removeAttribute('theme'); // a theme without `mode` follows the system again
      this.#themeOwnsMode = false;
    }
    this.refreshTheme();
  }

  /**
   * Recomputes what CSS alone cannot: black or white text on the accent and on the shutter, and the
   * colours drawn on the camera picture. Runs by itself when the theme, the mode or the page's
   * styles change; call it only after changing styles in a way the element cannot observe (for
   * example a stylesheet rule on an unrelated ancestor).
   */
  refreshTheme(): void {
    if (!this.isConnected) return;
    const root = this.#root;
    root.style.removeProperty('--_on-accent-auto');
    root.style.removeProperty('--_on-shutter-auto');
    const css = getComputedStyle(root);
    const overridden = (token: string): boolean => css.getPropertyValue(`--_o-${token}`).trim() !== '';
    // The built-in accents have their own text colours; a custom one gets the more legible of black and white.
    if (overridden('accent') && !overridden('on-accent')) {
      const rgb = this.#resolve('--_accent');
      if (rgb !== null) root.style.setProperty('--_on-accent-auto', readableOn(...rgb));
    }
    if (!overridden('on-shutter')) {
      const rgb = this.#resolve('--_shutter');
      if (rgb !== null) root.style.setProperty('--_on-shutter-auto', readableOn(...rgb));
    }
    const asCss = (rgb: [number, number, number] | null, fallback: string): string => (rgb === null ? fallback : `rgb(${rgb[0]} ${rgb[1]} ${rgb[2]})`);
    this.#colors = {
      highlight: asCss(this.#resolve('--_highlight'), this.#colors.highlight),
      danger: asCss(this.#resolve('--_danger'), this.#colors.danger),
    };
    if (this.#state === 'review') this.#paint();
  }

  /** The sRGB value of a colour token as the browser computes it here (modes, overrides, color-mix). */
  #resolve(token: string): [number, number, number] | null {
    const probe = this.#root.querySelector<HTMLElement>('.probe');
    if (probe === null) return null;
    probe.style.color = `var(${token})`;
    const computed = getComputedStyle(probe).color;
    return parseComputedColor(computed) ?? toRgb(computed);
  }

  #queueRefresh = (): void => {
    if (this.#refreshQueued) return;
    this.#refreshQueued = true;
    requestAnimationFrame(() => {
      this.#refreshQueued = false;
      this.refreshTheme();
    });
  };

  /** Applies several options at once. */
  configure(options: CaptureOptions): this {
    const o = options;
    if (o.theme !== undefined) this.theme = o.theme;
    if (o.lang !== undefined) this.lang = o.lang;
    if (o.strings !== undefined) this.strings = o.strings;
    if (o.verifyOptions !== undefined) this.verifyOptions = o.verifyOptions;
    if (o.requireValidSignature !== undefined) this.requireValidSignature = o.requireValidSignature;
    if (o.review !== undefined) this.review = o.review;
    if (o.allowUpload !== undefined) this.allowUpload = o.allowUpload;
    if (o.facing !== undefined) this.facing = o.facing;
    if (o.crop !== undefined) this.crop = o.crop;
    if (o.jpegQuality !== undefined) this.jpegQuality = o.jpegQuality;
    if (o.resolution !== undefined) this.resolution = o.resolution;
    if (o.holdMs !== undefined) this.holdMs = o.holdMs;
    if (o.haptics !== undefined) this.haptics = o.haptics;
    if (o.wasmUrl !== undefined) this.wasmUrl = o.wasmUrl;
    if (o.workerUrl !== undefined) this.workerUrl = o.workerUrl;
    return this;
  }

  // ---- read-only state -------------------------------------------------------------------------

  get state(): CaptureState {
    return this.#state;
  }

  /** The current error while `state` is `'error'`, else null. */
  get error(): CaptureError | null {
    return this.#error;
  }

  /** The hint on screen while scanning, else null. */
  get hint(): HintCode | null {
    return this.#state === 'scanning' ? this.#hintShown : null;
  }

  get torchAvailable(): boolean {
    return this.#camera?.torchAvailable ?? false;
  }

  /** Where QR decoding runs once the decoder is loaded: a worker, or the main thread as a fallback. */
  get decoderMode(): 'worker' | 'main' | null {
    return this.#decoder?.mode ?? null;
  }

  // ---- actions ---------------------------------------------------------------------------------

  /**
   * Opens the camera and starts looking for the QR code. Never rejects: failures put the element in
   * the `error` state and fire `fayda-error`.
   */
  start(): Promise<void> {
    if (this.#state === 'starting' || this.#state === 'scanning') return Promise.resolve();
    return this.#begin();
  }

  /** Stops the camera and returns to the start sheet. Any photo awaiting review is discarded. */
  stop(): void {
    this.#resumeOnVisible = false;
    this.#halt();
    this.#setState('idle');
  }

  /** `stop()` plus a `fayda-cancel` event. The close button and Escape call this. */
  cancel(): void {
    this.stop();
    this.dispatchEvent(new CustomEvent('fayda-cancel', { bubbles: true, composed: true }));
  }

  /** Discards the photo under review and scans again. */
  retake(): Promise<void> {
    if (this.#state !== 'review' && this.#state !== 'done') return Promise.resolve();
    return this.#begin();
  }

  /** Accepts the photo under review: fires `fayda-capture` and moves to `done`. */
  confirm(): void {
    const capture = this.#pending;
    if (capture === null) return;
    this.#pending = null;
    this.#releaseStill();
    this.#verdicts.clear();
    this.#disposeDecoder();
    this.#root.dataset['verified'] = String(capture.result.signature.signatureValid);
    this.#renderDone();
    this.#setState('done');
    const valid = capture.result.signature.signatureValid;
    this.#announce(valid ? this.#t.doneTitle : this.#t.doneTitleUnverified);
    this.dispatchEvent(new CustomEvent<FaydaCapture>('fayda-capture', { detail: capture, bubbles: true, composed: true }));
  }

  async setTorch(on: boolean): Promise<void> {
    const camera = this.#camera;
    if (camera === null || !camera.torchAvailable) return;
    try {
      await camera.setTorch(on);
    } catch {
      // Some devices advertise a torch and then refuse it; the button simply stays off.
    }
    this.#syncChrome();
  }

  /** Switches to the next camera, if the device has more than one. */
  async switchCamera(): Promise<void> {
    if (this.#state !== 'scanning') return;
    const ids = await cameraIds();
    if (ids.length < 2 || this.#state !== 'scanning') return;
    const current = this.#camera?.deviceId;
    this.#deviceId = ids[((current === undefined ? -1 : ids.indexOf(current)) + 1) % ids.length];
    await this.#begin();
  }

  /**
   * Checks a photo the user already has, with the same rule as the camera: it is accepted only if a
   * Fayda QR code can be decoded in it. The upload button calls this.
   */
  async captureFromFile(file: Blob): Promise<void> {
    this.#halt();
    const run = this.#run;
    this.#error = null;
    this.#setState('processing');
    try {
      await this.#preflight();
      const decoder = await this.#loadDecoder();
      let photo: ImageBitmap;
      try {
        photo = await createImageBitmap(file);
      } catch {
        throw new FaydaCaptureError('PHOTO_UNREADABLE', 'the file is not a readable image');
      }
      const { width, height } = photo;
      const frame = await decoder.still(photo);
      if (run !== this.#run) return;
      let rejected = false;
      for (const raw of frame.symbols) {
        if (!raw.valid) continue;
        const verdict = this.#verdict(keyOf(raw.bytes), raw.bytes);
        await verdict.settled;
        if (run !== this.#run) return;
        if (verdict.status === 'accepted' && verdict.result !== null) {
          this.#finish(
            { image: file, width, height, source: 'upload', payloadBytes: verdict.bytes, payload: new TextDecoder().decode(verdict.bytes), result: verdict.result, qr: quadOf(raw.corners), capturedAt: Date.now() },
            false,
          );
          return;
        }
        if (verdict.status === 'rejected') rejected = true;
      }
      throw rejected
        ? new FaydaCaptureError('SIGNATURE_INVALID', 'the QR signature in the photo is not valid')
        : new FaydaCaptureError('NO_QR_IN_PHOTO', 'no readable Fayda QR code was found in the photo');
    } catch (err) {
      if (run === this.#run) this.#fail(toCaptureError(err, 'ENGINE_FAILED'));
    }
  }

  // ---- camera session --------------------------------------------------------------------------

  async #begin(): Promise<void> {
    this.#halt();
    const run = this.#run;
    this.#error = null;
    this.#setState('starting');
    const loading = this.#loadDecoder();
    loading.catch(() => undefined); // awaited below; this only prevents an unhandled-rejection report
    let camera: Camera | null = null;
    try {
      await this.#preflight();
      camera = await openCamera(this.#video, {
        facing: this.facing,
        deviceId: this.#deviceId,
        resolution: this.#s.resolution,
        portrait: this.#stage.clientHeight > this.#stage.clientWidth,
      });
      const decoder = await loading;
      if (run !== this.#run) {
        camera.stop();
        return;
      }
      this.#camera = camera;
      // Mirror the preview like a mirror for cameras that face the user. Desktop webcams do not say
      // which way they face; phones (coarse pointer) are assumed to use the back camera.
      this.#mirror = camera.facing === 'user' || (camera.facing === undefined && !window.matchMedia('(pointer: coarse)').matches);
      this.#root.toggleAttribute('data-mirror', this.#mirror);
      this.#gate = new CaptureGate({ holdMs: this.#s.holdMs });
      this.refreshTheme();
      this.#setState('scanning');
      this.#applyHint('searching');
      this.#syncChrome();
      void cameraIds().then((ids) => {
        this.#cameraCount = ids.length;
        this.#syncChrome();
      });
      this.#paint();
      void this.#loop(run, decoder);
    } catch (err) {
      camera?.stop();
      if (run === this.#run) this.#fail(toCaptureError(err, 'CAMERA_FAILED'));
    }
  }

  /** Fails early and loudly on unusable `verifyOptions` (for example a malformed key). */
  async #preflight(): Promise<void> {
    try {
      await verifyFaydaAsync('', this.#s.verifyOptions);
    } catch (err) {
      throw new FaydaCaptureError('ENGINE_FAILED', `verifyOptions cannot be used: ${err instanceof Error ? err.message : 'invalid options'}`);
    }
  }

  #loadDecoder(): Promise<Decoder> {
    if (this.#decoderPromise === null) {
      const p = createDecoder({ wasmUrl: this.#s.wasmUrl, workerUrl: this.#s.workerUrl });
      this.#decoderPromise = p;
      p.then(
        (decoder) => {
          if (this.#decoderPromise === p) this.#decoder = decoder;
        },
        () => {
          if (this.#decoderPromise === p) this.#decoderPromise = null;
        },
      );
    }
    return this.#decoderPromise;
  }

  #disposeDecoder(): void {
    const p = this.#decoderPromise;
    this.#decoderPromise = null;
    this.#decoder = null;
    p?.then(
      (decoder) => decoder.dispose(),
      () => undefined,
    );
  }

  /** Ends the camera session and forgets everything derived from it. Does not change `state`. */
  #halt(): void {
    this.#run++;
    this.#camera?.stop();
    this.#camera = null;
    this.#cameraCount = 0;
    this.#pending = null;
    this.#reviewQr = null;
    this.#releaseStill();
    this.#verdicts.clear();
    this.#decoder?.clear();
    this.#track = null;
    this.#shown = null;
    clearTimeout(this.#hintTimer);
    this.#hintTimer = undefined;
    clearTimeout(this.#verifyTimer);
    this.#verifyTimer = undefined;
    this.#root.removeAttribute('data-verifying');
    this.#hintShown = null;
    this.#hintWanted = null;
    delete this.#root.dataset['tone'];
    this.#setProgress(0);
  }

  async #loop(run: number, decoder: Decoder): Promise<void> {
    const video = this.#video;
    const alive = (): boolean => run === this.#run && this.#state === 'scanning';
    let last = 0;
    let failures = 0;
    while (alive()) {
      await nextVideoFrame(video);
      if (!alive()) return;
      if (video.readyState < 2 || video.videoWidth === 0) {
        await sleep(120);
        continue;
      }
      const wait = MIN_FRAME_INTERVAL_MS - (performance.now() - last);
      if (wait > 0) await sleep(wait);
      if (!alive()) return;
      last = performance.now();

      let frame;
      try {
        frame = await decoder.frame(video);
        failures = 0;
      } catch {
        if (!alive()) return;
        if (++failures >= MAX_DECODE_FAILURES) {
          this.#disposeDecoder();
          this.#fail(new FaydaCaptureError('ENGINE_FAILED', 'the QR decoder stopped working'));
          return;
        }
        continue;
      }
      if (!alive()) return;

      const now = performance.now();
      const view = coverTransform(frame.width, frame.height, this.#stage.clientWidth, this.#stage.clientHeight);
      const out = this.#gate.push({ t: now, visible: view.visible, symbols: frame.symbols.map((s) => this.#classify(s)), luma: frame.luma });
      if (out.target !== null) this.#track = { view: this.#toViewQuad(out.target.quad, view), status: out.target.status, t: now };
      this.#setProgress(out.progress);
      this.#wantHint(out.hint);
      if (out.capture && out.target !== null) {
        if (await this.#take(run, decoder, out.target, view.visible)) return;
        if (!alive()) return;
        this.#gate.reset();
      }
    }
  }

  #classify(raw: RawSymbol): GateSymbol {
    const quad = quadOf(raw.corners);
    if (!raw.valid) return { quad, status: 'unreadable', key: null };
    const key = keyOf(raw.bytes);
    return { quad, status: this.#verdict(key, raw.bytes).status, key };
  }

  /** Parses a decoded content once and starts its signature check; later frames reuse the answer. */
  #verdict(key: string, bytes: Uint8Array): Verdict {
    const known = this.#verdicts.get(key);
    if (known !== undefined) return known;
    if (this.#verdicts.size >= 8) this.#verdicts.clear();
    const options = this.#s.verifyOptions;
    let fayda = false;
    try {
      fayda = parseFayda(bytes, options).document === 'fayda';
    } catch {
      fayda = false;
    }
    let verdict: Verdict;
    if (!fayda) {
      verdict = { status: 'foreign', result: null, bytes, settled: Promise.resolve() };
    } else {
      const requireValid = this.requireValidSignature;
      const settled = verifyFaydaAsync(bytes, options).then(
        (result) => {
          verdict.result = result;
          verdict.status = requireValid && !result.signature.signatureValid ? 'rejected' : 'accepted';
        },
        () => {
          verdict.status = 'rejected';
        },
      );
      verdict = { status: 'pending', result: null, bytes, settled };
    }
    this.#verdicts.set(key, verdict);
    return verdict;
  }

  /** Turns the frame the gate just approved into the photo. False means "keep scanning". */
  async #take(run: number, decoder: Decoder, target: GateSymbol, visible: Rect): Promise<boolean> {
    const verdict = target.key === null ? undefined : this.#verdicts.get(target.key);
    if (verdict === undefined || verdict.result === null) return false;
    const crop = this.crop === 'visible' ? { x: Math.round(visible.x), y: Math.round(visible.y), width: Math.round(visible.width), height: Math.round(visible.height) } : null;
    let shot;
    try {
      // The decoder still holds the frame it just analysed: the one the QR code was decoded in.
      shot = await decoder.grab(crop, this.#s.jpegQuality);
    } catch {
      return false;
    }
    if (run !== this.#run) return true;
    this.#finish(
      {
        image: shot.blob,
        width: shot.width,
        height: shot.height,
        source: 'camera',
        payloadBytes: verdict.bytes,
        payload: new TextDecoder().decode(verdict.bytes),
        result: verdict.result,
        qr: crop === null ? target.quad : translateQuad(target.quad, -crop.x, -crop.y),
        capturedAt: Date.now(),
      },
      true,
    );
    return true;
  }

  #finish(capture: FaydaCapture, fromCamera: boolean): void {
    this.#halt();
    this.#pending = capture;
    this.#stillUrl = URL.createObjectURL(capture.image);
    this.#still.src = this.#stillUrl;
    if (fromCamera) this.#celebrate();
    this.#announce(this.#t.hints.captured);
    if (!this.review) {
      this.confirm();
      return;
    }
    this.#reviewQr = { quad: capture.qr, width: capture.width, height: capture.height };
    this.#renderSignature(capture.result.signature.signatureValid);
    this.#setState('review');
    if (fromCamera) {
      // A short "verifying" step over the photo: the signature check is already done, this lets the
      // user see that something was checked before being asked to confirm.
      this.#root.setAttribute('data-verifying', '');
      this.#announce(this.#t.verifying);
      this.#verifyTimer = setTimeout(() => {
        this.#verifyTimer = undefined;
        this.#root.removeAttribute('data-verifying');
      }, VERIFY_MS);
    }
    this.#paint();
  }

  #fail(error: FaydaCaptureError): void {
    this.#halt();
    this.#error = { code: error.code, message: error.message };
    this.#setState('error');
    this.#renderDesc(); // also when already in the error state, e.g. a second rejected photo
    this.#announce(this.#t.errors[error.code][0]);
    this.dispatchEvent(new CustomEvent<CaptureError>('fayda-error', { detail: this.#error, bubbles: true, composed: true }));
  }

  #releaseStill(): void {
    if (this.#stillUrl !== null) URL.revokeObjectURL(this.#stillUrl);
    this.#stillUrl = null;
    this.#still.removeAttribute('src');
  }

  // ---- rendering -------------------------------------------------------------------------------

  #setState(state: CaptureState): void {
    if (this.#state === state) return;
    this.#state = state;
    this.#root.dataset['state'] = state;
    this.#renderDesc();
    this.#setProgress(0);
    this.#syncChrome();
    // Clears what the camera overlay showed in the previous state (and restarts it when scanning).
    this.#paint();
    if (state === 'starting') this.#announce(this.#t.starting);
    if (state === 'processing') this.#announce(this.#t.processing);
    this.#focusFor(state);
    this.dispatchEvent(new CustomEvent('fayda-state', { detail: { state }, bubbles: true, composed: true }));
  }

  /** Moves focus to the state's main control when the user caused the change, never on first render. */
  #focusFor(state: CaptureState): void {
    const selector = FOCUS_IN[state];
    if (selector === undefined || !(this.#engaged || this.closable)) return;
    const target = this.#root.querySelector<HTMLElement>(selector);
    requestAnimationFrame(() => target?.focus({ preventScroll: true }));
  }

  /** Controls whose presence or role depends on the state, the options or the camera. */
  #syncChrome(): void {
    const t = this.#t;
    const state = this.#state;
    const q = (selector: string): HTMLElement[] => Array.from(this.#root.querySelectorAll<HTMLElement>(selector));
    // The small round buttons keep their place when unavailable, so the shutter stays centred.
    const slot = (el: HTMLElement, on: boolean): void => {
      el.classList.toggle('placeholder', !on);
      (el as HTMLButtonElement).disabled = !on;
      el.toggleAttribute('aria-hidden', !on);
    };
    for (const el of q('[data-act=cancel]')) el.hidden = !this.closable;
    for (const el of q('[data-act=flip]')) el.hidden = !(state === 'scanning' && this.#cameraCount > 1);
    for (const el of q('.round[data-act=upload]')) slot(el, this.allowUpload && (state === 'idle' || state === 'scanning' || state === 'error'));
    for (const el of q('.round[data-act=torch]')) {
      slot(el, state === 'scanning' && this.torchAvailable);
      const on = this.#camera?.torchOn ?? false;
      el.setAttribute('aria-pressed', String(on));
      el.setAttribute('aria-label', on ? t.torchOff : t.torchOn);
    }
    const shutter = this.#root.querySelector<HTMLButtonElement>('.shutter');
    if (shutter !== null) {
      const [mode, act, label, enabled] =
        state === 'review' ? ['again', 'retake', t.retake, true]
        : state === 'error' ? ['again', 'start', t.tryAgain, true]
        : state === 'scanning' ? ['auto', 'start', t.capturing, false]
        : ['start', 'start', t.startCamera, state === 'idle'];
      this.#root.dataset['shutter'] = mode;
      shutter.dataset['act'] = act;
      shutter.setAttribute('aria-label', label);
      shutter.disabled = !enabled;
    }
  }

  #applyStrings(): void {
    const lang = this.getAttribute('lang') ?? this.closest('[lang]')?.getAttribute('lang') ?? null;
    this.#t = resolveStrings(lang, this.#s.strings);
    const t = this.#t;
    const table = t as unknown as Record<string, unknown>;
    for (const el of this.#root.querySelectorAll<HTMLElement>('[data-t]')) {
      const text = table[el.dataset['t'] ?? ''];
      if (typeof text === 'string') el.textContent = text;
    }
    if (this.#ownLabel || !this.hasAttribute('aria-label')) {
      this.setAttribute('aria-label', t.label);
      this.#ownLabel = true;
    }
    this.#root.querySelector('[data-act=cancel]')?.setAttribute('aria-label', t.back);
    this.#root.querySelector('[data-act=flip]')?.setAttribute('aria-label', t.switchCamera);
    this.#root.querySelector('.round[data-act=upload]')?.setAttribute('aria-label', t.uploadPhoto);
    this.#renderDesc();
    this.#renderDone();
    if (this.#pending !== null) this.#renderSignature(this.#pending.result.signature.signatureValid);
    this.#syncChrome();
  }

  /** The description under the progress bar: the instruction, the live guidance, or the error. */
  #renderDesc(): void {
    const t = this.#t;
    const desc = this.#desc;
    switch (this.#state) {
      case 'scanning':
        desc.textContent = t.hints[this.#hintShown ?? 'searching'];
        break;
      case 'review':
        desc.textContent = t.reviewBody;
        break;
      case 'error': {
        const error = this.#error;
        if (error === null) break;
        const [title, body] = t.errors[error.code];
        const strong = document.createElement('strong');
        strong.textContent = title;
        const fromPhoto = PHOTO_ERRORS.has(error.code);
        desc.replaceChildren(strong, ` ${!fromPhoto && this.allowUpload ? `${body} ${t.orUpload}` : body}`);
        break;
      }
      default:
        desc.textContent = t.introBody;
    }
  }

  #renderDone(): void {
    const valid = this.#root.dataset['verified'] !== 'false';
    (this.#root.querySelector('.done-title') as HTMLElement).textContent = valid ? this.#t.doneTitle : this.#t.doneTitleUnverified;
    (this.#root.querySelector('.done-body') as HTMLElement).textContent = valid ? this.#t.doneBody : this.#t.doneBodyUnverified;
  }

  #renderSignature(signatureValid: boolean): void {
    const el = this.#root.querySelector<HTMLElement>('.check-signature');
    if (el === null) return;
    el.dataset['ok'] = String(signatureValid);
    el.textContent = signatureValid ? this.#t.reviewVerified : this.#t.reviewUnverified;
  }

  #layout(): void {
    const w = this.#stage.clientWidth;
    const h = this.#stage.clientHeight;
    if (w === 0 || h === 0) return;
    const g = guideRect(w, h);
    const r = g.width * (3.18 / 85.6); // the ID-1 card's own corner radius, to scale
    const style = this.#root.style;
    style.setProperty('--gx', `${g.x}px`);
    style.setProperty('--gy', `${g.y}px`);
    style.setProperty('--gw', `${g.width}px`);
    style.setProperty('--gh', `${g.height}px`);
    style.setProperty('--gr', `${r}px`);
    const arm = Math.min(28, g.width * 0.12);
    this.#root.querySelector('.frame .corners')?.setAttribute('d', bracketPath(g.width, g.height, Math.max(r, 6), arm));
    // The sample card's brackets sit 6 px outside it.
    const card = this.#root.querySelector<HTMLElement>('.art .card');
    if (card !== null && card.clientWidth > 0) {
      const cw = card.clientWidth + 12;
      const ch = card.clientHeight + 12;
      const path = this.#root.querySelector('.art .brackets path');
      path?.setAttribute('d', bracketPath(cw, ch, 8, Math.min(22, cw * 0.12)));
    }
    if (this.#state === 'review' || this.#state === 'done') this.#paint();
  }

  /** `hold` is the hold-still countdown, 0 to 1: it drives the ring and the step progress bar. */
  #setProgress(hold: number): void {
    const k = Math.max(0, Math.min(1, hold));
    const style = this.#root.style;
    style.setProperty('--_hold', k.toFixed(3));
    const progress = PROGRESS[this.#state] + (this.#state === 'scanning' ? SCAN_SPAN * k : 0);
    style.setProperty('--_progress', progress.toFixed(3));
    this.#root.querySelector('.progress')?.setAttribute('aria-valuenow', String(Math.round(progress * 100)));
  }

  #wantHint(code: HintCode): void {
    this.#hintWanted = code;
    if (code === this.#hintShown) return;
    const wait = HINT_MIN_MS - (performance.now() - this.#hintSince);
    if (wait <= 0 || this.#hintShown === null) {
      this.#applyHint(code);
    } else if (this.#hintTimer === undefined) {
      this.#hintTimer = setTimeout(() => {
        this.#hintTimer = undefined;
        if (this.#state === 'scanning' && this.#hintWanted !== null && this.#hintWanted !== this.#hintShown) this.#applyHint(this.#hintWanted);
      }, wait);
    }
  }

  #applyHint(code: HintCode): void {
    this.#hintShown = code;
    this.#hintWanted = code;
    this.#hintSince = performance.now();
    // The tone colours the brackets and, for refusals, the description.
    this.#root.dataset['tone'] = HINT_TONE[code];
    this.#renderDesc();
    if (HINT_TONE[code] === 'bad' || performance.now() - this.#spokenAt >= SPEAK_MIN_MS) this.#announce(this.#t.hints[code]);
    this.dispatchEvent(new CustomEvent('fayda-hint', { detail: { hint: code }, bubbles: true, composed: true }));
  }

  /** Screen-reader announcement. The visible description changes too often to be a live region itself. */
  #announce(text: string): void {
    this.#spokenAt = performance.now();
    this.#live.textContent = text;
  }

  #celebrate(): void {
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const flash = this.#root.querySelector('.flash');
    if (!calm && typeof flash?.animate === 'function') {
      flash.animate([{ opacity: 0 }, { opacity: 0.7, offset: 0.25 }, { opacity: 0 }], { duration: 240, easing: 'ease-out' });
    }
    if (this.#s.haptics) {
      try {
        navigator.vibrate?.(35);
      } catch {
        // Vibration is a nicety; browsers may block it.
      }
    }
  }

  #toViewQuad(quad: Quad, view: CoverTransform): Quad {
    const w = this.#stage.clientWidth;
    const m = (i: 0 | 1 | 2 | 3) => toView(quad[i], view, w, this.#mirror);
    return [m(0), m(1), m(2), m(3)];
  }

  /** Draws the tint that follows the QR code. Runs every animation frame while scanning. */
  #paint = (): void => {
    cancelAnimationFrame(this.#raf);
    const canvas = this.#overlay;
    const g = canvas.getContext('2d');
    if (g === null) return;
    const w = this.#stage.clientWidth;
    const h = this.#stage.clientHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const outline = (q: readonly { x: number; y: number }[], color: string, alpha: number, fill: number): void => {
      const c = quadCenter(q as Quad);
      // Drawn slightly outside the symbol so the outline does not cover its edge modules.
      const grown = q.map((p) => ({ x: c.x + (p.x - c.x) * 1.08, y: c.y + (p.y - c.y) * 1.08 }));
      g.beginPath();
      grown.forEach((p, i) => (i === 0 ? g.moveTo(p.x, p.y) : g.lineTo(p.x, p.y)));
      g.closePath();
      g.lineJoin = 'round';
      g.lineWidth = 2;
      g.fillStyle = color;
      g.strokeStyle = color;
      g.globalAlpha = alpha * fill;
      g.fill();
      g.globalAlpha = alpha;
      g.stroke();
      g.globalAlpha = 1;
    };
    if (this.#state === 'review') {
      // Where the QR code was read in the photo under review.
      const r = this.#reviewQr;
      if (r !== null) {
        const t = containTransform(r.width, r.height, w, h);
        outline(r.quad.map((p) => toView(p, t, w, false)), this.#colors.highlight, 1, 0.28);
      }
      return;
    }
    if (this.#state !== 'scanning') return;

    const track = this.#track;
    if (track !== null) {
      const age = performance.now() - track.t;
      const alpha = age < 350 ? 1 : 1 - (age - 350) / 300;
      if (alpha <= 0) {
        this.#track = null;
        this.#shown = null;
      } else {
        this.#shown = this.#shown === null ? track.view : lerpQuad(this.#shown, track.view, 0.35);
        if (track.status === 'accepted' || track.status === 'pending') outline(this.#shown, this.#colors.highlight, alpha, 0.3);
        else if (track.status === 'unreadable') outline(this.#shown, '#ffffff', alpha * 0.7, 0);
        else outline(this.#shown, this.#colors.danger, alpha, 0.2);
      }
    }
    this.#raf = requestAnimationFrame(this.#paint);
  };

  // ---- input -----------------------------------------------------------------------------------

  #onClick = (e: Event): void => {
    const el = (e.target as Element | null)?.closest?.('[data-act]');
    if (el === null || el === undefined || (el as HTMLButtonElement).disabled) return;
    this.#engaged = true;
    switch (el.getAttribute('data-act')) {
      case 'start':
        void this.start();
        break;
      case 'upload':
        this.#file.click();
        break;
      case 'cancel':
        this.cancel();
        break;
      case 'torch':
        void this.setTorch(!(this.#camera?.torchOn ?? false));
        break;
      case 'flip':
        void this.switchCamera();
        break;
      case 'retake':
        void this.retake();
        break;
      case 'confirm':
        this.confirm();
        break;
      case 'done':
        this.stop();
        this.dispatchEvent(new CustomEvent('fayda-done', { bubbles: true, composed: true }));
        break;
    }
  };

  #onKeydown = (e: KeyboardEvent): void => {
    if (e.key === 'Escape' && this.closable) {
      e.preventDefault();
      this.cancel();
    }
  };

  #onScheme = (): void => {
    // Only `auto` follows the system; the CSS does the switch, this re-reads the drawn colours.
    requestAnimationFrame(() => this.refreshTheme());
  };

  /** Releases the camera while the page is hidden, and picks up again when it returns. */
  #onVisibility = (): void => {
    if (document.hidden) {
      if (this.#state === 'scanning' || this.#state === 'starting') {
        this.#halt();
        this.#setState('idle');
        this.#resumeOnVisible = true;
      }
    } else if (this.#resumeOnVisible) {
      this.#resumeOnVisible = false;
      void this.start();
    }
  };
}
