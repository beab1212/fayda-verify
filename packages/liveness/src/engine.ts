// The face liveness engine: sessions, frames and verdicts, in this process. Frames are decoded with
// sharp (on libuv's thread pool) and the face models run in worker threads, so a busy engine never
// blocks the server it lives in.
//
// Its answers have the shape of the liveness engine protocol (docs/liveness.md), so fayda-verify's
// LivenessGateway treats it like any engine: it cuts each answer down before the browser sees it.
//
// PRIVACY: frames and card faces are decoded in memory, measured, and dropped. A session keeps
// numbers (head poses, timings) and face embeddings, never an image, and lives 3 minutes at most;
// a card's embedding lives 10 minutes at most.

import { randomBytes } from 'node:crypto';
import { availableParallelism } from 'node:os';
import { pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { conditionFor, SFACE_THRESHOLDS, type Condition } from './card.js';
import { WorkerPool } from './pool.js';
import { DEFAULT_POOL, drawChallenges, measure, RULES, secureRng, Sessions, CHALLENGES, type CardFace, type Challenge, type Embedding, type Rng, type Verdict, type View } from './rules.js';
import type { FaceRow, Rgb } from './vision.js';
import type { CardResult, DetectResult } from './worker.js';

export type { Challenge, Verdict, View } from './rules.js';

/** Expected failures, with a stable code. Messages never contain personal data. */
export class LivenessEngineError extends Error {
  readonly code: 'NO_SESSION' | 'NO_CARD' | 'BAD_FRAME' | 'BAD_IMAGE';
  constructor(code: LivenessEngineError['code'], message: string) {
    super(message);
    this.name = 'LivenessEngineError';
    this.code = code;
  }
}

export interface LivenessEngineOptions {
  /** Movements per check, 1 to 8. Default 3. */
  challenges?: number;
  /** The movements to draw from: at least two of `turn_left`, `turn_right`, `closer` (and the uncalibrated `look_up`, `look_down`). */
  pool?: readonly Challenge[];
  /** Worker threads for the face models. Default: half the cores, 1 to 4. Each holds about 60 MB. */
  threads?: number;
  /**
   * Frames with a longer edge are scaled down to it before faces are found, 160 to 640. Default 480:
   * what <fayda-liveness> sends, so its frames are measured at full size, as the thresholds were set.
   * Lower is cheaper, but a strongly turned face's landmarks get noisier.
   */
  detectSize?: number;
  /** Checks held at once. Default 1000. */
  maxSessions?: number;
  /** Where yunet.onnx and sface.onnx are. Default: the package's own models. */
  modelDir?: string | URL;
  /** TEST ONLY: the source of the random order (default: crypto). */
  rng?: Rng;
}

/** What `start` and `frame` answer: the step, plus the session id from `start`. */
export type EngineView = View & { session?: string; ms?: number };

const LIVE_DETECT_SCORE = 0.45; // a face turned well away scores lower; the rules decide what to trust
const MAX_EDGE = 1280;
const MIN_EDGE = 120;
const CARD_TTL_MS = 600_000;
const now = (): number => performance.now() / 1000;

async function rgb(bytes: Uint8Array, resize?: { width: number; height: number; kernel: 'linear' | 'cubic' }): Promise<Rgb> {
  let p = sharp(bytes, { limitInputPixels: MAX_EDGE * MAX_EDGE * 4, failOn: 'error' });
  if (resize) p = p.resize(resize.width, resize.height, { fit: 'fill', kernel: resize.kernel });
  const { data, info } = await p.removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  // A copy of our own, so its buffer can be handed to a worker without touching sharp's.
  return { data: new Uint8Array(data), width: info.width, height: info.height };
}

const transfer = (...imgs: Rgb[]): ArrayBuffer[] => imgs.map((i) => i.data.buffer as ArrayBuffer);

export class LivenessEngine {
  readonly #pool: WorkerPool;
  readonly #sessions: Sessions;
  readonly #cards = new Map<string, { face: CardFace; expires: number }>();
  readonly #queues = new WeakMap<object, Promise<unknown>>();
  readonly #challenges: number;
  readonly #drawPool: readonly Challenge[];
  readonly #detectSize: number;
  readonly #rng: Rng;

  constructor(options: LivenessEngineOptions = {}) {
    const o = options;
    this.#challenges = o.challenges ?? RULES.challenges;
    this.#drawPool = o.pool ?? DEFAULT_POOL;
    if (!Number.isInteger(this.#challenges) || this.#challenges < 1 || this.#challenges > 8) throw new RangeError('challenges must be 1 to 8');
    if (this.#drawPool.length < 2 || this.#drawPool.some((c) => !(c in CHALLENGES))) throw new RangeError('pool must name at least two known movements');
    this.#detectSize = o.detectSize ?? 480;
    if (!(this.#detectSize >= 160 && this.#detectSize <= 640)) throw new RangeError('detectSize must be 160 to 640');
    this.#rng = o.rng ?? secureRng;
    const threads = o.threads ?? Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2)));
    if (!Number.isInteger(threads) || threads < 1 || threads > 64) throw new RangeError('threads must be 1 to 64');
    const given = o.modelDir instanceof URL ? o.modelDir.href : o.modelDir;
    const dir =
      given === undefined ? new URL('../../models/', import.meta.url) : given.startsWith('file:') ? new URL(given.endsWith('/') ? given : `${given}/`) : pathToFileURL(given.endsWith('/') ? given : `${given}/`);
    this.#pool = new WorkerPool(threads, dir);
    this.#sessions = new Sessions(180, o.maxSessions ?? 1000);
  }

  /**
   * Keeps the face of a card the caller verified, to compare the live face with: its embedding only.
   * Returns the card's id for `start`, or null when no face is found in the photo.
   */
  async card(face: Uint8Array): Promise<{ card: string | null; detected: boolean; condition: Condition }> {
    let img: Rgb;
    try {
      img = await rgb(face);
    } catch {
      throw new LivenessEngineError('BAD_IMAGE', 'the card photo could not be decoded');
    }
    const condition = conditionFor(face);
    // A QR photo is small: the detector sees it enlarged to at least 400 px on its short side.
    const scale = Math.max(1, 400 / Math.min(img.width, img.height));
    const big = scale === 1 ? { ...img, data: img.data.slice() } : await rgb(face, { width: Math.round(img.width * scale), height: Math.round(img.height * scale), kernel: 'cubic' });
    const found = await this.#pool.run<CardResult>({ op: 'card', img, big, scale }, transfer(img, big));
    if (found.emb === null) return { card: null, detected: false, condition };
    this.#sweep();
    const id = randomBytes(16).toString('base64url');
    this.#cards.set(id, { face: { emb: found.emb, thr: SFACE_THRESHOLDS[condition], condition }, expires: Date.now() + CARD_TTL_MS });
    return { card: id, detected: true, condition };
  }

  /** Starts a check, compared with a card from `card()` when given. The answer names the session and the first step. */
  async start(card: string | null = null): Promise<EngineView & { session: string }> {
    let face: CardFace | null = null;
    if (card !== null) {
      this.#sweep();
      const c = this.#cards.get(card);
      if (c === undefined) throw new LivenessEngineError('NO_CARD', 'the card has expired or is unknown');
      face = c.face;
    }
    const s = this.#sessions.create(drawChallenges(this.#challenges, this.#drawPool, this.#rng), face, this.#drawPool, this.#rng);
    return { session: s.id, ...s.view(s.created) };
  }

  /** One camera frame (a JPEG) for a session. Frames of a session are taken in the order they arrive. */
  async frame(session: string, jpeg: Uint8Array): Promise<EngineView> {
    const s = this.#sessions.get(session);
    if (s === null) throw new LivenessEngineError('NO_SESSION', 'no such check, or it has expired');
    const arrived = now();
    const run = (this.#queues.get(s) ?? Promise.resolve()).then(() => this.#frame(s, jpeg, arrived));
    this.#queues.set(s, run.catch(() => undefined));
    return run;
  }

  async #frame(s: NonNullable<ReturnType<Sessions['get']>>, jpeg: Uint8Array, arrived: number): Promise<EngineView> {
    const t0 = performance.now();
    if (jpeg.length < 4 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) throw new LivenessEngineError('BAD_FRAME', 'a frame must be a JPEG');
    let fw: number;
    let fh: number;
    try {
      const meta = await sharp(jpeg).metadata();
      fw = meta.width ?? 0;
      fh = meta.height ?? 0;
    } catch {
      throw new LivenessEngineError('BAD_FRAME', 'the frame could not be decoded');
    }
    if (Math.max(fw, fh) > MAX_EDGE || Math.min(fw, fh) < MIN_EDGE) throw new LivenessEngineError('BAD_FRAME', `frames must be ${MIN_EDGE} to ${MAX_EDGE} px`);
    const k = Math.min(1, this.#detectSize / Math.max(fw, fh));
    let small: Rgb;
    try {
      small = await rgb(jpeg, { width: Math.round(fw * k), height: Math.round(fh * k), kernel: 'linear' });
    } catch {
      throw new LivenessEngineError('BAD_FRAME', 'the frame could not be decoded');
    }
    const sx = fw / small.width;
    const sy = fh / small.height;
    const found = await this.#pool.run<DetectResult>({ op: 'detect', img: small, score: LIVE_DETECT_SCORE }, transfer(small));
    const faces = found.faces.map((f) => f.map((v, i) => (i < 14 ? v * (i % 2 === 0 ? sx : sy) : v)));
    const main = faces[0];
    // Another face about as large as the main one: two people in front of the camera.
    const count = main === undefined ? 0 : faces.filter((f) => (f[2] as number) >= 0.6 * (main[2] as number) && (f[14] as number) >= RULES.minScore).length;
    const m = main !== undefined && (main[14] as number) >= RULES.minScore ? measure(main, fw, fh, found.light ?? undefined) : null;
    const embed = (): Promise<Embedding> => (main === undefined ? Promise.resolve(null) : this.#embed(jpeg, main));
    const view = s.feed(arrived, m, count, embed);
    return { ...view, ms: Math.round(performance.now() - t0) };
  }

  /** The embedding of a face in a frame, from the frame at full size. Null if it fails: the identity check then has a view fewer. */
  async #embed(jpeg: Uint8Array, face: FaceRow): Promise<Embedding> {
    try {
      const img = await rgb(jpeg);
      return await this.#pool.run<Float32Array>({ op: 'embed', img, face }, transfer(img));
    } catch {
      return null;
    }
  }

  /** Ends a check and gives its verdict, once. */
  async finish(session: string): Promise<Verdict> {
    const s = this.#sessions.take(session);
    if (s === null) throw new LivenessEngineError('NO_SESSION', 'no such check, or it has expired');
    await this.#queues.get(s); // frames already sent are counted
    return s.verdict(now());
  }

  /** Resolves once the worker threads have loaded the face models; rejects if they could not (a missing model, say). */
  ready(): Promise<void> {
    return this.#pool.ready();
  }

  /** Stops the worker threads. Pending calls fail. */
  close(): Promise<void> {
    return this.#pool.close();
  }

  #sweep(): void {
    const t = Date.now();
    for (const [k, c] of this.#cards) if (c.expires < t) this.#cards.delete(k);
  }
}
