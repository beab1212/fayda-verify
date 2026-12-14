import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import sharp from 'sharp';
import Fastify from 'fastify';
import { FaydaUsageError } from '@fayda-verify/core';
import { faydaLivenessExpress } from '../src/adapters/express.js';
import { faydaLivenessFastify } from '../src/adapters/fastify.js';
import { faydaLivenessRoute } from '../src/adapters/next.js';
import { LivenessGateway, LIVENESS_SESSION_HEADER, type LivenessReply, type LivenessVerdict } from '../src/liveness.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const WEBP_FACE = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 9, 9]);

interface EngineScript {
  /** Views the engine walks through, one per frame. */
  views?: Record<string, unknown>[];
  verdict?: Record<string, unknown>;
  /** What /api/live/card answers. */
  card?: string | null;
  /** Answer 410 to frames. */
  gone?: boolean;
}

/** A liveness engine that follows a script instead of looking at faces. Records what it receives. */
async function fakeEngine(script: EngineScript = {}) {
  const seen: { path: string; headers: IncomingMessage['headers']; body: Buffer }[] = [];
  const views = script.views ?? [
    { state: 'challenge', step: 0, total: 2, hint: null, challenge: { id: 'turn_left', label: 'Turn your head to your left', short: 'Turn left' }, progress: 0.4, remaining_ms: 7000, limit_ms: 8000, retries_left: 2, box: [1, 2, 3, 4], pose: { yaw: 0.1 }, ms: 9 },
    { state: 'neutral', step: 1, total: 2, hint: 'HOLD_STILL', progress: 0.33 },
    { state: 'challenge', step: 1, total: 2, hint: 'OTHER_WAY', challenge: { id: 'closer' }, progress: -0.5, remaining_ms: 6000 },
    { state: 'done', step: 2, total: 2, hint: null },
  ];
  let frame = 0;
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      seen.push({ path: req.url ?? '', headers: req.headers, body });
      const send = (status: number, obj: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(obj));
      if (req.url === '/api/live/card') return send(200, { card: script.card === undefined ? 'card-1' : script.card });
      if (req.url === '/api/live/start') {
        frame = 0;
        return send(200, { session: 'engine-session', state: 'baseline', step: 0, total: 2, hint: 'NO_FACE', retries_left: 2 });
      }
      if (req.url === '/api/live/frame') {
        if (script.gone) return send(410, { error: 'NO_SESSION' });
        return send(200, views[Math.min(frame++, views.length - 1)]);
      }
      if (req.url === '/api/live/finish') {
        const card = JSON.parse(seen.find((s) => s.path === '/api/live/start')?.body.toString() || '{}').card;
        return send(200, script.verdict ?? {
          live: true,
          checks: [{ id: 'completed', ok: true }, { id: 'depth', ok: true }],
          challenges: ['turn_left', 'closer'],
          results: [],
          missed: [],
          duration_ms: 5200,
          ...(card ? { card_match: { score: 0.61, level: 'strong', thresholds: { '0.01': 0.3, '0.001': 0.4 }, reliable: true } } : {}),
        });
      }
      return send(404, { error: 'not found' });
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, close: () => server.close() };
}

const json = (o: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(o));
const call = (step: string, body: Uint8Array | object | null, session: string | null = null, contentType = 'application/json') => ({ step, body, session, contentType });

/** Runs a whole check through `handle`, returning every reply. */
async function runCheck(g: LivenessGateway<Any>, req: Any = {}): Promise<{ start: LivenessReply; frames: LivenessReply[]; finish: LivenessReply }> {
  const start = await g.handle(call('start', json({})), req);
  assert.equal(start.status, 200, JSON.stringify(start.body));
  const session = start.body['session'] as string;
  const frames: LivenessReply[] = [];
  for (let i = 0; i < 10; i++) {
    const r = await g.handle(call('frame', JPEG, session, 'image/jpeg'), req);
    frames.push(r);
    if (r.body['state'] === 'done' || r.body['state'] === 'failed') break;
  }
  const finish = await g.handle(call('finish', json({ session }), session), req);
  return { start, frames, finish };
}

