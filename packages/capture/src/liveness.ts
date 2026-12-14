// <fayda-liveness>: a face liveness check in the look of <fayda-capture>. The front camera streams
// small frames to your server, which asks for a few head movements in an order it draws at random
// and decides from what it sees whether a live person is in front of the camera (and, when it holds
// the photo of a card it verified, whether it is that person). This element only shows what the
// server says: it never judges a frame itself, and what it reports is advisory. The server keeps the
// verdict (fayda-verify's LivenessGateway does).
//
// Flow: idle -> starting -> checking -> verifying -> done, with `error` reachable from anywhere.
//
// PRIVACY: while checking, frames go to `endpoint` (your own server) and nowhere else. They are cut
// to the part of the camera picture shown in the box, scaled down, and never kept here.

import { openCamera, type Camera } from './camera.js';
import { FaydaLivenessError, toLivenessError } from './errors.js';
import { coverTransform } from './geometry.js';
import { fill, resolveLivenessStrings, type LivenessStringOverrides, type LivenessStrings } from './liveness-strings.js';
import { LIVENESS_MARKUP, LIVENESS_STYLES } from './liveness-styles.js';
import { faceOval, instructionFor, outcomeScreen, overallProgress, parseOutcome, parseView, secondsLeft, stepLabel, type Instruction, type Oval } from './liveness-view.js';
import { luminance, type CaptureTheme } from './theme.js';
import { adoptStyles, cssRgb, ThemeBinding, type Rgb } from './theming.js';
import type { LivenessChallenge, LivenessError, LivenessHint, LivenessOptions, LivenessOutcome, LivenessState, LivenessView } from './types.js';

// Importing this module on a server (SSR) must not throw, so fall back to an empty base class there.
const Base: typeof HTMLElement = (globalThis as { HTMLElement?: typeof HTMLElement }).HTMLElement ?? (class {} as unknown as typeof HTMLElement);

/** Frames go one at a time, at most this often (about 9 a second); the server needs 2.5 a second at least. */
const FRAME_INTERVAL_MS = 110;
/** The camera is asked for this long edge; frames are cut to the camera box, then scaled to `frameSize`. */
const CAMERA_EDGE = 960;
/** An instruction stays up at least this long unless the step changes, so the text does not flicker. */
const SAY_MIN_MS = 450;
const SPEAK_MIN_MS = 1500;
/** The ring glows and a tick shows this long when a movement is done. */
const FLASH_MS = 650;
const DEFAULT_ENDPOINT = '/fayda/liveness';
/** Request header carrying the check's id. */
export const SESSION_HEADER = 'x-fayda-session';

/** The control that takes focus when a state begins because of the user. */
const FOCUS_IN: Partial<Record<LivenessState, string>> = { error: '.shutter', done: '.btn' };

/** Properties that may have been set before the element class was defined (see #upgradeProperty). */
const PROPERTIES = ['endpoint', 'strings', 'headers', 'haptics', 'frameSize', 'jpegQuality', 'showOutcome', 'closable', 'autostart', 'theme'] as const;

interface Settings {
  strings: LivenessStringOverrides | undefined;
  headers: Record<string, string> | undefined;
  haptics: boolean;
  frameSize: number;
  jpegQuality: number;
}

/** The theme's colours, as drawn on the canvases. */
interface Palette {
  accent: Rgb;
  success: Rgb;
  warning: Rgb;
  border: Rgb;
  bg: Rgb;
  text: Rgb;
  /** The background is dark. */
  dark: boolean;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const clamp = (v: number, lo: number, hi: number, dflt: number): number => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : dflt);
const ease = (x: number): number => x * x * (3 - 2 * x);

function toJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
}

/** The events of `<fayda-liveness>`, for typed listeners. They all bubble and cross the shadow boundary. */
export interface FaydaLivenessEventMap {
  /** The check ended. Advisory: your server holds the verdict. */
  'fayda-liveness': CustomEvent<LivenessOutcome>;
  /** The user tapped Continue after a check that passed. */
  'fayda-done': CustomEvent<undefined>;
  'fayda-cancel': CustomEvent<undefined>;
  'fayda-error': CustomEvent<LivenessError>;
  'fayda-state': CustomEvent<{ state: LivenessState }>;
  'fayda-hint': CustomEvent<{ hint: LivenessHint | null }>;
}

// Typed listeners: `fayda-error`, `fayda-state` and `fayda-hint` carry other details than <fayda-capture>'s.
export interface FaydaLivenessElement {
  addEventListener<K extends keyof FaydaLivenessEventMap>(type: K, listener: (this: FaydaLivenessElement, ev: FaydaLivenessEventMap[K]) => unknown, options?: boolean | AddEventListenerOptions): void;
  addEventListener<K extends keyof HTMLElementEventMap>(type: K, listener: (this: FaydaLivenessElement, ev: HTMLElementEventMap[K]) => unknown, options?: boolean | AddEventListenerOptions): void;
  addEventListener(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions): void;
  removeEventListener<K extends keyof FaydaLivenessEventMap>(type: K, listener: (this: FaydaLivenessElement, ev: FaydaLivenessEventMap[K]) => unknown, options?: boolean | EventListenerOptions): void;
  removeEventListener<K extends keyof HTMLElementEventMap>(type: K, listener: (this: FaydaLivenessElement, ev: HTMLElementEventMap[K]) => unknown, options?: boolean | EventListenerOptions): void;
  removeEventListener(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions): void;
}

