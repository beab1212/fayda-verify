// <fayda-kyc>: the whole identity check in one element, in front of fayda-verify's FaydaKyc on your
// server. It asks for consent (and the FAN, when the server wants it), scans the card with
// <fayda-capture>, runs the face check with <fayda-liveness>, and shows the server's decision. Which
// steps there are, how many tries, what happens on each outcome: all of it is the server's, read from
// its `config` and `application` routes. This element decides nothing.
//
//   <fayda-kyc endpoint="/kyc"></fayda-kyc>
//   el.addEventListener('fayda-kyc', (e) => e.detail.status);   // approved | review | rejected
//
// Resuming is free: the application lives on the server, so a reload (or another tab) picks it up
// where it was left.
//
// PRIVACY: the card photo and the frames go to `endpoint` (your own server) and nowhere else.

import { FaydaCaptureElement } from './element.js';
import { FaydaLivenessElement } from './liveness.js';
import { resolveKycStrings, type KycStringOverrides, type KycStrings } from './kyc-strings.js';
import { KYC_MARKUP, KYC_STYLES } from './kyc-styles.js';
import { fanDigits, formatFan, messageFor, parseApplication, parseConfig, progressFor, screenFor, type KycApplicationView, type KycConfig, type KycResult, type KycScreen } from './kyc-view.js';
import type { CaptureTheme } from './theme.js';
import { adoptStyles, ThemeBinding } from './theming.js';
import type { CaptureOptions, LivenessOptions } from './types.js';

const Base: typeof HTMLElement = (globalThis as { HTMLElement?: typeof HTMLElement }).HTMLElement ?? (class {} as unknown as typeof HTMLElement);

const DEFAULT_ENDPOINT = '/kyc';
/** Header every POST carries: FaydaKyc refuses POSTs without it (a cross-site page cannot send it). */
export const KYC_HEADER = 'x-fayda-kyc';
const PROPERTIES = ['endpoint', 'strings', 'headers', 'privacyUrl', 'capture', 'liveness', 'closable', 'theme'] as const;
/** How often, and how long, a busy server is asked again. */
const BUSY_RETRIES = 3;
const BUSY_WAIT_MS = 1500;

/** Settings of `<fayda-kyc>` and `startFaydaKyc`. */
export interface KycOptions {
  /** Where FaydaKyc is mounted on your server. Default `/kyc`. Use your own origin. */
  endpoint?: string;
  /** UI language: `'en'` or `'am'`. Default: the nearest `lang` attribute, else English. Passed on to the card scan and the face check. */
  lang?: string;
  /** Colours, radii and font, for every screen: the same theme as `<fayda-capture>`. */
  theme?: CaptureTheme;
  /** Replacements for this element's texts (the card scan and face check take theirs in `capture` and `liveness`). */
  strings?: KycStringOverrides;
  /** Extra request headers for every call, e.g. a CSRF token of your own. */
  headers?: Record<string, string>;
  /** Your privacy notice, linked next to the consent box. */
  privacyUrl?: string;
  /** Options for the card scan, e.g. `{ workerUrl, verifyOptions, allowUpload: false }`. */
  capture?: Omit<CaptureOptions, 'lang' | 'theme'>;
  /** Options for the face check, e.g. `{ frameSize: 480, strings: {…} }`. */
  liveness?: Omit<LivenessOptions, 'endpoint' | 'lang' | 'theme' | 'headers' | 'showOutcome'>;
}

/** A failure talking to the server. */
export interface KycError {
  readonly code: 'OFFLINE' | 'BUSY' | 'LIMIT' | 'FAILED';
  readonly message: string;
}

export interface FaydaKycEventMap {
  /** The server decided: approved, review or rejected. Advisory: act on your server's own record. */
  'fayda-kyc': CustomEvent<KycResult>;
  /** The user tapped Done on the decision. */
  'fayda-done': CustomEvent<undefined>;
  'fayda-cancel': CustomEvent<undefined>;
  'fayda-error': CustomEvent<KycError>;
  /** The screen changed: `intro`, `card`, `face`, `message`, `result`, `error`. For analytics. */
  'fayda-step': CustomEvent<{ screen: string }>;
}

