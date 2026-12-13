// Theme plumbing shared by the elements: the `theme` property, and what CSS alone cannot do (black or
// white text on a custom accent or shutter, the colours drawn on canvases), kept in step with the page.

import { parseComputedColor, readableOn, themeDeclarations, type CaptureTheme } from './theme.js';

export type Rgb = [number, number, number];

let probe: CanvasRenderingContext2D | null | undefined;

/** Any CSS colour as sRGB channels, by letting a 1x1 canvas parse and paint it. Null if unparseable. */
function toRgb(color: string): Rgb | null {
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

/** `rgb(r g b)`, or with an alpha, `rgb(r g b / a)`. */
export function cssRgb(rgb: Rgb, alpha = 1): string {
  return alpha >= 1 ? `rgb(${rgb[0]} ${rgb[1]} ${rgb[2]})` : `rgb(${rgb[0]} ${rgb[1]} ${rgb[2]} / ${alpha})`;
}

/**
 * Applies a {@link CaptureTheme} to an element and recomputes the derived colours whenever the theme,
 * the colour scheme or the page's styles change. `onRefresh` runs after each recomputation, for the
 * colours an element draws itself (read them with {@link ThemeBinding.resolve}).
 *
 * The element's shadow root must contain a `.probe` element and use the `--_*` tokens of styles.ts.
 */
export class ThemeBinding {
  readonly #host: HTMLElement;
  readonly #root: HTMLElement;
  readonly #onRefresh: () => void;
  #theme: CaptureTheme | undefined;
  #keys: string[] = [];
  /** True when the `theme` attribute was written by `theme` (so a later theme may remove it). */
  #ownsMode = false;
  #scheme: MediaQueryList | null = null;
  #watch: MutationObserver | null = null;
  #queued = false;

  constructor(host: HTMLElement, root: HTMLElement, onRefresh: () => void) {
    this.#host = host;
    this.#root = root;
    this.#onRefresh = onRefresh;
  }

  get theme(): CaptureTheme | undefined {
    return this.#theme;
  }

  /** Writes `--fayda-*` custom properties and the `theme` attribute. Throws a ThemeError for an unusable value. */
  set theme(v: CaptureTheme | undefined) {
    const host = this.#host;
    const supports = (property: string, value: string): boolean => typeof CSS !== 'undefined' && CSS.supports(property, value);
    // Validate everything before changing anything, so a bad theme leaves the current one in place.
    const declarations = v === undefined || v === null ? [] : themeDeclarations(v, supports);
    for (const key of this.#keys) host.style.removeProperty(key);
    for (const [key, value] of declarations) host.style.setProperty(key, value);
    this.#keys = declarations.map(([key]) => key);
    this.#theme = v ?? undefined;
    if (v?.mode !== undefined) {
      host.setAttribute('theme', v.mode);
      this.#ownsMode = true;
    } else if (this.#ownsMode) {
      host.removeAttribute('theme'); // a theme without `mode` follows the system again
      this.#ownsMode = false;
    }
    this.refresh();
  }

  /** Starts following the colour scheme and the page's styles. Call from `connectedCallback`. */
  connect(): void {
    this.#scheme = window.matchMedia('(prefers-color-scheme: dark)');
    this.#scheme.addEventListener('change', this.#onScheme);
    // Pages switch themes by changing a class, a data attribute or inline custom properties on the
    // element, <html> or <body>. Watching those keeps the computed colours in step without any call.
    this.#watch = new MutationObserver(this.#queue);
    const watched = { attributes: true, attributeFilter: ['style', 'class', 'theme', 'data-theme', 'data-mode', 'data-color-scheme'] };
    this.#watch.observe(this.#host, watched);
    this.#watch.observe(document.documentElement, watched);
    if (document.body !== null) this.#watch.observe(document.body, watched);
    this.refresh();
  }

  disconnect(): void {
    this.#scheme?.removeEventListener('change', this.#onScheme);
    this.#scheme = null;
    this.#watch?.disconnect();
    this.#watch = null;
  }

  /** Recomputes black or white text on the accent and on the shutter, then calls `onRefresh`. */
  refresh(): void {
    if (!this.#host.isConnected) return;
    const root = this.#root;
    root.style.removeProperty('--_on-accent-auto');
    root.style.removeProperty('--_on-shutter-auto');
    const css = getComputedStyle(root);
    const overridden = (token: string): boolean => css.getPropertyValue(`--_o-${token}`).trim() !== '';
    // The built-in accents have their own text colours; a custom one gets the more legible of black and white.
    if (overridden('accent') && !overridden('on-accent')) {
      const rgb = this.resolve('--_accent');
      if (rgb !== null) root.style.setProperty('--_on-accent-auto', readableOn(...rgb));
    }
    if (!overridden('on-shutter')) {
      const rgb = this.resolve('--_shutter');
      if (rgb !== null) root.style.setProperty('--_on-shutter-auto', readableOn(...rgb));
    }
    this.#onRefresh();
  }

  /** The sRGB value of a colour token as the browser computes it here (modes, overrides, color-mix). */
  resolve(token: string): Rgb | null {
    const probe = this.#root.querySelector<HTMLElement>('.probe');
    if (probe === null) return null;
    probe.style.color = `var(${token})`;
    const computed = getComputedStyle(probe).color;
    return parseComputedColor(computed) ?? toRgb(computed);
  }

  #queue = (): void => {
    if (this.#queued) return;
    this.#queued = true;
    requestAnimationFrame(() => {
      this.#queued = false;
      this.refresh();
    });
  };

  #onScheme = (): void => {
    // Only `auto` follows the system; the CSS does the switch, this re-reads the computed colours.
    requestAnimationFrame(() => this.refresh());
  };
}

const sheets = new Map<string, CSSStyleSheet>();

/** Adopts `css` into a shadow root, one constructed sheet per distinct text, with a <style> fallback. */
export function adoptStyles(shadow: ShadowRoot, css: string): void {
  // A constructed stylesheet is not subject to a style-src Content-Security-Policy; <style> is the fallback.
  try {
    let sheet = sheets.get(css);
    if (sheet === undefined) {
      sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      sheets.set(css, sheet);
    }
    shadow.adoptedStyleSheets = [sheet];
  } catch {
    const style = document.createElement('style');
    style.textContent = css;
    shadow.append(style);
  }
}