/**
 * The `<fayda-liveness>` custom element. Register it with `defineFaydaLiveness()` or by importing
 * `@fayda-verify/capture/define`.
 *
 * Attributes: `endpoint`, `autostart`, `closable`, `no-outcome`, `lang`, `theme`. Everything in
 * {@link LivenessOptions} is also a property.
 *
 * Events (all bubble): `fayda-liveness` (detail: {@link LivenessOutcome}, advisory), `fayda-done` (the
 * user tapped Continue after a check that passed), `fayda-cancel`, `fayda-error` (detail:
 * {@link LivenessError}), `fayda-state` (detail: `{ state }`), `fayda-hint` (detail: `{ hint }`).
 */
export class FaydaLivenessElement extends Base {
  static readonly observedAttributes = ['lang', 'closable', 'theme'];

  readonly #root: HTMLElement;
  readonly #video: HTMLVideoElement;
  readonly #overlay: HTMLCanvasElement;
  readonly #demo: HTMLCanvasElement;
  readonly #stage: HTMLElement;
  readonly #ask: HTMLElement;
  readonly #sub: HTMLElement;
  readonly #step: HTMLElement;
  readonly #dots: HTMLElement;
  readonly #timer: HTMLElement;
  readonly #live: HTMLElement;
  readonly #themes: ThemeBinding;

  readonly #s: Settings = { strings: undefined, headers: undefined, haptics: true, frameSize: 480, jpegQuality: 0.72 };
  #t: LivenessStrings = resolveLivenessStrings('en');
  #ownLabel = false;

  #state: LivenessState = 'idle';
  #error: LivenessError | null = null;
  #outcome: LivenessOutcome | null = null;
  /** Bumped whenever the current check ends; async work compares against it to bail out. */
  #run = 0;
  #camera: Camera | null = null;
  #session: string | null = null;
  #view: LivenessView | null = null;
  #hint: LivenessHint | null = null;
  #engaged = false;
  #resumeOnVisible = false;

  // Drawing
  #raf = 0;
  /** The share of the ring shown, eased towards the server's progress. */
  #ring = 0;
  #flashUntil = 0;
  #palette: Palette = { accent: [76, 0, 130], success: [24, 210, 102], warning: [245, 165, 36], border: [206, 206, 206], bg: [255, 255, 255], text: [0, 0, 0], dark: false };

  // Instruction
  #said: Instruction | null = null;
  #saidKey = '';
  #saidAt = 0;
  #sayTimer: ReturnType<typeof setTimeout> | undefined;
  #spokenAt = 0;

