// The engine's API with synthetic frames (no face in them), and, when FAYDA_FACE_POSES names a folder of
// pose photos, real faces: an honest person, a still photo, and comparisons with a card.
//
// FAYDA_FACE_POSES: a folder with neutral.jpg, turn_left.jpg, turn_right.jpg and closer_1.jpg … (as
// fayda-face-experiment/webapp/live_fixtures.py writes them from LFW), plus other.jpg, someone else.
// They are test data only and are not part of the repository.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { LivenessEngine, LivenessEngineError, type EngineView } from '../src/index.js';

const grey = (w: number, h: number): Promise<Buffer> => sharp({ create: { width: w, height: h, channels: 3, background: { r: 128, g: 128, b: 128 } } }).jpeg({ quality: 70 }).toBuffer();
const code = (err: unknown): string | undefined => (err instanceof LivenessEngineError ? err.code : undefined);

test('the engine: sessions, frames without a face, refusals, a verdict once', async () => {
  const engine = new LivenessEngine({ threads: 1 });
  try {
    const v = await engine.start();
    assert.equal(typeof v.session, 'string');
    assert.deepEqual([v.state, v.step, v.total, v.hint], ['baseline', 0, 3, null]);
    assert.equal('challenge' in v, false, 'no movement is named before the face is seen');

    const f = await engine.frame(v.session, await grey(320, 320));
    assert.deepEqual([f.state, f.hint], ['baseline', 'NO_FACE']);
    assert.equal(typeof f.ms, 'number');

    await assert.rejects(engine.frame(v.session, new Uint8Array([1, 2, 3, 4])), (e) => code(e) === 'BAD_FRAME', 'not a JPEG');
    await assert.rejects(engine.frame(v.session, await grey(100, 100)), (e) => code(e) === 'BAD_FRAME', 'too small');
    await assert.rejects(engine.frame(v.session, await grey(1400, 200)), (e) => code(e) === 'BAD_FRAME', 'too large');
    await assert.rejects(engine.frame('nope', await grey(320, 320)), (e) => code(e) === 'NO_SESSION');
    await assert.rejects(engine.start('no-such-card'), (e) => code(e) === 'NO_CARD');

    assert.deepEqual(await engine.card(new Uint8Array(await grey(96, 96))), { card: null, detected: false, condition: 'ied17_q25' }, 'no face in the photo');
    await assert.rejects(engine.card(new Uint8Array([9, 9, 9])), (e) => code(e) === 'BAD_IMAGE');

    const verdict = await engine.finish(v.session);
    assert.equal(verdict.live, false);
    assert.equal(verdict.checks.find((c) => c.id === 'completed')?.ok, false);
    await assert.rejects(engine.finish(v.session), (e) => code(e) === 'NO_SESSION', 'a verdict is given once');
  } finally {
    await engine.close();
  }
});

test('options are checked', () => {
  assert.throws(() => new LivenessEngine({ challenges: 0 }), RangeError);
  assert.throws(() => new LivenessEngine({ pool: ['closer'] }), RangeError);
  assert.throws(() => new LivenessEngine({ detectSize: 50 }), RangeError);
  assert.throws(() => new LivenessEngine({ threads: 0 }), RangeError);
});

const POSES = process.env['FAYDA_FACE_POSES'];

test('real faces: an honest person is live, a still photo is not, the card is compared', { skip: POSES === undefined || !existsSync(POSES) ? 'set FAYDA_FACE_POSES to a folder of pose photos' : false }, async () => {
  const dir = POSES as string;
  // As <fayda-liveness> sends them: the middle square of the camera picture, JPEG quality 0.72.
  const frames: Record<string, Buffer> = {};
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.jpg'))) {
    const img = sharp(readFileSync(join(dir, f)));
    const { width = 0, height = 0 } = await img.metadata();
    const side = Math.min(width, height);
    frames[f.replace('.jpg', '')] = await img.extract({ left: Math.floor((width - side) / 2), top: Math.floor((height - side) / 2), width: side, height: side }).jpeg({ quality: 72 }).toBuffer();
  }
  const steps = Object.keys(frames).filter((k) => k.startsWith('closer_')).length;
  // Every movement, every time: turn right, closer, turn left (the random source picks indexes 1, 1, 0
  // from what may follow), and the same again for any replacement.
  let pick = 0;
  const engine = new LivenessEngine({ threads: 2, rng: { int: (n) => [1, 1, 0][pick++ % 3] as number % n } });
  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
  async function play(honest: boolean, card: string | null = null) {
    let v: EngineView = await engine.start(card);
    const session = v.session as string;
    let key = '';
    let since = 0;
    let near = 0;
    const t0 = performance.now();
    while (v.state !== 'done' && v.state !== 'failed' && performance.now() - t0 < 60_000) {
      const t = performance.now();
      let want = 'neutral';
      if (honest && v.state === 'challenge' && v.challenge) {
        if (`${v.step}:${v.challenge.id}` !== key) {
          key = `${v.step}:${v.challenge.id}`;
          since = t;
        }
        if (t - since > 700) want = v.challenge.id;
      }
      near = want === 'closer' ? Math.min(steps, near + 1) : Math.max(0, near - 1);
      v = await engine.frame(session, frames[near > 0 ? `closer_${near}` : want === 'closer' ? 'neutral' : want] as Buffer);
      await sleep(Math.max(0, 110 - (performance.now() - t)));
    }
    return engine.finish(session);
  }
  try {
    const honest = await play(true);
    assert.ok(honest.live, JSON.stringify(honest.checks.filter((c) => !c.ok)));
    assert.deepEqual(honest.challenges, ['turn_right', 'closer', 'turn_left']);
    assert.deepEqual(honest.missed, [], 'every movement answered in time');
    pick = 0;
    assert.equal((await play(false)).live, false, 'a still photo');
    pick = 0;
    const own = (await engine.card(new Uint8Array(frames['neutral'] as Buffer))).card;
    const withCard = await play(true, own);
    pick = 0;
    assert.equal(withCard.card_match?.level, 'strong');
    if (frames['other']) {
      const other = (await engine.card(new Uint8Array(frames['other']))).card;
      assert.equal((await play(true, other)).card_match?.level, 'none');
    }
  } finally {
    await engine.close();
  }
});
