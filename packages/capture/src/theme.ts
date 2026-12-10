// Theming: a handful of colours and sizes, everything else derived from them.
//
// Two equivalent ways to set a theme:
//   - CSS custom properties on the element or any ancestor: `fayda-capture { --fayda-accent: #0a7c55 }`
//   - the `theme` property / option: `el.theme = { accent: '#0a7c55', mode: 'dark' }`, which writes
//     the same custom properties on the element (so a page stylesheet can still override per state).
//
// Every colour can be given separately for dark mode: `theme.dark = { accent: '#b39bff' }`, or the
// `--fayda-dark-*` properties. Only `accent` is needed for a branded look. Text on the accent and on
// the shutter is chosen automatically (black or white, whichever reads better) unless given.

/** The colours of `<fayda-capture>`: the members that can differ between light and dark mode. */
export interface CaptureColors {
  /** Brand colour: the full-width button, the loading spinner, the hold-still ring. Default deep purple #4c0082. */
  accent?: string;
  /** Text on `accent`. Default: black or white, whichever contrasts more. */
  onAccent?: string;
  /** The big round shutter button. Default: a near-black tinted with `accent` (light), #f2f2f7 (dark). */
  shutter?: string;
  /** The symbol on the shutter. Default: black or white, whichever contrasts more. */
  onShutter?: string;
  /** Background of the component. */
  background?: string;
  /** The camera box before the camera starts, and the small round buttons. Default #e7e7e7. */
  surface?: string;
  /** Titles and icons. */
  text?: string;
  /** The description under the progress bar. Smaller grey texts are derived from it. */
  mutedText?: string;
  /** The filled part of the step progress bar. Default: `text`. */
  progress?: string;
  /** The empty part of the step progress bar and the hold-still ring. */
  border?: string;
  /** The success shield and "Signature verified". */
  success?: string;
  /** The shield when the signature could not be verified, and "Signature not verified". */
  warning?: string;
  /** A refused QR code: the description, the brackets and the code's outline. */
  danger?: string;
  /** A detected Fayda QR code: its tint and outline. Default #3f7de8. */
  highlight?: string;
  /** The corner brackets. Default #3f7de8. */
  frame?: string;
  /** The sample card shown before the camera starts: any CSS colour or gradient (no `url()`). */
  card?: string;
  /** Darkening of the camera picture outside the card brackets, 0 to 1. Default 0.18. */
  dim?: number;
}

/** The colours and sizes of `<fayda-capture>`. Every member is optional. */
export interface CaptureTheme extends CaptureColors {
  /** `'light'`, `'dark'`, or `'auto'` (follows the user's system setting). Default `'auto'`. */
  mode?: 'light' | 'dark' | 'auto';
  /** Colours used instead in dark mode. Members left out fall back to the ones above, then to the defaults. */
  dark?: CaptureColors;
  /** Corner radius of the component, e.g. `16` or `'1rem'`. */
  radius?: number | string;
  /** Corner radius of the full-width button. `999` gives a capsule. Default 10. */
  buttonRadius?: number | string;
  /** Font family, e.g. `"'Inter', 'Noto Sans Ethiopic', sans-serif"`. */
  font?: string;
}

/** Theme member -> custom property it sets. Dark-mode colours use `--fayda-dark-*` (see {@link darkProperty}). */
export const THEME_PROPERTIES = {
  accent: '--fayda-accent',
  onAccent: '--fayda-on-accent',
  shutter: '--fayda-shutter',
  onShutter: '--fayda-on-shutter',
  background: '--fayda-background',
  surface: '--fayda-surface',
  text: '--fayda-text',
  mutedText: '--fayda-muted',
  progress: '--fayda-progress',
  border: '--fayda-border',
  success: '--fayda-success',
  warning: '--fayda-warning',
  danger: '--fayda-danger',
  highlight: '--fayda-highlight',
  frame: '--fayda-frame',
  card: '--fayda-card',
  dim: '--fayda-dim',
  radius: '--fayda-radius',
  buttonRadius: '--fayda-button-radius',
  font: '--fayda-font',
} as const satisfies Record<Exclude<keyof CaptureTheme, 'mode' | 'dark'>, string>;

/** The dark-mode custom property of a colour member, e.g. `--fayda-dark-accent`. */
export function darkProperty(key: keyof CaptureColors): string {
  return THEME_PROPERTIES[key].replace('--fayda-', '--fayda-dark-');
}

type ColorKey = Exclude<keyof CaptureColors, 'card' | 'dim'>;
export const COLOR_KEYS: readonly ColorKey[] = [
  'accent', 'onAccent', 'shutter', 'onShutter', 'background', 'surface', 'text', 'mutedText', 'progress', 'border',
  'success', 'warning', 'danger', 'highlight', 'frame',
];

