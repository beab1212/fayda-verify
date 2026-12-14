import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BUILT_IN_LIVENESS_STRINGS, fill, resolveLivenessStrings } from '../src/liveness-strings.js';
import { faceOval, instructionFor, outcomeScreen, overallProgress, parseOutcome, parseView, secondsLeft, stepLabel } from '../src/liveness-view.js';
import type { LivenessView } from '../src/types.js';

const en = resolveLivenessStrings('en');
const view = (over: Partial<LivenessView>): LivenessView => ({ state: 'challenge', step: 0, total: 3, hint: null, challenge: 'turn_left', progress: 0, remainingMs: 8000, reason: null, ...over });

test('parseView: an engine answer, as the gateway passes it on', () => {
  const v = parseView({ session: 's', state: 'challenge', step: 1, total: 3, hint: 'OTHER_WAY', challenge: { id: 'turn_right' }, progress: -0.4, remaining_ms: 6120 });
  assert.deepEqual(v, { state: 'challenge', step: 1, total: 3, hint: 'OTHER_WAY', challenge: 'turn_right', progress: -0.4, remainingMs: 6120, reason: null });
  assert.deepEqual(parseView({ state: 'challenge', step: 0, total: 2, challenge: 'closer', remainingMs: 100 })?.challenge, 'closer', 'the gateway form');
});

test('parseView: anything else is refused or made safe, never trusted', () => {
  for (const bad of [null, 'x', 42, [], {}, { state: 'live' }, { state: 'DONE' }]) assert.equal(parseView(bad), null, JSON.stringify(bad));
  const v = parseView({ state: 'challenge', step: 9, total: 3, hint: '<img>', challenge: { id: 'blink' }, progress: 7, remaining_ms: -5 });
  assert.ok(v);
  assert.equal(v.step, 3, 'step never beyond total');
  assert.equal(v.hint, null, 'unknown hints are dropped');
  assert.equal(v.challenge, null, 'unknown movements are not named');
  assert.equal(v.progress, 1, 'progress clamped');
  assert.equal(v.remainingMs, 0);
  assert.equal(parseView({ state: 'failed', step: 0, total: 3, reason: 'Some secret detail' })?.reason, 'NOT_CONFIRMED', 'only known reasons reach the user');
  assert.equal(parseView({ state: 'baseline', step: 0, total: 3, challenge: 'turn_left' })?.challenge, null, 'no movement outside a challenge');
});

test('parseOutcome: "passed" never stands without "live"; reasons only when not passed', () => {
  assert.deepEqual(parseOutcome({ passed: true, live: true, match: 'strong', reason: null }, 'abc'), { session: 'abc', passed: true, live: true, match: 'strong', reason: null });
  assert.deepEqual(parseOutcome({ passed: true, live: false, match: null }, 'abc'), { session: 'abc', passed: false, live: false, match: null, reason: 'NOT_CONFIRMED' });
  assert.equal(parseOutcome({ passed: false, live: true, match: 'none', reason: 'WRONG_MOVE' }, 'a')?.reason, 'WRONG_MOVE');
  assert.equal(parseOutcome({ passed: false, live: true, match: 'maybe' }, 'a')?.match, null);
  assert.equal(parseOutcome({ live: true }, 'a'), null);
  assert.deepEqual(parseOutcome({ session: 'a', passed: null, live: null, match: 'strong', reason: 'X' }, 'a'), { session: 'a', passed: null, live: null, match: null, reason: null }, 'a result the server keeps to itself');
  assert.equal(outcomeScreen({ session: 'a', passed: null, live: null, match: null, reason: null }, en).tone, 'complete');
  assert.equal(parseOutcome('yes', 'a'), null);
});

test('instructionFor: the movement in large type, how it goes under it', () => {
  assert.deepEqual(instructionFor(view({}), en), { title: 'Turn your head to the left', body: 'Slowly, until the ring is full.', tone: 'neutral' });
  assert.equal(instructionFor(view({ progress: 0.5 }), en).body, 'Keep going…');
  assert.deepEqual(instructionFor(view({ hint: 'OTHER_WAY', progress: -0.5 }), en), { title: 'Turn your head to the left', body: 'The other way', tone: 'warn' });
  assert.equal(instructionFor(view({ hint: 'HOLD', progress: 1 }), en).tone, 'good');
  assert.equal(instructionFor(view({ challenge: null }), en).title, 'Follow the arrows', 'a movement this page does not know');
});

test('instructionFor: before, between and after the movements', () => {
  assert.deepEqual(instructionFor(view({ state: 'baseline', challenge: null }), en), { title: 'Look straight at the camera', body: 'Fit your face inside the oval.', tone: 'neutral' });
  assert.deepEqual(instructionFor(view({ state: 'baseline', challenge: null, hint: 'TOO_DARK' }), en), { title: 'Find more light', body: 'Face a window or a lamp.', tone: 'warn' });
  assert.equal(instructionFor(view({ state: 'neutral', challenge: null }), en).tone, 'good');
  assert.deepEqual(instructionFor(view({ state: 'neutral', challenge: null, hint: 'ANOTHER' }), en), { title: 'Let’s try another one', body: 'Get ready…', tone: 'warn' });
  assert.equal(instructionFor(view({ state: 'failed', challenge: null, reason: 'CHALLENGE_TIMEOUT' }), en).body, en.reasons.CHALLENGE_TIMEOUT);
});