test('a whole check: the browser sees only what the screen needs; the verdict stays on the server, taken once', async () => {
  const engine = await fakeEngine();
  try {
    const g = new LivenessGateway({ engine: engine.url, engineKey: 'k3y' });
    const { start, frames, finish } = await runCheck(g);
    const session = start.body['session'] as string;
    assert.match(session, /^[A-Za-z0-9_-]{24}$/, 'a random id of the gateway, not the engine’s');
    assert.deepEqual(start.body, { session, state: 'baseline', step: 0, total: 2, hint: 'NO_FACE' });
    assert.deepEqual(frames[0]!.body, { state: 'challenge', step: 0, total: 2, hint: null, progress: 0.4, challenge: 'turn_left', remainingMs: 7000 }, 'no box, pose, label, timing or retries');
    assert.deepEqual(frames[2]!.body, { state: 'challenge', step: 1, total: 2, hint: 'OTHER_WAY', progress: -0.5, challenge: 'closer', remainingMs: 6000 });
    assert.equal(frames.at(-1)!.body['state'], 'done');
    assert.deepEqual(finish.body, { session, passed: true, live: true, match: null, reason: null });
    assert.equal(JSON.stringify([start, frames, finish]).includes('engine-session'), false, 'the engine’s session id never reaches the browser');

    // What the engine received.
    assert.ok(engine.seen.every((s) => s.headers['x-engine-key'] === 'k3y'), 'the engine key on every call');
    const frameCalls = engine.seen.filter((s) => s.path === '/api/live/frame');
    assert.ok(frameCalls.every((s) => s.headers['x-live-session'] === 'engine-session' && s.headers['content-type'] === 'image/jpeg'));
    assert.deepEqual([...frameCalls[0]!.body], [...JPEG], 'frames pass through unchanged');
    assert.deepEqual(JSON.parse(engine.seen.find((s) => s.path === '/api/live/finish')!.body.toString()), { session: 'engine-session' });

    const v = g.take(session);
    assert.ok(v);
    assert.equal(v.passed, true);
    assert.equal(v.live, true);
    assert.equal(v.cardSupplied, false);
    assert.deepEqual(v.challenges, ['turn_left', 'closer']);
    assert.equal(v.durationMs, 5200);
    assert.equal(g.take(session), null, 'a verdict is taken once');
    assert.equal((await g.handle(call('finish', json({ session }), session), {})).status, 410, 'and a check finished once');
  } finally {
    engine.close();
  }
});

test('onStart: each attempt is a session the server knows from its start; a refused start leaves no session', async () => {
  const engine = await fakeEngine();
  try {
    const started: Array<{ session: string; owner: string | null; cardSupplied: boolean }> = [];
    const finished: string[] = [];
    const g = new LivenessGateway<{ user: string; refuse?: boolean }>({
      engine: engine.url,
      owner: (req) => req.user,
      onStart: (s, req) => {
        if (req.refuse) throw new Error('not now');
        started.push(s);
      },
      onVerdict: (v) => void finished.push(v.session),
    });
    const a = await runCheck(g, { user: 'u1' });
    const b = await runCheck(g, { user: 'u1' });
    assert.deepEqual(started.map((s) => s.session), [a.start.body['session'], b.start.body['session']], 'one session per attempt, recorded at its start');
    assert.notEqual(started[0]?.session, started[1]?.session);
    assert.deepEqual(started[0], { session: a.start.body['session'], owner: 'u1', cardSupplied: false });
    assert.deepEqual(finished, started.map((s) => s.session), 'each verdict names the session it started as');
    await assert.rejects(g.handle(call('start', json({})), { user: 'u1', refuse: true }), /not now/);
    assert.equal(started.length, 2);
  } finally {
    engine.close();
  }
});

