// Server side of the face liveness check: the routes <fayda-liveness> (from @fayda-verify/capture)
// talks to, in front of the liveness engine that does the vision.
//
//   browser ──frames──▶ LivenessGateway (your server) ──▶ engine
//
// The engine finds the face in each frame, asks for head movements in an order it draws at random,
// and decides whether a live person was there; with a card's photo it also compares the faces. By
// default it is @fayda-verify/liveness, running in this process (Node.js only, its models in worker
// threads); an engine object of your own, or a remote engine speaking the HTTP protocol of
// docs/liveness.md, can take its place. The gateway is what makes it safe to expose:
//   - The browser only ever talks to your server. It never learns the engine's session ids (or its
//     address), the movements still to come, the scores or which check failed: each answer is cut
//     down to the fields the user interface needs.
//   - The card photo to compare with comes from your server (a card it verified), never from the
//     browser, so a user cannot pick whose face they are compared with.
//   - The verdict stays here. The browser is told how it went, for the screen; your server acts on
//     `take(session)` or `onVerdict`, never on what the page reports.
//   - A check can be bound to your user (`owner`), so one finished on another account cannot be
//     replayed into this one.
//
// State is in memory: run one long-lived process (or route a user's requests to the same one).
//
// PRIVACY: frames and the card's face are biometric data. They are passed to the engine and not kept
// here; an attached card face is held in memory for `cardTtlMs` at most. Nothing is logged.

import { randomBytes } from 'node:crypto';
import { FaydaUsageError, type FaydaFace, type FaydaResult } from '@fayda-verify/core';

export type LivenessStep = 'start' | 'frame' | 'finish';
export const LIVENESS_STEPS: readonly LivenessStep[] = ['start', 'frame', 'finish'];
/** Request header carrying the check's id (set by <fayda-liveness>). */
export const LIVENESS_SESSION_HEADER = 'x-fayda-session';

/** Why a check did not pass, as far as the user is told (see <fayda-liveness>). */
export type LivenessReason = 'CHALLENGE_TIMEOUT' | 'NO_RETURN' | 'WRONG_MOVE' | 'NO_BASELINE' | 'SESSION_TIMEOUT' | 'NO_FACE_IN_CARD' | 'NOT_CONFIRMED';

/** A face photo to compare with: the bytes, or a verified result's `face`. */
export type CardFace = Uint8Array | Pick<FaydaFace, 'bytes'>;

/**
 * A liveness engine in this process, such as @fayda-verify/liveness's LivenessEngine. Its answers have
 * the shapes of the engine protocol (docs/liveness.md). Errors carry a `code`: `NO_SESSION`,
 * `NO_CARD`, `BAD_FRAME`, `BAD_IMAGE`.
 */
export interface LivenessEngineLike {
  card(face: Uint8Array): Promise<object>;
  start(card?: string | null): Promise<object>;
  frame(session: string, jpeg: Uint8Array): Promise<object>;
  finish(session: string): Promise<object>;
  /** Resolves when the engine can take checks (models loaded). */
  ready?(): Promise<void>;
  close?(): Promise<void>;
}

