// TEST-ONLY helpers for FaydaKyc: a scripted face engine, a browser with a cookie jar, and the synthetic card.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { cardPng, PAYLOAD, ROOT, TEST_KEY_A } from './fixtures.js';
import { FaydaKyc, type FaydaKycOptions, type KycReply } from '../src/kyc.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Any = any;

export interface EngineScript {
  live?: boolean;
  level?: 'strong' | 'weak' | 'none' | null;
  reliable?: boolean;
  /** The card photo cannot be decoded (BAD_IMAGE). */
  badCard?: boolean;
  /** Delay of start() and frame(), in ms: to widen race windows. */
  startDelay?: number;
  frameDelay?: number;
}

/** A face engine that follows a script instead of looking at faces. Records what it is given. */
export function scriptedEngine(script: EngineScript = {}) {
  let n = 0;
  const seen = { cards: [] as Uint8Array[], starts: [] as (string | null)[], frames: 0 };
  const engine = {
    seen,
    script,
    async card(face: Uint8Array) {
      if (script.badCard === true) throw Object.assign(new Error('undecodable'), { code: 'BAD_IMAGE' });
      seen.cards.push(face);
      return { card: `card-${seen.cards.length}` };
    },
    async start(card?: string | null) {
      if (script.startDelay) await new Promise((r) => setTimeout(r, script.startDelay));
      seen.starts.push(card ?? null);
      return { session: `engine-${++n}`, state: 'baseline', step: 0, total: 2, hint: null };
    },
    async frame() {
      if (script.frameDelay) await new Promise((r) => setTimeout(r, script.frameDelay));
      seen.frames++;
      return { state: 'done', step: 2, total: 2, hint: null };
    },
    async finish() {
      const live = script.live ?? true;
      const level = script.level === undefined ? 'strong' : script.level;
      return {
        live,
        checks: [{ id: 'completed', ok: live, detail: live ? {} : { reason: 'CHALLENGE_TIMEOUT' } }, { id: 'depth', ok: true }],
        challenges: ['turn_left', 'closer'],
        duration_ms: 4200,
        ...(level !== null ? { card_match: { level, score: level === 'strong' ? 0.61 : level === 'weak' ? 0.33 : 0.05, reliable: script.reliable ?? true } } : {}),
      };
    },
  };
  return engine;
}

let cardCache: Uint8Array | null = null;
/** The synthetic card (FAN 9000000000000001, F, born 1990-05-17), signed with the TEST key. */
export async function card(): Promise<Uint8Array> {
  cardCache ??= new Uint8Array(await cardPng(PAYLOAD));
  return cardCache;
}

let otherCache: Uint8Array | null = null;
/** Another genuine card: someone else (FAN 9000000000000002, M, born 1980-01-01, another face), signed with the TEST key. */
export async function otherCard(): Promise<Uint8Array> {
  if (otherCache === null) {
    const mint = (await import(pathToFileURL(join(ROOT, 'scripts/lib/mint.mjs')).href)) as Any;
    const key = readFileSync(join(ROOT, 'testdata/keys/test-rsa-a.key.pem'), 'utf8').replace(/^#.*\n/gm, '');
    const ext = mint.external({ face: readFileSync(join(ROOT, 'testdata/fixtures/face-b-lossy.webp')), name: 'Other Test Person', fields: [['V', '4'], ['G', 'M'], ['A', '9000000000000002'], ['D', '1980/01/01']] });
    const h = mint.headerSegment({ alg: 'RS256' });
    otherCache = new Uint8Array(await cardPng(mint.payload(ext, h, mint.rs256(key, h, ext))));
  }
  return otherCache;
}

/** A multipart body with `fields`, as a browser's FormData would send it. */
export async function multipart(fields: Record<string, Uint8Array | string>, filename = 'card.jpg'): Promise<{ body: Uint8Array; type: string }> {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) {
    if (typeof v === 'string') form.append(k, v);
    else form.append(k, new Blob([v]), filename);
  }
  const req = new Request('http://localhost/', { method: 'POST', body: form });
  return { body: new Uint8Array(await req.arrayBuffer()), type: req.headers.get('content-type') as string };
}

export const json = (o: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(o));
export const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);

/** A FaydaKyc trusting the TEST key, with a scripted engine. */
export function makeKyc(options: FaydaKycOptions<Any> = {}, script: EngineScript = {}) {
  const engine = scriptedEngine(script);
  const card = options.card === false ? false : { verify: { publicKeys: [TEST_KEY_A] }, ...(typeof options.card === 'object' ? options.card : {}) };
  const liveness = options.liveness === false ? false : { engine, ...(typeof options.liveness === 'object' ? options.liveness : {}) };
  const kyc = new FaydaKyc<Any>({ ...options, card, liveness });
  return { kyc, engine };
}

/** One applicant's browser: same-origin requests through `handle`, with a cookie jar. */
export class Browser {
  cookie: string | null = null;
  lastSetCookie: string | null = null;
  constructor(
    readonly kyc: FaydaKyc<Any>,
    readonly base: Record<string, string> = { host: 'bank.test', 'sec-fetch-site': 'same-origin' },
  ) {}

  async call(method: string, path: string, body: Uint8Array | object | null = null, headers: Record<string, string> = {}, extra: { tooLarge?: boolean; secure?: boolean } = {}): Promise<KycReply> {
    const h: Record<string, string> = { ...this.base, ...(method === 'POST' ? { 'x-fayda-kyc': '1' } : {}), ...headers };
    if (this.cookie !== null && h['cookie'] === undefined) h['cookie'] = this.cookie;
    for (const [k, v] of Object.entries(h)) if (v === '') delete h[k]; // '' removes a default header
    const out = await this.kyc.handle({ method, path: `/kyc${path}`, headers: h, body, ...extra }, { headers: h });
    const set = out.headers['set-cookie'];
    if (set !== undefined) {
      this.lastSetCookie = set;
      this.cookie = set.split(';')[0] as string;
    }
    return out;
  }

  create(body: Record<string, unknown> = { consent: true }, headers: Record<string, string> = {}): Promise<KycReply> {
    return this.call('POST', '/application', json(body), { 'content-type': 'application/json', ...headers });
  }

  read(): Promise<KycReply> {
    return this.call('GET', '/application');
  }

  async sendCard(bytes?: Uint8Array, headers: Record<string, string> = {}): Promise<KycReply> {
    const m = await multipart({ card: bytes ?? (await card()) });
    return this.call('POST', '/card', m.body, { 'content-type': m.type, ...headers });
  }

  start(): Promise<KycReply> {
    return this.call('POST', '/liveness/start', json({}), { 'content-type': 'application/json' });
  }

  frame(session: string): Promise<KycReply> {
    return this.call('POST', '/liveness/frame', JPEG, { 'content-type': 'image/jpeg', 'x-fayda-session': session });
  }

  finish(session: string): Promise<KycReply> {
    return this.call('POST', '/liveness/finish', json({ session }), { 'content-type': 'application/json', 'x-fayda-session': session });
  }

  /** A whole face check: start, one frame, finish. Returns the finish reply (or the start's, when it failed). */
  async face(): Promise<KycReply> {
    const s = await this.start();
    if (s.status !== 200) return s;
    const session = s.body['session'] as string;
    await this.frame(session);
    return this.finish(session);
  }
}