test('owner: a check belongs to whoever started it', async () => {
  const engine = await fakeEngine();
  try {
    const g = new LivenessGateway<{ user: string }>({ engine: engine.url, owner: (req) => req.user });
    const start = await g.handle(call('start', json({})), { user: 'alice' });
    const session = start.body['session'] as string;
    assert.equal((await g.handle(call('frame', JPEG, session, 'image/jpeg'), { user: 'mallory' })).status, 410, 'frames from another owner are refused');
    assert.equal((await g.handle(call('finish', null, session), { user: 'mallory' })).status, 410);
    for (let i = 0; i < 4; i++) await g.handle(call('frame', JPEG, session, 'image/jpeg'), { user: 'alice' });
    assert.equal((await g.handle(call('finish', null, session), { user: 'alice' })).status, 200);
    assert.equal(g.take(session, 'mallory'), null, 'another owner cannot take the verdict');
    assert.equal(g.take(session), null, 'nor can a caller who does not say who it is');
    assert.equal(g.take(session, 'alice')?.owner, 'alice');
  } finally {
    engine.close();
  }
});

test('card: the face of a verified card is compared; a strong match passes, a weak one does not', async () => {
  for (const [level, passed] of [['strong', true], ['weak', false], ['none', false]] as const) {
    const engine = await fakeEngine({
      verdict: { live: true, checks: [{ id: 'completed', ok: true }], challenges: ['turn_right'], duration_ms: 4000, card_match: { score: 0.2, level, reliable: true } },
    });
    try {
      const verdicts: LivenessVerdict[] = [];
      const g = new LivenessGateway<{ user: string }>({ engine: engine.url, owner: (req) => req.user, onVerdict: (v, req) => void verdicts.push({ ...v, owner: `${v.owner}/${req.user}` }) });
      const verified = { signature: { signatureValid: true }, face: { bytes: WEBP_FACE, format: 'webp' } } as Any;
      assert.equal(g.attachCard('bob', { ...verified, signature: { signatureValid: false } }), false, 'a card whose signature did not verify is not taken');
      assert.equal(g.attachCard('bob', verified), true);
      const { finish } = await runCheck(g, { user: 'bob' });
      const card = engine.seen.find((s) => s.path === '/api/live/card');
      assert.ok(card, 'the face went to the engine');
      assert.equal(card.headers['content-type'], 'image/webp');
      assert.deepEqual(JSON.parse(engine.seen.find((s) => s.path === '/api/live/start')!.body.toString()), { card: 'card-1' });
      assert.equal(finish.body['passed'], passed, level);
      assert.equal(finish.body['match'], level);
      assert.equal(finish.body['reason'], passed ? null : 'NOT_CONFIRMED');
      assert.equal('score' in finish.body, false, 'the score is not sent to the browser');
      assert.equal(verdicts.length, 1);
      assert.equal(verdicts[0]!.owner, 'bob/bob', 'onVerdict gets the request');
      assert.equal(verdicts[0]!.match?.score, 0.2);
    } finally {
      engine.close();
    }
  }
});

test('card: no face found in the card photo means live but not passed (NO_FACE_IN_CARD); requireCard refuses to start without one', async () => {
  const engine = await fakeEngine({ card: null });
  try {
    const g = new LivenessGateway({ engine: engine.url, cardFace: () => WEBP_FACE });
    const { finish } = await runCheck(g);
    assert.deepEqual({ ...finish.body, session: 'x' }, { session: 'x', passed: false, live: true, match: null, reason: 'NO_FACE_IN_CARD' });
    assert.deepEqual(JSON.parse(engine.seen.find((s) => s.path === '/api/live/start')!.body.toString()), {}, 'liveness only, then');
    const strict = new LivenessGateway({ engine: engine.url, requireCard: true });
    assert.deepEqual(await strict.handle(call('start', json({})), {}), { status: 409, body: { error: 'NO_CARD' } });
  } finally {
    engine.close();
  }
});

test('not live: the browser hears reasons an honest user can act on, nothing about which check caught a cheat', async () => {
  const cases = [
    [{ live: false, checks: [{ id: 'completed', ok: false, detail: { reason: 'WRONG_MOVE' } }], challenges: [] }, 'WRONG_MOVE', ['completed']],
    [{ live: false, checks: [{ id: 'completed', ok: true }, { id: 'depth', ok: false, detail: { flat_moments: 3 } }], challenges: [] }, 'NOT_CONFIRMED', ['depth']],
    [{ live: false, checks: [{ id: 'completed', ok: false, detail: { reason: 'SOMETHING_NEW' } }] }, 'NOT_CONFIRMED', ['completed']],
  ] as const;
  for (const [verdict, reason, failed] of cases) {
    const engine = await fakeEngine({ verdict: verdict as Any });
    try {
      const g = new LivenessGateway({ engine: engine.url });
      const { start, finish } = await runCheck(g);
      assert.equal(finish.body['reason'], reason);
      assert.equal(finish.body['passed'], false);
      assert.equal(JSON.stringify(finish.body).includes('depth'), false);
      assert.deepEqual(g.take(start.body['session'] as string)?.failedChecks, failed, 'the server knows which check failed');
    } finally {
      engine.close();
    }
  }
});