export interface FaydaKycElement {
  addEventListener<K extends keyof FaydaKycEventMap>(type: K, listener: (this: FaydaKycElement, ev: FaydaKycEventMap[K]) => unknown, options?: boolean | AddEventListenerOptions): void;
  addEventListener<K extends keyof HTMLElementEventMap>(type: K, listener: (this: FaydaKycElement, ev: HTMLElementEventMap[K]) => unknown, options?: boolean | AddEventListenerOptions): void;
  addEventListener(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions): void;
  removeEventListener<K extends keyof FaydaKycEventMap>(type: K, listener: (this: FaydaKycElement, ev: FaydaKycEventMap[K]) => unknown, options?: boolean | EventListenerOptions): void;
  removeEventListener<K extends keyof HTMLElementEventMap>(type: K, listener: (this: FaydaKycElement, ev: HTMLElementEventMap[K]) => unknown, options?: boolean | EventListenerOptions): void;
  removeEventListener(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions): void;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly body: Record<string, unknown>,
  ) {
    super(`the server answered ${status}`);
  }
}

/** Which of `strings.errors` says each error. */
const ERROR_TEXT = { OFFLINE: 'offline', BUSY: 'busy', LIMIT: 'limit', FAILED: 'failed' } as const;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * The `<fayda-kyc>` custom element. Register it with `defineFaydaKyc()` or by importing
 * `@fayda-verify/capture/define`.
 *
 * Attributes: `endpoint`, `closable`, `lang`, `theme`, `privacy-url`. Everything in {@link KycOptions}
 * is also a property.
 *
 * Events (all bubble): `fayda-kyc` (detail: {@link KycResult}, once the server has decided),
 * `fayda-done`, `fayda-cancel`, `fayda-error` (detail: {@link KycError}), `fayda-step`.
 */
export class FaydaKycElement extends Base {
  static readonly observedAttributes = ['lang', 'closable', 'theme'];

  readonly #root: HTMLElement;
  readonly #form: HTMLFormElement;
  readonly #fan: HTMLInputElement;
  readonly #consent: HTMLInputElement;
  readonly #next: HTMLButtonElement;
  readonly #child: HTMLElement;
  readonly #live: HTMLElement;
  readonly #themes: ThemeBinding;

