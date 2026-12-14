// Attacks on FaydaKyc: each test plays one, and checks it fails safe.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import Fastify from 'fastify';
import { faydaKycExpress } from '../src/adapters/express.js';
import { faydaKycFastify } from '../src/adapters/fastify.js';
import { MemoryKycStore, type KycApplication } from '../src/kyc.js';
import { Browser, card, JPEG, json, makeKyc, multipart, otherCard, type Any } from './kyc-helpers.js';
import { cardPng } from './fixtures.js';

/** A browser with an application whose card verified: at the face step. */
async function atFace(kyc: Any): Promise<Browser> {
  const b = new Browser(kyc);
  await b.create();
  assert.equal((await b.sendCard()).status, 200);
  return b;
}

test('CSRF: a POST without the x-fayda-kyc header is refused', async () => {
  const { kyc } = makeKyc();
  const b = new Browser(kyc);
  const out = await b.create({ consent: true }, { 'x-fayda-kyc': '' });
  assert.equal(out.status, 403);
  assert.equal(out.body['error'], 'CROSS_SITE');
  assert.equal(out.headers['set-cookie'], undefined);
  assert.equal((await b.create({ consent: true }, { 'x-fayda-kyc': 'yes' })).status, 403, 'only the exact value');
});

test('CSRF: requests another site sends are refused, by Sec-Fetch-Site or, without it, Origin', async () => {
  const { kyc } = makeKyc({ allowedOrigins: ['https://app.bank.test'] });
  const cases: [Record<string, string>, number][] = [
    [{ 'sec-fetch-site': 'cross-site' }, 403],
    [{ 'sec-fetch-site': 'same-site' }, 403],
    [{ 'sec-fetch-site': 'none' }, 403],
    [{ 'sec-fetch-site': '', origin: 'https://evil.test' }, 403],
    [{ 'sec-fetch-site': '', origin: 'null' }, 403],
    [{ 'sec-fetch-site': '', origin: 'https://bank.test' }, 201],
    [{ 'sec-fetch-site': 'same-site', origin: 'https://app.bank.test' }, 201],
    [{ 'sec-fetch-site': '' }, 201], // no browser signals: a server-to-server call, not a CSRF
  ];
  for (const [headers, status] of cases) {
    const b = new Browser(kyc);
    assert.equal((await b.create({ consent: true }, headers)).status, status, JSON.stringify(headers));
  }
  const victim = new Browser(kyc);
  await victim.create();
  const read = await victim.call('GET', '/application', null, { 'sec-fetch-site': 'cross-site' });
  assert.equal(read.status, 403, 'another site cannot read the application either');
  assert.equal((await victim.call('GET', '/config', null, { 'sec-fetch-site': 'cross-site' })).status, 200, 'the public config can be read');
  for (const path of ['/card', '/liveness/start', '/liveness/frame', '/liveness/finish']) {
    assert.equal((await victim.call('POST', path, json({}), { 'sec-fetch-site': 'cross-site' })).status, 403, path);
  }
});

test("another user cannot read, feed, finish or take over someone's application", async () => {
  const { kyc, engine } = makeKyc({}, { level: 'none' });
  const victim = await atFace(kyc);
  const s = await victim.start();
  const session = s.body['session'] as string;
  const attacker = new Browser(kyc);
  assert.deepEqual((await attacker.read()).body, { application: null });
  assert.equal((await attacker.frame(session)).status, 410);
  assert.equal((await attacker.finish(session)).status, 410);
  assert.equal(engine.seen.frames, 0, 'no frame reached the engine');
  await attacker.create();
  assert.equal((await attacker.frame(session)).status, 410, 'an application of their own does not help');
  assert.equal((await attacker.finish(session)).status, 410);
  // The victim's check is untouched.
  await victim.frame(session);
  assert.equal((await victim.finish(session)).status, 200);
  const app = (await kyc.applicationFor({ headers: { cookie: victim.cookie } })) as KycApplication;
  assert.equal(app.liveness.attempts.length, 1);
  assert.equal(app.status, 'review');
});