export interface LivenessGatewayOptions<R = unknown> {
  /**
   * The engine. Default: @fayda-verify/liveness in this process (install it alongside). Or an engine
   * object, or the base URL of a remote engine speaking the HTTP protocol, kept on a private network.
   */
  engine?: string | URL | LivenessEngineLike;
  /** Options for the default engine, e.g. `{ challenges: 4, threads: 2 }` (see LivenessEngineOptions). */
  engineOptions?: Record<string, unknown>;
  /** For a remote engine: sent as `x-engine-key` on every call. */
  engineKey?: string;
  /**
   * Your user (or session) behind a request. A check is bound to the owner that started it: frames,
   * the finish and `take()` from anyone else are refused. Strongly recommended.
   */
  owner?: (req: R) => string | null | undefined | Promise<string | null | undefined>;
  /**
   * The face to compare the live one with, from a card your server verified for this user. Called on
   * every start; when it gives nothing, a face attached with `attachCard(owner, …)` is used.
   */
  cardFace?: (req: R) => CardFace | null | undefined | Promise<CardFace | null | undefined>;
  /** Refuse to start a check without a card face (409 NO_CARD). Default false: liveness only. */
  requireCard?: boolean;
  /**
   * Called when a check starts, before the browser is answered: each attempt has its own session id,
   * known here first, so a record of it can exist before anything else happens. A throw refuses the
   * start (the session is dropped).
   */
  onStart?: (start: { session: string; owner: string | null; cardSupplied: boolean }, req: R) => void | Promise<void>;
  /** Called once per finished check, before the browser is answered. A throw fails the request. */
  onVerdict?: (verdict: LivenessVerdict, req: R) => void | Promise<void>;
  /**
   * Tell the browser how the check went (passed, live, the match level, a reason). Default true. With
   * false, the browser hears only that the check is complete (`passed` and `live` are null): for flows
   * where your server decides what happens next, and the result is not the user's to see.
   */
  revealOutcome?: boolean;
  /** Largest frame accepted, in bytes. Default 600 KiB (the engine's own limit). */
  maxFrameBytes?: number;
  /** Most frames in one check. Default 3000. */
  maxFrames?: number;
  /** Checks held at once, open and finished. Default 1000; beyond it, 503 BUSY. */
  maxSessions?: number;
  /** An open check expires after this long without a frame. Default 2 minutes. */
  sessionTtlMs?: number;
  /** A verdict waits this long for `take()`. Default 10 minutes. */
  resultTtlMs?: number;
  /** An attached card face is forgotten after this long. Default 10 minutes. */
  cardTtlMs?: number;
  /** Time allowed for each call to a remote engine. Default 15 seconds. */
  timeoutMs?: number;
  /** For tests: the fetch used to reach a remote engine. */
  fetch?: typeof fetch;
}

/** The verdict of one check: what your server acts on. It holds no image or face data. */
export interface LivenessVerdict {
  /** The check's id, as the browser knows it. */
  readonly session: string;
  /** The owner the check was started for, when `owner` is configured. */
  readonly owner: string | null;
  /** Live, and — when a card face was given — the same person, at the strict (0.1% false match) threshold. */
  readonly passed: boolean;
  readonly live: boolean;
  /** A card face was given for this check. */
  readonly cardSupplied: boolean;
  /** The comparison with the card face; null when none was made (no card, or no face found in it). */
  readonly match: { readonly level: 'strong' | 'weak' | 'none'; readonly score: number; readonly reliable: boolean } | null;
  readonly reason: LivenessReason | null;
  /** The engine's checks that failed, e.g. `depth`, `same_person`. Never sent to the browser. */
  readonly failedChecks: readonly string[];
  /** The movements answered, in order (or asked, when the check did not finish). */
  readonly challenges: readonly string[];
  readonly durationMs: number;
  /** Milliseconds since the Unix epoch. */
  readonly finishedAt: number;
  /** The engine's verdict as it came, for audit. */
  readonly engine: Readonly<Record<string, unknown>>;
}

/** One browser call, as a framework adapter hands it over. */
export interface LivenessCall {
  readonly step: string;
  /** The raw body, or an object a framework already parsed from JSON. */
  readonly body: Uint8Array | object | null;
  readonly contentType: string | null;
  /** The `x-fayda-session` header. */
  readonly session: string | null;
  /** The body was larger than {@link LivenessGateway.limitFor} allows, and was not read. */
  readonly tooLarge?: boolean;
}

export interface LivenessReply {
  readonly status: number;
  readonly body: Readonly<Record<string, unknown>>;
}

/** Thrown when the engine cannot be reached or answers badly; adapters answer 502 or 503. */
class EngineError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly engineStatus = 0,
  ) {
    super(code);
  }
}

/** The engine as the gateway uses it: answers are JSON objects; failures are EngineErrors. */
interface Engine {
  card(face: Uint8Array): Promise<Record<string, unknown>>;
  start(card: string | null): Promise<Record<string, unknown>>;
  frame(session: string, jpeg: Uint8Array): Promise<Record<string, unknown>>;
  finish(session: string): Promise<Record<string, unknown>>;
  close(): Promise<void>;
}

/** A remote engine, over the HTTP protocol of docs/liveness.md. */
class RemoteEngine implements Engine {
  constructor(
    readonly url: URL,
    readonly key: string | undefined,
    readonly timeout: number,
    readonly fetcher: typeof fetch,
  ) {}

