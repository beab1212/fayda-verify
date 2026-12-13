// The liveness rules on their own, with synthetic head poses: no camera, no models.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_POOL, DEPTH_CHALLENGES, drawChallenges, framing, LiveSession, measure, OPPOSITE, RULES, Sessions, type Challenge, type Metrics, type Rng, type Verdict, type View,
} from '../src/rules.js';

const FPS = 8;
const NEUTRAL: Metrics = { yaw: 0.02, pitch: 0.55, roll: 1.0, iod: 0.12, cx: 0.5, cy: 0.47, w: 0.3, h: 0.4, inside: true, score: 0.95, light: 255 };

/** A seeded source of randomness (mulberry32), with the helpers the simulations need. */
class Seeded implements Rng {
  #a: number;
  constructor(seed: number) {
    this.#a = (seed * 2654435761) >>> 0;
  }
  random(): number {
    this.#a = (this.#a + 0x6d2b79f5) >>> 0;
    let t = this.#a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  int(n: number): number {
    return Math.floor(this.random() * n);
  }
  uniform(a: number, b: number): number {
    return a + (b - a) * this.random();
  }
  gauss(mu: number, sigma: number): number {
    const u = 1 - this.random();
    const v = this.random();
    return mu + sigma * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }
  choice<T>(xs: readonly T[]): T {
    return xs[this.int(xs.length)] as T;
  }
}

type Kind = Challenge | null;

/** Head pose metrics as `measure` would give them, for one movement. */
function pose(kind: Kind = null, amount = 1.0, extra: Partial<Metrics> = {}): Metrics {
  const m = { ...NEUTRAL };
  if (kind === 'turn_left') {
    m.yaw += 0.3 * amount;
    m.iod *= 1 - 0.1 * amount;
  } else if (kind === 'turn_right') {
    m.yaw -= 0.3 * amount;
    m.iod *= 1 - 0.1 * amount;
  } else if (kind === 'closer') {
    m.iod *= 1 + 0.4 * amount;
    m.w *= 1 + 0.4 * amount;
  } else if (kind === 'look_up') {
    m.pitch -= 0.12 * amount;
  } else if (kind === 'look_down') {
    m.pitch += 0.12 * amount;
  }
  return { ...m, ...extra };
}

function unit(v: number[]): Float32Array {
  const n = Math.hypot(...v);
  return Float32Array.from(v, (x) => x / n);
}
const normal = (seed: number, n = 128): number[] => {
  const r = new Seeded(seed);
  return Array.from({ length: n }, () => r.gauss(0, 1));
};
const PERSON = unit(normal(1));
const OTHER = unit(normal(2));
/** Another view of the face `e`: `noise` is the size of the difference, relative to the face. */
function near(e: Float32Array, noise: number, seed: number): Float32Array {
  const d = normal(1000 + seed);
  const n = Math.hypot(...d);
  return unit(Array.from(e, (x, i) => x + (noise * (d[i] as number)) / n));
}

const failed = (v: Verdict): string[] => v.checks.filter((c) => !c.ok).map((c) => c.id);

type Act = (v: View, t: number) => Kind | Metrics | 'LOST';

