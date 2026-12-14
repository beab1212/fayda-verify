// FaydaKyc's evidence for reviewers: the card photos, the card's QR photo, and each face check as
// frames. Off by default; reachable only through kyc.evidence() and kyc.evidenceItem().
import assert from 'node:assert/strict';
import { test } from 'node:test';
import sharp from 'sharp';
import { FaydaUsageError } from '@fayda-verify/core';
import { MemoryKycEvidenceStore, type KycEvidence } from '../src/kyc-evidence.js';
import { Browser, card, json, makeKyc, type Any } from './kyc-helpers.js';

/** A distinct JPEG-looking frame per index, so each kept frame can be told apart. */
const frameBytes = (i: number): Uint8Array => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, i, i + 1, i + 2, 0xff, 0xd9]);

async function sendFrame(b: Browser, session: string, i: number) {
  return b.call('POST', '/liveness/frame', frameBytes(i), { 'content-type': 'image/jpeg', 'x-fayda-session': session });
}

/** A face check sending `frames` frames, one at a time. */
async function check(b: Browser, frames: number): Promise<string> {
  const s = await b.start();
  assert.equal(s.status, 200, JSON.stringify(s.body));
  const session = s.body['session'] as string;
  for (let i = 0; i < frames; i++) assert.equal((await sendFrame(b, session, i)).status, 200);
  assert.equal((await b.finish(session)).status, 200);
  return session;
}

/** The synthetic card as a JPEG carrying EXIF metadata, as a phone would send it. */
async function cardWithExif(): Promise<Uint8Array> {
  return new Uint8Array(await sharp(await card()).jpeg({ quality: 95 }).withMetadata({ exif: { IFD0: { Make: 'PhoneMaker', Model: 'Phone 9' } } }).toBuffer());
}

test('evidence is off by default: no photo, face or frame is kept, and there is nothing to read', async () => {
  const { kyc } = makeKyc();
  const b = new Browser(kyc);
  const id = (await b.create()).body['application'] as Any;
  assert.equal((await b.sendCard()).status, 200);
  await check(b, 3);
  assert.deepEqual(await kyc.evidence(id.id), []);
  assert.equal(await kyc.evidenceItem(id.id, 'card-1-photo'), null);
  assert.equal(await kyc.evidenceItem(id.id, 'face-1-0000'), null);
});

test('evidence: the card photo without its metadata, the card’s QR photo, and every frame of each check, in order, timed, with the movement asked', async () => {
  const { kyc, engine } = makeKyc({ evidence: true });
  // The engine asks for a left turn: each kept frame says so.
  (engine as Any).frame = async () => ({ state: 'challenge', step: 1, total: 2, challenge: { id: 'turn_left' }, hint: 'HOLD_STILL' });
  const b = new Browser(kyc);
  const id = ((await b.create()).body['application'] as Any).id as string;
  assert.equal((await b.sendCard(await cardWithExif())).status, 200);

  engine.script.live = false; // the first check is not live: another try
  const first = await check(b, 2);
  engine.script.live = true;
  const second = await check(b, 3);
  const app = (await kyc.get(id)) as Any;
  assert.equal(app.status, 'approved');

  const all = await kyc.evidence(id);
  assert.deepEqual(
    all.map((e) => e.id),
    ['card-1-photo', 'card-1-face', 'face-1-0000', 'face-1-0001', 'face-2-0000', 'face-2-0001', 'face-2-0002'],
  );
  assert.ok(all.every((e) => !('bytes' in e)), 'the listing carries no bytes');
  assert.ok(all.every((e) => e.application === id && e.contentType === 'image/jpeg'));

  const photo = (await kyc.evidenceItem(id, 'card-1-photo')) as KycEvidence;
  const meta = await sharp(photo.bytes).metadata();
  assert.equal(meta.format, 'jpeg');
  assert.equal(meta.exif, undefined, 'the card photo is kept without its EXIF');
  assert.equal(Buffer.from(photo.bytes).includes('PhoneMaker'), false);
  assert.deepEqual([photo.kind, photo.attempt, photo.size], ['card-photo', 1, photo.bytes.length]);
  const face = (await kyc.evidenceItem(id, 'card-1-face')) as KycEvidence;
  assert.equal((await sharp(face.bytes).metadata()).format, 'jpeg', 'the QR photo, as JPEG');

  const frames = all.filter((e) => e.kind === 'face-frame');
  assert.deepEqual(frames.map((f) => [f.attempt, f.index, f.session]), [
    [1, 0, first],
    [1, 1, first],
    [2, 0, second],
    [2, 1, second],
    [2, 2, second],
  ]);
  assert.deepEqual(frames.map((f) => f.session), [app.liveness.attempts[0].session, app.liveness.attempts[0].session, ...Array(3).fill(app.liveness.attempts[1].session)], 'the same sessions as the record');
  for (const [i, f] of frames.entries()) {
    assert.equal(typeof f.offsetMs, 'number');
    if (i > 0 && frames[i - 1]?.attempt === f.attempt) assert.ok((f.offsetMs as number) >= (frames[i - 1]?.offsetMs as number), 'in time order');
    assert.deepEqual(f.view, { state: 'challenge', step: 1, total: 2, challenge: 'turn_left', hint: 'HOLD_STILL' });
  }
  const kept = (await kyc.evidenceItem(id, 'face-2-0002')) as KycEvidence;
  assert.deepEqual(kept.bytes, frameBytes(2), 'exactly the bytes the server judged');
});