  constructor() {
    super();
    const shadow = this.attachShadow({ mode: 'open' });
    adoptStyles(shadow, LIVENESS_STYLES);
    const template = document.createElement('template');
    template.innerHTML = LIVENESS_MARKUP;
    shadow.append(template.content);
    const $ = <T extends Element>(selector: string): T => shadow.querySelector<T>(selector) as T;
    this.#root = $('.root');
    this.#video = $('video');
    this.#overlay = $('.overlay');
    this.#demo = $('.demo');
    this.#stage = $('.stage');
    this.#ask = $('.ask');
    this.#sub = $('.sub');
    this.#step = $('.status .step');
    this.#dots = $('.status .dots');
    this.#timer = $('.status .timer');
    this.#live = $('.sr');
    this.#themes = new ThemeBinding(this, this.#root, () => this.#onThemeRefresh());
    shadow.addEventListener('click', this.#onClick);
  }

  // ---- lifecycle -------------------------------------------------------------------------------

  connectedCallback(): void {
    for (const name of PROPERTIES) this.#upgradeProperty(name);
    if (!this.hasAttribute('role')) this.setAttribute('role', 'group');
    this.#applyStrings();
    this.#syncChrome();
    this.#themes.connect();
    this.#renderProgress();
    document.addEventListener('visibilitychange', this.#onVisibility);
    this.addEventListener('keydown', this.#onKeydown);
    this.#schedulePaint();
    if (this.autostart && this.#state === 'idle') void this.start();
  }

  disconnectedCallback(): void {
    document.removeEventListener('visibilitychange', this.#onVisibility);
    this.removeEventListener('keydown', this.#onKeydown);
    this.#themes.disconnect();
    this.#resumeOnVisible = false;
    this.#halt();
    this.#setState('idle');
    cancelAnimationFrame(this.#raf);
    this.#raf = 0;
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

  /** Where the server's routes are: `start`, `frame` and `finish` are POSTed below it. */
  get endpoint(): string {
    return this.getAttribute('endpoint') ?? DEFAULT_ENDPOINT;
  }
  set endpoint(v: string) {
    if (v === undefined || v === null || v === '') this.removeAttribute('endpoint');
    else this.setAttribute('endpoint', String(v));
  }

  get strings(): LivenessStringOverrides | undefined {
    return this.#s.strings;
  }
  set strings(v: LivenessStringOverrides | undefined) {
    this.#s.strings = v ?? undefined;
    this.#applyStrings();
  }

  get headers(): Record<string, string> | undefined {
    return this.#s.headers;
  }
  set headers(v: Record<string, string> | undefined) {
    this.#s.headers = v ?? undefined;
  }

  get haptics(): boolean {
    return this.#s.haptics;
  }
  set haptics(v: boolean) {
    this.#s.haptics = Boolean(v);
  }

  get frameSize(): number {
    return this.#s.frameSize;
  }
  set frameSize(v: number) {
    this.#s.frameSize = Math.round(clamp(Number(v), 240, 960, 480));
  }

  get jpegQuality(): number {
    return this.#s.jpegQuality;
  }
  set jpegQuality(v: number) {
    this.#s.jpegQuality = clamp(Number(v), 0.5, 0.95, 0.72);
  }

  /**
   * Say on the done screen how the check went. Default true; the `no-outcome` attribute turns it off,
   * and the done screen then only says the check is complete. See {@link LivenessOptions.showOutcome}.
   */
  get showOutcome(): boolean {
    return !this.hasAttribute('no-outcome');
  }
  set showOutcome(v: boolean) {
    this.toggleAttribute('no-outcome', !v);
  }

  /** Show a back button and let Escape cancel. `checkFaydaLiveness` sets this. */
  get closable(): boolean {
    return this.hasAttribute('closable');
  }
  set closable(v: boolean) {
    this.toggleAttribute('closable', Boolean(v));
  }

  /** Start as soon as the element is connected, without the start sheet. */
  get autostart(): boolean {
    return this.hasAttribute('autostart');
  }
  set autostart(v: boolean) {
    this.toggleAttribute('autostart', Boolean(v));
  }

  /** Colours, radii and font: the same theme as `<fayda-capture>`. Throws a ThemeError for an unusable value. */
  get theme(): CaptureTheme | undefined {
    return this.#themes.theme;
  }
  set theme(v: CaptureTheme | undefined) {
    this.#themes.theme = v;
  }

  /** Recomputes the colours CSS cannot (text on the accent, the guide drawn over the camera). Runs by itself on theme changes. */
  refreshTheme(): void {
    this.#themes.refresh();
  }

  /** Applies several options at once. */
  configure(options: LivenessOptions): this {
    const o = options;
    if (o.theme !== undefined) this.theme = o.theme;
    if (o.lang !== undefined) this.lang = o.lang;
    if (o.strings !== undefined) this.strings = o.strings;
    if (o.endpoint !== undefined) this.endpoint = o.endpoint;
    if (o.headers !== undefined) this.headers = o.headers;
    if (o.haptics !== undefined) this.haptics = o.haptics;
    if (o.frameSize !== undefined) this.frameSize = o.frameSize;
    if (o.jpegQuality !== undefined) this.jpegQuality = o.jpegQuality;
    if (o.showOutcome !== undefined) this.showOutcome = o.showOutcome;
    return this;
  }

  // ---- read-only state -------------------------------------------------------------------------

  get state(): LivenessState {
    return this.#state;
  }

  /** The current error while `state` is `'error'`, else null. */
  get error(): LivenessError | null {
    return this.#error;
  }

  /** The last check's outcome once `state` is `'done'`, else null. Advisory: see {@link LivenessOutcome}. */
  get outcome(): LivenessOutcome | null {
    return this.#outcome;
  }

  /** The current step of the check as the server last described it, while checking. */
  get view(): LivenessView | null {
    return this.#state === 'checking' ? this.#view : null;
  }

  // ---- actions ---------------------------------------------------------------------------------

  /**
   * Opens the front camera and starts a check on the server. Never rejects: failures put the element
   * in the `error` state and fire `fayda-error`.
   */
  start(): Promise<void> {
    if (this.#state === 'starting' || this.#state === 'checking' || this.#state === 'verifying') return Promise.resolve();
    return this.#begin();
  }

  /** Stops the camera and the check, and returns to the start sheet. */
  stop(): void {
    this.#resumeOnVisible = false;
    this.#halt();
    this.#setState('idle');
  }

  /** `stop()` plus a `fayda-cancel` event. The back button and Escape call this. */
  cancel(): void {
    this.stop();
    this.dispatchEvent(new CustomEvent('fayda-cancel', { bubbles: true, composed: true }));
  }

  // ---- the check -------------------------------------------------------------------------------

  async #begin(): Promise<void> {
    this.#halt();
    const run = this.#run;
    this.#error = null;
    this.#outcome = null;
    delete this.#root.dataset['outcome'];
    this.#setState('starting');
    let camera: Camera | null = null;
    try {
      camera = await openCamera(this.#video, { facing: 'user', resolution: CAMERA_EDGE, portrait: window.innerHeight > window.innerWidth });
      if (run !== this.#run) {
        camera.stop();
        return;
      }
      this.#camera = camera;
      const answer = await this.#post('start', JSON.stringify({}), 'application/json');
      const session = (answer as Record<string, unknown>)['session'];
      const view = parseView(answer);
      if (typeof session !== 'string' || session.length === 0 || session.length > 200 || view === null) {
        throw new FaydaLivenessError('SERVER_UNAVAILABLE', 'the server did not start a check');
      }
      if (run !== this.#run) return;
      this.#session = session;
      this.#setState('checking');
      this.#onView(view);
      void this.#loop(run);
    } catch (err) {
      if (run !== this.#run) return;
      camera?.stop();
      this.#fail(toLivenessError(err, 'SERVER_UNAVAILABLE'));
    }
  }

  async #loop(run: number): Promise<void> {
    const alive = (): boolean => run === this.#run && this.#state === 'checking';
    const grab = document.createElement('canvas');
    const g = grab.getContext('2d', { alpha: false });
    if (g === null) {
      this.#fail(new FaydaLivenessError('CAMERA_FAILED', 'frames could not be drawn'));
      return;
    }
    const video = this.#video;
    while (alive()) {
      const began = performance.now();
      if (video.readyState < 2 || video.videoWidth === 0) {
        await sleep(100);
        continue;
      }
      // Only the part of the picture shown in the box: what the server measures is what the user sees.
      const shown = coverTransform(video.videoWidth, video.videoHeight, this.#stage.clientWidth || 1, this.#stage.clientHeight || 1).visible;
      const k = Math.min(1, this.#s.frameSize / Math.max(shown.width, shown.height));
      grab.width = Math.max(1, Math.round(shown.width * k));
      grab.height = Math.max(1, Math.round(shown.height * k));
      g.drawImage(video, shown.x, shown.y, shown.width, shown.height, 0, 0, grab.width, grab.height);
      const frame = await toJpeg(grab, this.#s.jpegQuality);
      if (!alive()) return;
      if (frame === null) {
        await sleep(FRAME_INTERVAL_MS);
        continue;
      }
      let view: LivenessView | null;
      try {
        view = parseView(await this.#post('frame', frame, 'image/jpeg'));
      } catch (err) {
        if (alive()) this.#fail(toLivenessError(err, 'SESSION_LOST'));
        return;
      }
      if (!alive()) return;
      if (view === null) {
        this.#fail(new FaydaLivenessError('SESSION_LOST', 'the server sent an answer that is not a check step'));
        return;
      }
      this.#onView(view);
      if (view.state === 'done' || view.state === 'failed') {
        await this.#finish(run);
        return;
      }
      await sleep(Math.max(0, FRAME_INTERVAL_MS - (performance.now() - began)));
    }
  }

  async #finish(run: number): Promise<void> {
    const session = this.#session;
    if (session === null) return;
    this.#setState('verifying');
    let outcome: LivenessOutcome | null;
    try {
      outcome = parseOutcome(await this.#post('finish', JSON.stringify({ session }), 'application/json'), session);
    } catch (err) {
      if (run === this.#run) this.#fail(toLivenessError(err, 'SESSION_LOST'));
      return;
    }
    if (run !== this.#run) return;
    if (outcome === null) {
      this.#fail(new FaydaLivenessError('SESSION_LOST', 'the server sent no verdict'));
      return;
    }
    this.#halt();
    this.#outcome = outcome;
    const screen = outcomeScreen(outcome, this.#t, this.showOutcome);
    this.#root.dataset['outcome'] = screen.tone;
    this.#root.dataset['verified'] = String(screen.tone === 'pass' || screen.tone === 'complete');
    this.#renderDone();
    this.#setState('done');
    this.#announce(screen.say[0]);
    if (outcome.passed === true || screen.tone === 'complete') this.#vibrate([30, 50, 30]); // a hidden outcome must not show through the vibration either
    this.dispatchEvent(new CustomEvent<LivenessOutcome>('fayda-liveness', { detail: outcome, bubbles: true, composed: true }));
  }

  /** POSTs to `endpoint`/`step`. Rejects with a FaydaLivenessError; answers are parsed by the caller. */
  async #post(step: 'start' | 'frame' | 'finish', body: BodyInit, type: string): Promise<unknown> {
    const code = step === 'start' ? 'SERVER_UNAVAILABLE' : 'SESSION_LOST';
    const headers: Record<string, string> = { ...(this.#s.headers ?? {}), 'content-type': type };
    if (this.#session !== null) headers[SESSION_HEADER] = this.#session;
    let res: Response;
    try {
      res = await fetch(`${this.endpoint.replace(/\/+$/, '')}/${step}`, { method: 'POST', headers, body, credentials: 'same-origin', cache: 'no-store' });
    } catch {
      throw new FaydaLivenessError(code, 'the server could not be reached');
    }
    const data: unknown = await res.json().catch(() => null);
    if (!res.ok || typeof data !== 'object' || data === null) throw new FaydaLivenessError(code, `the server answered ${res.status} to ${step}`);
    return data;
  }

  /** Ends the camera session and forgets the check. Does not change `state` or the last outcome. */
  #halt(): void {
    this.#run++;
    this.#camera?.stop();
    this.#camera = null;
    this.#session = null;
    this.#view = null;
    this.#hint = null;
    this.#ring = 0;
    this.#flashUntil = 0;
    clearTimeout(this.#sayTimer);
    this.#sayTimer = undefined;
    delete this.#root.dataset['tone'];
  }

  #fail(error: FaydaLivenessError): void {
    this.#halt();
    this.#error = { code: error.code, message: error.message };
    this.#setState('error');
    this.#renderText(true); // also when already in the error state
    this.#announce(this.#t.errors[error.code][0]);
    this.dispatchEvent(new CustomEvent<LivenessError>('fayda-error', { detail: this.#error, bubbles: true, composed: true }));
  }

  /** One answer from the server while checking. */
  #onView(view: LivenessView): void {
    const before = this.#view;
    this.#view = view;
    if (before !== null && view.step > before.step) {
      this.#ring = 0;
      this.#flashUntil = performance.now() + FLASH_MS;
      this.#vibrate(35);
    } else if (before !== null && before.state !== 'challenge' && view.state === 'challenge') {
      this.#ring = 0;
    }
    if (view.hint !== this.#hint) {
      this.#hint = view.hint;
      this.dispatchEvent(new CustomEvent('fayda-hint', { detail: { hint: view.hint }, bubbles: true, composed: true }));
    }
    this.#renderText(before === null || before.state !== view.state || before.step !== view.step);
    this.#renderProgress();
    this.#renderStatus();
  }

  // ---- rendering -------------------------------------------------------------------------------

  #setState(state: LivenessState): void {
    if (this.#state === state) return;
    this.#state = state;
    this.#root.dataset['state'] = state;
    this.#renderText(true);
    this.#syncChrome();
    this.#renderProgress();
    this.#renderStatus();
    this.#schedulePaint();
    if (state === 'starting') this.#announce(this.#t.starting);
    if (state === 'verifying') this.#announce(this.#t.verifying);
    this.#focusFor(state);
    this.dispatchEvent(new CustomEvent('fayda-state', { detail: { state }, bubbles: true, composed: true }));
  }

  /** Moves focus to the state's main control when the user caused the change, never on first render. */
  #focusFor(state: LivenessState): void {
    const selector = FOCUS_IN[state];
    if (selector === undefined || !(this.#engaged || this.closable)) return;
    requestAnimationFrame(() => {
      const target = Array.from(this.#root.querySelectorAll<HTMLElement>(selector)).find((el) => el.offsetParent !== null);
      target?.focus({ preventScroll: true });
    });
  }

  #syncChrome(): void {
    const t = this.#t;
    const state = this.#state;
    for (const el of this.#root.querySelectorAll<HTMLElement>('[data-act=cancel]')) el.hidden = !this.closable;
    const shutter = this.#root.querySelector<HTMLButtonElement>('.shutter');
    if (shutter !== null) {
      const again = state === 'error';
      this.#root.dataset['shutter'] = again ? 'again' : 'start';
      shutter.setAttribute('aria-label', again ? t.tryAgain : t.start);
      shutter.disabled = state !== 'idle' && state !== 'error';
    }
  }

  #applyStrings(): void {
    const lang = this.getAttribute('lang') ?? this.closest('[lang]')?.getAttribute('lang') ?? null;
    this.#t = resolveLivenessStrings(lang, this.#s.strings);
    const table = this.#t as unknown as Record<string, unknown>;
    for (const el of this.#root.querySelectorAll<HTMLElement>('[data-t]')) {
      const text = table[el.dataset['t'] ?? ''];
      if (typeof text === 'string') el.textContent = text;
    }
    if (this.#ownLabel || !this.hasAttribute('aria-label')) {
      this.setAttribute('aria-label', this.#t.label);
      this.#ownLabel = true;
    }
    this.#root.querySelector('[data-act=cancel]')?.setAttribute('aria-label', this.#t.back);
    this.#said = null;
    this.#renderText(true);
    this.#renderStatus();
    this.#renderDone();
    this.#syncChrome();
  }

  /** What the description says in the current state. */
  #instruction(): Instruction {
    const t = this.#t;
    switch (this.#state) {
      case 'checking':
        return this.#view === null ? { title: t.baseline[0], body: t.baseline[1], tone: 'neutral' } : instructionFor(this.#view, t);
      case 'verifying':
        return { title: t.verifying, body: '', tone: 'good' };
      case 'error': {
        const [title, body] = this.#error === null ? ['', t.introBody] : t.errors[this.#error.code];
        return { title, body, tone: 'bad' };
      }
      default:
        return { title: '', body: t.introBody, tone: 'neutral' };
    }
  }

  /**
   * Shows the instruction for the current state. A change within the same step waits until the
   * previous text has been up for SAY_MIN_MS; `urgent` (a new state or step) shows it at once.
   */
  #renderText(urgent: boolean): void {
    const next = this.#instruction();
    const key = `${this.#state}:${this.#view?.state ?? ''}:${this.#view?.step ?? ''}`;
    const shown = this.#said;
    if (shown !== null && shown.title === next.title && shown.body === next.body && shown.tone === next.tone) return;
    const wait = SAY_MIN_MS - (performance.now() - this.#saidAt);
    if (!urgent && key === this.#saidKey && wait > 0) {
      if (this.#sayTimer === undefined) {
        this.#sayTimer = setTimeout(() => {
          this.#sayTimer = undefined;
          this.#renderText(true);
        }, wait);
      }
      return;
    }
    clearTimeout(this.#sayTimer);
    this.#sayTimer = undefined;
    const titleChanged = shown?.title !== next.title;
    const newStep = key !== this.#saidKey;
    this.#said = next;
    this.#saidKey = key;
    this.#saidAt = performance.now();
    this.#ask.textContent = next.title;
    this.#sub.textContent = next.body;
    this.#root.dataset['tone'] = next.tone;
    // The description changes too often to be a live region; the instruction is announced instead.
    if (this.#state === 'checking' && next.title !== '' && (titleChanged || next.tone === 'warn') && (newStep || performance.now() - this.#spokenAt >= SPEAK_MIN_MS)) {
      this.#announce(next.body === '' ? next.title : `${next.title}. ${next.body}`);
    }
  }

  #renderProgress(): void {
    const progress = overallProgress(this.#state, this.#view);
    this.#root.style.setProperty('--_progress', progress.toFixed(3));
    this.#root.querySelector('.progress')?.setAttribute('aria-valuenow', String(Math.round(progress * 100)));
  }

  /** Under the camera while checking: "Step 2 of 3", a dot per movement, and the time left. */
  #renderStatus(): void {
    const view = this.#state === 'checking' || this.#state === 'verifying' ? this.#view : null;
    this.#step.textContent = view === null ? '' : stepLabel(view, this.#t);
    const total = view?.total ?? 0;
    if (this.#dots.childElementCount !== total) this.#dots.replaceChildren(...Array.from({ length: total }, () => document.createElement('i')));
    this.#dots.querySelectorAll('i').forEach((dot, i) => {
      const done = view !== null && (i < view.step || view.state === 'done');
      dot.className = done ? 'done' : view?.state === 'challenge' && i === view.step ? 'now' : '';
    });
    const left = view === null || this.#state !== 'checking' ? null : secondsLeft(view);
    this.#timer.textContent = left === null ? '' : fill(this.#t.secondsLeft, { seconds: left });
    this.#timer.dataset['low'] = String(left !== null && left <= 3);
  }

  #renderDone(): void {
    const outcome = this.#outcome;
    if (outcome === null) return;
    const [title, body] = outcomeScreen(outcome, this.#t, this.showOutcome).say;
    (this.#root.querySelector('.done-title') as HTMLElement).textContent = title;
    (this.#root.querySelector('.done-body') as HTMLElement).textContent = body;
  }

  /** Screen-reader announcement. */
  #announce(text: string): void {
    this.#spokenAt = performance.now();
    this.#live.textContent = text;
  }

  #vibrate(pattern: number | number[]): void {
    if (!this.#s.haptics) return;
    try {
      navigator.vibrate?.(pattern);
    } catch {
      // Vibration is a nicety; browsers may block it.
    }
  }

  #onThemeRefresh(): void {
    const get = (token: string, fallback: Rgb): Rgb => this.#themes.resolve(token) ?? fallback;
    const p = this.#palette;
    const bg = get('--_bg', p.bg);
    this.#palette = {
      accent: get('--_accent', p.accent),
      success: get('--_success', p.success),
      warning: get('--_warning', p.warning),
      border: get('--_border', p.border),
      bg,
      text: get('--_text', p.text),
      dark: luminance(...bg) < 0.4,
    };
    this.#schedulePaint();
  }

  #schedulePaint(): void {
    if (this.#raf === 0 && this.isConnected) this.#raf = requestAnimationFrame(this.#paint);
  }

  /** Draws the guide over the camera and the small head. Runs every animation frame while checking. */
  #paint = (now: number): void => {
    this.#raf = 0;
    const live = this.#state === 'checking' || this.#state === 'verifying';
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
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
    if (!live || w === 0 || h === 0) return;
    this.#drawGuide(g, faceOval(w, h), now, calm);
    this.#drawDemo(now, calm, dpr);
    this.#raf = requestAnimationFrame(this.#paint);
  };

  #drawGuide(g: CanvasRenderingContext2D, o: Oval, now: number, calm: boolean): void {
    const p = this.#palette;
    const v = this.#view;
    const w = this.#stage.clientWidth;
    const h = this.#stage.clientHeight;
    // The picture round the guide is frosted in the background colour: the face is what matters.
    g.fillStyle = cssRgb(p.bg, 0.62);
    g.beginPath();
    g.rect(0, 0, w, h);
    g.ellipse(o.cx, o.cy, o.rx, o.ry, 0, 0, Math.PI * 2, true);
    g.fill('evenodd');

    let target = 0;
    let colour = p.accent;
    if (this.#state === 'verifying' || v?.state === 'done') {
      target = 1;
      colour = p.success;
    } else if (v?.state === 'challenge') {
      target = v.progress;
      colour = target < 0 ? p.warning : target >= 1 ? p.success : p.accent;
    } else if (v?.state === 'baseline' || v?.state === 'neutral') {
      target = Math.max(0, v.progress);
      colour = p.success;
    }
    this.#ring += (target - this.#ring) * (calm ? 1 : 0.28);
    const flash = now < this.#flashUntil;
    ring(g, o, 1, cssRgb(p.border, p.dark ? 1 : 0.95), 4);
    if (flash) {
      g.save();
      g.shadowColor = cssRgb(p.success, 0.8);
      g.shadowBlur = 18;
      ring(g, o, 1, cssRgb(p.success), 6);
      g.restore();
      tick(g, o, (this.#flashUntil - now) / FLASH_MS, p.success);
    } else if (Math.abs(this.#ring) > 0.01) {
      ring(g, o, Math.abs(this.#ring), cssRgb(colour), 6);
    }
    if (v?.state === 'baseline' && !calm) {
      // A slow pulse while a good straight-on view is being found.
      ring(g, { ...o, rx: o.rx + 7, ry: o.ry + 7 }, 1, cssRgb(p.accent, 0.18 + 0.14 * Math.sin(now / 350)), 2);
    }
    if (v?.state === 'challenge' && v.challenge !== null && !flash) arrows(g, v.challenge, o, p, calm ? 0.25 : (now % 1400) / 1400);
  }

  /** The small head beside the instruction, acting the movement out as seen in the mirrored picture. */
  #drawDemo(now: number, calm: boolean, dpr: number): void {
    const canvas = this.#demo;
    const size = Math.round(52 * dpr);
    if (canvas.width !== size) {
      canvas.width = size;
      canvas.height = size;
    }
    const g = canvas.getContext('2d');
    if (g === null) return;
    g.setTransform(size / 112, 0, 0, size / 112, 0, 0);
    g.clearRect(0, 0, 112, 112);
    const v = this.#view;
    const id = v?.state === 'challenge' ? v.challenge : null;
    const t = calm ? 0.5 : (now % 2200) / 2200;
    // Go there, hold, come back.
    const e = t < 0.35 ? ease(t / 0.35) : t < 0.7 ? 1 : 1 - ease((t - 0.7) / 0.3);
    head(g, id, id === null ? 0 : e, this.#palette, v?.state === 'baseline' && !calm ? (now / 900) % 1 : null);
  }

  // ---- input -----------------------------------------------------------------------------------

  #onClick = (e: Event): void => {
    const el = (e.target as Element | null)?.closest?.('[data-act]');
    if (el === null || el === undefined || (el as HTMLButtonElement).disabled) return;
    this.#engaged = true;
    switch (el.getAttribute('data-act')) {
      case 'start':
        void this.start();
        break;
      case 'cancel':
        this.cancel();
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

  /** A check cannot survive a hidden page (the server sees frames stop): stop, and start afresh on return. */
  #onVisibility = (): void => {
    if (document.hidden) {
      if (this.#state === 'starting' || this.#state === 'checking') {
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

// ---- drawing helpers -----------------------------------------------------------------------------

/** Part of the oval's outline, from the top, clockwise. */
function ring(g: CanvasRenderingContext2D, o: Oval, share: number, colour: string, width: number): void {
  g.save();
  g.lineWidth = width;
  g.lineCap = 'round';
  g.strokeStyle = colour;
  g.beginPath();
  g.ellipse(o.cx, o.cy, o.rx, o.ry, 0, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.min(1, share));
  g.stroke();
  g.restore();
}

function tick(g: CanvasRenderingContext2D, o: Oval, fade: number, colour: Rgb): void {
  const size = Math.min(o.rx, o.ry) * 0.42;
  g.save();
  g.globalAlpha = Math.max(0, Math.min(1, fade * 1.5));
  g.lineWidth = Math.max(5, size * 0.16);
  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.strokeStyle = cssRgb(colour);
  g.beginPath();
  g.moveTo(o.cx - size * 0.55, o.cy + size * 0.02);
  g.lineTo(o.cx - size * 0.12, o.cy + size * 0.42);
  g.lineTo(o.cx + size * 0.6, o.cy - size * 0.4);
  g.stroke();
  g.restore();
}

/** Arrows round the guide, in the person's own directions as seen in the mirrored picture. They glide. */
function arrows(g: CanvasRenderingContext2D, id: LivenessChallenge, o: Oval, p: Palette, t: number): void {
  const unit = o.rx;
  g.save();
  g.strokeStyle = cssRgb(p.accent);
  g.fillStyle = cssRgb(p.accent);
  g.lineWidth = Math.max(3, unit * 0.06);
  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.shadowColor = cssRgb(p.bg, 0.9);
  g.shadowBlur = 6;
  const chevrons = (dx: number, dy: number, x0: number, y0: number): void => {
    // Three chevrons lighting up one after another, outwards: this way.
    const size = unit * 0.13;
    for (let i = 0; i < 3; i++) {
      const x = x0 + dx * unit * (0.24 + i * 0.24);
      const y = y0 + dy * unit * (0.24 + i * 0.24);
      g.globalAlpha = 0.3 + 0.7 * (0.5 + 0.5 * Math.cos((t - i / 3) * Math.PI * 2));
      g.beginPath();
      g.moveTo(x - dx * size * 0.5 - dy * size, y - dy * size * 0.5 - dx * size);
      g.lineTo(x + dx * size * 0.5, y + dy * size * 0.5);
      g.lineTo(x - dx * size * 0.5 + dy * size, y - dy * size * 0.5 + dx * size);
      g.stroke();
    }
    g.globalAlpha = 1;
  };
  if (id === 'turn_left' || id === 'turn_right') {
    const dir = id === 'turn_left' ? -1 : 1;
    chevrons(dir, 0, o.cx + dir * o.rx, o.cy - o.ry * 0.12);
  } else if (id === 'look_up' || id === 'look_down') {
    const dir = id === 'look_up' ? -1 : 1;
    for (const side of [-1, 1]) chevrons(0, dir, o.cx + side * (o.rx + unit * 0.3), o.cy - dir * unit * 0.36);
  } else {
    // Closer: arrows out from the guide's corners, growing and shrinking.
    const glide = 0.5 + 0.5 * Math.sin(t * Math.PI * 2);
    const head = unit * 0.11;
    for (const [ax, ay] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
      const x0 = o.cx + ax * o.rx * 0.76;
      const y0 = o.cy + ay * o.ry * 0.76;
      const d = unit * (0.16 + 0.1 * glide);
      const x1 = x0 + ax * d;
      const y1 = y0 + ay * d;
      const a = Math.atan2(y1 - y0, x1 - x0);
      g.beginPath();
      g.moveTo(x0, y0);
      g.lineTo(x1, y1);
      g.stroke();
      g.beginPath();
      g.moveTo(x1 + Math.cos(a) * head, y1 + Math.sin(a) * head);
      g.lineTo(x1 + Math.cos(a + 2.4) * head, y1 + Math.sin(a + 2.4) * head);
      g.lineTo(x1 + Math.cos(a - 2.4) * head, y1 + Math.sin(a - 2.4) * head);
      g.closePath();
      g.fill();
    }
  }
  g.restore();
}

/** A drawn head in a 112 x 112 box that turns, comes closer or nods by `e` (0 to 1) of the movement. */
function head(g: CanvasRenderingContext2D, id: LivenessChallenge | null, e: number, p: Palette, sweep: number | null): void {
  g.save();
  g.translate(56, 60);
  let scale = 1;
  let shift = 0;
  let nod = 0;
  if (id === 'closer') scale = 1 + 0.3 * e;
  if (id === 'turn_left') shift = -e;
  if (id === 'turn_right') shift = e;
  if (id === 'look_up') nod = -e;
  if (id === 'look_down') nod = e;
  g.scale(scale, scale);
  g.fillStyle = cssRgb(p.text, 0.16);
  g.beginPath();
  g.ellipse(0, 50, 38, 20, 0, Math.PI, 0);
  g.fill();
  const w = 28 * (1 - 0.18 * Math.abs(shift));
  const hh = 34;
  g.fillStyle = p.dark ? cssRgb(p.border) : cssRgb(p.bg);
  g.beginPath();
  g.ellipse(0, -4, w, hh, 0, 0, Math.PI * 2);
  g.fill();
  // The features move across the face on a turn, and up or down on a nod.
  const fx = shift * 13;
  const fy = nod * 7;
  g.fillStyle = cssRgb(p.text, 0.85);
  for (const sx of [-1, 1]) {
    const squash = 1 - 0.45 * Math.max(0, sx * -shift);
    g.beginPath();
    g.ellipse(fx + sx * 10 * (1 - 0.25 * Math.abs(shift)), -10 + fy, 3.4 * squash, 4.2, 0, 0, Math.PI * 2);
    g.fill();
  }
  g.strokeStyle = cssRgb(p.text, 0.85);
  g.lineWidth = 2.6;
  g.lineCap = 'round';
  g.beginPath();
  g.moveTo(fx * 1.25, -2 + fy);
  g.lineTo(fx * 1.25 + shift * 4, 7 + fy);
  g.lineTo(fx * 1.25 - 2, 8 + fy);
  g.stroke();
  g.beginPath();
  g.arc(fx * 1.1, 14 + fy, 6.5, 0.2 * Math.PI, 0.8 * Math.PI);
  g.stroke();
  if (sweep !== null) {
    // A light sweeps over the face while it is being found.
    const y = -4 - hh + sweep * 2 * hh;
    g.strokeStyle = cssRgb(p.accent, 0.85);
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(-w, y);
    g.lineTo(w, y);
    g.stroke();
  }
  g.restore();
}