test('a forged or stolen-format cookie finds nothing, and the store never holds the cookie itself', async () => {
  const { kyc } = makeKyc();
  const victim = new Browser(kyc);
  await victim.create();
  const value = (victim.cookie as string).split('=')[1] as string;
  for (const cookie of [`fayda_kyc=${'A'.repeat(32)}`, `fayda_kyc=${value.slice(0, 31)}`, `fayda_kyc=${value}x`, `fayda_kyc=../../${value}`, `other=${value}`]) {
    const b = new Browser(kyc);
    b.cookie = cookie;
    assert.deepEqual((await b.read()).body, { application: null }, cookie);
  }
  const twin = new Browser(kyc);
  twin.cookie = `a=1; fayda_kyc=${value}; b=2`;
  assert.notEqual((await twin.read()).body['application'], null, 'the real cookie, among others, works');
  const [app] = await kyc.list();
  assert.ok(app !== undefined && app.owner.startsWith('c:'));
  assert.ok(!JSON.stringify(app).includes(value), 'only a hash of the cookie is stored');
});

test('the cookie is HttpOnly, SameSite=Strict, and Secure on HTTPS (or when told)', async () => {
  const { kyc } = makeKyc();
  const b = new Browser(kyc);
  await b.call('POST', '/application', json({ consent: true }), { 'content-type': 'application/json' }, { secure: true });
  assert.match(b.lastSetCookie ?? '', /; HttpOnly; SameSite=Strict; Secure$/);
  const proxy = makeKyc({ cookie: { secure: true, name: 'kyc', path: '/onboarding' } });
  const c = new Browser(proxy.kyc);
  await c.create();
  assert.match(c.lastSetCookie ?? '', /^kyc=[A-Za-z0-9_-]{32}; Path=\/onboarding; Max-Age=86400; HttpOnly; SameSite=Strict; Secure$/);
});

test('with your own owner(), no owner means no access', async () => {
  const { kyc } = makeKyc({ owner: (req: Any) => req.user });
  const call = (user: string | undefined, path: string, body: object | null = null) =>
    kyc.handle({ method: body === null ? 'GET' : 'POST', path: `/kyc${path}`, headers: { 'x-fayda-kyc': '1' }, body }, { headers: {}, user });
  assert.equal((await call(undefined, '/application')).status, 401);
  assert.equal((await call(undefined, '/application', { consent: true })).status, 401);
  assert.equal((await call('ann', '/application', { consent: true })).status, 201);
  assert.equal(((await call('ann', '/application')).body['application'] as Any).status, 'in-progress');
  assert.equal((await call('bob', '/application')).body['application'], null);
  assert.equal((await call(undefined, '/liveness/start', {})).status, 401);
});

test('steps cannot be skipped, repeated or reopened', async () => {
  const { kyc } = makeKyc();
  const b = new Browser(kyc);
  assert.equal((await b.sendCard()).body['error'], 'NO_APPLICATION');
  assert.equal((await b.start()).body['error'], 'NO_APPLICATION');
  await b.create();
  assert.equal((await b.start()).body['error'], 'WRONG_STEP', 'no face check before the card');
  const again = await b.create();
  assert.equal(again.status, 409);
  assert.equal(again.body['error'], 'IN_PROGRESS', 'one application at a time');
  await b.sendCard();
  assert.equal((await b.sendCard()).body['error'], 'WRONG_STEP', 'the card cannot be replaced once verified');
  await b.face();
  assert.equal(((await b.read()).body['application'] as Any).status, 'approved');
  assert.equal((await b.start()).body['error'], 'WRONG_STEP', 'nothing after the decision');
  assert.equal((await b.sendCard()).body['error'], 'WRONG_STEP');
});

test('the face is compared with the verified card, never with anything the browser sends', async () => {
  const { kyc, engine } = makeKyc();
  const b = await atFace(kyc);
  const evil = await b.call('POST', '/liveness/start', json({ card: 'card-999', face: 'AAAA', cardFace: [1, 2, 3] }), { 'content-type': 'application/json' });
  assert.equal(evil.status, 200);
  assert.equal(engine.seen.starts[0], 'card-1');
  const face = engine.seen.cards[0] as Uint8Array;
  assert.equal(face[0], 0x52, 'the WebP photo from the signed QR code');
  assert.equal(face.length, 394);
});

