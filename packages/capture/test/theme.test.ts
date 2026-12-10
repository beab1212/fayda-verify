import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contrast, darkProperty, luminance, parseComputedColor, readableOn, themeDeclarations, ThemeError, THEME_PROPERTIES, type CssSupports } from '../src/theme.js';

// Stands in for CSS.supports, which Node does not have.
const COLOR = /^(#[0-9a-f]{3,8}|rgb\(.+\)|oklch\(.+\)|[a-z]+)$/i;
const supports: CssSupports = (property, value) =>
  property === 'color' ? COLOR.test(value.trim()) : property === 'background-image' ? /^(linear|radial|conic)-gradient\(.+\)$/i.test(value.trim()) : false;

test('every theme member maps to its custom property, nothing else is emitted', () => {
  const decl = themeDeclarations(
    {
      mode: 'dark', accent: '#0a7c55', onAccent: '#fff', shutter: '#120018', onShutter: '#fff', background: '#000', surface: 'rgb(20 20 20)',
      text: 'white', mutedText: '#aaa', progress: '#0a7c55', border: '#333', success: '#2a2', warning: '#fa0', danger: 'oklch(0.6 0.2 25)',
      highlight: '#ffd60a', frame: '#fff', card: 'linear-gradient(135deg, #0a7c55, #064d35)', dim: 0.3, radius: 20, buttonRadius: '999px',
      font: "'Inter', sans-serif",
    },
    supports,
  );
  const map = Object.fromEntries(decl);
  assert.equal(map[THEME_PROPERTIES.accent], '#0a7c55');
  assert.equal(map[THEME_PROPERTIES.shutter], '#120018');
  assert.equal(map[THEME_PROPERTIES.progress], '#0a7c55');
  assert.equal(map[THEME_PROPERTIES.danger], 'oklch(0.6 0.2 25)');
  assert.equal(map[THEME_PROPERTIES.card], 'linear-gradient(135deg, #0a7c55, #064d35)');
  assert.equal(map[THEME_PROPERTIES.dim], '0.3');
  assert.equal(map[THEME_PROPERTIES.radius], '20px', 'numbers are pixels');
  assert.equal(map[THEME_PROPERTIES.buttonRadius], '999px');
  assert.equal(map[THEME_PROPERTIES.font], "'Inter', sans-serif");
  assert.equal(decl.length, 20, 'every member except mode, which is an attribute');
  assert.ok(decl.every(([k]) => k.startsWith('--fayda-') && !k.startsWith('--fayda-dark-')));
});

test('dark-mode colours go to --fayda-dark-* and leave the shared ones alone', () => {
  const decl = themeDeclarations({ accent: '#4c0082', dark: { accent: '#c4a7ff', background: '#0b0613', card: '#3b1d6e', dim: 0.4 } }, supports);
  assert.deepEqual(decl, [
    ['--fayda-accent', '#4c0082'],
    ['--fayda-dark-accent', '#c4a7ff'],
    ['--fayda-dark-background', '#0b0613'],
    ['--fayda-dark-card', '#3b1d6e'],
    ['--fayda-dark-dim', '0.4'],
  ]);
  assert.equal(darkProperty('onShutter'), '--fayda-dark-on-shutter');
  assert.equal(darkProperty('mutedText'), '--fayda-dark-muted');
});

test('an empty theme sets nothing', () => {
  assert.deepEqual(themeDeclarations({}, supports), []);
  assert.deepEqual(themeDeclarations({ dark: {} }, supports), []);
});

test('bad values are refused with the member named', () => {
  const bad: Array<[object, RegExp]> = [
    [{ accent: 'not a colour!' }, /^theme\.accent /],
    [{ accent: 'red; background: url(x)' }, /^theme\.accent /],
    [{ text: 42 }, /^theme\.text /],
    [{ dim: 2 }, /^theme\.dim /],
    [{ radius: -1 }, /^theme\.radius /],
    [{ radius: '10vw; color: red' }, /^theme\.radius /],
    [{ font: 'x} :host { display: none' }, /^theme\.font /],
    [{ mode: 'sepia' }, /^theme\.mode /],
    [{ card: 'url(https://example.org/card.png)' }, /^theme\.card /],
    [{ card: 'linear-gradient(red, blue), url(x.png)' }, /^theme\.card /],
    [{ card: 'not a gradient' }, /^theme\.card /],
    [{ dark: { accent: 'nope!' } }, /^theme\.dark\.accent /],
    [{ dark: { dim: -1 } }, /^theme\.dark\.dim /],
    [{ dark: 'purple' }, /^theme\.dark must be an object/],
  ];
  for (const [theme, msg] of bad) {
    assert.throws(() => themeDeclarations(theme as never, supports), (e: unknown) => e instanceof ThemeError && msg.test((e as Error).message), JSON.stringify(theme));
  }
  assert.throws(() => themeDeclarations(null as never, supports), ThemeError);
});

test('computed colours are read from rgb() and color(srgb) forms', () => {
  assert.deepEqual(parseComputedColor('rgb(10, 124, 85)'), [10, 124, 85]);
  assert.deepEqual(parseComputedColor('rgba(10, 124, 85, 0.5)'), [10, 124, 85]);
  assert.deepEqual(parseComputedColor('rgb(10 124 85)'), [10, 124, 85]);
  assert.deepEqual(parseComputedColor('color(srgb 0.0392 0.486 0.333)'), [10, 124, 85]);
  assert.equal(parseComputedColor('oklch(0.6 0.2 25)'), null, 'left to the canvas fallback');
});

test('readable text colour on an accent follows WCAG contrast', () => {
  assert.equal(readableOn(0, 0, 0), '#ffffff');
  assert.equal(readableOn(255, 255, 255), '#000000');
  assert.equal(readableOn(10, 124, 85), '#ffffff', 'dark green takes white text');
  assert.equal(readableOn(255, 194, 74), '#000000', 'amber takes black text');
  assert.equal(readableOn(37, 99, 235), '#ffffff', 'blue takes white text');
  assert.ok(Math.abs(contrast(luminance(0, 0, 0), luminance(255, 255, 255)) - 21) < 1e-9);
});