  card(face: Uint8Array): Promise<Record<string, unknown>> {
    return this.#call('/api/live/card', face, imageType(face));
  }
  start(card: string | null): Promise<Record<string, unknown>> {
    return this.#call('/api/live/start', JSON.stringify(card === null ? {} : { card }), 'application/json');
  }
  frame(session: string, jpeg: Uint8Array): Promise<Record<string, unknown>> {
    return this.#call('/api/live/frame', jpeg, 'image/jpeg', session);
  }
  finish(session: string): Promise<Record<string, unknown>> {
    return this.#call('/api/live/finish', JSON.stringify({ session }), 'application/json');
  }
  async close(): Promise<void> {}

  async #call(path: string, body: Uint8Array | string, type: string, session?: string): Promise<Record<string, unknown>> {
    const headers: Record<string, string> = { 'content-type': type };
    if (session !== undefined) headers['x-live-session'] = session;
    if (this.key !== undefined) headers['x-engine-key'] = this.key;
    let res: Response;
    try {
      res = await this.fetcher(new URL(path, this.url), { method: 'POST', headers, body, signal: AbortSignal.timeout(this.timeout), redirect: 'error' });
    } catch {
      throw new EngineError(503, 'ENGINE_UNAVAILABLE');
    }
    const data: unknown = await res.json().catch(() => null);
    if (res.status === 400 && path === '/api/live/frame') throw new EngineError(400, 'BAD_FRAME', 400);
    if (!res.ok || !isRecord(data)) throw new EngineError(502, 'ENGINE_ERROR', res.status);
    return data;
  }
}

/** An engine object in this process. Its error codes become the gateway's answers. */
class LocalEngine implements Engine {
  constructor(readonly e: LivenessEngineLike) {}

  card(face: Uint8Array): Promise<Record<string, unknown>> {
    return this.#do(() => this.e.card(face));
  }
  start(card: string | null): Promise<Record<string, unknown>> {
    return this.#do(() => this.e.start(card));
  }
  frame(session: string, jpeg: Uint8Array): Promise<Record<string, unknown>> {
    return this.#do(() => this.e.frame(session, jpeg));
  }
  finish(session: string): Promise<Record<string, unknown>> {
    return this.#do(() => this.e.finish(session));
  }
  async close(): Promise<void> {
    await this.e.close?.();
  }

  async ready(): Promise<void> {
    await this.e.ready?.();
  }

  async #do(f: () => Promise<object>): Promise<Record<string, unknown>> {
    let out: unknown;
    try {
      out = await f();
    } catch (err) {
      const code = isRecord(err) && typeof err['code'] === 'string' ? err['code'] : '';
      if (code === 'NO_SESSION' || code === 'NO_CARD') throw new EngineError(410, 'NO_SESSION', 410);
      if (code === 'BAD_FRAME') throw new EngineError(400, 'BAD_FRAME', 400);
      if (code === 'BAD_IMAGE') throw new EngineError(422, 'BAD_CARD', 422);
      throw new EngineError(502, 'ENGINE_ERROR');
    }
    if (!isRecord(out)) throw new EngineError(502, 'ENGINE_ERROR');
    return out;
  }
}

/** The package that is the default engine; optional, so it is loaded only when used. */
const DEFAULT_ENGINE = '@fayda-verify/liveness';

interface Open {
  engineId: string;
  owner: string | null;
  cardSupplied: boolean;
  cardUsable: boolean;
  frames: number;
  /** A frame of this check is with the engine: the next waits (the browser sends one at a time). */
  busy: boolean;
  expires: number;
}

const JSON_LIMIT = 8 * 1024;
const HINTS: ReadonlySet<string> = new Set(['NO_FACE', 'ONE_FACE', 'COME_CLOSER', 'MOVE_BACK', 'CENTRE', 'TOO_DARK', 'DIM', 'LOOK_STRAIGHT', 'HOLD_STILL', 'OTHER_WAY', 'NOT_THAT', 'AGAIN', 'ANOTHER', 'HOLD']);
const CHALLENGES: ReadonlySet<string> = new Set(['turn_left', 'turn_right', 'closer', 'look_up', 'look_down']);
const STATES: ReadonlySet<string> = new Set(['baseline', 'challenge', 'neutral', 'done', 'failed']);
/** Engine reasons an honest user can act on. Anything else is NOT_CONFIRMED. */
const USER_REASONS: ReadonlySet<string> = new Set(['CHALLENGE_TIMEOUT', 'NO_RETURN', 'WRONG_MOVE', 'NO_BASELINE', 'SESSION_TIMEOUT']);
const LEVELS: ReadonlySet<string> = new Set(['strong', 'weak', 'none']);

