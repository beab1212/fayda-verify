import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BUILT_IN_KYC_STRINGS, resolveKycStrings } from '../src/kyc-strings.js';
import { fanDigits, formatFan, messageFor, parseApplication, parseConfig, progressFor, screenFor, type KycApplicationView } from '../src/kyc-view.js';

const en = resolveKycStrings('en');
const app = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'kyc_abc',
  status: 'in-progress',
  step: 'card',
  steps: ['card', 'liveness'],
  card: { attemptsLeft: 5, error: null },
  liveness: { attemptsLeft: 3, error: null },
  decision: null,
  ...over,
});
const parsed = (over: Record<string, unknown> = {}): KycApplicationView => parseApplication(app(over)) as KycApplicationView;

test('parseConfig: the steps the server runs; consent unless it says otherwise', () => {
  assert.deepEqual(parseConfig({ steps: ['card', 'liveness'], consent: true, askFan: true, faceMatch: true }), { steps: ['card', 'liveness'], consent: true, askFan: true });
  assert.deepEqual(parseConfig({ steps: ['liveness', 'teleport'] }), { steps: ['liveness'], consent: true, askFan: false });
  for (const bad of [null, [], 'x', {}, { steps: [] }, { steps: ['other'] }]) assert.equal(parseConfig(bad), null, JSON.stringify(bad));
});

test('parseApplication: what FaydaKyc sends, and nothing that does not add up', () => {
  assert.deepEqual(parsed(), { id: 'kyc_abc', status: 'in-progress', step: 'card', steps: ['card', 'liveness'], card: { attemptsLeft: 5, error: null }, liveness: { attemptsLeft: 3, error: null }, decision: null });
  const done = parsed({ status: 'review', step: 'done', decision: { status: 'review', reason: null } });
  assert.deepEqual(done.decision, { status: 'review', reason: null });
  const bad = [
    null,
    app({ id: '' }),
    app({ id: 'x'.repeat(200) }),
    app({ status: 'approved' }), // approved without a decision
    app({ status: 'approved', step: 'done', decision: { status: 'rejected', reason: null } }), // disagreeing
    app({ decision: { status: 'approved', reason: null } }), // a decision while at the card step
    app({ step: 'liveness', steps: ['card'] }), // a step it does not have
    app({ steps: [] }),
  ];
  for (const b of bad) assert.equal(parseApplication(b), null, JSON.stringify(b));
  const odd = parsed({ card: { attemptsLeft: -3, error: '<script>' }, liveness: { attemptsLeft: 1e9, error: 'not a code' } });
  assert.deepEqual(odd.card, { attemptsLeft: 0, error: null }, 'unknown card codes are dropped');
  assert.deepEqual(odd.liveness, { attemptsLeft: 99, error: null });
  assert.equal(parsed({ status: 'rejected', step: 'done', decision: { status: 'rejected', reason: 'lower case' } }).decision?.reason, null);
});

test('screenFor: where an application stands', () => {
  assert.deepEqual(screenFor(null), { kind: 'intro' });
  assert.deepEqual(screenFor(parsed()), { kind: 'card' });
  assert.deepEqual(screenFor(parsed({ card: { attemptsLeft: 2, error: 'FAN_MISMATCH' } })), { kind: 'card-error', code: 'FAN_MISMATCH', attemptsLeft: 2 });
  assert.deepEqual(screenFor(parsed({ step: 'liveness' })), { kind: 'face' });
  assert.deepEqual(screenFor(parsed({ step: 'liveness', liveness: { attemptsLeft: 1, error: 'NO_RETURN' } })), { kind: 'face-again', reason: 'NO_RETURN', attemptsLeft: 1 });
  assert.deepEqual(screenFor(parsed({ status: 'rejected', step: 'done', decision: { status: 'rejected', reason: 'UNDER_AGE' } })), { kind: 'result', status: 'rejected', reason: 'UNDER_AGE' });
});

test('messageFor: guidance and the decision, in words; review never says why', () => {
  const m = messageFor({ kind: 'card-error', code: 'CARD_UNREADABLE', attemptsLeft: 1 }, en);
  assert.deepEqual(m, { title: 'We Couldn’t Read the QR Code', body: en.cardErrors.CARD_UNREADABLE[1], note: '1 try left', tone: 'warn', action: 'Try again' });
  assert.equal(messageFor({ kind: 'face-again', reason: 'NO_RETURN', attemptsLeft: 2 }, en)?.note, '2 tries left');
  assert.equal(messageFor({ kind: 'face-again', reason: 'SOMETHING_NEW', attemptsLeft: 2 }, en)?.body, en.faceReasons['NOT_CONFIRMED'], 'unknown reasons get the general guidance');
  assert.equal(messageFor({ kind: 'result', status: 'approved', reason: null }, en)?.tone, 'approved');
  assert.equal(messageFor({ kind: 'result', status: 'review', reason: 'FACE_MISMATCH' }, en)?.body, en.outcomes.review[1], 'a review reason is never spelled out');
  assert.equal(messageFor({ kind: 'result', status: 'rejected', reason: 'UNDER_AGE' }, en)?.body, en.rejectReasons.UNDER_AGE);
  assert.equal(messageFor({ kind: 'result', status: 'rejected', reason: 'FACE_MISMATCH' }, en)?.body, en.outcomes.rejected[1]);
  assert.equal(messageFor({ kind: 'card' }, en), null);
});

test('progressFor: the bar follows the steps the server runs', () => {
  const both = parseConfig({ steps: ['card', 'liveness'] });
  const faceOnly = parseConfig({ steps: ['liveness'] });
  assert.equal(progressFor({ kind: 'card' }, both), 1 / 3);
  assert.equal(progressFor({ kind: 'face' }, both), 2 / 3);
  assert.equal(progressFor({ kind: 'face' }, faceOnly), 1 / 2);
  assert.equal(progressFor({ kind: 'result', status: 'approved', reason: null }, both), 1);
});

test('the FAN field: grouped as typed, 16 digits only', () => {
  assert.equal(formatFan('1234567890123456789'), '1234 5678 9012 3456');
  assert.equal(formatFan('12a3-4 5'), '1234 5');
  assert.equal(fanDigits('1234 5678 9012 3456'), '1234567890123456');
  assert.equal(fanDigits('1234-5678-9012-3456'), '1234567890123456');
  assert.equal(fanDigits('1234 5678'), null);
  assert.equal(fanDigits('１２３４５６７８９０１２３４５６'), null, 'ASCII digits only');
});

test('strings: Amharic is complete, overrides merge', () => {
  const shape = (o: unknown): string[] => (typeof o === 'object' && o !== null ? Object.entries(o).flatMap(([k, v]) => (Array.isArray(v) || typeof v !== 'object' ? [k] : shape(v).map((s) => `${k}.${s}`))) : []);
  assert.deepEqual(shape(BUILT_IN_KYC_STRINGS['am']).sort(), shape(BUILT_IN_KYC_STRINGS['en']).sort());
  assert.equal(resolveKycStrings('am-ET').title, 'ማንነትዎን ያረጋግጡ');
  const custom = resolveKycStrings('en', { title: 'Open an account', outcomes: { approved: ['Welcome!', 'Your account is ready.'] } });
  assert.equal(custom.title, 'Open an account');
  assert.deepEqual(custom.outcomes.approved, ['Welcome!', 'Your account is ready.']);
  assert.deepEqual(custom.outcomes.review, en.outcomes.review, 'the rest stays');
});