test('evidence: frames the check refused, sent by someone else, or sent after it ended are not kept; the cap holds', async () => {
  const { kyc } = makeKyc({ evidence: { maxFramesPerCheck: 2 } }, { frameDelay: 40 });
  const b = new Browser(kyc);
  const other = new Browser(kyc);
  const id = ((await b.create()).body['application'] as Any).id as string;
  await other.create();
  assert.equal((await b.sendCard()).status, 200);
  const s = await b.start();
  const session = s.body['session'] as string;

  // Someone else's frame into this check: refused, not kept.
  assert.notEqual((await sendFrame(other, session, 9)).status, 200);
  // Two at once: the second is refused (one frame at a time), and only the first is kept.
  const [x, y] = await Promise.all([sendFrame(b, session, 0), sendFrame(b, session, 1)]);
  assert.deepEqual([x.status, y.status].sort(), [200, 429]);
  // Not a JPEG: refused, not kept.
  assert.notEqual((await b.call('POST', '/liveness/frame', frameBytes(5), { 'content-type': 'image/png', 'x-fayda-session': session })).status, 200);
  for (let i = 2; i < 6; i++) assert.equal((await sendFrame(b, session, i)).status, 200);
  assert.equal((await b.finish(session)).status, 200);
  assert.notEqual((await sendFrame(b, session, 7)).status, 200, 'after the end');

  const frames = (await kyc.evidence(id)).filter((e) => e.kind === 'face-frame');
  assert.deepEqual(frames.map((f) => f.id), ['face-1-0000', 'face-1-0001'], 'at most maxFramesPerCheck');
  assert.equal(frames.some((f) => f.application !== id), false);
});

test('evidence: each kind can be turned off', async () => {
  const { kyc } = makeKyc({ evidence: { cardPhotos: false, faceVideo: false } });
  const b = new Browser(kyc);
  const id = ((await b.create()).body['application'] as Any).id as string;
  await b.sendCard();
  await check(b, 2);
  assert.deepEqual((await kyc.evidence(id)).map((e) => e.id), ['card-1-face']);
});

test('evidence: reading is bound to the application; the applicant’s routes never carry it', async () => {
  const { kyc } = makeKyc({ evidence: true });
  const a = new Browser(kyc);
  const b = new Browser(kyc);
  const idA = ((await a.create()).body['application'] as Any).id as string;
  const idB = ((await b.create()).body['application'] as Any).id as string;
  const replies = [await a.sendCard(), await a.read()];
  await check(a, 1);
  replies.push(await a.read());

  assert.ok(await kyc.evidenceItem(idA, 'card-1-photo'));
  assert.equal(await kyc.evidenceItem(idB, 'card-1-photo'), null, 'another application’s id finds nothing');
  assert.deepEqual(await kyc.evidence(idB), []);
  for (const bad of ['', '../card-1-photo', 'card-1-photo/', '*']) assert.equal(await kyc.evidenceItem(idA, bad), null);
  assert.equal(await kyc.evidenceItem('', 'card-1-photo'), null);
  assert.equal(await kyc.evidenceItem(idA, undefined as Any), null);
  for (const r of replies) {
    const text = JSON.stringify(r.body);
    assert.doesNotMatch(text, /evidence|card-1-photo|face-1-0000|bytes/, 'nothing of it in what the applicant receives');
  }

  await kyc.forgetEvidence(idA);
  assert.deepEqual(await kyc.evidence(idA), []);
});

