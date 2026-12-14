import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import Fastify from 'fastify';
import { FaydaUsageError } from '@fayda-verify/core';
import { faydaKycExpress } from '../src/adapters/express.js';
import { faydaKycFastify } from '../src/adapters/fastify.js';
import { faydaKycRoute } from '../src/adapters/next.js';
import { FaydaKyc, FaydaKycError, kycRouteOf, type KycApplication, type KycEvent } from '../src/kyc.js';
import { Browser, card, JPEG, json, makeKyc, multipart, type Any } from './kyc-helpers.js';
import { TEST_KEY_A } from './fixtures.js';

test('the default check: consent, the card, the face, approved; the applicant sees no scores', async () => {
  const decided: [KycApplication, unknown][] = [];
  const events: KycEvent[] = [];
  const { kyc, engine } = makeKyc({ onDecision: (a, req) => void decided.push([a, req]), onEvent: (e) => void events.push(e) });
  const b = new Browser(kyc);
  const config = await b.call('GET', '/config');
  assert.deepEqual(config.body['steps'], ['card', 'liveness']);
  assert.equal(config.body['faceMatch'], true);

  assert.deepEqual((await b.read()).body, { application: null });
  const created = await b.create();
  assert.equal(created.status, 201);
  assert.match(b.lastSetCookie ?? '', /^fayda_kyc=[A-Za-z0-9_-]{32}; Path=\/; Max-Age=86400; HttpOnly; SameSite=Strict$/);
  const sent = await b.sendCard();
  assert.equal(sent.status, 200);
  assert.equal((sent.body['application'] as Any).step, 'liveness');
  const finished = await b.face();
  assert.equal(finished.status, 200);
  assert.deepEqual({ ...finished.body, session: 'x' }, { session: 'x', passed: null, live: null, match: null, reason: null }, 'the face check keeps its result to the server');

  const view = (await b.read()).body['application'] as Any;
  assert.equal(view.status, 'approved');
  assert.deepEqual(view.decision, { status: 'approved', reason: null });
  assert.deepEqual(Object.keys(view).sort(), ['card', 'decision', 'id', 'liveness', 'status', 'step', 'steps']);
  assert.deepEqual(view.liveness, { attemptsLeft: 2, error: null });

  assert.equal(decided.length, 1);
  const app = decided[0]?.[0] as KycApplication;
  assert.notEqual(decided[0]?.[1], null, 'decided by the checks: with the request');
  assert.equal(app.status, 'approved');
  assert.deepEqual(app.person, { fullName: 'Synthetic Test Person', gender: 'F', dateOfBirth: '1990-05-17', fan: '9000000000000001' });
  assert.ok(app.consentAt !== null);
  assert.equal(app.liveness.attempts[0]?.result, 'passed');
  assert.equal(app.liveness.attempts[0]?.match?.level, 'strong');
  assert.deepEqual(
    events.map((e) => e.type),
    ['application.created', 'card.checked', 'step.liveness', 'liveness.started', 'liveness.checked', 'decision.approved'],
  );
  assert.equal(engine.seen.cards.length, 1, 'the face was compared with the card');
  assert.equal(engine.seen.starts[0], 'card-1');
  assert.deepEqual(await kyc.applicationFor({ headers: { cookie: b.cookie } }), app);
  assert.deepEqual((await kyc.list({ status: 'approved' })).map((a) => a.id), [app.id]);
});

test('steps: the card alone, the face alone, or both without comparing faces', async () => {
  {
    const { kyc } = makeKyc({ liveness: false });
    const b = new Browser(kyc);
    await b.create();
    const out = await b.sendCard();
    assert.equal((out.body['application'] as Any).status, 'approved');
    assert.equal((out.body['application'] as Any).liveness, null);
    assert.equal((await b.start()).status, 404, 'no face check routes');
  }
  {
    const { kyc, engine } = makeKyc({ card: false });
    const b = new Browser(kyc);
    assert.equal(((await b.create()).body['application'] as Any).step, 'liveness');
    assert.equal((await b.sendCard()).status, 409);
    await b.face();
    assert.equal(((await b.read()).body['application'] as Any).status, 'approved');
    assert.deepEqual(engine.seen.starts, [null]);
  }
  {
    const { kyc, engine } = makeKyc({ faceMatch: false }, { level: 'none' });
    const b = new Browser(kyc);
    await b.create();
    await b.sendCard();
    await b.face();
    assert.equal(((await b.read()).body['application'] as Any).status, 'approved', 'no comparison: a live face is enough');
    assert.equal(engine.seen.cards.length, 0);
  }
});

