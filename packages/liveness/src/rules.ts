// The liveness rules: the challenges, the per-frame state machine and the verdict. Pure logic, no
// models and no I/O, so every rule is tested directly with synthetic head poses (test/rules.test.ts).
//
// The browser streams small camera frames. For each one the engine measures the face itself (YuNet's
// box and five landmarks), advances the session's challenge sequence, and keeps only numbers: no image
// is stored. The challenge order is drawn per session from a cryptographic source and revealed one
// step at a time, so a recording made earlier cannot follow it. When the sequence ends, the verdict is
// worked out from the engine's own observations; nothing the browser computed is used.
//
// Real cameras and real people are untidy: frames arrive late, the detector loses a face turned far,
// people drift, mix up left and right, and are slow to read. The rules forgive all of that and still
// hold against cheats. A missed movement is replaced by a new random one (a few times at most), each
// movement is measured from the neutral pose just before it, a wrong move must be clear and held to
// count, and a long loss of the face means a fresh movement, never a free pass.

import { randomBytes, randomInt } from 'node:crypto';

export type Challenge = 'turn_left' | 'turn_right' | 'closer' | 'look_up' | 'look_down';

/** What each challenge asks. Directions are the person's own: their left is the right of the raw (unmirrored) camera image. */
export const CHALLENGES: Readonly<Record<Challenge, { readonly label: string; readonly short: string }>> = {
  turn_left: { label: 'Turn your head to your left', short: 'Turn left' },
  turn_right: { label: 'Turn your head to your right', short: 'Turn right' },
  closer: { label: 'Move closer to the camera', short: 'Closer' },
  // Opt-in: the pitch measure has not been calibrated on real cameras yet.
  look_up: { label: 'Look up', short: 'Look up' },
  look_down: { label: 'Look down', short: 'Look down' },
};
export const DEFAULT_POOL: readonly Challenge[] = ['turn_left', 'turn_right', 'closer'];
/** A turn moves the nose against the eyes: a flat picture cannot do it. Every session has one. */
export const DEPTH_CHALLENGES: readonly Challenge[] = ['turn_left', 'turn_right'];
export const OPPOSITE: Readonly<Partial<Record<Challenge, Challenge>>> = { turn_left: 'turn_right', turn_right: 'turn_left', look_up: 'look_down', look_down: 'look_up' };

export const RULES = {
  yaw: 0.18, // nose offset across the face, in eye distances, beyond the neutral pose just before
  roll: 12.0, // a turn tipped by more than this many degrees is not counted as a turn
  closer: 1.25, // eye distance grown by this factor
  pitch: 0.08, // nose height below the eyes, in eye distances, beyond neutral (opt-in challenges)
  // Neutral: near the last neutral pose (people drift, so this is loose), and still.
  neutralYaw: 0.12,
  neutralRoll: 9.0,
  neutralScale: [0.7, 1.15] as const, // farther back than before is fine; still leaning in is not
  neutralPitch: 0.08,
  stillYaw: 0.05, // change between two frames that still counts as holding still
  stillRoll: 3.5,
  stillScale: 0.06,
  baselineFrames: 5, // frames looking straight at the camera before the first challenge
  baselineMs: 600,
  neutralFrames: 3,
  holdFrames: 2, // a challenge counts after this many frames in a row
  minReactionMs: 300, // no person turns their head faster than this after being asked
  challengeMs: 8000,
  neutralMs: 10000,
  baselineTimeoutMs: 20000,
  sessionMs: 150000,
  maxMisses: 2, // movements allowed to go unanswered (each is replaced by a new random one)
  maxWrong: 2, // clear moves the wrong way round (left for right): a mirror mix-up, forgiven twice
  maxOther: 0, // full moves of another kind (a turn when closer was asked, or leaning in when a turn was)
  wrongFactor: 0.7, // the opposite way counts once it goes this far towards its threshold...
  otherFactor: 1.0, // ...another kind of move once it is a full one (a half-turn on the way is not)
  wrongFrames: 2, // ...for this many frames in a row (one jittery frame is not a move); once per step
  maxLostMs: 2500, // longer without a face (or without frames) and the movement starts afresh
  minFps: 2.5,
  jump: 0.5, // face centre moving more than this many face widths between two frames...
  jumpSize: 1.45, // ...or its size changing more than this factor: a cut to another picture
  jumpDt: 0.25, // (only between frames this close in time: over a slow link, people move between frames)
  watched: 0.3, // a movement counts only if seen growing from below this share of the threshold...
  watchGap: 0.6, // ...with no frame-less stretch longer than this (s) on the way
  flatScale: 0.88, // eye distance shrinking like a picture turned away, from just before...
  flatYaw: 0.07, // ...while the nose stays put: a flat thing, not a head...
  flatFrames: 3, // ...for this many frames in a row
  minFace: 0.14, // face width as a share of the frame width
  maxFace: 0.7, // wider than this, the face is about to leave the frame
  minLight: 45, // mean brightness of the face (0-255) below which the face is too dark to judge
  dimLight: 70, // below this, the person is told to find more light
  minScore: 0.5, // detector confidence to measure a face (a turned face scores lower)
  baselineScore: 0.7,
  samePerson: 0.44, // each neutral view against the others (SFace; about the 0.01% false-match point on LFW)
  samePersonTurned: 0.3, // a turned view against the neutral ones (SFace; about the 1% false-match point)
  challenges: 3,
};