/** Plays a session as a person would (or as a cheat would, when told to). */
class Person {
  t = 1000;
  readonly s: LiveSession;
  n = 0;
  size: number | null = null;
  constructor(
    challenges: Challenge[],
    readonly opts: { reaction?: number; act?: Act; face?: Float32Array; fps?: number; card?: ConstructorParameters<typeof LiveSession>[2] } = {},
  ) {
    this.s = new LiveSession(challenges, this.t, opts.card ?? null);
  }
  embed = async (): Promise<Float32Array> => {
    this.n += 1;
    return near(this.opts.face ?? PERSON, 0.15, this.n);
  };
  frame(m: Metrics | null, faces = 1, dt?: number): View {
    // A head does not change size from one frame to the next: at most 20% a frame, towards the pose.
    let mm = m;
    if (mm !== null && this.size !== null) {
      const k = Math.max(1 / 1.2, Math.min(1.2, mm.iod / this.size));
      mm = { ...mm, iod: this.size * k, w: (mm.w * this.size * k) / mm.iod };
    }
    if (mm !== null) this.size = mm.iod;
    this.t += dt ?? 1 / (this.opts.fps ?? FPS);
    return this.s.feed(this.t, mm, faces, this.embed);
  }
  play(limit = 40): View {
    let v = this.s.view(this.t);
    let revealed = 0;
    let last: string | null = null;
    while (v.state !== 'done' && v.state !== 'failed' && this.t - this.s.created < limit) {
      if (v.state === 'challenge' && v.challenge) {
        const key = `${v.step}:${v.challenge.id}`;
        if (key !== last) {
          last = key;
          revealed = this.t;
        }
        const cid = v.challenge.id;
        const doing = this.opts.act ? this.opts.act(v, this.t - revealed) : this.t - revealed >= (this.opts.reaction ?? 0.6) ? cid : null;
        v = doing === 'LOST' ? this.frame(null, 0) : this.frame(typeof doing === 'object' && doing !== null ? doing : pose(doing));
      } else {
        v = this.frame(pose());
      }
    }
    return v;
  }
  verdict(): Promise<Verdict> {
    return this.s.verdict(this.t);
  }
}

// ---- the random order ---------------------------------------------------------------------------------

test('every allowed order is drawn, about evenly; each has a turn and never the same movement twice in a row', () => {
  const rng = new Seeded(7);
  const seen = new Map<string, number>();
  const first = new Map<string, number>();
  for (let i = 0; i < 12000; i++) {
    const seq = drawChallenges(3, DEFAULT_POOL, rng);
    assert.ok(seq[0] !== seq[1] && seq[1] !== seq[2]);
    assert.ok(seq.some((c) => DEPTH_CHALLENGES.includes(c)));
    seen.set(seq.join(), (seen.get(seq.join()) ?? 0) + 1);
    first.set(seq[0] as string, (first.get(seq[0] as string) ?? 0) + 1);
  }
  const possible: string[] = [];
  for (const a of DEFAULT_POOL) for (const b of DEFAULT_POOL) for (const c of DEFAULT_POOL) {
    if (a !== b && b !== c && [a, b, c].some((x) => DEPTH_CHALLENGES.includes(x))) possible.push([a, b, c].join());
  }
  assert.equal(possible.length, 12);
  assert.deepEqual([...seen.keys()].sort(), possible.sort());
  const expected = 12000 / 12;
  for (const n of seen.values()) assert.ok(n > 0.6 * expected && n < 1.4 * expected, `${n}`);
  for (const n of first.values()) assert.ok(n > 3000);
});

test('the default source is cryptographic and varied', () => {
  const orders = new Set(Array.from({ length: 60 }, () => drawChallenges().join()));
  assert.ok(orders.size >= 9, `${orders.size} orders in 60 draws`);
});

test('the browser only ever sees the current step', () => {
  const p = new Person(['closer', 'turn_left', 'turn_right']);
  const views: View[] = [];
  const view = p.s.view.bind(p.s);
  p.s.view = (now, hint) => {
    const v = view(now, hint);
    views.push(v);
    return v;
  };
  p.play();
  assert.equal(p.s.state, 'done');
  for (const v of views) {
    const later = p.s.challenges.filter((_, i) => i > v.step);
    const text = JSON.stringify(v);
    assert.ok(!later.some((c) => text.includes(c)), `a later step leaked: ${text}`);
  }
});

// ---- honest people ---------------------------------------------------------------------------------------