test('refusals: unknown session, wrong type, too large, too many frames, unknown step', async () => {
  const engine = await fakeEngine();
  try {
    const g = new LivenessGateway({ engine: engine.url, maxFrameBytes: 16, maxFrames: 2 });
    const session = (await g.handle(call('start', json({})), {})).body['session'] as string;
    assert.equal((await g.handle(call('frame', JPEG, 'nope', 'image/jpeg'), {})).status, 410);
    assert.equal((await g.handle(call('frame', JPEG, null, 'image/jpeg'), {})).status, 410);
    assert.equal((await g.handle(call('frame', JPEG, session, 'image/png'), {})).status, 415);
    assert.equal((await g.handle(call('frame', new Uint8Array(17), session, 'image/jpeg'), {})).status, 413);
    assert.equal((await g.handle({ ...call('frame', null, session, 'image/jpeg'), tooLarge: true }, {})).status, 413);
    assert.equal((await g.handle(call('frame', JPEG, session, 'image/jpeg'), {})).status, 200);
    assert.equal((await g.handle(call('frame', JPEG, session, 'image/jpeg'), {})).status, 200);
    assert.deepEqual(await g.handle(call('frame', JPEG, session, 'image/jpeg'), {}), { status: 429, body: { error: 'TOO_MANY_FRAMES' } });
    assert.equal((await g.handle(call('debug', null), {})).status, 404);
    assert.equal(g.limitFor('frame'), 16);
    assert.equal(g.limitFor('start'), 8192);
  } finally {
    engine.close();
  }
});

test('engine trouble: unreachable is 503, a lost engine session is 410 and the check is dropped, sessions are capped', async () => {
  const down = new LivenessGateway({ engine: 'http://127.0.0.1:9', timeoutMs: 2000 });
  assert.deepEqual(await down.handle(call('start', json({})), {}), { status: 503, body: { error: 'ENGINE_UNAVAILABLE' } });

  const engine = await fakeEngine({ gone: true });
  try {
    const g = new LivenessGateway({ engine: engine.url, maxSessions: 1 });
    const session = (await g.handle(call('start', json({})), {})).body['session'] as string;
    assert.deepEqual(await g.handle(call('start', json({})), {}), { status: 503, body: { error: 'BUSY' } });
    assert.equal((await g.handle(call('frame', JPEG, session, 'image/jpeg'), {})).status, 410);
    const frames = engine.seen.filter((s) => s.path === '/api/live/frame').length;
    assert.equal((await g.handle(call('frame', JPEG, session, 'image/jpeg'), {})).status, 410);
    assert.equal(engine.seen.filter((s) => s.path === '/api/live/frame').length, frames, 'a dropped check is not sent on');
    assert.equal((await g.handle(call('start', json({})), {})).status, 200, 'and frees its place');
  } finally {
    engine.close();
  }
});