export type Hint =
  | 'NO_FACE' | 'ONE_FACE' | 'COME_CLOSER' | 'MOVE_BACK' | 'CENTRE' | 'TOO_DARK' | 'DIM' | 'LOOK_STRAIGHT'
  | 'HOLD_STILL' | 'OTHER_WAY' | 'NOT_THAT' | 'AGAIN' | 'ANOTHER' | 'HOLD';
export type Reason = 'SESSION_TIMEOUT' | 'NO_BASELINE' | 'WRONG_MOVE' | 'NO_RETURN' | 'CHALLENGE_TIMEOUT';

/** A source of random choices: `int(n)` is uniform on 0..n-1. The default is cryptographic. */
export interface Rng {
  int(n: number): number;
}
export const secureRng: Rng = { int: (n) => randomInt(n) };

const pick = <T>(rng: Rng, items: readonly T[]): T => items[rng.int(items.length)] as T;

/**
 * A random sequence of `k` challenges from `pool`: never the same one twice in a row, and at least one
 * turn. Each step is drawn evenly from what may follow, so every allowed order is equally likely.
 */
export function drawChallenges(k = RULES.challenges, pool: readonly Challenge[] = DEFAULT_POOL, rng: Rng = secureRng): Challenge[] {
  if (k < 1 || (k > 1 && pool.length < 2)) throw new RangeError('k must be at least 1, and the pool hold two challenges for more than one step');
  const depth = pool.some((c) => DEPTH_CHALLENGES.includes(c));
  for (;;) {
    const seq: Challenge[] = [];
    for (let i = 0; i < k; i++) seq.push(pick(rng, pool.filter((c) => seq.length === 0 || c !== seq[seq.length - 1])));
    if (!depth || seq.some((c) => DEPTH_CHALLENGES.includes(c))) return seq;
  }
}

/** Head pose and framing of one face, from a detector row. */
export interface Metrics {
  yaw: number;
  pitch: number;
  roll: number;
  /** Eye distance as a share of the frame width. */
  iod: number;
  cx: number;
  cy: number;
  w: number;
  h: number;
  inside: boolean;
  score: number;
  light: number;
}

/**
 * Head pose from a face row: x, y, w, h, then landmarks eye (image left), eye (image right), nose,
 * mouth corner (image left), mouth corner (image right), then score. `light`: the face's mean
 * brightness (0-255), if the caller measured it.
 */