test('races: concurrent requests cannot get past the attempt limits or start two applications', async () => {
  {
    const { kyc } = makeKyc({ card: { maxAttempts: 3 } });
    const b = new Browser(kyc);
    await b.create();
    const notFayda = new Uint8Array(await cardPng('hello, not a credential'));
    for (let burst = 1; burst <= 3; burst++) {
      const outs = await Promise.all(Array.from({ length: 8 }, () => b.sendCard(notFayda)));
      assert.equal(outs.filter((o) => o.status === 422).length, 1, 'one photo at a time');
      assert.equal(outs.filter((o) => o.body['error'] === 'CARD_IN_PROGRESS').length, 7);
    }
    const app = (await kyc.applicationFor({ headers: { cookie: b.cookie } })) as KycApplication;
    assert.equal(app.card.attempts.length, 3);
    assert.equal(app.status, 'rejected');
    assert.equal(app.events.filter((e) => e.type.startsWith('decision.')).length, 1, 'decided once');
    const late = await Promise.all(Array.from({ length: 4 }, () => b.sendCard(notFayda)));
    assert.ok(late.every((o) => o.status === 409));
  }
  {
    const { kyc, engine } = makeKyc({}, { startDelay: 20 });
    const b = await atFace(kyc);
    const outs = await Promise.all(Array.from({ length: 6 }, () => b.start()));
    assert.equal(outs.filter((o) => o.status === 200).length, 3);
    assert.equal(outs.filter((o) => o.body['error'] === 'WRONG_STEP').length, 3, 'every check used: decided, not left waiting');
    assert.equal(engine.seen.starts.length, 3);
    const app = (await kyc.applicationFor({ headers: { cookie: b.cookie } })) as KycApplication;
    assert.deepEqual(app.liveness.attempts.map((a) => a.result), ['abandoned', 'abandoned', 'abandoned'], 'one open check at a time: a new one abandons the last');
    assert.equal(app.decision?.code, 'LIVENESS_ATTEMPTS');
  }
  {
    const { kyc } = makeKyc();
    const b = new Browser(kyc);
    await b.create();
    const outs = await Promise.all(Array.from({ length: 5 }, () => b.create()));
    assert.ok(outs.every((o) => o.status === 409));
    assert.equal((await kyc.list()).length, 1);
  }
});

test('a finished check cannot be finished again, and an unknown one is refused', async () => {
  const { kyc } = makeKyc({}, { live: false });
  const b = await atFace(kyc);
  const s = (await b.start()).body['session'] as string;
  assert.equal((await b.finish(s)).status, 200);
  assert.equal((await b.finish(s)).status, 410);
  assert.equal((await b.finish('A'.repeat(24))).status, 410);
  assert.equal((await b.finish('x'.repeat(5000))).status, 410);
  const app = (await kyc.applicationFor({ headers: { cookie: b.cookie } })) as KycApplication;
  assert.equal(app.liveness.attempts.length, 1);
});

test('uploads: only a photo, within the limits, and never the QR text unless allowed', async () => {
  const { kyc } = makeKyc({ card: { maxFileSize: 64 * 1024 } });
  const b = new Browser(kyc);
  await b.create();
  const html = new TextEncoder().encode('<html><script>alert(1)</script></html>');
  const pdf = new TextEncoder().encode('%PDF-1.7\n%…');
  assert.equal((await b.sendCard(html)).status, 415);
  assert.equal((await b.sendCard(pdf)).status, 415, 'no PDF unless allowPdf');
  const big = new Uint8Array(70 * 1024);
  big.set([0xff, 0xd8, 0xff]);
  assert.equal((await b.sendCard(big)).status, 413);
  assert.equal((await b.call('POST', '/card', null, {}, { tooLarge: true })).status, 413);
  const text = await multipart({ payload: 'V:4...' });
  assert.equal((await b.call('POST', '/card', text.body, { 'content-type': text.type })).body['error'], 'NO_CARD');
  const wrongField = await multipart({ photo: await card() });
  assert.equal((await b.call('POST', '/card', wrongField.body, { 'content-type': wrongField.type })).body['error'], 'NO_CARD');
  assert.equal((await b.call('POST', '/card', await card(), { 'content-type': 'image/jpeg' })).body['error'], 'NO_CARD', 'multipart only');
  const garbled = await b.call('POST', '/card', new TextEncoder().encode('--x\r\nnonsense'), { 'content-type': 'multipart/form-data; boundary=x' });
  assert.equal(garbled.status, 400);
  const app = (await kyc.applicationFor({ headers: { cookie: b.cookie } })) as KycApplication;
  assert.equal(app.card.attempts.length, 0, 'refused uploads are not attempts, and were never decoded');
});