test('a person following the steps is live', async () => {
  for (const seq of [['turn_left', 'closer', 'turn_right'], ['closer', 'turn_right', 'turn_left'], ['turn_right', 'turn_left', 'closer'], ['turn_left', 'turn_right', 'turn_left']] as Challenge[][]) {
    const p = new Person(seq);
    assert.equal(p.play().state, 'done');
    const v = await p.verdict();
    assert.ok(v.live, failed(v).join());
    assert.deepEqual(v.results.map((r) => r.challenge), seq);
    assert.ok(v.results.every((r) => r.reaction_ms >= 300));
  }
});

test('mix-ups of left and right are forgiven twice, not three times', () => {
  const confused: Act = (v, t) => {
    const cid = v.challenge?.id as Challenge;
    if (t < 1.6) return t >= 0.5 && t < 1.2 ? (OPPOSITE[cid] ?? null) : null;
    return cid;
  };
  const v = new Person(['turn_left', 'turn_right', 'turn_left'], { act: confused }).play();
  assert.deepEqual([v.state, v.reason], ['failed', 'WRONG_MOVE']);
});

test('one mix-up of left and right is forgiven', async () => {
  const once: Act = (v, t) => {
    const cid = v.challenge?.id as Challenge;
    if (v.step === 0 && t < 1.6) return t >= 0.5 && t < 1.2 ? 'turn_right' : null;
    return t >= 0.6 ? cid : null;
  };
  const p = new Person(['turn_left', 'closer', 'turn_right'], { act: once });
  p.play();
  const v = await p.verdict();
  assert.ok(v.live, failed(v).join());
});

test('with a card, the live face is compared with the QR photo', async () => {
  const thr = { '0.01': 0.29, '0.001': 0.37, '0.0001': 0.43 };
  const same = new Person(['turn_left', 'closer', 'turn_right'], { card: { emb: near(PERSON, 1.2, 99), thr, condition: 'ied17_q25' } });
  same.play();
  assert.equal((await same.verdict()).card_match?.level, 'strong');
  const other = new Person(['turn_left', 'closer', 'turn_right'], { card: { emb: OTHER, thr, condition: 'ied17_q25' } });
  other.play();
  const v = await other.verdict();
  assert.ok(v.live);
  assert.equal(v.card_match?.level, 'none');
  assert.equal(v.card_match?.reliable, true);
});

// ---- cheats ------------------------------------------------------------------------------------------------

test('a photo held still never gets past the first step', async () => {
  const p = new Person(['turn_left', 'closer', 'turn_right'], { act: () => null });
  const v = p.play(150);
  assert.deepEqual([v.state, v.reason], ['failed', 'CHALLENGE_TIMEOUT']);
  assert.equal(p.s.issued.length, RULES.maxMisses + 1, 'each miss was replaced by a new movement');
  assert.ok(failed(await p.verdict()).includes('completed'));
});

test('a recording made in another order is caught', async () => {
  const recorded: Challenge[] = ['turn_right', 'closer', 'turn_left', 'closer'];
  for (const asked of [['turn_left', 'closer', 'turn_right'], ['closer', 'turn_left', 'turn_right'], ['turn_left', 'turn_right', 'closer']] as Challenge[][]) {
    const holder: { p?: Person } = {};
    const replay: Act = () => {
      const p = holder.p as Person;
      const k = (p.t - p.s.created) % 10;
      const i = Math.floor(k / 2.5);
      return k - i * 2.5 >= 1.0 ? (recorded[i] as Challenge) : null;
    };
    const p = new Person(asked, { act: replay });
    holder.p = p;
    assert.equal(p.play(150).state, 'failed');
    assert.equal((await p.verdict()).live, false);
  }
});

test('answering before a person could react is caught', async () => {
  const p = new Person(['turn_left', 'closer', 'turn_right'], { reaction: 0 });
  p.play();
  assert.ok(failed(await p.verdict()).includes('reaction'));
});

test('switching between pictures is caught as a jump', async () => {
  const jumpy: Act = (v, t) => (v.step === 1 && t >= 0.25 && t < 0.37 ? pose(null, 1, { cx: 0.8 }) : t >= 0.6 ? (v.challenge?.id as Challenge) : null);
  const p = new Person(['turn_left', 'closer', 'turn_right'], { act: jumpy });
  p.play();
  assert.ok(failed(await p.verdict()).includes('continuity'));
});

