// The whole identity check behind one mount point: FaydaKyc runs the steps (consent, the Fayda card,
// the face check), records every attempt, decides, and serves the routes <fayda-kyc> (from
// @fayda-verify/capture) talks to.
//
//   const kyc = new FaydaKyc({ card: { minAge: 18 }, onDecision: (application) => db.save(application) });
//   app.use('/kyc', faydaKycExpress(kyc));        // or faydaKycFastify, faydaKycRoute (Next.js), kyc.fetch
//   <fayda-kyc endpoint="/kyc"></fayda-kyc>        // the page
//
// An application goes card ──▶ liveness ──▶ done (approved | review | rejected). Each step can be
// turned off (`card: false`, `liveness: false`, `faceMatch: false`), and what happens on each
// outcome is an option: a face that does not match the card goes to review, or is rejected, or gets
// another try.
//
// Secure by default:
//   - Every decision is made here, from the server's own checks. The browser only sends input (a
//     photo, frames) and shows what it is told. It never chooses the FAN its card is compared with,
//     nor the face its own is compared with.
//   - The steps are enforced in order, attempts are counted and capped, and concurrent requests on one
//     application are serialised, so they cannot race past a limit.
//   - An application belongs to the user who started it (`owner`, or a built-in HttpOnly,
//     SameSite=Strict cookie whose hash is all that is stored; a new one for every application, named
//     __Host- on HTTPS so that no subdomain or network attacker can plant one, and refused when sent
//     twice). Nobody else can read it, add to it, or finish its checks.
//   - A card stays the card: a face check counts only for the card it was compared with, and an
//     application cannot change cards half-way. A card seen on other applications goes to review,
//     and is refused beyond `maxApplicationsPerCard`.
//   - Requests from other sites are refused: every POST must carry the `x-fayda-kyc` header (which a
//     cross-site page cannot send without a CORS preflight), and `Sec-Fetch-Site` or `Origin` must
//     name this site.
//   - The applicant learns the status and the guidance they can act on, never the scores or why an
//     application went to review (unless `revealReasons`).
//
// PRIVACY: an application holds what the check needs (the card's name, sex, date of birth and FAN,
// the outcomes, a timeline of codes). Never the card photo or a frame. The card's face is held in
// memory, for the face check only, for `faceTtlMs` at most. Nothing is logged.

import { createHash, randomBytes } from 'node:crypto';
import Busboy from 'busboy';
import { FaydaUsageError, type FaydaResult, type Gender } from '@fayda-verify/core';
import { faceAsJpeg, FaydaVerifier, photoAsJpeg, type ScanOptions } from '@fayda-verify/scan';
import { MemoryKycEvidenceStore, type KycEvidence, type KycEvidenceInfo, type KycEvidenceStore, type KycFrameView } from './kyc-evidence.js';
import { LIVENESS_SESSION_HEADER, LivenessGateway, type LivenessEngineLike, type LivenessGatewayOptions, type LivenessVerdict } from './liveness.js';

export type KycStep = 'card' | 'liveness';
export type KycStatus = 'in-progress' | 'approved' | 'review' | 'rejected';
type Awaitable<T> = T | Promise<T>;

/** Why a card photo was not accepted. */
export type KycCardCode = 'CARD_UNREADABLE' | 'NOT_FAYDA' | 'CARD_NOT_GENUINE' | 'CARD_EXPIRED' | 'FAN_MISMATCH' | 'GENDER_MISMATCH' | 'UNDER_AGE';

/** Why an application was decided as it was, or what a reviewer should look at. */
export type KycDecisionCode =
  | 'APPROVED'
  | 'UNDER_AGE'
  | 'AGE_UNKNOWN'
  | 'CARD_ATTEMPTS'
  | 'CARD_LIMIT'
  | 'CARD_REUSED'
  | 'CARD_PHOTO_UNUSABLE'
  | 'FACE_MISMATCH'
  | 'WEAK_FACE_MATCH'
  | 'LIVENESS_ATTEMPTS'
  | 'REVIEWED';

/** How one face check ended. `started`: under way, or never finished; `abandoned`: another was started instead, or it was left. */
export type KycFaceResult = 'started' | 'abandoned' | 'passed' | 'not-live' | 'mismatch' | 'weak-match' | 'card-photo-unusable' | 'not-confirmed';

export interface KycCardAttempt {
  readonly n: number;
  readonly at: string;
  readonly ok: boolean;
  readonly code: KycCardCode | null;
  /** The label of the key that verified the card, when it has one. */
  readonly keyLabel: string | null;
}

export interface KycFaceAttempt {
  readonly n: number;
  /** The check's session id: the same as the browser's and the gateway's. */
  readonly session: string;
  /** The card attempt (`n`) whose face this check was compared with; null without a card step. */
  readonly cardAttempt: number | null;
  readonly startedAt: string;
  finishedAt: string | null;
  result: KycFaceResult;
  live?: boolean;
  match?: LivenessVerdict['match'];
  reason?: string | null;
  failedChecks?: readonly string[];
  challenges?: readonly string[];
  durationMs?: number;
}

export interface KycDecision {
  readonly status: Exclude<KycStatus, 'in-progress'>;
  readonly code: KycDecisionCode;
  readonly at: string;
  readonly by: 'system' | 'reviewer';
  /** Who reviewed it, as you passed it to `review()`. */
  readonly reviewer: string | null;
  readonly note: string | null;
}

/** One line of an application's timeline: codes and outcomes, never personal data. */
export interface KycEvent {
  readonly at: string;
  readonly type: string;
  readonly [detail: string]: unknown;
}

/** An application: everything one user's check went through. Plain JSON, ready for your database. */
export interface KycApplication {
  readonly id: string;
  /** Whose it is: `u:` and your `owner()`, or `c:` and the hash of the built-in cookie. */
  readonly owner: string;
  readonly createdAt: string;
  updatedAt: string;
  status: KycStatus;
  step: KycStep | 'done';
  readonly steps: readonly KycStep[];
  readonly consentAt: string | null;
  /** What the card was compared with: from your `card.expect()`, or the FAN the applicant typed. */
  readonly expected: { readonly fan: string | null; readonly gender: Gender | null };
  /** From the verified card. */
  person: { fullName: string | null; gender: Gender | null; dateOfBirth: string | null; fan: string | null } | null;
  card: { attempts: KycCardAttempt[]; lastError: KycCardCode | null; verifiedAt: string | null; photoUsable: boolean | null };
  liveness: { attempts: KycFaceAttempt[]; lastError: string | null };
  /** What a reviewer should look at, although the checks passed (e.g. AGE_UNKNOWN). */
  flags: KycDecisionCode[];
  decision: KycDecision | null;
  events: KycEvent[];
}

/** What the applicant's browser is told about their application. No scores, no personal data. */
export interface KycApplicantView {
  readonly id: string;
  readonly status: KycStatus;
  readonly step: KycStep | 'done';
  readonly steps: readonly KycStep[];
  readonly card: { readonly attemptsLeft: number; readonly error: KycCardCode | null } | null;
  readonly liveness: { readonly attemptsLeft: number; readonly error: string | null } | null;
  /** `reason` only when the applicant can act on it, or with `revealReasons`. */
  readonly decision: { readonly status: Exclude<KycStatus, 'in-progress'>; readonly reason: KycDecisionCode | null } | null;
}

/**
 * Where applications are kept. The default keeps them in memory ({@link MemoryKycStore}); give your
 * own to keep them in your database. Applications are plain JSON: store them whole.
 */
export interface KycStore {
  get(id: string): Awaitable<KycApplication | null>;
  /** Inserts or replaces. */
  save(application: KycApplication): Awaitable<void>;
  /** The owner's applications, newest first. */
  byOwner(owner: string): Awaitable<readonly KycApplication[]>;
  /**
   * The applications whose verified card has this FAN, newest first. Optional: without it, FaydaKyc
   * keeps its own index in memory (for `maxApplicationsPerCard` and card reuse), which a restart forgets.
   */
  byCard?(fan: string): Awaitable<readonly KycApplication[]>;
  /** Every application, newest first: for `kyc.list()`. */
  list?(): Awaitable<readonly KycApplication[]>;
}

export interface KycCardOptions<R = unknown> {
  /** Ask the applicant for their FAN first, and accept only a card with that FAN. Default false. */
  askFan?: boolean;
  /**
   * What you already know about the applicant, e.g. from your records: the card must agree. A FAN
   * given here wins over one the applicant types.
   */
  expect?: (req: R) => Awaitable<{ fan?: string | null; gender?: Gender | null } | null | undefined>;
  /** Minimum age by the card's date of birth. Default: none. */
  minAge?: number | null;
  /** With `minAge`, when the card's date of birth cannot be read. Default `review`. */
  onUnknownAge?: 'review' | 'reject' | 'accept';
  /** Card photos allowed per application. Default 5. */
  maxAttempts?: number;
  /** When every card photo failed. Default `reject`. */
  onAttemptsExhausted?: 'review' | 'reject';
  /** Largest photo accepted, in bytes. Default 10 MiB. */
  maxFileSize?: number;
  /** Accept the eFayda PDF as well as photos (needs the optional `pdfjs-dist`). Default false. */
  allowPdf?: boolean;
  /** Accept the QR code's text (`payload` field) instead of a photo. Default false. */
  allowPayload?: boolean;
  /** How cards are verified: trusted keys, accepted versions… */
  verify?: Omit<ScanOptions, 'includeFace' | 'allowPdf' | 'maxInputBytes' | 'verify'>;
  /** Or a verifier of your own. With face match on, it must read the face (`includeFace: true`). */
  verifier?: FaydaVerifier;
}