test('JSON: malformed, oversized, or prototype-polluting bodies get nowhere', async () => {
  const { kyc } = makeKyc();
  const b = new Browser(kyc);
  const raw = (body: string) => b.call('POST', '/application', new TextEncoder().encode(body), { 'content-type': 'application/json' });
  assert.equal((await raw('{"consent": true')).status, 400);
  assert.equal((await raw('[true]')).status, 400);
  assert.equal((await raw('"consent"')).status, 400);
  assert.equal((await raw(`{"consent": true, "pad": "${'x'.repeat(9000)}"}`)).status, 400);
  const polluted = await raw('{"__proto__": {"consent": true}, "constructor": {"prototype": {"consent": true}}}');
  assert.equal(polluted.status, 422);
  assert.equal(({} as Any).consent, undefined);
  assert.equal((await b.call('POST', '/application', null, {}, { tooLarge: true })).status, 413);
});

test('nothing leaks to the browser: no scores, no personal data, no checks, no engine details', async () => {
  const { kyc } = makeKyc({}, { level: 'weak' });
  const b = new Browser(kyc);
  const replies = [await b.create(), await b.sendCard()];
  const s = await b.start();
  const session = s.body['session'] as string;
  replies.push(s, await b.frame(session), await b.finish(session), await b.read());
  const all = JSON.stringify(replies.map((r) => r.body));
  for (const secret of ['Synthetic', '9000000000000001', '1990', 'score', '0.33', 'weak', 'depth', 'failedChecks', 'engine-', 'card-1', 'WEAK_FACE_MATCH', 'person']) {
    assert.ok(!all.includes(secret), `"${secret}" must not reach the browser`);
  }
});

test('caps: applications per owner, the memory store, and concurrent card decoding', async () => {
  {
    const { kyc } = makeKyc({ owner: (req: Any) => req.user, maxApplicationsPerOwner: 2, liveness: false, card: { minAge: 60 } });
    const as = (path: string, body: object | null) => kyc.handle({ method: body === null ? 'POST' : 'POST', path: `/kyc${path}`, headers: { 'x-fayda-kyc': '1', 'content-type': 'application/json' }, body }, { headers: {}, user: 'ann' });
    const sendCard = async () => {
      const m = await multipart({ card: await card() });
      return kyc.handle({ method: 'POST', path: '/kyc/card', headers: { 'x-fayda-kyc': '1', 'content-type': m.type }, body: m.body }, { headers: {}, user: 'ann' });
    };
    await as('/application', { consent: true });
    await sendCard(); // rejected: under age
    assert.equal((await as('/application', { consent: true })).status, 201);
    await sendCard();
    const third = await as('/application', { consent: true });
    assert.equal(third.status, 429);
    assert.equal(third.body['error'], 'TOO_MANY_APPLICATIONS');
  }
  {
    // Full of applications that never got past the card step: the oldest makes room.
    const { kyc } = makeKyc({ store: new MemoryKycStore({ maxApplications: 2 }) });
    const idle = new Browser(kyc);
    await idle.create();
    await new Browser(kyc).create();
    assert.equal((await new Browser(kyc).create()).status, 201, 'empty applications cannot lock everyone out');
    assert.deepEqual((await idle.read()).body, { application: null }, 'the oldest empty one made room');
  }
  {
    // Full of applications with a verified card: nothing is dropped, and new ones wait.
    const { kyc } = makeKyc({ store: new MemoryKycStore({ maxApplications: 2 }), maxApplicationsPerCard: 10 });
    await atFace(kyc);
    await atFace(kyc);
    const full = await new Browser(kyc).create();
    assert.equal(full.status, 503, 'fresh cookies cannot fill memory without end');
    assert.equal(full.headers['retry-after'], '60');
  }
  {
    const { kyc } = makeKyc({ maxConcurrentScans: 1 });
    const a = new Browser(kyc);
    const c = new Browser(kyc);
    await a.create();
    await c.create();
    const [x, y] = await Promise.all([a.sendCard(), c.sendCard()]);
    assert.deepEqual([x.status, y.status].sort(), [200, 503]);
    assert.equal((x.status === 503 ? x : y).headers['retry-after'], '2');
  }
});