test('losing the face after a turn was seen is fine', async () => {
  const act: Act = (v, t) => {
    const cid = v.challenge?.id as Challenge;
    if (cid.startsWith('turn') && t >= 0.6) return pose(cid, Math.min(1, (t - 0.6) / 0.3));
    return t >= 0.6 ? cid : null;
  };
  const p = new Person(['turn_left', 'closer', 'turn_right'], { act });
  const feed = p.s.feed.bind(p.s);
  let until: number | null = null;
  p.s.feed = (now, m, faces, embed) => {
    if (p.s.state === 'neutral' && p.s.step === 1 && until === null) until = now + 1.2;
    return until !== null && now < until ? feed(now, null, 0, embed) : feed(now, m, faces, embed);
  };
  p.play();
  const v = await p.verdict();
  assert.ok(v.live, failed(v).join());
});

test('a turn not seen happening is asked again, and then counts', async () => {
  let again = false;
  const act: Act = (v, t) => {
    const cid = v.challenge?.id as Challenge;
    if (v.step === 0 && !again) {
      if (v.hint === 'AGAIN') {
        again = true;
        return null;
      }
      return t >= 0.6 && t < 1.4 ? 'LOST' : t >= 1.4 ? cid : null;
    }
    if (v.step === 0 && again && t < 3.0) return t < 2.4 ? null : pose(cid, Math.min(1, (t - 2.4) / 0.3));
    return t >= 0.6 ? cid : null;
  };
  const p = new Person(['turn_left', 'closer', 'turn_right'], { act });
  p.play();
  const v = await p.verdict();
  assert.ok(again, 'the person was asked to do it again');
  assert.ok(v.live, failed(v).join());
});

test('one jittery frame is not a wrong move', async () => {
  const jittery: Act = (v, t) => {
    const cid = v.challenge?.id as Challenge;
    if (t >= 0.3 && t < 0.42) return OPPOSITE[cid] ? pose(OPPOSITE[cid] as Challenge, 1.2) : null;
    return t >= 0.6 ? cid : null;
  };
  const p = new Person(['turn_left', 'turn_right', 'closer'], { act: jittery });
  p.play();
  const v = await p.verdict();
  assert.ok(v.live, failed(v).join());
  assert.deepEqual(v.checks[1]?.detail?.['wrong_moves'], []);
});

test('coming back from closer a little farther away does not look flat', async () => {
  const p = new Person(['closer', 'turn_left', 'turn_right'], { act: (v, t) => (t >= 0.6 ? (v.challenge?.id as Challenge) : null) });
  const frame = p.frame.bind(p);
  p.frame = (m, faces = 1, dt) => frame(m !== null && p.s.step >= 1 ? { ...m, iod: m.iod * 0.87, w: m.w * 0.87 } : m, faces, dt);
  p.play();
  const v = await p.verdict();
  assert.ok(v.live, failed(v).join());
});

test('a flat picture turned away is not a head', async () => {
  const page: Act = (_v, t) => (t >= 0.5 ? pose(null, 1, { iod: NEUTRAL.iod * 0.8, w: NEUTRAL.w * 0.8 }) : null);
  const p = new Person(['turn_left', 'closer', 'turn_right'], { act: page });
  assert.equal(p.play(150).state, 'failed');
  assert.ok(failed(await p.verdict()).includes('depth'));
});

test('too few frames to judge', async () => {
  const p = new Person(['turn_left', 'closer', 'turn_right'], { fps: 1.8 });
  p.play();
  assert.ok(failed(await p.verdict()).includes('frames'));
});