/** Thrown for a theme value that cannot be used. The message names the member, never other data. */
export class ThemeError extends TypeError {
  constructor(message: string) {
    super(message);
    this.name = 'ThemeError';
  }
}

/** Whether the browser accepts `value` for the CSS `property` (in browsers: `CSS.supports`). */
export type CssSupports = (property: string, value: string) => boolean;

const length = (v: number | string, key: string): string => {
  if (typeof v === 'number') {
    if (!Number.isFinite(v) || v < 0) throw new ThemeError(`theme.${key} must be a non-negative number or a CSS length`);
    return `${v}px`;
  }
  if (typeof v !== 'string' || !/^[0-9.]+(px|rem|em|%)?$/.test(v.trim())) throw new ThemeError(`theme.${key} must be a non-negative number or a CSS length`);
  return v.trim();
};

const UNSAFE = /[;{}]|url\(|image-set\(|\\/i;

function colorDeclarations(colors: CaptureColors, supports: CssSupports, where: string, property: (key: keyof CaptureColors) => string): Array<[string, string]> {
  if (typeof colors !== 'object' || colors === null) throw new ThemeError(`${where} must be an object`);
  const out: Array<[string, string]> = [];
  for (const key of COLOR_KEYS) {
    const v = colors[key];
    if (v === undefined) continue;
    if (typeof v !== 'string' || v.length > 200 || UNSAFE.test(v) || !supports('color', v)) throw new ThemeError(`${where}.${key} is not a CSS colour`);
    out.push([property(key), v]);
  }
  if (colors.card !== undefined) {
    const v = colors.card;
    // Gradients are welcome; images are not: they would be fetched, and this component makes no requests.
    if (typeof v !== 'string' || v.length > 400 || UNSAFE.test(v) || !(supports('color', v) || supports('background-image', v))) {
      throw new ThemeError(`${where}.card must be a CSS colour or gradient`);
    }
    out.push([property('card'), v]);
  }
  if (colors.dim !== undefined) {
    if (typeof colors.dim !== 'number' || !(colors.dim >= 0 && colors.dim <= 1)) throw new ThemeError(`${where}.dim must be a number from 0 to 1`);
    out.push([property('dim'), String(colors.dim)]);
  }
  return out;
}

/** Converts a theme to custom-property declarations, validating every value. */
export function themeDeclarations(theme: CaptureTheme, supports: CssSupports): Array<[string, string]> {
  if (typeof theme !== 'object' || theme === null) throw new ThemeError('theme must be an object');
  const out = colorDeclarations(theme, supports, 'theme', (key) => THEME_PROPERTIES[key]);
  if (theme.dark !== undefined) out.push(...colorDeclarations(theme.dark, supports, 'theme.dark', darkProperty));
  if (theme.radius !== undefined) out.push([THEME_PROPERTIES.radius, length(theme.radius, 'radius')]);
  if (theme.buttonRadius !== undefined) out.push([THEME_PROPERTIES.buttonRadius, length(theme.buttonRadius, 'buttonRadius')]);
  if (theme.font !== undefined) {
    if (typeof theme.font !== 'string' || theme.font.length > 300 || UNSAFE.test(theme.font)) throw new ThemeError('theme.font must be a CSS font-family list');
    out.push([THEME_PROPERTIES.font, theme.font]);
  }
  if (theme.mode !== undefined && theme.mode !== 'light' && theme.mode !== 'dark' && theme.mode !== 'auto') {
    throw new ThemeError("theme.mode must be 'light', 'dark' or 'auto'");
  }
  return out;
}

/** WCAG relative luminance of an sRGB colour given as 0-255 channels. */
export function luminance(r: number, g: number, b: number): number {
  const lin = (c: number): number => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** WCAG contrast ratio between two luminances. */
export function contrast(a: number, b: number): number {
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** Black or white, whichever is more legible on the given background. */
export function readableOn(r: number, g: number, b: number): '#000000' | '#ffffff' {
  const l = luminance(r, g, b);
  return contrast(l, 0) >= contrast(l, 1) ? '#000000' : '#ffffff';
}

/**
 * sRGB channels from a computed CSS colour: `rgb()`/`rgba()` or `color(srgb ...)`, which is what
 * browsers report for most colours, including `color-mix()` results. Null for anything else.
 */
export function parseComputedColor(value: string): [number, number, number] | null {
  const v = value.trim();
  let m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(v);
  if (m) return [Number(m[1]), Number(m[2]), Number(m[3])];
  m = /^color\(\s*srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/i.exec(v);
  if (m) return [Math.round(Number(m[1]) * 255), Math.round(Number(m[2]) * 255), Math.round(Number(m[3]) * 255)];
  return null;
}