test('the memory store hands out copies: changing one does not change the record', async () => {
  const { kyc } = makeKyc();
  const b = new Browser(kyc);
  await b.create();
  const app = (await kyc.applicationFor({ headers: { cookie: b.cookie } })) as KycApplication;
  app.status = 'approved';
  app.step = 'done';
  assert.equal(((await b.read()).body['application'] as Any).status, 'in-progress');
});

test('a hook that throws fails the request without corrupting the record', async () => {
  const { kyc } = makeKyc({
    liveness: false,
    onDecision: () => {
      throw new Error('database down');
    },
  });
  const b = new Browser(kyc);
  await b.create();
  await assert.rejects(b.sendCard(), /database down/);
  const app = (await kyc.applicationFor({ headers: { cookie: b.cookie } })) as KycApplication;
  assert.equal(app.status, 'approved', 'saved before the hook ran');
  assert.equal(app.card.attempts.length, 1);
});

test('frames go only to a check that is open for this browser, within its size limit', async () => {
  const { kyc, engine } = makeKyc({ liveness: { limits: { maxFrameBytes: 1024 } } });
  const b = await atFace(kyc);
  const session = (await b.start()).body['session'] as string;
  assert.equal((await b.call('POST', '/liveness/frame', new Uint8Array(2048), { 'content-type': 'image/jpeg', 'x-fayda-session': session })).status, 413);
  assert.equal((await b.call('POST', '/liveness/frame', JPEG, { 'content-type': 'image/png', 'x-fayda-session': session })).status, 415);
  assert.equal((await b.call('POST', '/liveness/frame', JPEG, { 'content-type': 'image/jpeg' })).status, 410);
  assert.equal(kyc.limitFor('POST', '/kyc/liveness/frame'), 1024);
  assert.equal(engine.seen.frames, 0);
});

test('frames sent in parallel for one check: one at a time reaches the engine', async () => {
  const { kyc, engine } = makeKyc({}, { frameDelay: 30 });
  const b = await atFace(kyc);
  const session = (await b.start()).body['session'] as string;
  const outs = await Promise.all(Array.from({ length: 10 }, () => b.frame(session)));
  assert.equal(outs.filter((o) => o.status === 200).length, 1);
  assert.ok(outs.filter((o) => o.status !== 200).every((o) => o.status === 429 && o.body['error'] === 'FRAME_IN_PROGRESS'));
  assert.equal(engine.seen.frames, 1);
  assert.equal((await b.frame(session)).status, 200, 'the next frame, once the last is answered');
});

// ---- attacks found by an independent review ---------------------------------------------------------

test("a face check cannot outlive its card: no swapping in someone else's card half-way", async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const { kyc } = makeKyc({ faceTtlMs: 60_000 });
  const b = await atFace(kyc); // the attacker's own card
  const s1 = (await b.start()).body['session'] as string; // compared with the attacker's own face
  t.mock.timers.tick(61_000); // the card's face is let go
  const again = await b.start();
  assert.equal(again.body['error'], 'CARD_AGAIN');
  const swapped = await b.sendCard(await otherCard()); // the victim's genuine card
  assert.equal(swapped.status, 422);
  assert.equal((swapped.body['application'] as Any).card.error, 'FAN_MISMATCH', 'scanned again: the same card only');
  assert.equal((await b.sendCard()).status, 200, 'the same card is fine');
  assert.equal((await b.finish(s1)).status, 410, 'a check started before the card was scanned again is gone');
  const app = (await kyc.applicationFor({ headers: { cookie: b.cookie } })) as KycApplication;
  assert.equal(app.status, 'in-progress');
  assert.equal(app.person?.fan, '9000000000000001');
  assert.deepEqual(app.liveness.attempts.map((a) => [a.result, a.cardAttempt]), [['abandoned', 1]]);
});