test('someone else in a neutral view is caught', async () => {
  const p = new Person(['turn_left', 'closer', 'turn_right']);
  let n = 0;
  const own = p.embed;
  p.embed = async () => (++n === 3 ? near(OTHER, 0.15, 5) : own());
  p.play();
  assert.ok(failed(await p.verdict()).includes('same_person'));
});

test('a webcam beside the screen can start', async () => {
  const p = new Person(['turn_left', 'closer', 'turn_right']);
  const frame = p.frame.bind(p);
  p.frame = (m, faces = 1, dt) => frame(m !== null ? { ...m, yaw: m.yaw + 0.19 } : m, faces, dt);
  p.play();
  const v = await p.verdict();
  assert.ok(v.live, failed(v).join());
});

test('too dark to judge says so and does not start; dim but usable light is enough', () => {
  const p = new Person(['turn_left', 'closer', 'turn_right']);
  let v: View = p.s.view(p.t);
  for (let i = 0; i < 20; i++) v = p.frame(pose(null, 1, { light: 30 }));
  assert.deepEqual([v.state, v.hint], ['baseline', 'TOO_DARK']);
  for (let i = 0; i < 8; i++) v = p.frame(pose(null, 1, { light: 60 }));
  assert.equal(v.state, 'challenge');
});

test('framing hints name what to fix', () => {
  assert.equal(framing(pose(null, 1, { w: 0.1 })), 'COME_CLOSER');
  assert.equal(framing(pose(null, 1, { w: 0.8 })), 'MOVE_BACK');
  assert.equal(framing(pose(null, 1, { inside: false })), 'MOVE_BACK');
  assert.equal(framing(pose(null, 1, { cx: 0.9 })), 'CENTRE');
  assert.equal(framing(pose()), null);
});

test('two people in view stop progress', () => {
  const p = new Person(['turn_left', 'closer', 'turn_right']);
  let v: View = p.s.view(p.t);
  for (let i = 0; i < 20; i++) v = p.frame(pose(), 2);
  assert.deepEqual([v.state, v.hint], ['baseline', 'ONE_FACE']);
});

test('sessions are single-use, expiring and bounded', () => {
  let t = 0;
  const store = new Sessions(10, 3, () => t);
  const s = store.create(['turn_left']);
  assert.equal(store.get(s.id), s);
  assert.equal(store.take(s.id), s);
  assert.equal(store.take(s.id), null);
  const old = store.create(['turn_left']);
  t = 11;
  assert.equal(store.get(old.id), null);
  for (let i = 0; i < 10; i++) store.create(['turn_left']);
  assert.ok(store.size <= 3);
  assert.equal(store.get(null), null);
});

test('measure reads yaw along the face, not the frame', () => {
  // A face tilted by 30 degrees, looking straight ahead: no yaw.
  const a = (30 * Math.PI) / 180;
  const rot = ([x, y]: [number, number]): [number, number] => [x * Math.cos(a) - y * Math.sin(a) + 200, x * Math.sin(a) + y * Math.cos(a) + 200];
  const lm = ([[-30, 0], [30, 0], [0, 30], [-22, 55], [22, 55]] as Array<[number, number]>).flatMap(rot);
  const m = measure([120, 120, 160, 200, ...lm, 0.95], 480, 360);
  assert.ok(Math.abs(m.roll - 30) < 1e-4);
  assert.ok(Math.abs(m.yaw) < 1e-6);
  assert.ok(Math.abs(m.pitch - 0.5) < 1e-6);
});

// ---- untidy people: the consistency the rules were made forgiving for -----------------------------------------

type Cheat = 'still' | 'replay' | 'fast' | 'page' | 'swap';

/**
 * A person in front of a real camera, as untidy as they come: landmark jitter and the odd wild frame,
 * slow or uneven frames, reading time, movements too small at first, mix-ups of left and right, the
 * face lost on a big turn, posture drifting, and coming back to rest somewhere near where they began.
 * `cheat` makes them one of the cheats instead, with all the same untidiness.
 */