test('consent and the FAN: asked for, checked, and compared with the card', async () => {
  const { kyc } = makeKyc({ card: { askFan: true, maxAttempts: 2 } });
  const b = new Browser(kyc);
  assert.equal((await b.call('GET', '/config')).body['askFan'], true);
  const bad = await b.create({ consent: false, fan: '1234' });
  assert.equal(bad.status, 422);
  assert.deepEqual(bad.body['errors'], { consent: 'CONSENT_REQUIRED', fan: 'FAN_INVALID' });
  assert.equal(bad.headers['set-cookie'], undefined, 'no cookie for a refused application');
  await b.create({ consent: true, fan: '1111 2222 3333 4444' });
  const first = await b.sendCard();
  assert.equal(first.status, 422);
  assert.deepEqual((first.body['application'] as Any).card, { attemptsLeft: 1, error: 'FAN_MISMATCH' });
  const second = await b.sendCard();
  assert.deepEqual((second.body['application'] as Any).decision, { status: 'rejected', reason: 'CARD_ATTEMPTS' });

  const ok = makeKyc({ card: { askFan: true } });
  const c = new Browser(ok.kyc);
  await c.create({ consent: true, fan: '9000-0000-0000-0001' });
  assert.equal((await c.sendCard()).status, 200);
});

test('what you know about the applicant: the card must agree, and a FAN from your records wins', async () => {
  const { kyc } = makeKyc({ owner: (req: Any) => req.user, card: { askFan: true, expect: () => ({ fan: '9000000000000001', gender: 'M' }) } });
  const b = new Browser(kyc);
  const req = (user: string) => ({ headers: {}, user });
  const call = (body: object) => kyc.handle({ method: 'POST', path: '/kyc/application', headers: { 'x-fayda-kyc': '1', 'sec-fetch-site': 'same-origin' }, body }, req('ann'));
  assert.deepEqual((await call({ consent: true, fan: '1111222233334444' })).body['errors'], { fan: 'FAN_MISMATCH' });
  assert.equal((await call({ consent: true, fan: '9000000000000001' })).status, 201);
  const m = await multipart({ card: await card() });
  const out = await kyc.handle({ method: 'POST', path: '/kyc/card', headers: { 'x-fayda-kyc': '1', 'content-type': m.type }, body: m.body }, req('ann'));
  assert.equal((out.body['application'] as Any).card.error, 'GENDER_MISMATCH');
  assert.equal(b.cookie, null);
});

test('age: under the minimum is rejected, and the applicant is told why', async () => {
  const { kyc } = makeKyc({ card: { minAge: 60 } });
  const b = new Browser(kyc);
  await b.create();
  const out = await b.sendCard();
  assert.deepEqual((out.body['application'] as Any).decision, { status: 'rejected', reason: 'UNDER_AGE' });
  const app = await kyc.applicationFor({ headers: { cookie: b.cookie } });
  assert.equal(app?.person, null, 'a rejected card leaves no personal data on the application');
});

test('a face that does not match goes to review, and the applicant is not told why', async () => {
  const { kyc } = makeKyc({}, { level: 'none' });
  const b = new Browser(kyc);
  await b.create();
  await b.sendCard();
  const finished = await b.face();
  assert.equal(finished.body['passed'], null);
  const view = (await b.read()).body['application'] as Any;
  assert.deepEqual(view.decision, { status: 'review', reason: null });
  const app = (await kyc.get(view.id)) as KycApplication;
  assert.equal(app.decision?.code, 'FACE_MISMATCH');
  assert.equal(app.liveness.attempts[0]?.result, 'mismatch');

  const reveal = makeKyc({ revealReasons: true }, { level: 'none' });
  const c = new Browser(reveal.kyc);
  await c.create();
  await c.sendCard();
  const told = await c.face();
  assert.equal(told.body['passed'], false, 'revealReasons: the face check says how it went');
  assert.deepEqual(((await c.read()).body['application'] as Any).decision, { status: 'review', reason: 'FACE_MISMATCH' });
});