export function measure(face: ArrayLike<number>, fw: number, fh: number, light?: number): Metrics {
  const f = (i: number): number => face[i] as number;
  const el = [f(4), f(5)];
  const er = [f(6), f(7)];
  const nose = [f(8), f(9)];
  const eye = [((el[0] as number) + (er[0] as number)) / 2, ((el[1] as number) + (er[1] as number)) / 2];
  const iod = Math.hypot((er[0] as number) - (el[0] as number), (er[1] as number) - (el[1] as number));
  const roll = (Math.atan2((er[1] as number) - (el[1] as number), (er[0] as number) - (el[0] as number)) * 180) / Math.PI;
  // Yaw and pitch along the face's own axes, so a head held a little askew still turns cleanly.
  const c = Math.cos((-roll * Math.PI) / 180);
  const s = Math.sin((-roll * Math.PI) / 180);
  const rx = (nose[0] as number) - (eye[0] as number);
  const ry = (nose[1] as number) - (eye[1] as number);
  const nx = rx * c - ry * s;
  const ny = rx * s + ry * c;
  const [x, y, w, h] = [f(0), f(1), f(2), f(3)];
  return {
    yaw: iod ? nx / iod : 0,
    pitch: iod ? ny / iod : 0,
    roll,
    iod: iod / fw,
    cx: (x + w / 2) / fw,
    cy: (y + h / 2) / fh,
    w: w / fw,
    h: h / fh,
    inside: x >= 0 && y >= 0 && x + w <= fw && y + h <= fh,
    score: f(14),
    light: light ?? 255,
  };
}

type Pose = Pick<Metrics, 'yaw' | 'pitch' | 'roll' | 'iod'> & Partial<Metrics>;

/** How far pose `m` has gone towards `cid` from the neutral pose `ref`, as a share of the threshold: 1 or more answers it, below 0 is the opposite way. */
export function amount(cid: Challenge, m: Pose, ref: Pose): number {
  const dy = m.yaw - ref.yaw;
  const dp = m.pitch - ref.pitch;
  switch (cid) {
    case 'turn_left':
      return dy / RULES.yaw;
    case 'turn_right':
      return -dy / RULES.yaw;
    case 'closer':
      return (m.iod / ref.iod - 1) / (RULES.closer - 1);
    case 'look_up':
      return -dp / RULES.pitch;
    case 'look_down':
      return dp / RULES.pitch;
  }
}

/** Whether pose `m` answers `cid`, relative to the neutral pose `ref`. */
export function passes(cid: Challenge, m: Metrics, ref: Pose, factor = 1.0): boolean {
  if (amount(cid, m, ref) < factor) return false;
  const dr = m.roll - ref.roll;
  // A turn is a turn: not the whole head tipped over.
  if (cid.startsWith('turn') || cid.startsWith('look')) return Math.abs(dr) < RULES.roll * factor;
  return m.inside;
}

export function nearNeutral(m: Metrics, ref: Pose, withPitch = false): boolean {
  const [lo, hi] = RULES.neutralScale;
  const ok = Math.abs(m.yaw - ref.yaw) <= RULES.neutralYaw && Math.abs(m.roll - ref.roll) <= RULES.neutralRoll && lo <= m.iod / ref.iod && m.iod / ref.iod <= hi;
  return ok && (!withPitch || Math.abs(m.pitch - ref.pitch) <= RULES.neutralPitch);
}

/** What is wrong with how the face is framed, as a hint for the person, or null if nothing is. */
export function framing(m: Metrics): Hint | null {
  if (m.w < RULES.minFace) return 'COME_CLOSER';
  if (m.w > RULES.maxFace || !m.inside) return 'MOVE_BACK';
  if (!(m.cx >= 0.2 && m.cx <= 0.8 && m.cy >= 0.15 && m.cy <= 0.85)) return 'CENTRE';
  if (m.light < RULES.minLight) return 'TOO_DARK';
  return null;
}

/**
 * Looking at the camera, upright, near enough, inside the oval. `strict` for the first baseline.
 * Generous on the angle: a webcam beside the screen sees everyone a little from the side, and every
 * movement is measured from the person's own neutral pose anyway.
 */
export function frontalEnough(m: Metrics, strict = true): boolean {
  return Math.abs(m.yaw) <= 0.22 && Math.abs(m.roll) <= (strict ? 14 : 16) && framing(m) === null && (!strict || m.score >= RULES.baselineScore);
}

function whyNotFrontal(m: Metrics): Hint {
  return framing(m) ?? (m.light < RULES.minLight ? 'TOO_DARK' : 'LOOK_STRAIGHT');
}

function still(a: Metrics, b: Metrics): boolean {
  return Math.abs(a.yaw - b.yaw) <= RULES.stillYaw && Math.abs(a.roll - b.roll) <= RULES.stillRoll && Math.abs(a.iod / b.iod - 1) <= RULES.stillScale;
}