class RealPerson {
  readonly r: Seeded;
  t = 1000;
  readonly s: LiveSession;
  n = 0;
  rest: { yaw: number; roll: number; scale: number };
  key: string | null = null;
  since = 0;
  plan: { reaction: number; amount: number; timid: boolean; confused: boolean; lose: boolean } | null = null;
  ramp = 0.4;
  cur: [Kind, number] = [null, 0];
  tPrev: number | null = null;

  constructor(seed: number, readonly cheat: Cheat | null = null) {
    this.r = new Seeded(seed);
    this.s = new LiveSession(drawChallenges(3, DEFAULT_POOL, this.r), this.t, null, DEFAULT_POOL, this.r);
    this.rest = { yaw: this.r.uniform(-0.08, 0.08), roll: this.r.uniform(-5, 5), scale: 1 };
  }

  embed = async (): Promise<Float32Array> => {
    this.n += 1;
    if (this.cheat === 'swap' && this.s.step >= 1) return near(OTHER, 0.25, this.n);
    return near(PERSON, 0.25, this.n); // blurrier than the tidy person's views
  };

  metrics(kind: Kind, amt: number): Metrics {
    const m = pose(kind, amt);
    const r = this.r;
    m.yaw += this.rest.yaw + r.gauss(0, 0.02);
    m.roll += this.rest.roll + r.gauss(0, 1.2);
    m.iod *= this.rest.scale * r.gauss(1, 0.015);
    m.w *= this.rest.scale;
    m.cx += r.gauss(0, 0.004);
    if (r.random() < 0.03) {
      // A wild frame: the detector misplaces a landmark.
      const big = r.random() < 0.5 ? 0.3 : 16;
      if (r.random() < 0.5) m.yaw += r.choice([-1, 1]) * big;
      else m.roll += r.choice([-1, 1]) * big;
    }
    return m;
  }

  nextPose(v: View, now: number): Metrics | null {
    const [kind, amt] = this.intent(v, now);
    if (kind === 'LOST') return null;
    if (this.cheat === 'still' || this.cheat === 'replay' || this.cheat === 'fast' || this.cheat === 'page') {
      return typeof kind === 'object' && kind !== null ? kind : this.metrics(kind, amt);
    }
    const dt = Math.max(1e-3, now - (this.tPrev ?? now - 0.2));
    this.tPrev = now;
    let [curKind, cur] = this.cur;
    const speed = dt / this.ramp; // a full movement takes `ramp` seconds
    const k = kind as Kind;
    if (k !== curKind && cur > 0.05) {
      cur = Math.max(0, cur - speed); // back from the last movement before starting another
    } else {
      curKind = k !== null ? k : curKind;
      cur = cur + Math.max(-speed, Math.min(speed, amt - cur));
    }
    this.cur = [curKind, cur];
    return this.metrics(cur > 0.01 ? curKind : null, cur);
  }