const reply = (status: number, body: Record<string, unknown>): LivenessReply => ({ status, body });
const refuse = (status: number, error: string): LivenessReply => reply(status, { error });
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown, lo: number, hi: number): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : undefined);
const userReason = (v: unknown): LivenessReason => (typeof v === 'string' && USER_REASONS.has(v) ? (v as LivenessReason) : 'NOT_CONFIRMED');

function positive(name: string, v: number | undefined, dflt: number): number {
  if (v === undefined) return dflt;
  if (!Number.isInteger(v) || v < 1) throw new FaydaUsageError(`${name} must be a positive integer`);
  return v;
}

/** The image type of a face photo, from its first bytes. */
function imageType(b: Uint8Array): string {
  const at = (i: number, ...v: number[]): boolean => v.every((x, k) => b[i + k] === x);
  if (at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (at(0, 0x89, 0x50, 0x4e, 0x47)) return 'image/png';
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'image/webp';
  if (at(0, 0x00, 0x00, 0x00, 0x0c, 0x6a, 0x50) || at(0, 0xff, 0x4f, 0xff, 0x51)) return 'image/jp2';
  if (at(4, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66)) return 'image/avif';
  return 'application/octet-stream';
}

/** One step of the engine's check, cut down to what the user interface needs. */
function publicView(v: Record<string, unknown>): Record<string, unknown> {
  const state = typeof v['state'] === 'string' && STATES.has(v['state']) ? v['state'] : null;
  if (state === null) throw new EngineError(502, 'ENGINE_ERROR');
  const total = num(v['total'], 0, 64) ?? 0;
  const out: Record<string, unknown> = {
    state,
    step: Math.min(num(v['step'], 0, 64) ?? 0, total),
    total,
    hint: typeof v['hint'] === 'string' && HINTS.has(v['hint']) ? v['hint'] : null,
  };
  const progress = num(v['progress'], -1, 1);
  if (progress !== undefined) out['progress'] = progress;
  if (state === 'challenge') {
    const c = v['challenge'];
    const id = isRecord(c) ? c['id'] : c;
    out['challenge'] = typeof id === 'string' && CHALLENGES.has(id) ? id : null;
    const left = num(v['remaining_ms'], 0, 600_000);
    if (left !== undefined) out['remainingMs'] = Math.round(left);
  }
  if (state === 'failed') out['reason'] = userReason(v['reason']);
  return out;
}

/**
 * The face liveness routes and the verdicts they produce. Create one per process, mount it with an
 * adapter (`faydaLivenessExpress`, `faydaLivenessFastify`, `faydaLivenessRoute`) where
 * `<fayda-liveness>`'s `endpoint` points, and act on `take(session)` or `onVerdict`.
 */
export class LivenessGateway<R = unknown> {
  /** Largest frame accepted, in bytes. */
  readonly maxFrameBytes: number;
  /** The engine in use, once known (the default one is loaded on first use or by warmUp). */
  #engine: Promise<Engine> | null = null;
  readonly #o: LivenessGatewayOptions<R>;
  readonly #limits: { frames: number; sessions: number; sessionTtl: number; resultTtl: number; cardTtl: number; timeout: number };
  readonly #open = new Map<string, Open>();
  readonly #done = new Map<string, { verdict: LivenessVerdict; expires: number }>();
  readonly #cards = new Map<string, { face: Uint8Array; expires: number }>();

  constructor(options: LivenessGatewayOptions<R> = {}) {
    const o = options;
    if (typeof o !== 'object' || o === null) throw new FaydaUsageError('options must be an object');
    if (o.engineKey !== undefined && (typeof o.engineKey !== 'string' || !/^[\x21-\x7e]{1,256}$/.test(o.engineKey))) {
      throw new FaydaUsageError('engineKey must be 1 to 256 printable ASCII characters');
    }
    this.#o = o;
    this.maxFrameBytes = positive('maxFrameBytes', o.maxFrameBytes, 600 * 1024);
    this.#limits = {
      frames: positive('maxFrames', o.maxFrames, 3000),
      sessions: positive('maxSessions', o.maxSessions, 1000),
      sessionTtl: positive('sessionTtlMs', o.sessionTtlMs, 120_000),
      resultTtl: positive('resultTtlMs', o.resultTtlMs, 600_000),
      cardTtl: positive('cardTtlMs', o.cardTtlMs, 600_000),
      timeout: positive('timeoutMs', o.timeoutMs, 15_000),
    };
    if (typeof o.engine === 'string' || o.engine instanceof URL) {
      let url: URL;
      try {
        url = new URL(String(o.engine));
      } catch {
        throw new FaydaUsageError('engine must be an engine object or a remote engine’s base URL');
      }
      if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new FaydaUsageError('engine must be an http: or https: URL');
      this.#engine = Promise.resolve(new RemoteEngine(url, o.engineKey, this.#limits.timeout, o.fetch ?? fetch));
    } else if (o.engine !== undefined) {
      const e = o.engine as Partial<LivenessEngineLike> | null;
      if (e === null || typeof e !== 'object' || (['card', 'start', 'frame', 'finish'] as const).some((m) => typeof e[m] !== 'function')) {
        throw new FaydaUsageError('engine must have card, start, frame and finish methods');
      }
      this.#engine = Promise.resolve(new LocalEngine(o.engine));
    }
  }

  /**
   * Loads the engine now instead of at the first check: for the default engine, the package and its
   * models. Rejects with a FaydaUsageError when @fayda-verify/liveness is not installed. Call it when
   * your server starts, to fail there rather than at a user's first check.
   */
  async warmUp(): Promise<void> {
    const engine = await this.#engineReady();
    if (engine instanceof LocalEngine) await engine.ready();
  }

  /** Stops an engine the gateway created (the default one's worker threads). Engines you passed in are yours to close. */
  async close(): Promise<void> {
    if (this.#o.engine !== undefined || this.#engine === null) return;
    const e = await this.#engine.catch(() => null);
    this.#engine = null;
    await e?.close();
  }

  #engineReady(): Promise<Engine> {
    this.#engine ??= (async () => {
      const spec: string = DEFAULT_ENGINE; // not a literal: this package's types do not depend on the optional one
      let mod: { LivenessEngine?: new (options?: Record<string, unknown>) => LivenessEngineLike };
      try {
        mod = (await import(spec)) as typeof mod;
      } catch {
        throw new FaydaUsageError(`the face liveness engine is not installed: npm install ${DEFAULT_ENGINE}`);
      }
      if (typeof mod.LivenessEngine !== 'function') throw new FaydaUsageError(`${DEFAULT_ENGINE} does not export LivenessEngine`);
      return new LocalEngine(new mod.LivenessEngine(this.#o.engineOptions ?? {}));
    })();
    const p = this.#engine;
    p.catch(() => {
      if (this.#engine === p) this.#engine = null; // try again next time (it may have been installed since)
    });
    return p;
  }

  async #use(): Promise<Engine> {
    try {
      return await this.#engineReady();
    } catch {
      throw new EngineError(503, 'ENGINE_UNAVAILABLE');
    }
  }

  /** The largest body a step accepts; adapters stop reading beyond it. */
  limitFor(step: string): number {
    return step === 'frame' ? this.maxFrameBytes : JSON_LIMIT;
  }

  /**
   * Keeps the face of a card your server verified, to compare the owner's next checks with. Only a
   * result whose signature verified, read with `includeFace: true`, is taken. Returns whether it was.
   * The face is held in memory for `cardTtlMs` and dropped by `detachCard` or a newer card.
   */
  attachCard(owner: string, card: FaydaResult | CardFace): boolean {
    if (typeof owner !== 'string' || owner === '') throw new FaydaUsageError('owner must be a non-empty string');
    let face: Uint8Array | undefined;
    if (card instanceof Uint8Array) {
      face = card;
    } else if (isRecord(card) && 'signature' in card) {
      const result = card as unknown as FaydaResult;
      face = result.signature?.signatureValid === true ? result.face?.bytes : undefined;
    } else if (isRecord(card) && card['bytes'] instanceof Uint8Array) {
      face = card['bytes'];
    }
    if (face === undefined || face.length === 0) return false;
    this.#cards.set(owner, { face: Uint8Array.from(face), expires: Date.now() + this.#limits.cardTtl });
    return true;
  }

  detachCard(owner: string): void {
    this.#cards.delete(owner);
  }

  /**
   * The verdict of a finished check, once: it is removed as it is returned. Null for a check that is
   * unknown, unfinished, expired, already taken, or bound to another owner than `owner`.
   */
  take(session: string, owner?: string | null): LivenessVerdict | null {
    this.#sweep();
    const hit = this.#done.get(session);
    if (hit === undefined) return null;
    if (hit.verdict.owner !== null && hit.verdict.owner !== (owner ?? null)) return null;
    this.#done.delete(session);
    return hit.verdict;
  }

  /** Answers one browser call. Bad input gets a 4xx; an unreachable or failing engine a 502/503. */
  async handle(call: LivenessCall, req: R): Promise<LivenessReply> {
    if (call.tooLarge === true) return refuse(413, 'TOO_LARGE');
    try {
      switch (call.step) {
        case 'start':
          return await this.#start(req);
        case 'frame':
          return await this.#frame(call, req);
        case 'finish':
          return await this.#finish(call, req);
        default:
          return refuse(404, 'UNKNOWN_STEP');
      }
    } catch (err) {
      if (err instanceof EngineError) {
        if (err.engineStatus === 410) return refuse(410, 'NO_SESSION');
        return refuse(err.status, err.code);
      }
      throw err;
    }
  }

  async #start(req: R): Promise<LivenessReply> {
    this.#sweep();
    if (this.#open.size + this.#done.size >= this.#limits.sessions) return refuse(503, 'BUSY');
    const owner = await this.#ownerOf(req);
    const given = await this.#o.cardFace?.(req);
    const face = given instanceof Uint8Array ? given : isRecord(given) && given.bytes instanceof Uint8Array ? given.bytes : owner === null ? undefined : this.#cards.get(owner)?.face;
    if (face === undefined && this.#o.requireCard === true) return refuse(409, 'NO_CARD');
    const engine = await this.#use();
    let engineCard: string | null = null;
    if (face !== undefined) {
      try {
        const card = await engine.card(face);
        engineCard = typeof card['card'] === 'string' ? card['card'] : null;
      } catch (err) {
        if (!(err instanceof EngineError && err.code === 'BAD_CARD')) throw err; // an undecodable photo: compared with nothing
      }
    }
    const view = await engine.start(engineCard);
    const engineId = view['session'];
    if (typeof engineId !== 'string' || engineId === '') throw new EngineError(502, 'ENGINE_ERROR');
    const shown = publicView(view);
    const session = randomBytes(18).toString('base64url');
    this.#open.set(session, { engineId, owner, cardSupplied: face !== undefined, cardUsable: engineCard !== null, frames: 0, busy: false, expires: Date.now() + this.#limits.sessionTtl });
    try {
      await this.#o.onStart?.({ session, owner, cardSupplied: face !== undefined }, req);
    } catch (err) {
      this.#open.delete(session);
      throw err;
    }
    return reply(200, { session, ...shown });
  }

  async #frame(call: LivenessCall, req: R): Promise<LivenessReply> {
    const open = await this.#openFor(call.session, req);
    if (open === null) return refuse(410, 'NO_SESSION');
    if (!(call.body instanceof Uint8Array) || call.body.length === 0) return refuse(400, 'NO_FRAME');
    if (!(call.contentType ?? '').toLowerCase().startsWith('image/jpeg')) return refuse(415, 'NOT_JPEG');
    if (call.body.length > this.maxFrameBytes) return refuse(413, 'TOO_LARGE');
    if (open[1].busy) return refuse(429, 'FRAME_IN_PROGRESS'); // frames sent in parallel would only load the engine
    if (++open[1].frames > this.#limits.frames) return refuse(429, 'TOO_MANY_FRAMES');
    open[1].expires = Date.now() + this.#limits.sessionTtl;
    open[1].busy = true;
    try {
      return reply(200, publicView(await (await this.#use()).frame(open[1].engineId, call.body)));
    } catch (err) {
      if (err instanceof EngineError && err.engineStatus === 410) this.#open.delete(open[0]);
      throw err;
    } finally {
      open[1].busy = false;
    }
  }

  async #finish(call: LivenessCall, req: R): Promise<LivenessReply> {
    const body = this.#json(call);
    const id = call.session ?? (typeof body?.['session'] === 'string' ? body['session'] : null);
    const open = await this.#openFor(id, req);
    if (open === null) return refuse(410, 'NO_SESSION');
    const [session, s] = open;
    this.#open.delete(session); // a check is finished once, whatever the engine answers
    const v = await (await this.#use()).finish(s.engineId);
    if (typeof v['live'] !== 'boolean') throw new EngineError(502, 'ENGINE_ERROR');
    const verdict = this.#verdict(session, s, v);
    this.#done.set(session, { verdict, expires: Date.now() + this.#limits.resultTtl });
    await this.#o.onVerdict?.(verdict, req);
    if (this.#o.revealOutcome === false) return reply(200, { session, passed: null, live: null, match: null, reason: null });
    return reply(200, { session, passed: verdict.passed, live: verdict.live, match: verdict.match?.level ?? null, reason: verdict.reason });
  }

  #verdict(session: string, s: Open, v: Record<string, unknown>): LivenessVerdict {
    const live = v['live'] === true;
    const checks = Array.isArray(v['checks']) ? v['checks'].filter(isRecord) : [];
    const cm = v['card_match'];
    const match =
      s.cardUsable && isRecord(cm) && typeof cm['level'] === 'string' && LEVELS.has(cm['level'])
        ? { level: cm['level'] as 'strong' | 'weak' | 'none', score: num(cm['score'], -1, 1) ?? 0, reliable: cm['reliable'] !== false }
        : null;
    const passed = live && (!s.cardSupplied || match?.level === 'strong');
    let reason: LivenessReason | null = null;
    if (!live) {
      const completed = checks.find((c) => c['id'] === 'completed');
      reason = userReason(isRecord(completed?.['detail']) ? completed['detail']['reason'] : undefined);
    } else if (!passed) {
      reason = s.cardSupplied && !s.cardUsable ? 'NO_FACE_IN_CARD' : 'NOT_CONFIRMED';
    }
    return {
      session,
      owner: s.owner,
      passed,
      live,
      cardSupplied: s.cardSupplied,
      match,
      reason,
      failedChecks: checks.filter((c) => c['ok'] !== true).map((c) => String(c['id'])),
      challenges: Array.isArray(v['challenges']) ? v['challenges'].filter((c): c is string => typeof c === 'string') : [],
      durationMs: num(v['duration_ms'], 0, 86_400_000) ?? 0,
      finishedAt: Date.now(),
      engine: v,
    };
  }

  /** The open check `id` names, when it belongs to the requester. */
  async #openFor(id: string | null, req: R): Promise<[string, Open] | null> {
    if (typeof id !== 'string' || id.length > 64) return null;
    const s = this.#open.get(id);
    if (s === undefined) return null;
    if (s.expires < Date.now()) {
      this.#open.delete(id);
      return null;
    }
    if (s.owner !== null && s.owner !== (await this.#ownerOf(req))) return null;
    return [id, s];
  }

  async #ownerOf(req: R): Promise<string | null> {
    const owner = await this.#o.owner?.(req);
    return typeof owner === 'string' && owner !== '' ? owner : null;
  }

  #json(call: LivenessCall): Record<string, unknown> | null {
    if (call.body instanceof Uint8Array) {
      try {
        const parsed: unknown = JSON.parse(new TextDecoder().decode(call.body));
        return isRecord(parsed) ? parsed : null;
      } catch {
        return null;
      }
    }
    return isRecord(call.body) ? call.body : null;
  }

  #sweep(): void {
    const now = Date.now();
    for (const [k, v] of this.#open) if (v.expires < now) this.#open.delete(k);
    for (const [k, v] of this.#done) if (v.expires < now) this.#done.delete(k);
    for (const [k, v] of this.#cards) if (v.expires < now) this.#cards.delete(k);
  }
}