function median(v: number[]): number {
  const s = [...v].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? (s[mid] as number) : ((s[mid - 1] as number) + (s[mid] as number)) / 2;
}

/** A face embedding (unit length), or null when none could be made. Made off the main thread, hence a promise. */
export type Embedding = Float32Array | null;

/** The card's face to compare the live one with: its embedding, thresholds by false-match rate, and the QR photo's condition. */
export interface CardFace {
  readonly emb: Float32Array;
  readonly thr: Readonly<Record<'0.01' | '0.001' | '0.0001', number>>;
  readonly condition: string;
}

/** What the browser is told after each frame: the current step only, never the steps to come. */
export interface View {
  state: 'baseline' | 'challenge' | 'neutral' | 'done' | 'failed';
  step: number;
  total: number;
  hint: Hint | null;
  retries_left: number;
  challenge?: { id: Challenge; label: string; short: string };
  progress?: number;
  remaining_ms?: number;
  limit_ms?: number;
  reason?: Reason | null;
}

export interface Check {
  id: string;
  ok: boolean;
  detail?: Record<string, unknown>;
}

export interface Verdict {
  live: boolean;
  checks: Check[];
  challenges: Challenge[];
  results: Array<{ challenge: Challenge; revealed: number; answered: number; reaction_ms: number }>;
  missed: Challenge[];
  duration_ms: number;
  card_match?: { score: number; level: 'strong' | 'weak' | 'none'; thresholds: Record<string, number>; condition: string; reliable: boolean };
}

type Event = [t: number, kind: string, detail: unknown];

const round = (v: number, d = 0): number => Math.round(v * 10 ** d) / 10 ** d;

function unit(v: Float32Array): Float32Array {
  let n = 0;
  for (const x of v) n += x * x;
  n = Math.sqrt(n) || 1;
  return v.map((x) => x / n);
}

function mean(vs: Float32Array[]): Float32Array {
  const out = new Float32Array((vs[0] as Float32Array).length);
  for (const v of vs) for (let i = 0; i < out.length; i++) out[i] = (out[i] as number) + (v[i] as number) / vs.length;
  return out;
}

function dot(a: Float32Array, b: Float32Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += (a[i] as number) * (b[i] as number);
  return s;
}

/** One live face check. Times are engine times in seconds. `embed` turns the frame being processed into a face embedding. */
export class LiveSession {
  readonly id: string = randomBytes(16).toString('base64url');
  readonly challenges: Challenge[]; // the plan: a missed one is replaced in place
  readonly issued: Challenge[] = []; // every challenge shown, in order, answered or not
  readonly pool: readonly Challenge[];
  readonly card: CardFace | null;
  readonly created: number;
  state: View['state'] = 'baseline';
  step = 0; // challenges answered so far
  reason: Reason | null = null;
  readonly #rng: Rng;
  readonly #pitch: boolean;
  #since: number; // when the current state began
  #streak: Array<[number, Metrics]> = []; // consecutive frames meeting the current state's condition
  #ref: Pose | null = null; // the neutral pose the current challenge is measured from
  #last: [number, Metrics] | null = null; // the last frame with a face
  #lostSince: number | null = null;
  readonly #frames: Array<[number, boolean]> = [];
  readonly #events: Event[] = [];
  readonly #results: Verdict['results'] = [];
  readonly #missed: Challenge[] = [];
  #wrongRun = new Map<Challenge, number>();
  #flatRun = 0;
  #anchor: number | null = null; // when the face was last seen near where the current movement starts
  #counted = new Set<Challenge>(); // moves not asked, already counted for the current step
  #progress = 0;
  readonly #neutralEmb: Array<Promise<Embedding>> = [];
  readonly #turnedEmb: Array<Promise<Embedding>> = [];

  constructor(challenges: readonly Challenge[], now: number, card: CardFace | null = null, pool: readonly Challenge[] = DEFAULT_POOL, rng: Rng = secureRng) {
    this.challenges = [...challenges];
    this.pool = [...pool];
    this.#rng = rng;
    this.#pitch = this.pool.some((c) => c === 'look_up' || c === 'look_down');
    this.card = card;
    this.created = now;
    this.#since = now;
  }

  // -- per frame -----------------------------------------------------------------------------------