test('evidence: a store that fails never fails the applicant; the timeline says what was not kept', async () => {
  const store = {
    put() {
      throw new Error('disk full');
    },
    list: () => [],
    get: () => null,
    delete: () => undefined,
  };
  const { kyc } = makeKyc({ evidence: { store } });
  const b = new Browser(kyc);
  const id = ((await b.create()).body['application'] as Any).id as string;
  assert.equal((await b.sendCard()).status, 200);
  await check(b, 2); // frames: still answered
  const app = (await kyc.get(id)) as Any;
  assert.equal(app.status, 'approved');
  assert.deepEqual(
    app.events.filter((e: Any) => e.type === 'evidence.not_kept').map((e: Any) => e.kind),
    ['card-photo', 'card-face'],
  );

  // An asynchronous store that rejects: the same.
  const slow = { ...store, put: () => Promise.reject(new Error('timeout')) };
  const k2 = makeKyc({ evidence: { store: slow } }).kyc;
  const b2 = new Browser(k2);
  await b2.create();
  assert.equal((await b2.sendCard()).status, 200);
  await check(b2, 2);
});

test('MemoryKycEvidenceStore: copies in and out, a byte budget that drops the oldest application first, and a TTL', async () => {
  const item = (application: string, id: string, size: number): KycEvidence => ({
    id,
    application,
    kind: 'face-frame',
    attempt: 1,
    session: 's',
    index: 0,
    offsetMs: 0,
    at: new Date().toISOString(),
    contentType: 'image/jpeg',
    size,
    view: null,
    bytes: new Uint8Array(size).fill(7),
  });
  const store = new MemoryKycEvidenceStore({ maxBytes: 100 });
  const a = item('A', 'x', 40);
  store.put(a);
  a.bytes.fill(0);
  assert.equal(store.get('A', 'x')?.bytes[0], 7, 'kept a copy');
  (store.get('A', 'x') as KycEvidence).bytes.fill(1);
  assert.equal(store.get('A', 'x')?.bytes[0], 7, 'handed out a copy');

  await new Promise((r) => setTimeout(r, 2));
  store.put(item('B', 'y', 40));
  store.put(item('B', 'z', 40)); // 120 > 100: A, the oldest, goes; B stays
  assert.equal(store.get('A', 'x'), null);
  assert.deepEqual(store.list('B').map((e) => e.id), ['y', 'z']);
  assert.equal(store.size, 80);
  store.put(item('B', 'w', 40)); // B alone fills the store: the rest of B is not kept
  assert.deepEqual(store.list('B').map((e) => e.id), ['y', 'z']);
  store.put(item('C', 'huge', 101));
  assert.deepEqual(store.list('C'), [], 'larger than the whole budget: not kept');
  store.put(item('B', 'y', 10)); // the same id again replaces it
  assert.equal(store.size, 50);
  store.delete('B');
  assert.equal(store.size, 0);

  const short = new MemoryKycEvidenceStore({ ttlMs: 30 });
  short.put(item('A', 'x', 5));
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(short.list('A'), [], 'forgotten after ttlMs');
  assert.equal(short.size, 0);
  assert.throws(() => new MemoryKycEvidenceStore({ maxBytes: 0 }), FaydaUsageError);
});

test('evidence options are checked when FaydaKyc is created', () => {
  assert.throws(() => makeKyc({ evidence: 'yes' as Any }), /evidence must be an object/);
  assert.throws(() => makeKyc({ evidence: { faceVidoe: true } as Any }), /unknown option evidence.faceVidoe/);
  assert.throws(() => makeKyc({ evidence: { store: { put() {} } } as Any }), /evidence.store must have put, list, get and delete/);
  assert.throws(() => makeKyc({ evidence: { maxFramesPerCheck: 0 } }), FaydaUsageError);
  assert.throws(() => makeKyc({ evidence: { cardPhotos: 'no' } as Any }), /evidence.cardPhotos must be a boolean/);
  assert.doesNotThrow(() => makeKyc({ evidence: false }));
  assert.doesNotThrow(() => makeKyc({ liveness: false, evidence: true }));
});

void json;