test('one card tried again and again with fresh cookies: review, then refused', async () => {
  const { kyc } = makeKyc(); // every face check matches strongly: a false match is what the attacker hopes for
  const tries: string[] = [];
  for (let i = 0; i < 4; i++) {
    const b = new Browser(kyc);
    await b.create();
    const sent = await b.sendCard(await otherCard());
    if ((sent.body['application'] as Any).step === 'liveness') await b.face();
    const d = ((await b.read()).body['application'] as Any).decision;
    tries.push(`${d.status}${d.reason ? `:${d.reason}` : ''}`);
  }
  assert.deepEqual(tries, ['approved', 'review', 'review', 'rejected:CARD_LIMIT'], 'after the first, never approved automatically');
  const flagged = (await kyc.list({ status: 'review' }))[0];
  assert.deepEqual(flagged?.flags, ['CARD_REUSED']);

  const own = makeKyc({ owner: (req: Any) => req.user });
  const as = async (path: string, body: object | Uint8Array, type = 'application/json') =>
    own.kyc.handle({ method: 'POST', path: `/kyc${path}`, headers: { 'x-fayda-kyc': '1', 'content-type': type }, body }, { headers: {}, user: 'ann' });
  const verify = async () => {
    await as('/application', { consent: true });
    const m = await multipart({ card: await card() });
    await as('/card', m.body, m.type);
    const s = (await as('/liveness/start', {})).body['session'] as string;
    await own.kyc.handle({ method: 'POST', path: '/kyc/liveness/frame', headers: { 'x-fayda-kyc': '1', 'content-type': 'image/jpeg', 'x-fayda-session': s }, body: JPEG }, { headers: {}, user: 'ann' });
    await own.kyc.handle({ method: 'POST', path: '/kyc/liveness/finish', headers: { 'x-fayda-kyc': '1', 'content-type': 'application/json', 'x-fayda-session': s }, body: json({ session: s }) }, { headers: {}, user: 'ann' });
    return (await own.kyc.applicationFor({ headers: {}, user: 'ann' }))?.status;
  };
  assert.equal(await verify(), 'approved');
  assert.equal(await verify(), 'approved', 'the same signed-in user verifying again is not suspicious');
});

test('a multipart body of thousands of tiny parts is cheap to refuse', async () => {
  const { kyc } = makeKyc({ card: { maxFileSize: 2 * 1024 * 1024 } });
  const b = new Browser(kyc);
  await b.create();
  const boundary = 'x'.repeat(16);
  const part = `--${boundary}\r\nContent-Disposition: form-data; name="f"\r\n\r\nx\r\n`;
  const body = new TextEncoder().encode(part.repeat(Math.floor((2 * 1024 * 1024) / part.length)) + `--${boundary}--\r\n`);
  const t0 = performance.now();
  const out = await b.call('POST', '/card', body, { 'content-type': `multipart/form-data; boundary=${boundary}` });
  const ms = performance.now() - t0;
  assert.equal(out.status, 400);
  assert.ok(ms < 400, `refused in ${Math.round(ms)} ms`);
  const big = new Uint8Array(3 * 1024 * 1024);
  big.set([0xff, 0xd8, 0xff]);
  const m = await multipart({ card: big });
  assert.equal((await b.call('POST', '/card', m.body, { 'content-type': m.type })).status, 413, 'a photo beyond maxFileSize, inside a multipart body');
});

test('cookie fixation: a planted cookie owns nothing the victim does, and a doubled cookie is refused', async () => {
  const { kyc } = makeKyc();
  const planted = `fayda_kyc=${'P'.repeat(32)}`;
  const victim = new Browser(kyc);
  victim.cookie = planted;
  const created = await victim.create();
  assert.equal(created.status, 201);
  assert.notEqual(victim.cookie, planted, 'a new application gets a new cookie, whatever was sent');
  await victim.sendCard();
  await victim.face();
  const attacker = new Browser(kyc);
  attacker.cookie = planted;
  assert.deepEqual((await attacker.read()).body, { application: null });
  assert.equal(await kyc.applicationFor({ headers: { cookie: planted } }), null);
  const twice = new Browser(kyc);
  twice.cookie = `${planted}; ${victim.cookie}`;
  assert.deepEqual((await twice.read()).body, { application: null }, 'sent twice: neither counts');
  assert.equal(((await victim.read()).body['application'] as Any).status, 'approved');
});