export interface KycLivenessOptions {
  /** Face checks allowed per application. Default 3. */
  maxAttempts?: number;
  /** When every face check failed (or a `retry` outcome used the last one). Default `review`. */
  onAttemptsExhausted?: 'review' | 'reject';
  /** The liveness engine: see LivenessGatewayOptions. Default @fayda-verify/liveness, in this process. */
  engine?: string | URL | LivenessEngineLike;
  engineOptions?: Record<string, unknown>;
  engineKey?: string;
  /** Limits of the face check's routes. */
  limits?: Pick<LivenessGatewayOptions, 'maxFrameBytes' | 'maxFrames' | 'maxSessions' | 'sessionTtlMs' | 'timeoutMs'>;
}

export interface KycFaceMatchOptions {
  /** Live, but not the card's face. Default `review`: a person decides; the applicant is not told. */
  onMismatch?: 'review' | 'reject' | 'retry';
  /** Live, and only a weak match (1% false-match threshold, not the strict 0.1%). Default `review`. */
  onWeakMatch?: 'review' | 'accept' | 'retry' | 'reject';
  /** The card's photo is too small or degraded to compare, or absent. Default `review`. */
  onUnusablePhoto?: 'review' | 'accept' | 'reject';
}

/**
 * What to keep for reviewers (read it with `kyc.evidence()` and `kyc.evidenceItem()`). Everything is
 * kept unless turned off here.
 */
export interface KycEvidenceOptions {
  /** Each card photo, re-encoded as JPEG: upright, at most 1600 px, without metadata (no GPS). Default true. */
  cardPhotos?: boolean;
  /** The photo in the verified card's QR code, as JPEG: what the live face was compared with. Default true. */
  cardFace?: boolean;
  /** Each face check as the frames the server judged, with their timing and the movement asked for. Default true. */
  faceVideo?: boolean;
  /** Frames kept per face check; later ones are not kept. Default 600 (a minute or two). */
  maxFramesPerCheck?: number;
  /** Where. Default: in memory, for `ttlMs`, at most 512 MiB in all ({@link MemoryKycEvidenceStore}). */
  store?: KycEvidenceStore;
}

export interface FaydaKycOptions<R = unknown> {
  /** The card step: options, or false to leave it out. Default on. */
  card?: KycCardOptions<R> | boolean;
  /** The face check: options, or false to leave it out. Default on. */
  liveness?: KycLivenessOptions | boolean;
  /** Compare the live face with the photo in the card's QR code. Default on when both steps are. */
  faceMatch?: KycFaceMatchOptions | boolean;
  /** The applicant must consent before the checks (recorded with the time). Default true. */
  consent?: boolean;
  /**
   * Your user behind a request (for example `req.user.id`). Without it, a built-in cookie identifies
   * the applicant's browser: for onboarding before there is an account.
   */
  owner?: (req: R) => Awaitable<string | null | undefined>;
  /**
   * The built-in cookie. `secure: 'auto'` (default) sets Secure on HTTPS requests, including those a
   * proxy forwards with `X-Forwarded-Proto: https`. The default name is `__Host-fayda_kyc` when the cookie is Secure with path `/` (so
   * no subdomain can plant one), else `fayda_kyc`.
   */
  cookie?: { name?: string; path?: string; secure?: boolean | 'auto' };
  /** Where applications are kept. Default: in memory, for `ttlMs`. */
  store?: KycStore;
  /** How long the default store keeps an application, and the cookie lives. Default 24 hours. */
  ttlMs?: number;
  /** Applications one owner may start within `ttlMs`. Default 3. */
  maxApplicationsPerOwner?: number;
  /**
   * Applications one card may be verified on within `ttlMs`; beyond it, rejected (CARD_LIMIT).
   * Default 3. A card already on another owner's application, or on one in review or rejected, can
   * only go to review: trying one card again and again never ends in an automatic approval.
   */
  maxApplicationsPerCard?: number;
  /** Tell the applicant why their application went to review or was rejected (e.g. FACE_MISMATCH). Default false. */
  revealReasons?: boolean;
  /** Refuse requests from other sites. Default true. Turn off only behind your own equivalent protection. */
  csrf?: boolean;
  /** Origins of pages on another origin allowed to call (you also set up CORS for them). */
  allowedOrigins?: readonly string[];
  /** Card photos decoded at once; more get 503 BUSY. Default 4. */
  maxConcurrentScans?: number;
  /** How long the card's face is held for the face check. Default 30 minutes; then the card is asked for again. */
  faceTtlMs?: number;
  /** Called when an application is decided: by the checks (with the request) or a reviewer (null). */
  onDecision?: (application: KycApplication, req: R | null) => Awaitable<void>;
  /** Called for every event of every application: for an audit log. */
  onEvent?: (event: KycEvent, application: KycApplication) => Awaitable<void>;
  /**
   * Keep the card photos, the card's QR photo and each face check's frames, for reviewers. Default
   * false: no photo, face or frame outlives the check. Personal and biometric data: turn it on only
   * with a lawful basis, tell applicants (the consent text), and keep it no longer than you need.
   */
  evidence?: boolean | KycEvidenceOptions;
}

/** One request, as an adapter hands it over. */
export interface KycRequest {
  readonly method: string;
  /** The URL path. Only its end is looked at (`…/card`, `…/liveness/frame`), so mount prefixes do not matter. */
  readonly path: string;
  /** Lower-case names. */
  readonly headers: Readonly<Record<string, string | undefined>>;
  /** The raw body, or an object a framework already parsed from JSON. */
  readonly body: Uint8Array | object | null;
  /** The body was larger than {@link FaydaKyc.limitFor} allows, and was not read. */
  readonly tooLarge?: boolean;
  /** The request reached your server over HTTPS. */
  readonly secure?: boolean;
}

export interface KycReply {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Readonly<Record<string, unknown>>;
}

type Route = 'config' | 'application' | 'card' | 'start' | 'frame' | 'finish';
type Ctx<R> = { owner: string; app: KycApplication | null; req: R; face?: Uint8Array };

/** Header every POST must carry (set by <fayda-kyc>). */
export const KYC_HEADER = 'x-fayda-kyc';

const JSON_LIMIT = 8 * 1024;
const MULTIPART_OVERHEAD = 64 * 1024;
const FAN = /^\d{16}$/;
const COOKIE_VALUE = /^[A-Za-z0-9_-]{32}$/;
/** Decisions the applicant is told the reason of: they know it already, or can act on it. */
const PUBLIC_REASONS: ReadonlySet<string> = new Set(['UNDER_AGE', 'AGE_UNKNOWN', 'CARD_ATTEMPTS', 'CARD_LIMIT', 'LIVENESS_ATTEMPTS']);
/** A face check still marked started this long after it began cannot be running any more (the engine ends one within minutes). */
const CHECK_MAX_MS = 15 * 60 * 1000;
const BASE_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'cross-origin-resource-policy': 'same-origin',
};

const now = (): string => new Date().toISOString();
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const reply = (status: number, body: Record<string, unknown>, headers: Record<string, string> = {}): KycReply => ({ status, headers: { ...BASE_HEADERS, ...headers }, body });
const refuse = (status: number, error: string, headers?: Record<string, string>): KycReply => reply(status, { error }, headers);

/** The route a request names, from the end of its path; null when it is not one of ours. */
export function kycRouteOf(method: string, path: string): Route | null {
  const parts = (path.split('?')[0] ?? '').split('/').filter((s) => s !== '');
  const last = parts.at(-1);
  if (parts.at(-2) === 'liveness' && (last === 'start' || last === 'frame' || last === 'finish')) return method === 'POST' ? last : null;
  if (last === 'config') return method === 'GET' ? 'config' : null;
  if (last === 'application') return method === 'GET' || method === 'POST' ? 'application' : null;
  if (last === 'card') return method === 'POST' ? 'card' : null;
  return null;
}

/** Whether `years` have passed since an ISO yyyy-mm-dd birth date (29 February birthdays on 1 March). */
function reachedAge(dob: string, years: number, at: Date): boolean | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dob);
  if (m === null) return null;
  let y = Number(m[1]) + years;
  let mo = Number(m[2]);
  let d = Number(m[3]);
  if (mo === 2 && d === 29 && !(y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0))) [mo, d] = [3, 1];
  const ny = at.getUTCFullYear();
  const nm = at.getUTCMonth() + 1;
  const nd = at.getUTCDate();
  return ny > y || (ny === y && (nm > mo || (nm === mo && nd >= d)));
}

/** What kind of file a card upload is, from its first bytes. */
function fileKind(b: Uint8Array): 'image' | 'pdf' | null {
  const at = (i: number, ...v: number[]): boolean => v.every((x, k) => b[i + k] === x);
  if (at(0, 0xff, 0xd8, 0xff) || at(0, 0x89, 0x50, 0x4e, 0x47) || (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50))) return 'image';
  if (at(4, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69)) return 'image'; // AVIF (HEIC is not decoded: refused here, not counted as an attempt)
  if (at(0, 0x25, 0x50, 0x44, 0x46, 0x2d)) return 'pdf';
  return null;
}