test('step label, timer and progress', () => {
  assert.equal(stepLabel(view({ step: 1 }), en), 'Step 2 of 3', 'counts the movement in progress');
  assert.equal(stepLabel(view({ state: 'neutral', step: 1, challenge: null }), en), 'Step 1 of 3');
  assert.equal(stepLabel(view({ state: 'baseline', challenge: null }), en), '');
  assert.equal(secondsLeft(view({ remainingMs: 2001 })), 3);
  assert.equal(secondsLeft(view({ state: 'neutral', remainingMs: null })), null);
  const p = [0, 0.5, 1].map((progress) => overallProgress('checking', view({ step: 1, progress })));
  assert.ok(p[0]! < p[1]! && p[1]! < p[2]!, `progress grows with the movement: ${p}`);
  assert.ok(overallProgress('checking', view({ step: 2 })) > p[2]!, 'and with each step');
  assert.ok(overallProgress('verifying', null) > overallProgress('checking', view({ step: 3 })));
  assert.equal(overallProgress('done', null), 1);
});

test('outcomeScreen: matched, liveness only, weak, mismatch, not live', () => {
  const o = (passed: boolean, live: boolean, match: 'strong' | 'weak' | 'none' | null, reason: null | 'WRONG_MOVE' | 'NO_FACE_IN_CARD' = null) => outcomeScreen({ session: 's', passed, live, match, reason }, en);
  assert.deepEqual(o(true, true, 'strong'), { say: en.outcomes.matched, tone: 'pass' });
  assert.deepEqual(o(true, true, null), { say: en.outcomes.passed, tone: 'pass' });
  assert.deepEqual(o(false, true, 'weak'), { say: en.outcomes.weak, tone: 'warn' });
  assert.deepEqual(o(false, true, 'none'), { say: en.outcomes.mismatch, tone: 'fail' });
  assert.equal(o(false, true, null, 'NO_FACE_IN_CARD').say[1], en.reasons.NO_FACE_IN_CARD);
  assert.deepEqual(o(false, false, null, 'WRONG_MOVE'), { say: [en.outcomes.failed[0], en.reasons.WRONG_MOVE], tone: 'fail' });
  // With the outcome hidden, every check ends the same way: complete, whatever happened.
  for (const [passed, live, match] of [[true, true, 'strong'], [false, true, 'none'], [false, false, null]] as const) {
    assert.deepEqual(outcomeScreen({ session: 's', passed, live, match, reason: null }, en, false), { say: en.outcomes.complete, tone: 'complete' });
  }
});

test('faceOval: inside the box, a head-shaped guide sized for the server’s framing limits', () => {
  for (const [w, h] of [[312, 312], [240, 240], [360, 300], [200, 400]] as const) {
    const o = faceOval(w, h);
    assert.ok(o.cx - o.rx >= 0 && o.cx + o.rx <= w && o.cy - o.ry >= 0 && o.cy + o.ry <= h, `${w}x${h} fits`);
    assert.equal(o.ry, o.rx * 1.3);
    // A face box is about 80% of the head; with the head filling the guide the face is ~40% of the width.
    assert.ok((o.rx * 2 * 0.8) / w <= 0.45, 'room to come 25% closer below the server limit of 70%');
  }
});

test('strings: Amharic is complete, overrides merge, placeholders fill', () => {
  const shape = (o: unknown): string[] => (typeof o === 'object' && o !== null ? Object.entries(o).flatMap(([k, v]) => (Array.isArray(v) || typeof v !== 'object' ? [k] : shape(v).map((s) => `${k}.${s}`))) : []);
  assert.deepEqual(shape(BUILT_IN_LIVENESS_STRINGS['am']).sort(), shape(BUILT_IN_LIVENESS_STRINGS['en']).sort());
  const am = resolveLivenessStrings('am-ET');
  assert.equal(am.title, 'የፊት ማረጋገጫ');
  assert.ok(am.errors.CAMERA_DENIED[0].length > 0, 'camera errors come from the card strings');
  const custom = resolveLivenessStrings('en', { title: 'Selfie', challenges: { closer: 'Lean in' }, errors: { SESSION_LOST: ['Oops', 'Again'] } });
  assert.equal(custom.title, 'Selfie');
  assert.equal(custom.challenges.closer, 'Lean in');
  assert.equal(custom.challenges.turn_left, en.challenges.turn_left, 'the rest stays');
  assert.deepEqual(custom.errors.SESSION_LOST, ['Oops', 'Again']);
  assert.equal(fill(en.stepOf, { step: 2, total: 3 }), 'Step 2 of 3');
  assert.equal(fill('{a} {b}', { a: 1 }), '1 {b}', 'unknown placeholders stay');
});