test('an engine object in this process: its answers and its error codes', async () => {
  const sessions = new Map<string, number>();
  const engine = {
    cards: [] as Uint8Array[],
    async card(face: Uint8Array) {
      this.cards.push(face);
      if (face[0] === 0) throw Object.assign(new Error('undecodable'), { code: 'BAD_IMAGE' });
      return { card: 'c1' };
    },
    async start(card?: string | null) {
      sessions.set('local-1', 0);
      return { session: 'local-1', state: 'baseline', step: 0, total: 1, hint: null, card };
    },
    async frame(session: string, jpeg: Uint8Array) {
      if (!sessions.has(session)) throw Object.assign(new Error('gone'), { code: 'NO_SESSION' });
      if (jpeg[3] === 0x42) throw Object.assign(new Error('bad'), { code: 'BAD_FRAME' });
      const n = (sessions.get(session) ?? 0) + 1;
      sessions.set(session, n);
      return n < 2 ? { state: 'challenge', step: 0, total: 1, hint: null, challenge: { id: 'closer' }, progress: 0.5, remaining_ms: 4000 } : { state: 'done', step: 1, total: 1, hint: null };
    },
    async finish(session: string) {
      sessions.delete(session);
      return { live: true, checks: [{ id: 'completed', ok: true }], challenges: ['closer'], duration_ms: 3000 };
    },
  };
  const g = new LivenessGateway({ engine, cardFace: (req: { face?: Uint8Array }) => req.face ?? null });
  const run = async (req: { face?: Uint8Array }) => {
    const start = await g.handle(call('start', json({})), req);
    const session = start.body['session'] as string;
    assert.equal((await g.handle(call('frame', new Uint8Array([0xff, 0xd8, 0xff, 0x42]), session, 'image/jpeg'), req)).status, 400, 'a frame the engine cannot read');
    assert.equal((await g.handle(call('frame', JPEG, session, 'image/jpeg'), req)).body['challenge'], 'closer');
    assert.equal((await g.handle(call('frame', JPEG, session, 'image/jpeg'), req)).body['state'], 'done');
    return (await g.handle(call('finish', null, session), req)).body;
  };
  assert.deepEqual({ ...(await run({})), session: 's' }, { session: 's', passed: true, live: true, match: null, reason: null });
  assert.deepEqual({ ...(await run({ face: new Uint8Array([0, 1]) })), session: 's' }, { session: 's', passed: false, live: true, match: null, reason: 'NO_FACE_IN_CARD' }, 'an undecodable card photo is compared with nothing');
  // A session the engine has lost: 410 to the browser.
  const start = await g.handle(call('start', json({})), {});
  sessions.clear();
  assert.equal((await g.handle(call('frame', JPEG, start.body['session'] as string, 'image/jpeg'), {})).status, 410);
  assert.throws(() => new LivenessGateway({ engine: { start: async () => ({}) } as never }), FaydaUsageError);
});

test('the default engine: @fayda-verify/liveness in this process', async () => {
  const g = new LivenessGateway({ engineOptions: { threads: 1 } });
  try {
    await g.warmUp();
    const start = await g.handle(call('start', json({})), {});
    assert.equal(start.status, 200, JSON.stringify(start.body));
    assert.deepEqual([start.body['state'], start.body['total']], ['baseline', 3]);
    const session = start.body['session'] as string;
    const grey = await sharp({ create: { width: 320, height: 320, channels: 3, background: { r: 128, g: 128, b: 128 } } }).jpeg().toBuffer();
    const frame = await g.handle(call('frame', new Uint8Array(grey), session, 'image/jpeg'), {});
    assert.deepEqual([frame.status, frame.body['state'], frame.body['hint']], [200, 'baseline', 'NO_FACE']);
    assert.equal((await g.handle(call('frame', new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0]), session, 'image/jpeg'), {})).status, 400, 'an unreadable JPEG');
    const finish = await g.handle(call('finish', null, session), {});
    assert.deepEqual([finish.body['passed'], finish.body['live'], finish.body['reason']], [false, false, 'NOT_CONFIRMED']);
  } finally {
    await g.close();
  }
});

test('options are checked when the gateway is made', () => {
  assert.throws(() => new LivenessGateway({ engine: 'not a url' }), FaydaUsageError);
  assert.throws(() => new LivenessGateway({ engine: 'file:///etc/passwd' }), FaydaUsageError);
  assert.throws(() => new LivenessGateway({ engine: 'http://x', engineKey: 'bad\nkey' }), FaydaUsageError);
  assert.throws(() => new LivenessGateway({ engine: 'http://x', maxFrameBytes: 0 }), FaydaUsageError);
  assert.throws(() => new LivenessGateway({ engine: 'http://x' }).attachCard('', new Uint8Array(1)), FaydaUsageError);
});