/** Checks an options object for keys it does not know: a typo must not silently fall back to a default. */
function known(o: unknown, name: string, keys: readonly string[]): Record<string, unknown> {
  if (o === undefined || o === true) return {};
  if (!isRecord(o)) throw new FaydaUsageError(`${name} must be an object`);
  for (const k of Object.keys(o)) if (!keys.includes(k)) throw new FaydaUsageError(`unknown option ${name}.${k}`);
  return o;
}

function count(name: string, v: unknown, dflt: number, min = 1): number {
  if (v === undefined) return dflt;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min) throw new FaydaUsageError(`${name} must be an integer of at least ${min}`);
  return v;
}

function oneOf<T extends string>(name: string, v: unknown, allowed: readonly T[], dflt: T): T {
  if (v === undefined) return dflt;
  if (typeof v !== 'string' || !(allowed as readonly string[]).includes(v)) throw new FaydaUsageError(`${name} must be one of ${allowed.map((a) => `'${a}'`).join(', ')}`);
  return v as T;
}

function fn<F>(name: string, v: unknown): F | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== 'function') throw new FaydaUsageError(`${name} must be a function`);
  return v as F;
}

/** Applications in memory, forgotten after `ttlMs`. One process only; stores copies, never the caller's objects. */
export class MemoryKycStore implements KycStore {
  readonly #byId = new Map<string, KycApplication>();
  readonly #ttl: number;
  readonly #max: number;

  constructor(options: { ttlMs?: number; maxApplications?: number } = {}) {
    this.#ttl = count('ttlMs', options.ttlMs, 24 * 60 * 60 * 1000);
    this.#max = count('maxApplications', options.maxApplications, 10_000);
  }

  get(id: string): KycApplication | null {
    this.#sweep();
    const a = this.#byId.get(id);
    return a === undefined ? null : structuredClone(a);
  }

