import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CARD_ASPECT, containTransform, coverTransform, guideRect, lerpQuad, quadCenter, quadInside, quadOf, quadShift, quadSide, toView, translateQuad } from '../src/geometry.js';
import { BUILT_IN_STRINGS, languageFor, resolveStrings } from '../src/strings.js';
import type { Quad } from '../src/types.js';

const near = (a: number, b: number, eps = 1e-6): void => assert.ok(Math.abs(a - b) <= eps, `${a} is not ${b}`);
const square = (x: number, y: number, s: number): Quad => quadOf([x, y, x + s, y, x + s, y + s, x, y + s]);

test('coverTransform: a landscape frame in a portrait view is cut left and right', () => {
  const t = coverTransform(1920, 1080, 390, 780);
  near(t.scale, 780 / 1080);
  near(t.dy, 0);
  near(t.dx, (390 - 1920 * (780 / 1080)) / 2);
  near(t.visible.height, 1080);
  near(t.visible.width, 540);
  near(t.visible.x, 690);
  // The centre of the frame is the centre of the view.
  const c = toView({ x: 960, y: 540 }, t, 390, false);
  near(c.x, 195);
  near(c.y, 390);
});

test('coverTransform: a frame with the same shape as the view is fully visible', () => {
  const t = coverTransform(1280, 720, 640, 360);
  near(t.scale, 0.5);
  assert.deepEqual(t.visible, { x: 0, y: 0, width: 1280, height: 720 });
});

test('coverTransform: the edges of the visible part land on the edges of the view', () => {
  for (const [fw, fh, vw, vh] of [[1920, 1080, 390, 780], [1080, 1920, 1200, 600], [640, 480, 500, 500]] as const) {
    const t = coverTransform(fw, fh, vw, vh);
    const a = toView({ x: t.visible.x, y: t.visible.y }, t, vw, false);
    const b = toView({ x: t.visible.x + t.visible.width, y: t.visible.y + t.visible.height }, t, vw, false);
    near(a.x, 0, 1e-6);
    near(a.y, 0, 1e-6);
    near(b.x, vw, 1e-6);
    near(b.y, vh, 1e-6);
  }
});

test('coverTransform: degenerate sizes do not divide by zero', () => {
  assert.equal(coverTransform(0, 0, 300, 300).scale, 1);
  assert.equal(coverTransform(1920, 1080, 0, 0).scale, 1);
});

test('containTransform: the whole frame fits, centred, letterboxed', () => {
  const t = containTransform(1080, 1920, 400, 400);
  near(t.scale, 400 / 1920);
  near(t.dy, 0);
  near(t.dx, (400 - 1080 * (400 / 1920)) / 2);
  assert.deepEqual(t.visible, { x: 0, y: 0, width: 1080, height: 1920 });
  assert.equal(containTransform(0, 0, 1, 1).scale, 1);
});

test('toView mirrors horizontally only', () => {
  const t = coverTransform(1000, 500, 1000, 500);
  assert.deepEqual(toView({ x: 100, y: 50 }, t, 1000, true), { x: 900, y: 50 });
});

test('guideRect: card-shaped, inside the view, centred horizontally', () => {
  for (const [w, h] of [[390, 780], [1280, 720], [320, 320], [2000, 400]] as const) {
    const g = guideRect(w, h);
    near(g.width / g.height, CARD_ASPECT, 1e-9);
    assert.ok(g.x >= 0 && g.y >= 0 && g.x + g.width <= w && g.y + g.height <= h, `${w}x${h}`);
    near(g.x + g.width / 2, w / 2, 1e-9);
    near(g.y + g.height / 2, h / 2, 1e-9);
    assert.ok(g.width <= 720);
  }
});

test('quad measures', () => {
  const q = square(100, 200, 50);
  near(quadSide(q), 50);
  assert.deepEqual(quadCenter(q), { x: 125, y: 225 });
  assert.deepEqual(quadCenter(translateQuad(q, -100, -200)), { x: 25, y: 25 });
  near(quadShift(q, translateQuad(q, 3, 4)), 5);
  assert.deepEqual(lerpQuad(q, translateQuad(q, 10, 0), 0.5)[0], { x: 105, y: 200 });
});

test('quadShift ignores the order in which corners are reported', () => {
  const q = square(0, 0, 100);
  const rotated: Quad = [q[1], q[2], q[3], q[0]];
  near(quadShift(q, rotated), 0);
});

test('quadInside respects the margin', () => {
  const r = { x: 0, y: 0, width: 200, height: 200 };
  assert.equal(quadInside(square(10, 10, 100), r), true);
  assert.equal(quadInside(square(10, 10, 100), r, 10), true);
  assert.equal(quadInside(square(10, 10, 100), r, 11), false);
  assert.equal(quadInside(square(150, 10, 100), r), false);
});

test('strings: language tags fall back to English', () => {
  assert.equal(languageFor('am'), 'am');
  assert.equal(languageFor('am-ET'), 'am');
  assert.equal(languageFor('AM_et'), 'am');
  assert.equal(languageFor('fr'), 'en');
  assert.equal(languageFor(null), 'en');
  assert.equal(languageFor(''), 'en');
});

test('strings: every language has every text', () => {
  const shape = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(shape) : typeof v === 'object' && v !== null ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shape(x)])) : typeof v;
  const en = BUILT_IN_STRINGS['en'];
  for (const [lang, table] of Object.entries(BUILT_IN_STRINGS)) {
    assert.deepEqual(shape(table), shape(en), lang);
    const empty = JSON.stringify(table).match(/""/);
    assert.equal(empty, null, `${lang} has an empty text`);
  }
});

test('strings: overrides replace single texts, including nested ones', () => {
  const t = resolveStrings('en', { title: 'Verify your ID', hints: { searching: 'Show the QR side.' }, errors: { CAMERA_DENIED: ['Blocked', 'Allow it.'] } });
  assert.equal(t.title, 'Verify your ID');
  assert.equal(t.hints.searching, 'Show the QR side.');
  assert.match(t.hints['move-closer'], /^Move the card closer/);
  assert.deepEqual(t.errors.CAMERA_DENIED, ['Blocked', 'Allow it.']);
  assert.equal(t.errors.CAMERA_NOT_FOUND[0], 'No camera was found.');
  assert.equal(BUILT_IN_STRINGS['en']!.title, 'ID Card Verification', 'the built-in table is not modified');
});