  #t: KycStrings = resolveKycStrings('en');
  #ownLabel = false;
  #s: { strings: KycStringOverrides | undefined; headers: Record<string, string> | undefined; capture: KycOptions['capture']; liveness: KycOptions['liveness'] } = {
    strings: undefined,
    headers: undefined,
    capture: undefined,
    liveness: undefined,
  };
  #config: KycConfig | null = null;
  #app: KycApplicationView | null = null;
  #screen: KycScreen | { kind: 'loading' } | { kind: 'error'; error: KycError } = { kind: 'loading' };
  #announced: string | null = null;
  /** Bumped when the element is disconnected or reloaded: async work compares against it to bail out. */
  #run = 0;

  constructor() {
    super();
    const shadow = this.attachShadow({ mode: 'open' });
    adoptStyles(shadow, KYC_STYLES);
    const template = document.createElement('template');
    template.innerHTML = KYC_MARKUP;
    shadow.append(template.content);
    const $ = <T extends Element>(selector: string): T => shadow.querySelector<T>(selector) as T;
    this.#root = $('.root');
    this.#form = $('.intro');
    this.#fan = $('#fan');
    this.#consent = $('.consent input');
    this.#next = $('.btn[data-act=next]');
    this.#child = $('.child');
    this.#live = $('.sr');
    this.#themes = new ThemeBinding(this, this.#root, () => undefined);
    shadow.addEventListener('click', this.#onClick);
    this.#form.addEventListener('submit', (e) => {
      e.preventDefault();
      void this.#apply();
    });
    this.#fan.addEventListener('input', () => {
      this.#fan.value = formatFan(this.#fan.value);
      this.#fanError('');
    });
    this.#consent.addEventListener('change', () => this.#syncIntro());
  }

  // ---- lifecycle -------------------------------------------------------------------------------

  connectedCallback(): void {
    for (const name of PROPERTIES) this.#upgradeProperty(name);
    if (!this.hasAttribute('role')) this.setAttribute('role', 'group');
    this.#applyStrings();
    this.#syncChrome();
    this.#themes.connect();
    this.addEventListener('keydown', this.#onKeydown);
    void this.reload();
  }

  disconnectedCallback(): void {
    this.removeEventListener('keydown', this.#onKeydown);
    this.#themes.disconnect();
    this.#run++;
    this.#child.replaceChildren(); // stops the camera of a card scan or face check under way
  }

  attributeChangedCallback(name: string): void {
    if (name === 'lang') {
      this.#applyStrings();
      this.#render();
    } else if (name === 'theme') {
      this.#themes.refresh();
    } else {
      this.#syncChrome();
    }
  }

  #upgradeProperty(name: (typeof PROPERTIES)[number]): void {
    if (!Object.prototype.hasOwnProperty.call(this, name)) return;
    const self = this as unknown as Record<string, unknown>;
    const value = self[name];
    delete self[name];
    self[name] = value;
  }

  // ---- options ---------------------------------------------------------------------------------

  /** Where FaydaKyc is mounted on your server. */
  get endpoint(): string {
    return this.getAttribute('endpoint') ?? DEFAULT_ENDPOINT;
  }
  set endpoint(v: string) {
    if (v === undefined || v === null || v === '') this.removeAttribute('endpoint');
    else this.setAttribute('endpoint', String(v));
  }

  get strings(): KycStringOverrides | undefined {
    return this.#s.strings;
  }
  set strings(v: KycStringOverrides | undefined) {
    this.#s.strings = v ?? undefined;
    this.#applyStrings();
    this.#render();
  }

  get headers(): Record<string, string> | undefined {
    return this.#s.headers;
  }
  set headers(v: Record<string, string> | undefined) {
    this.#s.headers = v ?? undefined;
  }

  /** Your privacy notice, linked next to the consent box (http, https or a path only). */
  get privacyUrl(): string | null {
    return this.getAttribute('privacy-url');
  }
  set privacyUrl(v: string | null) {
    if (v === undefined || v === null || v === '') this.removeAttribute('privacy-url');
    else this.setAttribute('privacy-url', String(v));
    this.#syncIntro();
  }

  get capture(): KycOptions['capture'] {
    return this.#s.capture;
  }
  set capture(v: KycOptions['capture']) {
    this.#s.capture = v ?? undefined;
  }

  get liveness(): KycOptions['liveness'] {
    return this.#s.liveness;
  }
  set liveness(v: KycOptions['liveness']) {
    this.#s.liveness = v ?? undefined;
  }

  /** Show a back button and let Escape cancel. `startFaydaKyc` sets this. */
  get closable(): boolean {
    return this.hasAttribute('closable');
  }
  set closable(v: boolean) {
    this.toggleAttribute('closable', Boolean(v));
  }

  get theme(): CaptureTheme | undefined {
    return this.#themes.theme;
  }
  set theme(v: CaptureTheme | undefined) {
    this.#themes.theme = v;
  }

  /** Applies several options at once. */
  configure(options: KycOptions): this {
    const o = options;
    if (o.theme !== undefined) this.theme = o.theme;
    if (o.lang !== undefined) this.lang = o.lang;
    if (o.strings !== undefined) this.strings = o.strings;
    if (o.endpoint !== undefined) this.endpoint = o.endpoint;
    if (o.headers !== undefined) this.headers = o.headers;
    if (o.privacyUrl !== undefined) this.privacyUrl = o.privacyUrl;
    if (o.capture !== undefined) this.capture = o.capture;
    if (o.liveness !== undefined) this.liveness = o.liveness;
    return this;
  }

  // ---- read-only state -------------------------------------------------------------------------

  /** The application as the server last described it, or null before there is one. */
  get application(): KycApplicationView | null {
    return this.#app;
  }

  /** The current screen: `loading`, `intro`, `card`, `face`, `message`, `result` or `error`. */
  get screen(): string {
    return this.#screenName();
  }

  // ---- actions ---------------------------------------------------------------------------------

  /** Asks the server for the check's settings and the applicant's application, and shows where it stands. */
  async reload(): Promise<void> {
    const run = ++this.#run;
    this.#child.replaceChildren();
    this.#show({ kind: 'loading' });
    try {
      const [config, app] = await Promise.all([this.#call('GET', 'config'), this.#call('GET', 'application')]);
      if (run !== this.#run) return;
      this.#config = parseConfig(config);
      if (this.#config === null) throw new HttpError(502, {});
      this.#app = parseApplication(app['application']);
      this.#show(screenFor(this.#app));
    } catch (err) {
      if (run === this.#run) this.#fail(err);
    }
  }

  /** Leaves the flow: stops the camera and fires `fayda-cancel`. The back button and Escape call this. */
  cancel(): void {
    this.#run++;
    this.#child.replaceChildren();
    this.dispatchEvent(new CustomEvent('fayda-cancel', { bubbles: true, composed: true }));
  }

  // ---- the flow --------------------------------------------------------------------------------

  /** The intro's button: starts an application (or picks up the one under way). */
  async #apply(): Promise<void> {
    const config = this.#config;
    if (config === null || this.#app !== null) {
      this.#show(screenFor(this.#app));
      return;
    }
    const body: Record<string, unknown> = { consent: this.#consent.checked };
    if (config.askFan) {
      const fan = fanDigits(this.#fan.value);
      if (fan === null) {
        this.#fanError(this.#t.fanInvalid);
        this.#fan.focus();
        return;
      }
      body['fan'] = fan;
    }
    if (config.consent && !this.#consent.checked) return;
    const run = this.#run;
    this.#busy(this.#t.checking);
    try {
      const out = await this.#call('POST', 'application', JSON.stringify(body), 'application/json');
      if (run !== this.#run) return;
      this.#take(out['application']);
    } catch (err) {
      if (run !== this.#run) return;
      if (err instanceof HttpError && err.status === 409 && isRecord(err.body['application'])) {
        this.#take(err.body['application']); // one was under way already: carry on with it
      } else if (err instanceof HttpError && err.status === 422 && isRecord(err.body['errors']) && 'fan' in err.body['errors']) {
        this.#show({ kind: 'intro' });
        this.#fanError(this.#t.fanInvalid);
      } else {
        this.#fail(err);
      }
    }
  }

  #mountCard(): void {
    const el = document.createElement('fayda-capture') as FaydaCaptureElement;
    if (!(el instanceof FaydaCaptureElement)) {
      this.#fail(new Error('<fayda-capture> is not registered'));
      return;
    }
    el.configure({ ...(this.#s.capture ?? {}), ...this.#passOn() });
    el.closable = true;
    el.style.cssText = 'aspect-ratio:auto;min-height:0;border-radius:0;';
    const run = this.#run;
    this.#contain(el, {
      'fayda-capture': (e) => {
        const image = (e as CustomEvent<{ image: Blob }>).detail.image;
        queueMicrotask(() => void this.#sendCard(image, run)); // once the scan has finished sending its event
      },
      'fayda-cancel': () => this.cancel(),
    });
  }

  async #sendCard(image: Blob, run: number): Promise<void> {
    this.#child.replaceChildren(); // the photo is taken: the camera can stop
    this.#busy(this.#t.checkingCard);
    const form = new FormData();
    form.append('card', image, 'card.jpg');
    try {
      const out = await this.#call('POST', 'card', form);
      if (run === this.#run) this.#take(out['application']);
    } catch (err) {
      if (run !== this.#run) return;
      if (err instanceof HttpError && isRecord(err.body['application'])) this.#take(err.body['application']); // 422: not accepted, see why
      else if (err instanceof HttpError && (err.status === 413 || err.status === 415)) this.#show({ kind: 'card-error', code: 'CARD_UNREADABLE', attemptsLeft: this.#app?.card?.attemptsLeft ?? 0 });
      else this.#fail(err);
    }
  }

  #mountFace(): void {
    const el = document.createElement('fayda-liveness') as FaydaLivenessElement;
    if (!(el instanceof FaydaLivenessElement)) {
      this.#fail(new Error('<fayda-liveness> is not registered'));
      return;
    }
    el.configure({
      ...(this.#s.liveness ?? {}),
      ...this.#passOn(),
      endpoint: `${this.#base()}/liveness`,
      headers: { ...(this.#s.headers ?? {}), [KYC_HEADER]: '1' },
      showOutcome: false, // the decision is shown here, from the server's application
    });
    el.closable = true;
    el.style.cssText = 'aspect-ratio:auto;min-height:0;border-radius:0;';
    const run = this.#run;
    this.#contain(el, {
      // The check ended: the server has recorded it and decided what comes next.
      'fayda-liveness': () => queueMicrotask(() => void this.#refresh(run, false)),
      'fayda-cancel': () => this.cancel(),
      // A check that could not start may mean the application moved on (or the card must be scanned again).
      'fayda-error': (e) => {
        if ((e as CustomEvent<{ code: string }>).detail.code === 'SERVER_UNAVAILABLE') void this.#refresh(run, true);
      },
    });
  }

  /** Reads the application again after a face check, and shows what it calls for. */
  async #refresh(run: number, quiet: boolean): Promise<void> {
    if (!quiet) {
      this.#child.replaceChildren();
      this.#busy(this.#t.checking);
    }
    try {
      const out = await this.#call('GET', 'application');
      if (run !== this.#run) return;
      const app = parseApplication(out['application']);
      if (quiet && app !== null && app.step === 'liveness' && app.decision === null) return; // still at the face check: its own retry stands
      this.#child.replaceChildren();
      const was = this.#app;
      this.#app = app;
      const next = screenFor(app);
      // The server let go of the card's face (it holds it for a while only): say why the card is back.
      this.#show(was?.step === 'liveness' && next.kind === 'card' ? { kind: 'card-again' } : next);
    } catch (err) {
      if (run === this.#run && !quiet) this.#fail(err);
    }
  }

  /** Takes an application the server sent, and shows what it calls for. */
  #take(data: unknown): void {
    const app = parseApplication(data);
    if (app === null) {
      this.#fail(new HttpError(502, {}));
      return;
    }
    this.#app = app;
    this.#show(screenFor(app));
  }

  // ---- screens ---------------------------------------------------------------------------------

  #show(screen: KycScreen | { kind: 'loading' } | { kind: 'error'; error: KycError }): void {
    this.#screen = screen;
    this.#render();
    if (screen.kind === 'card') this.#mountCard();
    else if (screen.kind === 'face') this.#mountFace();
    const name = this.#screenName();
    if (name !== 'loading') this.dispatchEvent(new CustomEvent('fayda-step', { detail: { screen: name }, bubbles: true, composed: true }));
    if (screen.kind === 'result' && this.#app !== null) {
      this.dispatchEvent(new CustomEvent<KycResult>('fayda-kyc', { detail: { status: this.#app.status, application: this.#app }, bubbles: true, composed: true }));
    }
    this.#focus();
  }

  #render(): void {
    const s = this.#screen;
    const root = this.#root;
    root.dataset['screen'] = this.#screenName();
    root.dataset['state'] = s.kind === 'loading' ? 'processing' : s.kind === 'card' || s.kind === 'face' || s.kind === 'intro' ? 'idle' : 'done';
    const progress = s.kind === 'loading' ? 0 : s.kind === 'error' ? progressFor({ kind: 'intro' }, this.#config) : progressFor(s, this.#config);
    root.style.setProperty('--_progress', String(progress));
    this.#el('.progress').setAttribute('aria-valuenow', String(Math.round(progress * 100)));
    this.#el('.haze-text').textContent = s.kind === 'loading' ? this.#t.loading : '';
    const t = this.#t;
    if (s.kind === 'intro') {
      this.#syncIntro();
    } else if (s.kind === 'error') {
      const [title, body] = t.errors[ERROR_TEXT[s.error.code]];
      this.#done(title, body, '', 'warn', t.tryAgain);
    } else if (s.kind !== 'loading') {
      const m = messageFor(s, t);
      if (m !== null) this.#done(m.title, m.body, m.note, m.tone, m.action);
    }
  }

  #done(title: string, body: string, note: string, tone: string, action: string): void {
    const root = this.#root;
    root.dataset['tone'] = tone;
    root.dataset['verified'] = String(tone === 'approved');
    this.#el('.done-title').textContent = title;
    this.#el('.done-body').textContent = body;
    this.#el('.note').textContent = note;
    this.#next.textContent = action;
    this.#next.disabled = false;
    this.#announce(`${title}. ${body}`);
  }

  #syncIntro(): void {
    const config = this.#config;
    const t = this.#t;
    const root = this.#root;
    const steps = config?.steps ?? [];
    for (const li of root.querySelectorAll<HTMLElement>('.steps li')) {
      const step = li.dataset['step'] as 'card' | 'liveness';
      li.hidden = !steps.includes(step);
      (li.querySelector('strong') as HTMLElement).textContent = t.steps[step][0];
      (li.querySelector('span:not(.ico)') as HTMLElement).textContent = t.steps[step][1];
    }
    this.#el('.lead-title').textContent = t.intro[0];
    this.#el('.lead').textContent = t.intro[1];
    const resuming = this.#app !== null;
    this.#el('[data-field=fan]').hidden = resuming || config?.askFan !== true;
    this.#el('[data-field=consent]').hidden = resuming || config?.consent === false;
    const link = this.#el<HTMLAnchorElement>('.privacy');
    const url = this.privacyUrl;
    // Only a web address or a path: never javascript: or data: from an attribute.
    if (url !== null && /^(https?:\/\/|\/(?!\/))/i.test(url)) link.href = url;
    else link.removeAttribute('href');
    this.#next.textContent = resuming ? t.resume : t.start;
    this.#next.disabled = !resuming && config?.consent !== false && !this.#consent.checked;
  }

  #fanError(message: string): void {
    this.#el('#fan-err').textContent = message;
    this.#fan.setAttribute('aria-invalid', String(message !== ''));
  }

  #busy(text: string): void {
    this.#root.dataset['screen'] = 'loading';
    this.#root.dataset['state'] = 'processing';
    this.#el('.haze-text').textContent = text;
    this.#announce(text);
  }

  #fail(err: unknown): void {
    const error: KycError =
      err instanceof HttpError
        ? err.status === 503
          ? { code: 'BUSY', message: 'the server is busy' }
          : err.status === 429 && err.body['error'] === 'TOO_MANY_APPLICATIONS'
            ? { code: 'LIMIT', message: 'too many applications' }
            : { code: 'FAILED', message: `the server answered ${err.status}${typeof err.body['error'] === 'string' ? ` ${err.body['error']}` : ''}` }
        : err instanceof TypeError
          ? { code: 'OFFLINE', message: 'the server could not be reached' }
          : { code: 'FAILED', message: err instanceof Error ? err.message : 'failed' };
    this.#child.replaceChildren();
    this.#show({ kind: 'error', error });
    this.dispatchEvent(new CustomEvent<KycError>('fayda-error', { detail: error, bubbles: true, composed: true }));
  }

  #el<T extends HTMLElement = HTMLElement>(selector: string): T {
    return this.#root.querySelector(selector) as T;
  }

  #screenName(): string {
    const k = this.#screen.kind;
    return k === 'card-error' || k === 'card-again' || k === 'face-again' ? 'message' : k;
  }

  /** Shows a card scan or face check, keeping its events inside this element. */
  #contain(el: HTMLElement, on: Record<string, (e: Event) => void>): void {
    for (const type of ['fayda-capture', 'fayda-liveness', 'fayda-done', 'fayda-cancel', 'fayda-error', 'fayda-state', 'fayda-hint']) {
      el.addEventListener(type, (e) => {
        e.stopPropagation(); // the page hears this element's events, not those of the steps inside it
        on[type]?.(e);
      });
    }
    this.#child.replaceChildren(el);
  }

  /** What the card scan and the face check take from this element. */
  #passOn(): { lang?: string; theme?: CaptureTheme } {
    const lang = this.getAttribute('lang') ?? this.closest('[lang]')?.getAttribute('lang') ?? undefined;
    const theme = this.#themes.theme;
    return { ...(lang !== undefined ? { lang } : {}), ...(theme !== undefined ? { theme } : {}) };
  }

  #focus(): void {
    const k = this.#screen.kind;
    if (k === 'intro') {
      this.#root.querySelector<HTMLElement>('.lead-title')?.focus({ preventScroll: true });
    } else if (k !== 'loading' && k !== 'card' && k !== 'face') {
      this.#root.querySelector<HTMLElement>('.done-title')?.focus({ preventScroll: true });
    }
  }

  #announce(text: string): void {
    if (text === this.#announced) return;
    this.#announced = text;
    this.#live.textContent = text;
  }

  // ---- server ----------------------------------------------------------------------------------

  #base(): string {
    return this.endpoint.replace(/\/+$/, '');
  }

  /** Calls a route; rejects with an HttpError for a non-2xx answer, a TypeError when offline. A busy server is asked again. */
  async #call(method: 'GET' | 'POST', route: string, body?: BodyInit, type?: string): Promise<Record<string, unknown>> {
    const headers: Record<string, string> = { ...(this.#s.headers ?? {}) };
    if (method === 'POST') headers[KYC_HEADER] = '1';
    if (type !== undefined) headers['content-type'] = type;
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(`${this.#base()}/${route}`, { method, headers, credentials: 'same-origin', cache: 'no-store', ...(body !== undefined ? { body } : {}) });
      const data: unknown = await res.json().catch(() => null);
      const out = isRecord(data) ? data : {};
      if (res.ok) return out;
      const busy = res.status === 503 || out['error'] === 'CARD_IN_PROGRESS';
      if (busy && attempt < BUSY_RETRIES) {
        const after = Number(res.headers.get('retry-after'));
        await sleep(Number.isFinite(after) && after > 0 ? Math.min(after * 1000, 5000) : BUSY_WAIT_MS);
        continue;
      }
      throw new HttpError(res.status, out);
    }
  }

  // ---- strings, chrome, input -------------------------------------------------------------------

  #applyStrings(): void {
    const lang = this.getAttribute('lang') ?? this.closest('[lang]')?.getAttribute('lang') ?? null;
    this.#t = resolveKycStrings(lang, this.#s.strings);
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
  }

  #syncChrome(): void {
    for (const el of this.#root.querySelectorAll<HTMLElement>('[data-act=cancel]')) el.hidden = !this.closable;
  }

  #onClick = (e: Event): void => {
    const el = (e.target as Element | null)?.closest?.('[data-act]');
    if (el === null || el === undefined || (el as HTMLButtonElement).disabled) return;
    const act = el.getAttribute('data-act');
    if (act === 'cancel') return this.cancel();
    if (act !== 'next') return;
    const s = this.#screen;
    switch (s.kind) {
      case 'intro':
        this.#form.requestSubmit();
        return;
      case 'card-error':
      case 'card-again':
        return this.#show({ kind: 'card' });
      case 'face-again':
        return this.#show({ kind: 'face' });
      case 'result':
        this.dispatchEvent(new CustomEvent('fayda-done', { bubbles: true, composed: true }));
        return;
      case 'error':
        void this.reload();
        return;
      default:
        return;
    }
  };

  #onKeydown = (e: KeyboardEvent): void => {
    // A card scan or face check inside handles its own Escape (and cancels through us).
    if (e.key === 'Escape' && this.closable && this.#screen.kind !== 'card' && this.#screen.kind !== 'face') {
      e.preventDefault();
      this.cancel();
    }
  };
}