  /** One frame: `m` is the main face's metrics (or null), `faces` how many faces were seen. */
  feed(now: number, m: Metrics | null, faces: number, embed: () => Promise<Embedding>): View {
    if (this.state === 'done' || this.state === 'failed') return this.view(now);
    const lastFrame = this.#frames[this.#frames.length - 1];
    const quiet = lastFrame !== undefined ? now - lastFrame[0] : 0;
    this.#frames.push([now, m !== null && faces === 1]);
    if (now - this.created > RULES.sessionMs / 1000) return this.#fail(now, 'SESSION_TIMEOUT');
    if (quiet > RULES.maxLostMs / 1000) {
      this.#events.push([now, 'gap', round(quiet * 1000)]);
      this.#restart(now, 'GAP');
    }
    if (quiet > RULES.watchGap) this.#anchor = null; // what happened in between was not seen

    if (m === null || faces !== 1 || m.score < RULES.minScore) {
      this.#lostSince ??= now;
      this.#streak = [];
      this.#anchor = null;
      if (this.state === 'challenge' && now - this.#lostSince > RULES.maxLostMs / 1000) {
        this.#events.push([now, 'lost', round((now - this.#lostSince) * 1000)]);
        this.#restart(now, 'LOST');
      }
      return this.view(now, faces > 1 ? 'ONE_FACE' : 'NO_FACE');
    }
    this.#lostSince = null;
    if (this.#last !== null && now - this.#last[0] < RULES.jumpDt) {
      const pm = this.#last[1];
      const moved = Math.hypot(m.cx - pm.cx, (m.cy - pm.cy) * 0.75) / Math.max(pm.w, 1e-6);
      const grown = Math.max(m.w / pm.w, pm.w / m.w);
      if (moved > RULES.jump || grown > RULES.jumpSize) this.#events.push([now, 'jump', round(Math.max(moved, grown - 1), 2)]);
    }
    this.#last = [now, m];

    if (this.state === 'baseline') return this.#onBaseline(now, m, embed);
    if (this.state === 'challenge') return this.#onChallenge(now, m, embed);
    if (this.state === 'neutral') return this.#onNeutral(now, m, embed);
    return this.view(now);
  }

  #onBaseline(now: number, m: Metrics, embed: () => Promise<Embedding>): View {
    if (now - this.#since > RULES.baselineTimeoutMs / 1000) return this.#fail(now, 'NO_BASELINE');
    if (!frontalEnough(m)) {
      this.#streak = [];
      return this.view(now, whyNotFrontal(m));
    }
    const prev = this.#streak[this.#streak.length - 1];
    if (prev !== undefined && !still(prev[1], m)) {
      this.#streak = [[now, m]];
      return this.view(now, 'HOLD_STILL');
    }
    this.#streak.push([now, m]);
    if (this.#streak.length >= RULES.baselineFrames && now - (this.#streak[0] as [number, Metrics])[0] >= RULES.baselineMs / 1000) {
      this.#settle(now, embed);
      return this.view(now);
    }
    return this.view(now, m.light < RULES.dimLight ? 'DIM' : 'HOLD_STILL');
  }