  intent(v: View, now: number): [Kind | Metrics | 'LOST', number] {
    const r = this.r;
    if (v.hint === 'AGAIN' && this.plan !== null) {
      // Told the movement was not seen: back to the camera for a moment, then do it again.
      this.since = now;
      this.plan.reaction = 0.6;
      this.plan.confused = false;
      this.plan.lose = false;
    }
    const key = `${v.state}:${v.step}:${v.challenge?.id ?? ''}`;
    if (key !== this.key) {
      this.key = key;
      this.since = now;
      if (v.state === 'challenge' && v.challenge) {
        const cid = v.challenge.id;
        this.ramp = r.uniform(0.25, 0.6);
        this.plan = {
          reaction: r.uniform(0.45, 2.5),
          amount: r.uniform(0.75, 1.5), // 1 is well past the threshold (0.3 of yaw for a turn)
          timid: r.random() < 0.25, // a small movement first, a bigger one after a moment
          confused: r.random() < 0.12 && cid in OPPOSITE,
          lose: cid.startsWith('turn') && r.random() < 0.25,
        };
      } else if (v.state === 'neutral') {
        // Back to rest, not quite where they were, and a little drift over time.
        this.rest.yaw += r.uniform(-0.04, 0.04);
        this.rest.roll += r.uniform(-2.5, 2.5);
        this.rest.scale = Math.min(1.08, Math.max(0.84, this.rest.scale * r.uniform(0.9, 1.05)));
      }
    }
    const t = now - this.since;
    if (this.cheat === 'still') return [null, 0];
    if (this.cheat === 'replay') {
      const seq: Challenge[] = ['turn_right', 'closer', 'turn_left'];
      const k = (now - this.s.created) % 7.5;
      const i = Math.floor(k / 2.5);
      return k - i * 2.5 >= 1.0 ? [seq[i] as Challenge, 1.0] : [null, 0];
    }
    if (v.state !== 'challenge' || !v.challenge || this.plan === null) return [null, 0];
    const cid = v.challenge.id;
    const pl = this.plan;
    if (this.cheat === 'page' && cid.startsWith('turn')) {
      const m = this.metrics(null, 0);
      if (t > pl.reaction) {
        m.iod *= 0.8;
        m.w *= 0.8;
      }
      return [m, 0];
    }
    if (this.cheat === 'fast') return [cid, 1.0];
    if (t < pl.reaction) return [null, 0];
    if (pl.confused && t < pl.reaction + 1.0) return [OPPOSITE[cid] as Challenge, 1.0];
    const start = pl.reaction + (pl.confused ? 1.0 : 0);
    if (pl.timid && t - start < 1.5) return [cid, 0.5]; // not enough yet: the progress ring shows it
    if (pl.lose && this.cur[1] > 1.1 && t - start < 1.8) return ['LOST', 0]; // turned so far the face is lost
    return [cid, pl.amount];
  }

  async play(limit = 150): Promise<Verdict> {
    let v = this.s.view(this.t);
    while (v.state !== 'done' && v.state !== 'failed' && this.t - this.s.created < limit) {
      // Wi-Fi: mostly fine, the odd stall.
      this.t += this.r.random() > 0.02 ? this.r.uniform(0.1, 0.3) : this.r.uniform(0.8, 2.0);
      const m = this.nextPose(v, this.t);
      v = this.s.feed(this.t, m, m !== null ? 1 : 0, this.embed);
    }
    return this.s.verdict(this.t);
  }
}

test('untidy honest people are confirmed live (at least 98 in 100)', async () => {
  let live = 0;
  const reasons = new Map<string, number>();
  for (let seed = 0; seed < 300; seed++) {
    const p = new RealPerson(seed);
    const v = await p.play();
    if (v.live) live++;
    else {
      const k = `${p.s.reason}:${failed(v).join('+')}`;
      reasons.set(k, (reasons.get(k) ?? 0) + 1);
    }
  }
  assert.ok(live / 300 >= 0.98, `live ${live}/300; failures ${JSON.stringify([...reasons])}`);
});

test('cheats stay refused, however untidy', async () => {
  for (const cheat of ['still', 'page', 'fast', 'swap'] as const) {
    const accepted: number[] = [];
    for (let seed = 0; seed < 40; seed++) if ((await new RealPerson(1000 + seed, cheat).play()).live) accepted.push(seed);
    assert.deepEqual(accepted, [], `${cheat} accepted with seeds ${accepted}`);
  }
});

test('a recording of every movement in a loop rarely lines up (at most 1 in 100)', async () => {
  // The strongest replay: every movement, one after another, over and over. It gets through only when
  // the random order happens to follow the loop's own (3 orders in 12) and the timing lines up: about
  // 0.7% of checks in this simulation. Whoever runs the service should still limit retries.
  let accepted = 0;
  for (let seed = 0; seed < 4000; seed++) if ((await new RealPerson(5000 + seed, 'replay').play()).live) accepted++;
  assert.ok(accepted <= 40, `${accepted}/4000`);
});