/** The browser's side of a check, over HTTP: start, frames until done, finish. */
async function browserCheck(base: string, headers: Record<string, string> = {}): Promise<Any> {
  const post = async (step: string, body: string | Blob, type: string, session?: string) => {
    const res = await fetch(`${base}/${step}`, { method: 'POST', body, headers: { ...headers, 'content-type': type, ...(session ? { [LIVENESS_SESSION_HEADER]: session } : {}) } });
    return { status: res.status, body: (await res.json()) as Any, cache: res.headers.get('cache-control') };
  };
  const start = await post('start', '{}', 'application/json');
  assert.equal(start.status, 200, JSON.stringify(start.body));
  assert.equal(start.cache, 'no-store');
  let state = '';
  for (let i = 0; i < 10 && state !== 'done'; i++) state = (await post('frame', new Blob([JPEG]), 'image/jpeg', start.body.session)).body.state;
  assert.equal(state, 'done');
  assert.equal((await post('frame', new Blob([new Uint8Array(700 * 1024)]), 'image/jpeg', start.body.session)).status, 413, 'an oversized frame');
  const finish = await post('finish', JSON.stringify({ session: start.body.session }), 'application/json', start.body.session);
  return { session: start.body.session, finish };
}

test('express: mounted routes, with or without a body parser before them', async () => {
  const engine = await fakeEngine();
  try {
    for (const parsers of [false, true]) {
      const g = new LivenessGateway<IncomingMessage>({ engine: engine.url, owner: (req) => String(req.headers['x-user'] ?? '') });
      const app = express();
      if (parsers) app.use(express.json(), express.raw({ type: 'image/jpeg', limit: '1mb' }));
      app.use('/fayda/liveness', faydaLivenessExpress(g));
      app.use((_req, res) => void res.status(404).json({ error: 'fell through' }));
      const server = app.listen(0);
      await new Promise((r) => server.once('listening', r));
      try {
        const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/fayda/liveness`;
        const { session, finish } = await browserCheck(base, { 'x-user': 'u1' });
        assert.deepEqual(finish.body, { session, passed: true, live: true, match: null, reason: null }, `parsers: ${parsers}`);
        assert.equal(g.take(session, 'u1')?.passed, true);
        assert.equal((await fetch(`${base}/start`)).status, 404, 'GET is passed on');
      } finally {
        server.close();
      }
    }
  } finally {
    engine.close();
  }
});

test('fastify: registered routes under a prefix', async () => {
  const engine = await fakeEngine();
  try {
    const g = new LivenessGateway({ engine: engine.url });
    const app = Fastify();
    await app.register(faydaLivenessFastify as never, { gateway: g, prefix: '/kyc/liveness' } as never);
    await app.listen({ port: 0, host: '127.0.0.1' });
    try {
      const { session, finish } = await browserCheck(`http://127.0.0.1:${(app.server.address() as AddressInfo).port}/kyc/liveness`);
      assert.equal(finish.body.passed, true);
      assert.equal(g.take(session)?.live, true);
    } finally {
      await app.close();
    }
  } finally {
    engine.close();
  }
});

test('next: one handler for the dynamic [step] route', async () => {
  const engine = await fakeEngine();
  try {
    const g = new LivenessGateway<Request>({ engine: engine.url, owner: (req) => req.headers.get('x-user') });
    const handler = faydaLivenessRoute(g);
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const r = await handler(new Request(`http://x${req.url}`, { method: req.method ?? 'GET', headers: req.headers as Record<string, string>, ...(req.method === 'POST' ? { body: Buffer.concat(chunks) } : {}) }));
      res.writeHead(r.status, Object.fromEntries(r.headers)).end(Buffer.from(await r.arrayBuffer()));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      const { session, finish } = await browserCheck(`http://127.0.0.1:${(server.address() as AddressInfo).port}/fayda/liveness`, { 'x-user': 'n1' });
      assert.equal(finish.body.passed, true);
      assert.equal(g.take(session, 'n1')?.passed, true);
      assert.equal((await handler(new Request('http://x/fayda/liveness/other', { method: 'POST' }))).status, 404);
    } finally {
      server.close();
    }
  } finally {
    engine.close();
  }
});