  #onChallenge(now: number, m: Metrics, embed: () => Promise<Embedding>): View {
    const cid = this.challenges[this.step] as Challenge;
    const ref = this.#ref as Pose;
    if (now - this.#since > RULES.challengeMs / 1000) return this.#miss(now, 'TIMEOUT');
    this.#checkFlat(now, m);
    const a = amount(cid, m, ref);
    this.#progress = Math.max(-1, Math.min(1, a));
    if (a < RULES.watched) this.#anchor = now;
    let hint: Hint | null = null;
    // A clear move answering a challenge that was not asked: what a replay does. One jittery frame is
    // not a move, and a couple of mix-ups (left for right) are forgiven.
    for (const other of [...new Set([...this.pool, ...DEPTH_CHALLENGES])]) {
      // Every other movement counts, leaning in included, but only as a full one: nobody comes a
      // quarter closer while turning their head, and a looping recording does it all the time.
      if (other === cid) continue;
      const mirror = OPPOSITE[cid] === other;
      if (passes(other, m, ref, mirror ? RULES.wrongFactor : RULES.otherFactor)) {
        const run = (this.#wrongRun.get(other) ?? 0) + 1;
        this.#wrongRun.set(other, run);
        hint = mirror ? 'OTHER_WAY' : 'NOT_THAT';
        if (run >= RULES.wrongFrames && !this.#counted.has(other)) {
          this.#counted.add(other);
          this.#events.push([now, mirror ? 'wrong' : 'other', other]);
          const wrong = this.#events.filter((e) => e[1] === 'wrong').length;
          const others = this.#events.filter((e) => e[1] === 'other').length;
          if (wrong > RULES.maxWrong || others > RULES.maxOther) return this.#fail(now, 'WRONG_MOVE');
        }
      } else {
        this.#wrongRun.set(other, 0);
      }
    }
    const answered = passes(cid, m, ref);
    if (answered && this.#anchor === null && this.#streak.length === 0) {
      // Already there, but the way there was not seen (the face was lost, or frames stalled): a swap
      // to another picture would look just like this. Back to the start, and again.
      return this.view(now, 'AGAIN');
    }
    if (answered) {
      this.#streak.push([now, m]);
      if (this.#streak.length >= RULES.holdFrames) {
        const first = (this.#streak[0] as [number, Metrics])[0];
        this.#results.push({ challenge: cid, revealed: this.#since, answered: first, reaction_ms: round((first - this.#since) * 1000) });
        if (DEPTH_CHALLENGES.includes(cid)) this.#turnedEmb.push(embed());
        this.step += 1;
        this.state = 'neutral';
        this.#since = now;
        this.#streak = [];
        this.#progress = 0;
        return this.view(now);
      }
      hint = 'HOLD';
    } else {
      this.#streak = [];
    }
    return this.view(now, hint);
  }

  #onNeutral(now: number, m: Metrics, embed: () => Promise<Embedding>): View {
    const ref = this.#ref as Pose;
    if (now - this.#since > RULES.neutralMs / 1000) return this.#fail(now, 'NO_RETURN');
    // Back near the last neutral pose, or (people drift) simply facing the camera again; and still.
    const ok = nearNeutral(m, ref, this.#pitch) || frontalEnough(m, false);
    const prev = this.#streak[this.#streak.length - 1];
    if (ok && (prev === undefined || still(prev[1], m))) {
      this.#streak.push([now, m]);
      if (this.#streak.length >= RULES.neutralFrames) {
        this.#settle(now, embed);
        return this.view(now);
      }
    } else {
      this.#streak = ok ? [[now, m]] : [];
    }
    const [, hi] = RULES.neutralScale;
    if (m.iod / ref.iod > hi || m.w > RULES.maxFace || !m.inside) return this.view(now, 'MOVE_BACK');
    return this.view(now, framing(m) ?? (ok ? 'HOLD_STILL' : 'LOOK_STRAIGHT'));
  }

  /** A neutral pose held: it becomes the reference for the next challenge, and a view of the face. */
  #settle(now: number, embed: () => Promise<Embedding>): void {
    const ms = this.#streak.map((x) => x[1]);
    this.#ref = { yaw: median(ms.map((x) => x.yaw)), pitch: median(ms.map((x) => x.pitch)), roll: median(ms.map((x) => x.roll)), iod: median(ms.map((x) => x.iod)), w: median(ms.map((x) => x.w)) };
    this.#neutralEmb.push(embed());
    this.#since = now;
    this.#streak = [];
    if (this.step >= this.challenges.length) {
      this.state = 'done';
    } else {
      this.state = 'challenge';
      this.issued.push(this.challenges[this.step] as Challenge);
      this.#wrongRun = new Map();
      this.#flatRun = 0;
      this.#progress = 0;
      this.#anchor = now;
      this.#counted = new Set();
    }
  }

  /** A challenge not answered in time: a new random one replaces it, a limited number of times. */
  #miss(now: number, why: string): View {
    const cid = this.challenges[this.step] as Challenge;
    this.#missed.push(cid);
    this.#events.push([now, 'miss', why]);
    if (this.#missed.length > RULES.maxMisses) return this.#fail(now, 'CHALLENGE_TIMEOUT');
    const answered = this.#results.map((r) => r.challenge);
    const upcoming = this.challenges.slice(this.step + 1);
    const before = answered[answered.length - 1] ?? null;
    const after = upcoming[0] ?? null;
    const needDepth = ![...answered, ...upcoming].some((c) => DEPTH_CHALLENGES.includes(c));
    // Something else, and not the same as the step before or after it.
    let choices = this.pool.filter((c) => c !== cid && c !== before && c !== after && (!needDepth || DEPTH_CHALLENGES.includes(c)));
    if (choices.length === 0) {
      choices = this.pool.filter((c) => c !== cid && c !== before);
      if (choices.length === 0) choices = this.pool.filter((c) => c !== cid);
      if (choices.length === 0) choices = [cid];
    }
    this.challenges[this.step] = pick(this.#rng, choices);
    this.state = 'neutral';
    this.#since = now;
    this.#streak = [];
    this.#progress = 0;
    return this.view(now, 'ANOTHER');
  }

  /** The face (or the stream) was gone too long: whatever was asked is asked afresh, from a new neutral. */
  #restart(now: number, why: string): void {
    if (this.state === 'challenge') this.#miss(now, why);
    else if (this.state === 'neutral') this.#streak = [];
  }

  /** A picture turned away from the camera shrinks across, but its nose does not move. */
  #checkFlat(now: number, m: Metrics): void {
    const cid = this.challenges[this.step] as Challenge;
    const ref = this.#ref as Pose;
    const flat = DEPTH_CHALLENGES.includes(cid) && m.iod / ref.iod <= RULES.flatScale && Math.abs(m.yaw - ref.yaw) < RULES.flatYaw;
    this.#flatRun = flat ? this.#flatRun + 1 : 0;
    if (this.#flatRun === RULES.flatFrames) this.#events.push([now, 'flat', round(m.iod / ref.iod, 2)]);
  }

  #fail(now: number, reason: Reason): View {
    this.state = 'failed';
    this.reason = reason;
    this.#since = now;
    return this.view(now);
  }

  view(now: number, hint: Hint | null = null): View {
    const out: View = { state: this.state, step: this.step, total: this.challenges.length, hint, retries_left: Math.max(0, RULES.maxMisses - this.#missed.length) };
    if (this.state === 'challenge') {
      const cid = this.challenges[this.step] as Challenge;
      out.challenge = { id: cid, ...CHALLENGES[cid] };
      out.progress = round(this.#progress, 2);
      out.remaining_ms = Math.max(0, round((this.#since + RULES.challengeMs / 1000 - now) * 1000));
      out.limit_ms = RULES.challengeMs;
    } else if ((this.state === 'baseline' || this.state === 'neutral') && this.#streak.length > 0) {
      const need = this.state === 'baseline' ? RULES.baselineFrames : RULES.neutralFrames;
      out.progress = round(Math.min(1, this.#streak.length / need), 2);
    }
    if (this.state === 'failed') out.reason = this.reason;
    return out;
  }

  // -- the verdict ---------------------------------------------------------------------------------

  async verdict(now: number): Promise<Verdict> {
    const checks: Check[] = [];
    const check = (id: string, ok: boolean, detail?: Record<string, unknown>): void => {
      checks.push({ id, ok, ...(detail !== undefined ? { detail } : {}) });
    };
    const times = this.#frames.map((f) => f[0]);
    check('completed', this.state === 'done', { state: this.state, reason: this.reason, steps: `${this.#results.length}/${this.challenges.length}`, missed: this.#missed.length });
    const answered = this.#results.map((r) => r.challenge);
    const wrong = this.#events.filter((e) => e[1] === 'wrong').map((e) => e[2]);
    const other = this.#events.filter((e) => e[1] === 'other').map((e) => e[2]);
    check('order', answered.every((c, i) => c === this.challenges[i]) && wrong.length <= RULES.maxWrong && other.length <= RULES.maxOther, { asked: [...this.issued], answered, wrong_moves: [...wrong, ...other] });
    const reactions = this.#results.map((r) => r.reaction_ms);
    check('reaction', reactions.every((r) => r >= RULES.minReactionMs), { ms: reactions });
    const jumps = this.#events.filter((e) => e[1] === 'jump');
    check('continuity', jumps.length === 0, { jumps: jumps.length, losses: this.#events.filter((e) => e[1] === 'lost' || e[1] === 'gap').length });
    const flats = this.#events.filter((e) => e[1] === 'flat');
    check('depth', flats.length === 0 && answered.some((c) => DEPTH_CHALLENGES.includes(c)), { flat_moments: flats.length });
    const span = times.length > 1 ? (times[times.length - 1] as number) - (times[0] as number) : 0;
    const fps = span > 0 ? (times.length - 1) / span : 0;
    check('frames', fps >= RULES.minFps, { fps: round(fps, 1), frames: times.length });
    const neutral = (await Promise.all(this.#neutralEmb)).filter((e): e is Float32Array => e !== null);
    const turned = (await Promise.all(this.#turnedEmb)).filter((e): e is Float32Array => e !== null);
    const same = identity(neutral, turned);
    check('same_person', same.ok, same);
    const out: Verdict = {
      live: checks.every((c) => c.ok),
      checks,
      challenges: this.state === 'done' ? answered : [...this.issued],
      results: this.#results.map((r) => ({ ...r, revealed: round(r.revealed - this.created, 3), answered: round(r.answered - this.created, 3) })),
      missed: [...this.#missed],
      duration_ms: round((now - this.created) * 1000),
    };
    if (this.card !== null && neutral.length > 0) out.card_match = cardMatch(neutral, this.card);
    return out;
  }
}

/** The same face throughout: each neutral view like the others, each turned view like them. */
export function identity(neutral: Float32Array[], turned: Float32Array[]): { ok: boolean; neutral_views: number; lowest_neutral?: number; turned?: number[] } {
  if (neutral.length < 2) return { ok: false, neutral_views: neutral.length };
  // Each view against the mean of the others: one blurred frame weighs less than a pairwise minimum.
  const loo = neutral.map((e, i) => dot(e, unit(mean(neutral.filter((_, j) => j !== i)))));
  const centre = unit(mean(neutral));
  const t = turned.map((e) => dot(e, centre));
  const ok = Math.min(...loo) >= RULES.samePerson && t.every((s) => s >= RULES.samePersonTurned);
  return { ok, neutral_views: neutral.length, lowest_neutral: round(Math.min(...loo), 3), turned: t.map((s) => round(s, 3)) };
}

/** The live face against the face in the card's signed QR code. */
export function cardMatch(neutral: Float32Array[], card: CardFace): NonNullable<Verdict['card_match']> {
  const score = dot(unit(mean(neutral)), card.emb);
  const level = score >= card.thr['0.001'] ? 'strong' : score >= card.thr['0.01'] ? 'weak' : 'none';
  return {
    score: round(score, 3),
    level,
    thresholds: Object.fromEntries(Object.entries(card.thr).map(([k, v]) => [k, round(v, 3)])),
    condition: card.condition,
    reliable: card.condition !== 'ied14_q0',
  };
}

/** Live sessions in memory: used once, expiring, bounded. */
export class Sessions {
  readonly #map = new Map<string, LiveSession>();
  readonly #ttl: number;
  readonly #max: number;
  readonly #clock: () => number;

  constructor(ttl = 180, maxSessions = 1000, clock: () => number = () => performance.now() / 1000) {
    this.#ttl = ttl;
    this.#max = maxSessions;
    this.#clock = clock;
  }

  get size(): number {
    return this.#map.size;
  }

  create(challenges: readonly Challenge[], card: CardFace | null = null, pool: readonly Challenge[] = DEFAULT_POOL, rng: Rng = secureRng): LiveSession {
    const now = this.#clock();
    for (const [k, s] of this.#map) if (now - s.created > this.#ttl) this.#map.delete(k);
    while (this.#map.size >= this.#max) this.#map.delete(this.#map.keys().next().value as string);
    const s = new LiveSession(challenges, now, card, pool, rng);
    this.#map.set(s.id, s);
    return s;
  }

  get(id: unknown): LiveSession | null {
    const s = typeof id === 'string' ? this.#map.get(id) : undefined;
    if (s === undefined) return null;
    if (this.#clock() - s.created > this.#ttl) {
      this.#map.delete(s.id);
      return null;
    }
    return s;
  }

  take(id: unknown): LiveSession | null {
    const s = typeof id === 'string' ? this.#map.get(id) : undefined;
    if (s === undefined) return null;
    this.#map.delete(s.id);
    return s;
  }
}