test('face match outcomes are configurable: reject, retry, accept a weak match', async () => {
  {
    const { kyc } = makeKyc({ faceMatch: { onMismatch: 'reject' } }, { level: 'none' });
    const b = new Browser(kyc);
    await b.create();
    await b.sendCard();
    await b.face();
    assert.equal(((await b.read()).body['application'] as Any).status, 'rejected');
  }
  {
    const { kyc } = makeKyc({ faceMatch: { onMismatch: 'retry' }, liveness: { maxAttempts: 2 } }, { level: 'none' });
    const b = new Browser(kyc);
    await b.create();
    await b.sendCard();
    await b.face();
    const after1 = (await b.read()).body['application'] as Any;
    assert.equal(after1.status, 'in-progress');
    assert.deepEqual(after1.liveness, { attemptsLeft: 1, error: 'NOT_CONFIRMED' }, 'another try, without saying the face did not match');
    await b.face();
    const app = (await kyc.get(after1.id)) as KycApplication;
    assert.equal(app.status, 'review');
    assert.equal(app.decision?.code, 'LIVENESS_ATTEMPTS', 'it reads as any other check that failed…');
    assert.deepEqual(app.flags, ['FACE_MISMATCH'], '…and the reviewer sees why');
    assert.equal((await b.start()).status, 409);
  }
  {
    const { kyc } = makeKyc({ faceMatch: { onWeakMatch: 'accept' } }, { level: 'weak' });
    const b = new Browser(kyc);
    await b.create();
    await b.sendCard();
    await b.face();
    assert.equal(((await b.read()).body['application'] as Any).status, 'approved');
  }
  {
    const { kyc } = makeKyc({}, { badCard: true });
    const b = new Browser(kyc);
    await b.create();
    await b.sendCard();
    await b.face();
    const view = (await b.read()).body['application'] as Any;
    assert.equal(view.status, 'review');
    assert.equal((await kyc.get(view.id))?.decision?.code, 'CARD_PHOTO_UNUSABLE');
  }
});

test('a face check that is not live gets guidance and another try, then review', async () => {
  const { kyc } = makeKyc({}, { live: false });
  const b = new Browser(kyc);
  await b.create();
  await b.sendCard();
  await b.face();
  assert.deepEqual(((await b.read()).body['application'] as Any).liveness, { attemptsLeft: 2, error: 'CHALLENGE_TIMEOUT' });
  await b.face();
  await b.face();
  const view = (await b.read()).body['application'] as Any;
  assert.deepEqual(view.decision, { status: 'review', reason: null }, 'never why it went to review');
  assert.equal((await kyc.get(view.id))?.decision?.code, 'LIVENESS_ATTEMPTS');
  assert.equal((await b.start()).status, 409, 'no more checks after the decision');

  const strict = makeKyc({ liveness: { maxAttempts: 1, onAttemptsExhausted: 'reject' } }, { live: false });
  const c = new Browser(strict.kyc);
  await c.create();
  await c.sendCard();
  await c.face();
  assert.deepEqual(((await c.read()).body['application'] as Any).decision, { status: 'rejected', reason: 'LIVENESS_ATTEMPTS' }, 'a rejection says why');
});

test('reviewers decide what the checks could not, once', async () => {
  const decided: [string, unknown][] = [];
  const { kyc } = makeKyc({ onDecision: (a, req) => void decided.push([a.status, req]) }, { level: 'weak' });
  const b = new Browser(kyc);
  await b.create();
  await b.sendCard();
  await b.face();
  const id = ((await b.read()).body['application'] as Any).id as string;
  assert.deepEqual((await kyc.list({ status: 'review' })).map((a) => a.id), [id]);
  const app = await kyc.review(id, { status: 'approved', note: '  Checked against the branch photo.  ', reviewer: 'abebe' });
  assert.equal(app.status, 'approved');
  assert.deepEqual({ ...app.decision, at: 'x' }, { status: 'approved', code: 'REVIEWED', at: 'x', by: 'reviewer', reviewer: 'abebe', note: 'Checked against the branch photo.' });
  assert.deepEqual(decided.map(([s, req]) => [s, req === null]), [['review', false], ['approved', true]]);
  await assert.rejects(kyc.review(id, { status: 'rejected' }), (e: unknown) => e instanceof FaydaKycError && e.code === 'NOT_IN_REVIEW');
  await assert.rejects(kyc.review('kyc_nope', { status: 'rejected' }), (e: unknown) => e instanceof FaydaKycError && e.code === 'NOT_FOUND');
  await assert.rejects(kyc.review(id, { status: 'review' as Any }), (e: unknown) => e instanceof FaydaKycError && e.code === 'BAD_DECISION');
  assert.deepEqual(((await b.read()).body['application'] as Any).decision, { status: 'approved', reason: null });
});