test('on HTTPS, directly or behind a proxy, the cookie is __Host- (no subdomain can plant it)', async () => {
  const { kyc } = makeKyc();
  const direct = new Browser(kyc);
  await direct.call('POST', '/application', json({ consent: true }), { 'content-type': 'application/json' }, { secure: true });
  assert.match(direct.lastSetCookie ?? '', /^__Host-fayda_kyc=[A-Za-z0-9_-]{32}; Path=\/; Max-Age=86400; HttpOnly; SameSite=Strict; Secure$/);
  const proxied = new Browser(kyc, { host: 'bank.test', 'sec-fetch-site': 'same-origin', 'x-forwarded-proto': 'https' });
  await proxied.create();
  assert.match(proxied.lastSetCookie ?? '', /^__Host-fayda_kyc=.*; Secure$/);
  assert.notEqual((await proxied.read()).body['application'], null);
  const plain = new Browser(kyc, { host: 'bank.test', 'sec-fetch-site': 'same-origin', 'x-forwarded-proto': 'https', cookie: `fayda_kyc=${'P'.repeat(32)}` });
  assert.deepEqual((await plain.read()).body, { application: null }, 'on HTTPS only the __Host- cookie counts');
});

test('face checks left open do not leave an application stuck: closed, then decided', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const decided: string[] = [];
  const { kyc } = makeKyc({ onDecision: (a) => void decided.push(a.decision?.code ?? '') });
  const b = await atFace(kyc);
  for (let i = 0; i < 3; i++) assert.equal((await b.start()).status, 200); // e.g. a tab switched away three times
  assert.equal(((await b.read()).body['application'] as Any).status, 'in-progress', 'the last check may still be running');
  t.mock.timers.tick(16 * 60 * 1000);
  const view = (await b.read()).body['application'] as Any;
  assert.deepEqual(view.decision, { status: 'review', reason: null });
  assert.deepEqual(decided, ['LIVENESS_ATTEMPTS']);
  const app = (await kyc.applicationFor({ headers: { cookie: b.cookie } })) as KycApplication;
  assert.deepEqual(app.liveness.attempts.map((a) => a.result), ['abandoned', 'abandoned', 'abandoned']);
});

test('a comparison the card photo cannot support goes to review, whatever its score', async () => {
  const { kyc } = makeKyc({}, { level: 'strong', reliable: false });
  const b = await atFace(kyc);
  await b.face();
  const app = (await kyc.applicationFor({ headers: { cookie: b.cookie } })) as KycApplication;
  assert.equal(app.status, 'review');
  assert.equal(app.decision?.code, 'CARD_PHOTO_UNUSABLE');
});

test('without a card step, open checks are still forgotten in time', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const { kyc } = makeKyc({ card: false });
  const b = new Browser(kyc);
  await b.create();
  const s = (await b.start()).body['session'] as string;
  t.mock.timers.tick(16 * 60 * 1000);
  await b.call('GET', '/config');
  assert.equal((await b.finish(s)).status, 410);
});

test('Express: a body another middleware already read is used, never waited on', async () => {
  const { kyc } = makeKyc();
  const app = express();
  app.use(express.text({ type: '*/*' }));
  app.use('/kyc', faydaKycExpress(kyc));
  const server = createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const res = await fetch(`${base}/kyc/application`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-fayda-kyc': '1' }, body: '{"consent":true}', signal: AbortSignal.timeout(3000) });
    assert.equal(res.status, 201);
  } finally {
    server.close();
  }
});

test('Fastify: a failing store answers a code, never its message', async () => {
  const store = new MemoryKycStore();
  const { kyc } = makeKyc({
    store: { get: (id) => store.get(id), byOwner: (o) => store.byOwner(o), save: () => { throw new Error('connection to db.internal:5432 refused'); } },
  });
  const app = Fastify();
  await app.register(faydaKycFastify as Any, { kyc, prefix: '/kyc' });
  const base = await app.listen({ port: 0, host: '127.0.0.1' });
  try {
    const res = await fetch(`${base}/kyc/application`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-fayda-kyc': '1' }, body: '{"consent":true}' });
    assert.equal(res.status, 500);
    assert.deepEqual(await res.json(), { error: 'INTERNAL' });
  } finally {
    await app.close();
  }
});