  save(application: KycApplication): void {
    this.#sweep();
    if (!this.#byId.has(application.id) && this.#byId.size >= this.#max && !this.#evict()) throw Object.assign(new Error('the application store is full'), { code: 'STORE_FULL' });
    this.#byId.set(application.id, structuredClone(application));
  }

  byOwner(owner: string): KycApplication[] {
    return this.#newest((a) => a.owner === owner);
  }

  byCard(fan: string): KycApplication[] {
    return this.#newest((a) => a.card.verifiedAt !== null && a.person?.fan === fan);
  }

  /** When full: makes room by dropping the oldest application that never got past the card step. */
  #evict(): boolean {
    let oldest: KycApplication | undefined;
    for (const a of this.#byId.values()) if (a.status === 'in-progress' && a.card.verifiedAt === null && (oldest === undefined || a.createdAt < oldest.createdAt)) oldest = a;
    return oldest !== undefined && this.#byId.delete(oldest.id);
  }

  list(): KycApplication[] {
    return this.#newest(() => true);
  }

  #newest(keep: (a: KycApplication) => boolean): KycApplication[] {
    this.#sweep();
    return [...this.#byId.values()].filter(keep).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((a) => structuredClone(a));
  }

  #sweep(): void {
    const old = new Date(Date.now() - this.#ttl).toISOString();
    for (const [id, a] of this.#byId) if (a.createdAt < old) this.#byId.delete(id);
  }
}

/** An error from FaydaKyc's own API (`review`), with a stable code. */
export class FaydaKycError extends Error {
  constructor(
    readonly code: 'NOT_FOUND' | 'NOT_IN_REVIEW' | 'BAD_DECISION' | 'NO_STORE_LIST',
    message: string,
  ) {
    super(message);
    this.name = 'FaydaKycError';
  }
}

interface Settings {
  steps: KycStep[];
  consent: boolean;
  askFan: boolean;
  minAge: number | null;
  onUnknownAge: 'review' | 'reject' | 'accept';
  cardAttempts: number;
  onCardAttempts: 'review' | 'reject';
  maxFileSize: number;
  allowPdf: boolean;
  allowPayload: boolean;
  faceAttempts: number;
  onFaceAttempts: 'review' | 'reject';
  faceMatch: boolean;
  onMismatch: 'review' | 'reject' | 'retry';
  onWeakMatch: 'review' | 'accept' | 'retry' | 'reject';
  onUnusablePhoto: 'review' | 'accept' | 'reject';
  /** Null: `__Host-fayda_kyc` or `fayda_kyc`, by whether the cookie is Secure. */
  cookieName: string | null;
  cookiePath: string;
  cookieSecure: boolean | 'auto';
  ttl: number;
  perOwner: number;
  perCard: number;
  revealReasons: boolean;
  csrf: boolean;
  origins: ReadonlySet<string>;
  scans: number;
  faceTtl: number;
}

/**
 * The identity check: create one per process, mount it with an adapter (`faydaKycExpress`,
 * `faydaKycFastify`, `faydaKycRoute`, or `kyc.fetch`) where `<fayda-kyc>`'s `endpoint` points, and
 * act on `onDecision` or `applicationFor(req)`.
 */
export class FaydaKyc<R = unknown> {
  readonly #s: Settings;
  readonly #store: KycStore;
  readonly #verifier: FaydaVerifier | null;
  readonly #expect: KycCardOptions<R>['expect'];
  readonly #owner: FaydaKycOptions<R>['owner'];
  readonly #onDecision: FaydaKycOptions<R>['onDecision'];
  readonly #onEvent: FaydaKycOptions<R>['onEvent'];
  readonly #gateway: LivenessGateway<Ctx<R>> | null;
  /** What is kept for reviewers, and where; null when nothing is. */
  readonly #evidence: { store: KycEvidenceStore; cardPhotos: boolean; cardFace: boolean; faceVideo: boolean; maxFrames: number } | null;
  readonly #locks = new Map<string, Promise<void>>();
  /** The card's face, per application, for the face check only. */
  readonly #faces = new Map<string, { face: Uint8Array; expires: number }>();
  /** Which application each open face check belongs to: its attempt, when it started, the frames kept so far. */
  readonly #sessions = new Map<string, { app: string; expires: number; attempt: number; startedAt: number; frames: number }>();
  /** Events of the request being handled, sent to onEvent once the application is saved. */
  readonly #pending = new Map<string, KycEvent[]>();
  /** Applications with a card photo being checked: one at a time each. */
  readonly #cardBusy = new Set<string>();
  /** FAN to the applications it was verified on (when the store has no byCard), with the time. */
  readonly #cards = new Map<string, Map<string, number>>();
  #scanning = 0;
  #sweptAt = 0;

  constructor(options: FaydaKycOptions<R> = {}) {
    const o = known(options, 'options', [
      'card', 'liveness', 'faceMatch', 'consent', 'owner', 'cookie', 'store', 'ttlMs', 'maxApplicationsPerOwner', 'maxApplicationsPerCard', 'revealReasons',
      'csrf', 'allowedOrigins', 'maxConcurrentScans', 'faceTtlMs', 'onDecision', 'onEvent', 'evidence',
    ]);
    const cardOn = o['card'] !== false;
    const livenessOn = o['liveness'] !== false;
    if (!cardOn && !livenessOn) throw new FaydaUsageError('at least one of card and liveness must be on');
    if (!(cardOn && livenessOn) && o['faceMatch'] !== undefined && o['faceMatch'] !== false) {
      throw new FaydaUsageError('faceMatch needs both the card and the liveness step');
    }
    const card = cardOn
      ? known(o['card'], 'card', ['askFan', 'expect', 'minAge', 'onUnknownAge', 'maxAttempts', 'onAttemptsExhausted', 'maxFileSize', 'allowPdf', 'allowPayload', 'verify', 'verifier'])
      : {};
    const live = livenessOn ? known(o['liveness'], 'liveness', ['maxAttempts', 'onAttemptsExhausted', 'engine', 'engineOptions', 'engineKey', 'limits']) : {};
    const limits = known(live['limits'], 'liveness.limits', ['maxFrameBytes', 'maxFrames', 'maxSessions', 'sessionTtlMs', 'timeoutMs']);
    const faceMatchOn = cardOn && livenessOn && o['faceMatch'] !== false;
    const match = faceMatchOn ? known(o['faceMatch'], 'faceMatch', ['onMismatch', 'onWeakMatch', 'onUnusablePhoto']) : {};
    const cookie = known(o['cookie'], 'cookie', ['name', 'path', 'secure']);
    const bool = (name: string, v: unknown, dflt: boolean): boolean => {
      if (v === undefined) return dflt;
      if (typeof v !== 'boolean') throw new FaydaUsageError(`${name} must be a boolean`);
      return v;
    };
    const minAge = card['minAge'] ?? null;
    if (minAge !== null && (typeof minAge !== 'number' || !Number.isInteger(minAge) || minAge < 1 || minAge > 150)) throw new FaydaUsageError('card.minAge must be an integer from 1 to 150');
    const cookieName = cookie['name'] ?? null;
    if (cookieName !== null && (typeof cookieName !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(cookieName))) throw new FaydaUsageError('cookie.name must be 1 to 64 letters, digits, - or _');
    const cookiePath = cookie['path'] ?? '/';
    if (typeof cookiePath !== 'string' || !/^\/[\x21-\x3a\x3c-\x7e]*$/.test(cookiePath)) throw new FaydaUsageError('cookie.path must be a URL path starting with /');
    const cookieSecure = cookie['secure'] ?? 'auto';
    if (cookieSecure !== 'auto' && typeof cookieSecure !== 'boolean') throw new FaydaUsageError("cookie.secure must be true, false or 'auto'");
    if (cookieName?.startsWith('__Host-') === true && (cookieSecure !== true || cookiePath !== '/')) throw new FaydaUsageError('a __Host- cookie needs secure: true and path: /');
    const origins = o['allowedOrigins'] ?? [];
    if (!Array.isArray(origins) || origins.some((x) => typeof x !== 'string' || !/^https?:\/\/[^/\s]+$/.test(x))) {
      throw new FaydaUsageError('allowedOrigins must be origins such as https://app.example.com');
    }
    if (o['store'] !== undefined) {
      const st = o['store'] as Partial<KycStore> | null;
      if (st === null || typeof st !== 'object' || (['get', 'save', 'byOwner'] as const).some((m) => typeof st[m] !== 'function')) {
        throw new FaydaUsageError('store must have get, save and byOwner methods');
      }
    }
    const evidenceOn = o['evidence'] !== undefined && o['evidence'] !== false;
    const ev = evidenceOn ? known(o['evidence'], 'evidence', ['cardPhotos', 'cardFace', 'faceVideo', 'maxFramesPerCheck', 'store']) : {};
    if (ev['store'] !== undefined) {
      const st = ev['store'] as Partial<KycEvidenceStore> | null;
      if (st === null || typeof st !== 'object' || (['put', 'list', 'get', 'delete'] as const).some((m) => typeof st[m] !== 'function')) {
        throw new FaydaUsageError('evidence.store must have put, list, get and delete methods');
      }
    }
    const verifier = card['verifier'];
    if (verifier !== undefined && !(verifier instanceof FaydaVerifier)) throw new FaydaUsageError('card.verifier must be a FaydaVerifier from fayda-verify');
    if (card['verify'] !== undefined && !isRecord(card['verify'])) throw new FaydaUsageError('card.verify must be an object');

    this.#s = {
      steps: [...(cardOn ? (['card'] as const) : []), ...(livenessOn ? (['liveness'] as const) : [])],
      consent: bool('consent', o['consent'], true),
      askFan: bool('card.askFan', card['askFan'], false),
      minAge: minAge as number | null,
      onUnknownAge: oneOf('card.onUnknownAge', card['onUnknownAge'], ['review', 'reject', 'accept'], 'review'),
      cardAttempts: count('card.maxAttempts', card['maxAttempts'], 5),
      onCardAttempts: oneOf('card.onAttemptsExhausted', card['onAttemptsExhausted'], ['review', 'reject'], 'reject'),
      maxFileSize: count('card.maxFileSize', card['maxFileSize'], 10 * 1024 * 1024),
      allowPdf: bool('card.allowPdf', card['allowPdf'], false),
      allowPayload: bool('card.allowPayload', card['allowPayload'], false),
      faceAttempts: count('liveness.maxAttempts', live['maxAttempts'], 3),
      onFaceAttempts: oneOf('liveness.onAttemptsExhausted', live['onAttemptsExhausted'], ['review', 'reject'], 'review'),
      faceMatch: faceMatchOn,
      onMismatch: oneOf('faceMatch.onMismatch', match['onMismatch'], ['review', 'reject', 'retry'], 'review'),
      onWeakMatch: oneOf('faceMatch.onWeakMatch', match['onWeakMatch'], ['review', 'accept', 'retry', 'reject'], 'review'),
      onUnusablePhoto: oneOf('faceMatch.onUnusablePhoto', match['onUnusablePhoto'], ['review', 'accept', 'reject'], 'review'),
      cookieName: cookieName as string | null,
      cookiePath,
      cookieSecure: cookieSecure as boolean | 'auto',
      ttl: count('ttlMs', o['ttlMs'], 24 * 60 * 60 * 1000, 60_000),
      perOwner: count('maxApplicationsPerOwner', o['maxApplicationsPerOwner'], 3),
      perCard: count('maxApplicationsPerCard', o['maxApplicationsPerCard'], 3),
      revealReasons: bool('revealReasons', o['revealReasons'], false),
      csrf: bool('csrf', o['csrf'], true),
      origins: new Set(origins as string[]),
      scans: count('maxConcurrentScans', o['maxConcurrentScans'], 4),
      faceTtl: count('faceTtlMs', o['faceTtlMs'], 30 * 60 * 1000, 60_000),
    };
    this.#owner = fn('owner', o['owner']);
    this.#expect = fn('card.expect', card['expect']);
    this.#onDecision = fn('onDecision', o['onDecision']);
    this.#onEvent = fn('onEvent', o['onEvent']);
    this.#store = (o['store'] as KycStore | undefined) ?? new MemoryKycStore({ ttlMs: this.#s.ttl });
    this.#evidence = evidenceOn
      ? {
          store: (ev['store'] as KycEvidenceStore | undefined) ?? new MemoryKycEvidenceStore({ ttlMs: this.#s.ttl }),
          cardPhotos: bool('evidence.cardPhotos', ev['cardPhotos'], true) && cardOn,
          cardFace: bool('evidence.cardFace', ev['cardFace'], true) && cardOn,
          faceVideo: bool('evidence.faceVideo', ev['faceVideo'], true) && livenessOn,
          maxFrames: count('evidence.maxFramesPerCheck', ev['maxFramesPerCheck'], 600),
        }
      : null;
    const includeFace = faceMatchOn || this.#evidence?.cardFace === true;
    this.#verifier = !cardOn
      ? null
      : ((verifier as FaydaVerifier | undefined) ??
        new FaydaVerifier({ ...((card['verify'] as ScanOptions | undefined) ?? {}), includeFace, allowPdf: this.#s.allowPdf, maxInputBytes: this.#s.maxFileSize }));
    this.#gateway = livenessOn
      ? new LivenessGateway<Ctx<R>>({
          ...(limits as NonNullable<KycLivenessOptions['limits']>),
          ...(live['engine'] !== undefined ? { engine: live['engine'] as string | URL | LivenessEngineLike } : {}),
          ...(live['engineOptions'] !== undefined ? { engineOptions: live['engineOptions'] as Record<string, unknown> } : {}),
          ...(live['engineKey'] !== undefined ? { engineKey: live['engineKey'] as string } : {}),
          owner: (ctx) => ctx.owner,
          cardFace: (ctx) => ctx.face, // read once by the start route, never again: it may expire in between
          onStart: ({ session }, ctx) => this.#faceStarted(ctx, session),
          onVerdict: (verdict, ctx) => this.#faceChecked(ctx, verdict),
          revealOutcome: this.#s.revealReasons,
        })
      : null;
  }

  /** The steps an application goes through, in order. */
  get steps(): readonly KycStep[] {
    return this.#s.steps;
  }

  /** Loads the face engine now rather than at the first check. Call it when your server starts. */
  async warmUp(): Promise<void> {
    await this.#gateway?.warmUp();
  }

  /** Stops the face engine the check created. */
  async close(): Promise<void> {
    await this.#gateway?.close();
  }

  /** The largest body a request accepts; adapters stop reading beyond it. */
  limitFor(method: string, path: string): number {
    const route = kycRouteOf(method, path);
    if (route === 'card') return this.#s.maxFileSize + MULTIPART_OVERHEAD;
    if (route === 'frame') return this.#gateway?.maxFrameBytes ?? JSON_LIMIT;
    return JSON_LIMIT;
  }

  /** An application, by id. */
  async get(id: string): Promise<KycApplication | null> {
    return typeof id === 'string' && id !== '' ? await this.#store.get(id) : null;
  }

  /** Every application, newest first, optionally only those with a status (e.g. `review`). */
  async list(filter: { status?: KycStatus } = {}): Promise<KycApplication[]> {
    if (this.#store.list === undefined) throw new FaydaKycError('NO_STORE_LIST', 'the store has no list method');
    const all = await this.#store.list();
    return all.filter((a) => filter.status === undefined || a.status === filter.status);
  }

  /**
   * The latest application of the user behind a request (your `owner`, or the built-in cookie), or
   * null. Gate your own routes on it: `(await kyc.applicationFor(req))?.status === 'approved'`.
   */
  async applicationFor(req: R): Promise<KycApplication | null> {
    const owner = this.#owner !== undefined ? await this.#userOwner(req) : this.#cookieOwner(headersOf(req), secureOf(req));
    return owner === null ? null : this.#latest(owner);
  }

  /**
   * The evidence kept for an application (with `evidence` on), without bytes, in the order it was
   * kept; empty otherwise. For your reviewers only, behind your own authentication: these are photos
   * of the applicant and their card.
   */
  async evidence(id: string): Promise<KycEvidenceInfo[]> {
    if (this.#evidence === null || typeof id !== 'string' || id === '') return [];
    return (await this.#evidence.store.list(id)).filter((e) => e.application === id);
  }

  /** One piece of an application's evidence, with its bytes (a JPEG), or null. */
  async evidenceItem(id: string, item: string): Promise<KycEvidence | null> {
    if (this.#evidence === null || typeof id !== 'string' || typeof item !== 'string' || id === '' || item === '') return null;
    const found = await this.#evidence.store.get(id, item);
    return found !== null && found.application === id && found.id === item ? found : null;
  }

  /** Forgets an application's evidence, e.g. once it is decided and your retention period is over. */
  async forgetEvidence(id: string): Promise<void> {
    if (this.#evidence !== null && typeof id === 'string' && id !== '') await this.#evidence.store.delete(id);
  }

  /** A reviewer's decision on an application waiting for review. */
  async review(id: string, decision: { status: 'approved' | 'rejected'; note?: string | null; reviewer?: string | null }): Promise<KycApplication> {
    if (!isRecord(decision) || (decision.status !== 'approved' && decision.status !== 'rejected')) throw new FaydaKycError('BAD_DECISION', "status must be 'approved' or 'rejected'");
    return this.#locked(`a:${id}`, async () => {
      const app = await this.get(id);
      if (app === null) throw new FaydaKycError('NOT_FOUND', 'no such application');
      if (app.status !== 'review') throw new FaydaKycError('NOT_IN_REVIEW', 'only an application in review can be decided');
      const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim().slice(0, 1000) : null);
      this.#decide(app, decision.status, 'REVIEWED', 'reviewer', text(decision.reviewer), text(decision.note));
      await this.#save(app, null, true);
      return app;
    });
  }

  /** Answers one request. Bad input gets a 4xx; a failing engine 502/503. */
  async handle(request: KycRequest, req: R): Promise<KycReply> {
    const route = kycRouteOf(request.method, request.path);
    if (route === null) return refuse(404, 'NOT_FOUND');
    if (route !== 'config' && this.#s.csrf && this.#crossSite(request)) return refuse(403, 'CROSS_SITE');
    if (request.tooLarge === true) return refuse(413, 'TOO_LARGE');
    this.#sweep();
    switch (route) {
      case 'config':
        return reply(200, this.#config());
      case 'application':
        return request.method === 'GET' ? this.#read(request, req) : this.#create(request, req);
      case 'card':
        return this.#card(request, req);
      default:
        return this.#face(route, request, req);
    }
  }

  /**
   * The routes as a web-standard handler: for Next.js, Hono and other fetch-style servers on Node.js.
   * The request is what `owner()` and the hooks receive.
   */
  fetch = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const limit = this.limitFor(request.method, url.pathname);
    const headers: Record<string, string> = {};
    request.headers.forEach((v, k) => {
      headers[k] = v;
    });
    let body: Uint8Array | null = null;
    let tooLarge = false;
    if (kycRouteOf(request.method, url.pathname) !== null && request.method === 'POST') {
      const read = await readLimited(request, limit);
      body = read.body;
      tooLarge = read.tooLarge;
    }
    const out = await this.handle({ method: request.method, path: url.pathname, headers, body, tooLarge, secure: url.protocol === 'https:' }, request as unknown as R);
    return new Response(JSON.stringify(out.body), { status: out.status, headers: out.headers });
  };

  // ---- routes ----------------------------------------------------------------------------------

  #config(): Record<string, unknown> {
    const s = this.#s;
    return {
      steps: s.steps,
      consent: s.consent,
      askFan: s.steps.includes('card') && s.askFan,
      faceMatch: s.faceMatch,
      card: s.steps.includes('card') ? { maxAttempts: s.cardAttempts, maxFileSize: s.maxFileSize, allowPdf: s.allowPdf } : null,
      liveness: s.steps.includes('liveness') ? { maxAttempts: s.faceAttempts } : null,
    };
  }

  async #read(request: KycRequest, req: R): Promise<KycReply> {
    const owner = await this.#ownerOf(request, req);
    if ('refused' in owner) return owner.refused;
    const latest = owner.key === null ? null : await this.#latest(owner.key);
    const app = latest === null ? null : await this.#settleStale(latest, req);
    return reply(200, { application: app === null ? null : this.#view(app) });
  }

  async #create(request: KycRequest, req: R): Promise<KycReply> {
    const body = parseJson(request.body);
    if (body === null) return refuse(400, 'BAD_JSON');
    const errors: Record<string, string> = {};
    if (this.#s.consent && body['consent'] !== true) errors['consent'] = 'CONSENT_REQUIRED';
    let typed: string | null = null;
    if (this.#s.askFan && this.#s.steps.includes('card')) {
      typed = typeof body['fan'] === 'string' ? body['fan'].replace(/[\s-]/g, '') : '';
      if (!FAN.test(typed)) errors['fan'] = 'FAN_INVALID';
    }
    if (Object.keys(errors).length > 0) return reply(422, { error: 'INVALID', errors });
    const owner = await this.#ownerOf(request, req);
    if ('refused' in owner) return owner.refused;
    const given = this.#s.steps.includes('card') ? await this.#expect?.(req) : undefined;
    const fanKnown = typeof given?.fan === 'string' && given.fan !== '' ? given.fan.replace(/[\s-]/g, '') : null;
    if (fanKnown !== null && typed !== null && fanKnown !== typed) return reply(422, { error: 'INVALID', errors: { fan: 'FAN_MISMATCH' } });
    const gender = given?.gender === 'M' || given?.gender === 'F' ? given.gender : null;
    const create = async (): Promise<KycReply> => {
      const mine = owner.key === null ? [] : await this.#store.byOwner(owner.key);
      const latest = mine[0] === undefined ? undefined : await this.#settleStale(mine[0], req);
      if (latest !== undefined && latest.status === 'in-progress') return reply(409, { error: 'IN_PROGRESS', application: this.#view(latest) });
      if (mine.length >= this.#s.perOwner) return refuse(429, 'TOO_MANY_APPLICATIONS');
      const at = now();
      const app: KycApplication = {
        id: `kyc_${randomBytes(15).toString('base64url')}`,
        owner: owner.key ?? '',
        createdAt: at,
        updatedAt: at,
        status: 'in-progress',
        step: this.#s.steps[0] as KycStep,
        steps: [...this.#s.steps],
        consentAt: this.#s.consent ? at : null,
        expected: { fan: fanKnown ?? typed, gender },
        person: null,
        card: { attempts: [], lastError: null, verifiedAt: null, photoUsable: null },
        liveness: { attempts: [], lastError: null },
        flags: [],
        decision: null,
        events: [],
      };
      const cookie = this.#renew(app, request); // a new cookie, whatever the browser sent: one planted beforehand owns nothing
      this.#event(app, 'application.created', { steps: app.steps.join(',') });
      try {
        await this.#save(app, req, false);
      } catch (err) {
        if (isRecord(err) && err['code'] === 'STORE_FULL') return refuse(503, 'BUSY', { 'retry-after': '60' });
        throw err;
      }
      return reply(201, { application: this.#view(app) }, cookie);
    };
    return owner.key === null ? create() : this.#locked(`o:${owner.key}`, create);
  }

  async #card(request: KycRequest, req: R): Promise<KycReply> {
    const owner = await this.#ownerOf(request, req);
    if ('refused' in owner) return owner.refused;
    const first = owner.key === null ? null : await this.#latest(owner.key);
    if (first === null) return refuse(409, 'NO_APPLICATION');
    if (first.step !== 'card') return reply(409, { error: 'WRONG_STEP', application: this.#view(first) });
    const type = request.headers['content-type'] ?? '';
    if (!(request.body instanceof Uint8Array) || !/^multipart\/form-data;/i.test(type)) return refuse(400, 'NO_CARD');
    // One photo at a time per application, and a few at a time in all: reading and decoding are the
    // costly parts. Both are checked and taken before anything is awaited, so concurrent requests
    // cannot slip past.
    if (this.#cardBusy.has(first.id)) return refuse(409, 'CARD_IN_PROGRESS');
    if (this.#scanning >= this.#s.scans) return refuse(503, 'BUSY', { 'retry-after': '2' });
    this.#cardBusy.add(first.id);
    this.#scanning++;
    try {
      const upload = await readCardUpload(request.body, type, this.#s.maxFileSize, this.#s.allowPayload);
      if (upload === 'too-large') return refuse(413, 'TOO_LARGE');
      if (upload === null) return refuse(400, 'NO_CARD');
      if (upload.file !== null) {
        const kind = fileKind(upload.file);
        if (kind === null || (kind === 'pdf' && !this.#s.allowPdf)) return refuse(415, 'UNSUPPORTED_TYPE');
      }
      return await this.#locked(`a:${first.id}`, async () => {
        const app = await this.#store.get(first.id); // as it is now: another request may have moved it on
        if (app === null) return refuse(409, 'NO_APPLICATION');
        if (app.step !== 'card') return reply(409, { error: 'WRONG_STEP', application: this.#view(app) });
        const verifier = this.#verifier as FaydaVerifier;
        const result = upload.file !== null ? await verifier.scan(upload.file) : verifier.verify(upload.payload as string);
        const fan = result.error === null && result.signature.signatureValid === true ? result.fields.fan : null;
        this.#cardChecked(app, result, fan === null ? [] : await this.#othersWithCard(fan, app.id));
        const verified = app.card.attempts.at(-1)?.ok === true;
        await this.#keepCard(app, upload.file, verified ? result.face?.bytes : undefined);
        await this.#save(app, req, false);
        if (verified && fan !== null) this.#indexCard(fan, app.id);
        return reply(verified ? 200 : 422, { application: this.#view(app) });
      });
    } finally {
      this.#scanning--;
      this.#cardBusy.delete(first.id);
    }
  }

  async #face(step: 'start' | 'frame' | 'finish', request: KycRequest, req: R): Promise<KycReply> {
    const gateway = this.#gateway;
    if (gateway === null) return refuse(404, 'NOT_FOUND');
    const owner = await this.#ownerOf(request, req);
    if ('refused' in owner) return owner.refused;
    if (owner.key === null) return refuse(step === 'start' ? 409 : 410, step === 'start' ? 'NO_APPLICATION' : 'NO_SESSION');
    const key = owner.key;
    const call = { step, body: request.body, contentType: request.headers['content-type'] ?? null, session: request.headers[LIVENESS_SESSION_HEADER] ?? null };
    const answer = (out: { status: number; body: Readonly<Record<string, unknown>> }): KycReply => reply(out.status, { ...out.body });
    if (step === 'frame') {
      const out = await gateway.handle(call, { owner: key, app: null, req });
      if (out.status === 200 && call.session !== null) this.#keepFrame(call.session, request.body, out.body);
      return answer(out);
    }
    if (step === 'start') {
      const first = await this.#latest(key);
      if (first === null) return refuse(409, 'NO_APPLICATION');
      return this.#locked(`a:${first.id}`, async () => {
        const app = await this.#store.get(first.id);
        if (app === null) return refuse(409, 'NO_APPLICATION');
        if (app.step !== 'liveness') return reply(409, { error: 'WRONG_STEP', application: this.#view(app) });
        // One face check at a time: one still open is abandoned (it counts). With every check used,
        // the application is decided rather than left waiting.
        if (this.#settle(app, true)) {
          await this.#save(app, req, false);
          if (app.step !== 'liveness') return reply(409, { error: 'WRONG_STEP', application: this.#view(app) });
        }
        if (app.liveness.attempts.length >= this.#s.faceAttempts) return refuse(429, 'NO_ATTEMPTS_LEFT');
        // The card's face, read once: what the gateway compares with is exactly what was checked here.
        const face = this.#s.faceMatch && app.card.photoUsable === true ? this.#faceOf(app.id) : undefined;
        if (this.#s.faceMatch && app.card.photoUsable === true && face === undefined) {
          // The card's face was let go (faceTtlMs): the same card is asked for again, never skipped.
          app.step = 'card';
          this.#dropSessions(app.id);
          this.#event(app, 'card.face_expired');
          await this.#save(app, req, false);
          return reply(409, { error: 'CARD_AGAIN', application: this.#view(app) });
        }
        const out = await gateway.handle(call, { owner: key, app, req, ...(face !== undefined ? { face } : {}) });
        if (out.status === 200) await this.#save(app, req, false);
        return answer(out);
      });
    }
    // finish: under the lock of the application the check was started for.
    const body = parseJson(request.body);
    const session = call.session ?? (typeof body?.['session'] === 'string' ? body['session'] : null);
    const open = session === null ? undefined : this.#sessions.get(session);
    if (open === undefined) return refuse(410, 'NO_SESSION');
    return this.#locked(`a:${open.app}`, async () => {
      const app = await this.#store.get(open.app);
      const out = await gateway.handle(call, { owner: key, app, req });
      if (out.status === 200 && session !== null) {
        this.#sessions.delete(session);
        gateway.take(session, key); // acted on here: nothing else may take it
        if (app !== null) await this.#save(app, req, false);
      }
      return answer(out);
    });
  }

  // ---- the policy ------------------------------------------------------------------------------

  #cardChecked(app: KycApplication, result: FaydaResult, others: readonly KycApplication[]): void {
    const s = this.#s;
    const f = result.fields;
    let code: KycCardCode | null = null;
    if (result.error !== null) code = result.error.code === 'NOT_FAYDA' ? 'NOT_FAYDA' : 'CARD_UNREADABLE';
    else if (result.signature.signatureValid !== true) code = 'CARD_NOT_GENUINE';
    else if (result.validity.temporallyValid === false) code = 'CARD_EXPIRED';
    else if (app.expected.fan !== null && f.fan !== app.expected.fan) code = 'FAN_MISMATCH';
    else if (app.person !== null && f.fan !== app.person.fan) code = 'FAN_MISMATCH'; // scanned again: the same card only
    else if (app.expected.gender !== null && f.gender !== app.expected.gender) code = 'GENDER_MISMATCH';
    const age = s.minAge === null || f.dateOfBirth === null ? null : reachedAge(f.dateOfBirth, s.minAge, new Date());
    if (code === null && age === false) code = 'UNDER_AGE';
    const n = app.card.attempts.length + 1;
    app.card.attempts.push({ n, at: now(), ok: code === null, code, keyLabel: code === null ? (result.signature.keyLabel ?? null) : null });
    this.#event(app, 'card.checked', { attempt: n, ok: code === null, code });
    if (code === 'UNDER_AGE') return this.#decide(app, 'rejected', 'UNDER_AGE');
    if (code !== null) {
      app.card.lastError = code;
      if (n >= s.cardAttempts) this.#decide(app, s.onCardAttempts === 'review' ? 'review' : 'rejected', 'CARD_ATTEMPTS');
      return;
    }
    app.card.lastError = null;
    app.card.verifiedAt = now();
    app.person = { fullName: f.fullName, gender: f.gender, dateOfBirth: f.dateOfBirth, fan: f.fan };
    this.#dropSessions(app.id); // checks started against an earlier scan count no more
    // One card tried again and again (fresh cookies cost nothing): capped, and never approved automatically.
    if (others.length >= s.perCard) return this.#decide(app, 'rejected', 'CARD_LIMIT');
    if (others.some((o) => o.owner !== app.owner || o.status === 'review' || o.status === 'rejected')) this.#flag(app, 'CARD_REUSED');
    if (s.minAge !== null && age === null) {
      if (s.onUnknownAge === 'reject') return this.#decide(app, 'rejected', 'AGE_UNKNOWN');
      if (s.onUnknownAge === 'review') this.#flag(app, 'AGE_UNKNOWN');
    }
    if (s.faceMatch) {
      const face = result.face?.bytes;
      app.card.photoUsable = face !== undefined && face.length > 0;
      if (app.card.photoUsable) {
        this.#faces.set(app.id, { face: Uint8Array.from(face as Uint8Array), expires: Date.now() + s.faceTtl });
      } else {
        this.#event(app, 'card.no_photo');
        if (s.onUnusablePhoto === 'reject') return this.#decide(app, 'rejected', 'CARD_PHOTO_UNUSABLE');
        if (s.onUnusablePhoto === 'review') this.#flag(app, 'CARD_PHOTO_UNUSABLE'); // liveness only, then a person looks
      }
    }
    if (s.steps.includes('liveness')) {
      app.step = 'liveness';
      this.#event(app, 'step.liveness');
    } else {
      this.#pass(app);
    }
  }

  /** A face check started: its session is on the record before the browser hears of it, with the card it is compared with. */
  #faceStarted(ctx: Ctx<R>, session: string): void {
    const app = ctx.app;
    if (app === null) throw new Error('a face check started without its application');
    const n = app.liveness.attempts.length + 1;
    app.liveness.attempts.push({ n, session, cardAttempt: currentCard(app), startedAt: now(), finishedAt: null, result: 'started' });
    this.#sessions.set(session, { app: app.id, expires: Date.now() + CHECK_MAX_MS, attempt: n, startedAt: Date.now(), frames: 0 });
    this.#event(app, 'liveness.started', { attempt: n, session });
  }

  // ---- evidence for reviewers (with `evidence` on) ---------------------------------------------

  /**
   * Keeps the latest card photo, re-encoded, and the verified card's QR photo. A photo that cannot be
   * re-encoded, or a store that fails, leaves an `evidence.not_kept` event instead.
   */
  async #keepCard(app: KycApplication, file: Uint8Array | null, face: Uint8Array | undefined): Promise<void> {
    const ev = this.#evidence;
    const attempt = app.card.attempts.at(-1)?.n;
    if (ev === null || attempt === undefined) return;
    const keep = async (kind: 'card-photo' | 'card-face', make: () => Promise<Uint8Array>): Promise<void> => {
      try {
        const bytes = await make();
        const id = `card-${attempt}-${kind === 'card-photo' ? 'photo' : 'face'}`;
        await ev.store.put({ id, application: app.id, kind, attempt, session: null, index: null, offsetMs: null, at: now(), contentType: 'image/jpeg', size: bytes.length, view: null, bytes });
      } catch {
        this.#event(app, 'evidence.not_kept', { kind, attempt });
      }
    };
    if (ev.cardPhotos && file !== null && fileKind(file) === 'image') await keep('card-photo', () => photoAsJpeg(file));
    if (ev.cardFace && face !== undefined && face.length > 0) await keep('card-face', () => faceAsJpeg(face));
  }

  /** Keeps a frame the face check accepted, with its time in the check and what the check was asking for. Never holds the check up. */
  #keepFrame(session: string, body: unknown, shown: Readonly<Record<string, unknown>>): void {
    const ev = this.#evidence;
    const open = this.#sessions.get(session);
    if (ev === null || !ev.faceVideo || open === undefined || !(body instanceof Uint8Array) || open.frames >= ev.maxFrames) return;
    const index = open.frames++;
    const item: KycEvidence = {
      id: `face-${open.attempt}-${String(index).padStart(4, '0')}`,
      application: open.app,
      kind: 'face-frame',
      attempt: open.attempt,
      session,
      index,
      offsetMs: Date.now() - open.startedAt,
      at: now(),
      contentType: 'image/jpeg',
      size: body.length,
      view: frameView(shown),
      bytes: body,
    };
    try {
      const put = ev.store.put(item);
      if (put instanceof Promise) put.catch(() => undefined); // a store that fails loses this frame, never the check
    } catch {
      // as above
    }
  }

  /** The verdict of a face check, before the browser hears anything: recorded first, then acted on. */
  #faceChecked(ctx: Ctx<R>, v: LivenessVerdict): void {
    const app = ctx.app;
    if (app === null) return;
    let attempt = app.liveness.attempts.find((a) => a.session === v.session);
    if (attempt === undefined) {
      attempt = { n: app.liveness.attempts.length + 1, session: v.session, cardAttempt: -1, startedAt: now(), finishedAt: null, result: 'started' };
      app.liveness.attempts.push(attempt);
    }
    if (attempt.result === 'abandoned') {
      this.#event(app, 'liveness.checked', { attempt: attempt.n, session: v.session, counts: false }); // closed already: too late to count
      return;
    }
    const s = this.#s;
    // With face match on and a usable card photo, a check that was not compared with it proves nothing.
    const uncompared = s.faceMatch && app.card.photoUsable === true && !v.cardSupplied;
    const result: KycFaceResult = !v.live
      ? 'not-live'
      : uncompared
        ? 'not-confirmed'
        : v.reason === 'NO_FACE_IN_CARD' || (v.cardSupplied && v.match === null) || v.match?.reliable === false
          ? 'card-photo-unusable' // the photo cannot settle it, whatever the score said
          : v.passed
            ? 'passed'
            : v.match?.level === 'weak'
              ? 'weak-match'
              : v.match?.level === 'none'
                ? 'mismatch'
                : 'not-confirmed';
    Object.assign(attempt, {
      finishedAt: now(),
      result,
      live: v.live,
      match: v.match,
      reason: v.reason,
      failedChecks: [...v.failedChecks],
      challenges: [...v.challenges],
      durationMs: v.durationMs,
    });
    // A check counts only for the card it was compared with, while the application is at the face step.
    const counts = app.step === 'liveness' && attempt.cardAttempt === currentCard(app);
    this.#event(app, 'liveness.checked', { attempt: attempt.n, session: v.session, result, match: v.match?.level ?? null, counts });
    if (!counts) return; // recorded, nothing more
    if (result === 'passed') return this.#pass(app);
    if (result === 'mismatch') return this.#act(app, s.onMismatch, 'FACE_MISMATCH');
    if (result === 'weak-match') return this.#act(app, s.onWeakMatch, 'WEAK_FACE_MATCH');
    if (result === 'card-photo-unusable') return this.#act(app, s.onUnusablePhoto, 'CARD_PHOTO_UNUSABLE');
    app.liveness.lastError = result === 'not-live' ? (v.reason ?? 'NOT_CONFIRMED') : 'NOT_CONFIRMED';
    if (app.liveness.attempts.length >= s.faceAttempts) this.#decide(app, s.onFaceAttempts === 'reject' ? 'rejected' : 'review', 'LIVENESS_ATTEMPTS');
  }

  /**
   * Closes face checks that cannot be running any more (`all`: every open one, as a new one starts),
   * and decides an application whose checks are all used up. Returns whether it changed.
   */
  #settle(app: KycApplication, all: boolean): boolean {
    if (app.step !== 'liveness') return false;
    let changed = false;
    const t = Date.now();
    for (const a of app.liveness.attempts) {
      if (a.result !== 'started' || (!all && t - Date.parse(a.startedAt) < CHECK_MAX_MS)) continue;
      a.result = 'abandoned';
      a.finishedAt = now();
      this.#sessions.delete(a.session);
      this.#event(app, 'liveness.abandoned', { attempt: a.n, session: a.session });
      changed = true;
    }
    if (app.liveness.attempts.length >= this.#s.faceAttempts && !app.liveness.attempts.some((a) => a.result === 'started')) {
      this.#decide(app, this.#s.onFaceAttempts === 'reject' ? 'rejected' : 'review', 'LIVENESS_ATTEMPTS');
      changed = true;
    }
    return changed;
  }

  /** An application as it stands, its face checks left behind settled (and saved) first. */
  async #settleStale(app: KycApplication, req: R): Promise<KycApplication> {
    const stale = app.step === 'liveness' && app.liveness.attempts.some((a) => a.result === 'started' && Date.now() - Date.parse(a.startedAt) >= CHECK_MAX_MS);
    if (!stale) return app;
    return this.#locked(`a:${app.id}`, async () => {
      const now_ = (await this.#store.get(app.id)) ?? app;
      if (this.#settle(now_, false)) await this.#save(now_, req, false);
      return now_;
    });
  }

  #act(app: KycApplication, action: 'review' | 'reject' | 'retry' | 'accept', code: KycDecisionCode): void {
    if (action === 'review') return this.#decide(app, 'review', code);
    if (action === 'reject') return this.#decide(app, 'rejected', code);
    if (action === 'accept') return this.#pass(app);
    // Another try. The applicant is not told the face did not match: only that the check did not
    // complete. When the tries run out, the decision reads as for any other check that failed; the
    // reviewer finds the mismatch in the flags and the attempts.
    app.liveness.lastError = 'NOT_CONFIRMED';
    if (app.liveness.attempts.length >= this.#s.faceAttempts) {
      this.#flag(app, code);
      this.#decide(app, this.#s.onFaceAttempts === 'reject' ? 'rejected' : 'review', 'LIVENESS_ATTEMPTS');
    }
  }

  /** Every step passed: approved, unless something was flagged for a person to look at. */
  #pass(app: KycApplication): void {
    const flag = app.flags[0];
    if (flag !== undefined) this.#decide(app, 'review', flag);
    else this.#decide(app, 'approved', 'APPROVED');
  }

  #flag(app: KycApplication, code: KycDecisionCode): void {
    if (!app.flags.includes(code)) app.flags.push(code);
    this.#event(app, 'flagged', { code });
  }

  #decide(app: KycApplication, status: KycDecision['status'], code: KycDecisionCode, by: KycDecision['by'] = 'system', reviewer: string | null = null, note: string | null = null): void {
    app.step = 'done';
    app.status = status;
    app.decision = { status, code, at: now(), by, reviewer, note };
    app.card.lastError = null;
    app.liveness.lastError = null;
    this.#faces.delete(app.id); // the card's face is needed no longer
    this.#event(app, `decision.${status}`, { code, by });
  }

  #event(app: KycApplication, type: string, detail: Record<string, unknown> = {}): void {
    const ev: KycEvent = { at: now(), type, ...detail };
    app.events.push(ev);
    const list = this.#pending.get(app.id) ?? [];
    list.push(ev);
    this.#pending.set(app.id, list);
  }

  /** Saves an application, then tells the hooks what happened to it. */
  async #save(app: KycApplication, req: R | null, reviewed: boolean): Promise<void> {
    const events = this.#pending.get(app.id) ?? [];
    this.#pending.delete(app.id);
    app.updatedAt = now();
    await this.#store.save(app);
    if (this.#onEvent !== undefined) for (const ev of events) await this.#onEvent(ev, app);
    if (this.#onDecision !== undefined && events.some((e) => e.type.startsWith('decision.'))) await this.#onDecision(app, reviewed ? null : req);
  }

  #view(app: KycApplication): KycApplicantView {
    const s = this.#s;
    const d = app.decision;
    return {
      id: app.id,
      status: app.status,
      step: app.step,
      steps: app.steps,
      card: app.steps.includes('card') ? { attemptsLeft: Math.max(0, s.cardAttempts - app.card.attempts.length), error: app.card.lastError } : null,
      liveness: app.steps.includes('liveness') ? { attemptsLeft: Math.max(0, s.faceAttempts - app.liveness.attempts.length), error: app.liveness.lastError } : null,
      // Never why an application went to review (that would say what the checks found), only a rejection the applicant can act on.
      decision: d === null ? null : { status: d.status, reason: s.revealReasons || (d.status === 'rejected' && PUBLIC_REASONS.has(d.code)) ? d.code : null },
    };
  }

  // ---- who is asking ---------------------------------------------------------------------------

  async #ownerOf(request: KycRequest, req: R): Promise<{ key: string | null } | { refused: KycReply }> {
    if (this.#owner !== undefined) {
      const key = await this.#userOwner(req);
      return key === null ? { refused: refuse(401, 'UNAUTHENTICATED') } : { key };
    }
    return { key: this.#cookieOwner(request.headers, requestSecure(request)) };
  }

  /**
   * With the built-in cookie: gives a new application a new cookie, whatever the browser sent, and
   * returns its Set-Cookie header. A cookie known before (planted by someone else) owns nothing this
   * browser does next. With your `owner()`, nothing to do.
   */
  #renew(app: KycApplication, request: KycRequest): Record<string, string> {
    if (this.#owner !== undefined) return {};
    const value = randomBytes(24).toString('base64url');
    (app as { owner: string }).owner = ownerKey(value);
    const secure = this.#secure(requestSecure(request));
    return { 'set-cookie': `${this.#cookieName(secure)}=${value}; Path=${this.#s.cookiePath}; Max-Age=${Math.floor(this.#s.ttl / 1000)}; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}` };
  }

  #secure(requestSecure: boolean): boolean {
    return this.#s.cookieSecure === 'auto' ? requestSecure : this.#s.cookieSecure;
  }

  #cookieName(secure: boolean): string {
    return this.#s.cookieName ?? (secure && this.#s.cookiePath === '/' ? '__Host-fayda_kyc' : 'fayda_kyc');
  }

  async #userOwner(req: R): Promise<string | null> {
    const id = await (this.#owner as NonNullable<FaydaKycOptions<R>['owner']>)(req);
    if (typeof id !== 'string' || id === '') return null;
    if (id.length > 256) throw new FaydaUsageError('owner() must return at most 256 characters');
    return `u:${id}`;
  }

  #cookieOwner(headers: Readonly<Record<string, string | undefined>>, requestSecure: boolean): string | null {
    const value = cookieValue(headers['cookie'], this.#cookieName(this.#secure(requestSecure)));
    return value !== null && COOKIE_VALUE.test(value) ? ownerKey(value) : null;
  }

  /** Whether a request comes from another site's page (CSRF), and must be refused. */
  #crossSite(request: KycRequest): boolean {
    const h = request.headers;
    if (request.method === 'POST' && h[KYC_HEADER] !== '1') return true;
    const origin = h['origin'];
    if (origin !== undefined && this.#s.origins.has(origin)) return false;
    const site = h['sec-fetch-site'];
    if (site !== undefined) return site !== 'same-origin' && !(site === 'none' && request.method === 'GET');
    if (origin === undefined) return false; // no browser said where it came from: not a browser, not a CSRF
    let host: string;
    try {
      host = new URL(origin).host;
    } catch {
      return true; // "null" and other opaque origins
    }
    return host !== h['host'] && host !== h['x-forwarded-host'];
  }

  async #latest(owner: string): Promise<KycApplication | null> {
    const mine = await this.#store.byOwner(owner);
    return mine[0] ?? null;
  }

  #faceOf(id: string): Uint8Array | undefined {
    const f = this.#faces.get(id);
    return f !== undefined && f.expires >= Date.now() ? f.face : undefined;
  }

  /** Forgets the open face checks of an application: they can no longer be finished. */
  #dropSessions(id: string): void {
    for (const [k, v] of this.#sessions) if (v.app === id) this.#sessions.delete(k);
  }

  /** The other applications, within `ttlMs`, on which a card with this FAN was verified. */
  async #othersWithCard(fan: string, id: string): Promise<KycApplication[]> {
    let apps: readonly KycApplication[];
    if (this.#store.byCard !== undefined) {
      apps = await this.#store.byCard(fan);
    } else {
      const ids = [...(this.#cards.get(fan)?.keys() ?? [])];
      apps = (await Promise.all(ids.map((i) => this.#store.get(i)))).filter((a): a is KycApplication => a !== null);
    }
    const since = new Date(Date.now() - this.#s.ttl).toISOString();
    return apps.filter((a) => a.id !== id && a.createdAt >= since && a.card.verifiedAt !== null && a.person?.fan === fan);
  }

  #indexCard(fan: string, id: string): void {
    if (this.#store.byCard !== undefined) return;
    const ids = this.#cards.get(fan) ?? new Map<string, number>();
    ids.set(id, Date.now());
    this.#cards.set(fan, ids);
  }

  /** Lets go of what has expired: card faces, open face checks, the card index. At most once a second. */
  #sweep(): void {
    const t = Date.now();
    if (t - this.#sweptAt < 1000) return;
    this.#sweptAt = t;
    for (const [k, v] of this.#faces) if (v.expires < t) this.#faces.delete(k);
    for (const [k, v] of this.#sessions) if (v.expires < t) this.#sessions.delete(k);
    for (const [fan, ids] of this.#cards) {
      for (const [id, at] of ids) if (at < t - this.#s.ttl) ids.delete(id);
      if (ids.size === 0) this.#cards.delete(fan);
    }
  }

  /** Runs `f` after every earlier call with the same key has finished. */
  async #locked<T>(key: string, f: () => Promise<T>): Promise<T> {
    const before = this.#locks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>((r) => {
      release = r;
    });
    const tail = before.then(() => mine);
    this.#locks.set(key, tail);
    await before;
    try {
      return await f();
    } finally {
      release();
      if (this.#locks.get(key) === tail) this.#locks.delete(key);
    }
  }
}

/** The stored owner for a cookie: its hash, so the store never holds a usable session token. */
const ownerKey = (cookie: string): string => `c:${createHash('sha256').update(cookie).digest('base64url')}`;

/** The cookie's value; null when it is absent, or sent more than once (one may have been planted). */
function cookieValue(header: string | undefined, name: string): string | null {
  if (header === undefined) return null;
  let found: string | null = null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0 || part.slice(0, eq).trim() !== name) continue;
    if (found !== null) return null;
    found = part.slice(eq + 1).trim();
  }
  return found;
}

/** The card attempt (`n`) that verified the application's current card, or null. */
function currentCard(app: KycApplication): number | null {
  if (app.card.verifiedAt === null) return null;
  for (let i = app.card.attempts.length - 1; i >= 0; i--) if (app.card.attempts[i]?.ok === true) return app.card.attempts[i]?.n ?? null;
  return null;
}

/**
 * Whether the browser reached the site over HTTPS: the connection, or a proxy that terminated TLS
 * (`X-Forwarded-Proto`). Trusting that header here only ever makes the cookie stricter (Secure,
 * __Host-): a client that forges it over plain HTTP only stops its own cookie from working.
 */
/** What the face check showed when a frame arrived (the gateway's public view): kept with the frame. */
function frameView(v: Readonly<Record<string, unknown>>): KycFrameView | null {
  if (typeof v['state'] !== 'string') return null;
  const num = (x: unknown): number => (typeof x === 'number' && Number.isFinite(x) ? x : 0);
  const text = (x: unknown): string | null => (typeof x === 'string' ? x : null);
  return { state: v['state'], step: num(v['step']), total: num(v['total']), challenge: text(v['challenge']), hint: text(v['hint']) };
}

function requestSecure(request: KycRequest): boolean {
  return request.secure === true || /^https\b/i.test(request.headers['x-forwarded-proto'] ?? '');
}

/** The same, for a framework's request (Express, Fastify, Node, or a web Request). */
function secureOf(req: unknown): boolean {
  if (typeof Request !== 'undefined' && req instanceof Request) return req.url.startsWith('https:') || /^https\b/i.test(req.headers.get('x-forwarded-proto') ?? '');
  if (!isRecord(req)) return false;
  if (req['secure'] === true || req['protocol'] === 'https' || /^https\b/i.test(headersOf(req)['x-forwarded-proto'] ?? '')) return true;
  const socket = req['socket'] ?? (isRecord(req['raw']) ? req['raw']['socket'] : undefined);
  return isRecord(socket) && socket['encrypted'] === true;
}

function parseJson(body: Uint8Array | object | null): Record<string, unknown> | null {
  if (body instanceof Uint8Array) {
    if (body.length > JSON_LIMIT) return null;
    try {
      const v: unknown = JSON.parse(new TextDecoder().decode(body));
      return isRecord(v) ? v : null;
    } catch {
      return null;
    }
  }
  return isRecord(body) ? body : null;
}

/**
 * The card photo (field `card`) or, when allowed, the QR text (field `payload`) of a multipart body.
 * Streamed through busboy with tight limits: one file, one field, two parts. A body of thousands of
 * tiny parts costs a scan for boundaries, not thousands of objects.
 */
function readCardUpload(body: Uint8Array, type: string, maxFileSize: number, allowPayload: boolean): Promise<{ file: Uint8Array | null; payload: string | null } | null | 'too-large'> {
  return new Promise((resolve) => {
    let bb: Busboy.Busboy;
    try {
      bb = Busboy({ headers: { 'content-type': type }, limits: { files: 1, fields: allowPayload ? 1 : 0, parts: 2, fileSize: maxFileSize, fieldSize: JSON_LIMIT, headerPairs: 8 } });
    } catch {
      resolve(null);
      return;
    }
    let file: Uint8Array | null = null;
    let payload: string | null = null;
    let tooLarge = false;
    bb.on('file', (name, stream) => {
      if (name !== 'card' || file !== null) {
        stream.resume();
        return;
      }
      const chunks: Buffer[] = [];
      stream.on('data', (c: Buffer) => chunks.push(c));
      stream.on('limit', () => {
        tooLarge = true;
      });
      stream.on('end', () => {
        if (!tooLarge) file = new Uint8Array(Buffer.concat(chunks));
      });
    });
    bb.on('field', (name, value, info) => {
      if (allowPayload && name === 'payload' && !info.valueTruncated && value.length > 0) payload = value;
    });
    bb.on('close', () => resolve(tooLarge ? 'too-large' : file !== null ? { file, payload: null } : payload !== null ? { file: null, payload } : null));
    bb.on('error', () => resolve(null));
    bb.end(Buffer.from(body.buffer, body.byteOffset, body.byteLength));
  });
}

/** A web Request's body, up to `limit` bytes. */
async function readLimited(request: Request, limit: number): Promise<{ body: Uint8Array | null; tooLarge: boolean }> {
  if (Number(request.headers.get('content-length') ?? '0') > limit) return { body: null, tooLarge: true };
  if (request.body === null) return { body: new Uint8Array(0), tooLarge: false };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      return { body: null, tooLarge: true };
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return { body: out, tooLarge: false };
}

/** Lower-case header names and single values, from a Node request or a web Request. */
export function headersOf(req: unknown): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  const h = isRecord(req) ? req['headers'] : undefined;
  if (h instanceof Headers) {
    h.forEach((v, k) => {
      out[k] = v;
    });
  } else if (isRecord(h)) {
    for (const [k, v] of Object.entries(h)) {
      if (typeof v === 'string') out[k.toLowerCase()] = v;
      else if (Array.isArray(v)) out[k.toLowerCase()] = k.toLowerCase() === 'cookie' ? v.join('; ') : v.join(', ');
    }
  }
  return out;
}