test("the card's face is let go after faceTtlMs: the card is asked for again", async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const { kyc } = makeKyc({ faceTtlMs: 60_000 });
  const b = new Browser(kyc);
  await b.create();
  await b.sendCard();
  t.mock.timers.tick(61_000);
  const out = await b.start();
  assert.equal(out.status, 409);
  assert.equal(out.body['error'], 'CARD_AGAIN');
  assert.equal((out.body['application'] as Any).step, 'card');
  assert.equal((await b.sendCard()).status, 200);
  assert.equal((await b.start()).status, 200);
});

test('options are checked: a typo is an error, not a silent default', () => {
  const bad: [unknown, RegExp][] = [
    [{ faceMatch: { onMissmatch: 'reject' } }, /unknown option faceMatch\.onMissmatch/],
    [{ cards: {} }, /unknown option options\.cards/],
    [{ card: false, liveness: false }, /at least one/],
    [{ card: false, faceMatch: {} }, /faceMatch needs both/],
    [{ card: { minAge: 0 } }, /minAge/],
    [{ card: { maxAttempts: 0 } }, /card\.maxAttempts/],
    [{ faceMatch: { onMismatch: 'ignore' } }, /onMismatch must be one of/],
    [{ cookie: { name: 'a b' } }, /cookie\.name/],
    [{ cookie: { name: '__Host-kyc' } }, /__Host-/],
    [{ allowedOrigins: ['example.com'] }, /allowedOrigins/],
    [{ store: {} }, /store must have/],
    [{ owner: 'user' }, /owner must be a function/],
    [{ ttlMs: 10 }, /ttlMs/],
    [{ liveness: { limits: { maxFrame: 1 } } }, /unknown option liveness\.limits\.maxFrame/],
  ];
  for (const [options, message] of bad) assert.throws(() => new FaydaKyc(options as Any), (e: unknown) => e instanceof FaydaUsageError && message.test(e.message), String(message));
  assert.doesNotThrow(() => new FaydaKyc({ card: true, liveness: { engine: 'http://127.0.0.1:1' }, faceMatch: true, cookie: { name: '__Host-kyc', secure: true } }));
});

test('routes are matched by the end of the path, whatever the mount', () => {
  assert.equal(kycRouteOf('GET', '/api/v1/kyc/config'), 'config');
  assert.equal(kycRouteOf('POST', '/kyc/liveness/frame?x=1'), 'frame');
  assert.equal(kycRouteOf('GET', '/kyc/liveness/frame'), null);
  assert.equal(kycRouteOf('POST', '/kyc/frame'), null);
  assert.equal(kycRouteOf('DELETE', '/kyc/application'), null);
  assert.equal(kycRouteOf('POST', '/kyc/config'), null);
});

// ---- adapters ---------------------------------------------------------------------------------------

/** A browser over real HTTP, with a cookie jar. */
async function httpFlow(base: string): Promise<{ statuses: number[]; final: Any; headers: Headers }> {
  let cookie = '';
  const statuses: number[] = [];
  let headers = new Headers();
  const go = async (method: string, path: string, body?: RequestInit['body'], extra: Record<string, string> = {}) => {
    const res = await fetch(`${base}${path}`, { method, headers: { ...(method === 'POST' ? { 'x-fayda-kyc': '1' } : {}), ...(cookie ? { cookie } : {}), ...extra }, ...(body !== undefined ? { body } : {}) });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0] as string;
    statuses.push(res.status);
    headers = res.headers;
    return (await res.json()) as Any;
  };
  await go('GET', '/config');
  await go('POST', '/application', JSON.stringify({ consent: true }), { 'content-type': 'application/json' });
  const form = new FormData();
  form.append('card', new Blob([await card()]), 'card.jpg');
  await go('POST', '/card', form);
  const start = await go('POST', '/liveness/start', '{}', { 'content-type': 'application/json' });
  await go('POST', '/liveness/frame', JPEG, { 'content-type': 'image/jpeg', 'x-fayda-session': start.session });
  await go('POST', '/liveness/finish', JSON.stringify({ session: start.session }), { 'content-type': 'application/json', 'x-fayda-session': start.session });
  const final = await go('GET', '/application');
  return { statuses, final: final.application, headers };
}

async function listen(server: Server): Promise<string> {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

test('Express: the whole check below a mount point, beside a global JSON parser', async () => {
  const { kyc } = makeKyc();
  const app = express();
  app.use(express.json());
  app.use('/kyc', faydaKycExpress(kyc));
  app.use((_req, res) => void res.status(404).json({ error: 'app 404' }));
  const server = createServer(app);
  const base = await listen(server);
  try {
    const { statuses, final, headers } = await httpFlow(`${base}/kyc`);
    assert.deepEqual(statuses, [200, 201, 200, 200, 200, 200, 200]);
    assert.equal(final.status, 'approved');
    assert.equal(headers.get('x-content-type-options'), 'nosniff');
    assert.equal(headers.get('cache-control'), 'no-store');
    assert.equal((await fetch(`${base}/kyc/other`)).status, 404);
    assert.equal(((await (await fetch(`${base}/kyc/other`)).json()) as Any).error, 'app 404', 'other paths go on to the app');
  } finally {
    server.close();
  }
});

test('Fastify: the plugin under a prefix, with its own body limits', async () => {
  const { kyc } = makeKyc();
  const app = Fastify();
  await app.register(faydaKycFastify as Any, { kyc, prefix: '/kyc' });
  const base = await app.listen({ port: 0, host: '127.0.0.1' });
  try {
    const { statuses, final } = await httpFlow(`${base}/kyc`);
    assert.deepEqual(statuses, [200, 201, 200, 200, 200, 200, 200]);
    assert.equal(final.status, 'approved');
    const big = await fetch(`${base}/kyc/application`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-fayda-kyc': '1' }, body: JSON.stringify({ consent: true, pad: 'x'.repeat(9000) }) });
    assert.equal(big.status, 413);
  } finally {
    await app.close();
  }
});

test('Next.js and fetch: the catch-all route handlers', async () => {
  const { kyc } = makeKyc();
  const { GET, POST } = faydaKycRoute(kyc);
  const server = createServer(async (req: IncomingMessage, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
    const request = new Request(`http://${req.headers.host}${req.url}`, { method: req.method ?? 'GET', headers, ...(req.method === 'POST' ? { body: Buffer.concat(chunks) } : {}) });
    const out = await (req.method === 'POST' ? POST : GET)(request);
    res.writeHead(out.status, Object.fromEntries(out.headers));
    res.end(Buffer.from(await out.arrayBuffer()));
  });
  const base = await listen(server);
  try {
    const { statuses, final } = await httpFlow(`${base}/kyc`);
    assert.deepEqual(statuses, [200, 201, 200, 200, 200, 200, 200]);
    assert.equal(final.status, 'approved');
  } finally {
    server.close();
  }
  const huge = await kyc.fetch(new Request('http://bank.test/kyc/application', { method: 'POST', headers: { 'x-fayda-kyc': '1', 'content-type': 'application/json' }, body: new ReadableStream({ start(c) { c.enqueue(new Uint8Array(9000)); c.close(); } }), duplex: 'half' } as Any));
  assert.equal(huge.status, 413, 'a streamed body is cut off at the limit');
});

test('a verifier of your own, and a JSON body a framework parsed', async () => {
  const { FaydaVerifier } = await import('@fayda-verify/scan');
  const { kyc } = makeKyc({ liveness: false, card: { verifier: new FaydaVerifier({ publicKeys: [TEST_KEY_A] }) } });
  const b = new Browser(kyc);
  assert.equal((await b.call('POST', '/application', { consent: true })).status, 201);
  assert.equal(((await b.sendCard()).body['application'] as Any).status, 'approved');
  assert.ok(json({}).length > 0);
});
