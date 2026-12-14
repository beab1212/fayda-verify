// What <fayda-kyc> shows for each answer from the server: pure functions, no DOM, so they are
// unit-tested under Node. Everything from the server is checked here before the element uses it,
// and unknown values fall back to safe ones.

import { fill, type Say } from './liveness-strings.js';
import type { KycStrings } from './kyc-strings.js';

export type KycStep = 'card' | 'liveness';
export type KycStatus = 'in-progress' | 'approved' | 'review' | 'rejected';
export type KycOutcomeStatus = Exclude<KycStatus, 'in-progress'>;
export type KycCardCode = 'CARD_UNREADABLE' | 'NOT_FAYDA' | 'CARD_NOT_GENUINE' | 'CARD_EXPIRED' | 'FAN_MISMATCH' | 'GENDER_MISMATCH' | 'UNDER_AGE';

/** What the server's `config` route says about the check. */
export interface KycConfig {
  readonly steps: readonly KycStep[];
  readonly consent: boolean;
  readonly askFan: boolean;
}

/** The applicant's application, as the server shows it to them (fayda-verify's FaydaKyc). */
export interface KycApplicationView {
  readonly id: string;
  readonly status: KycStatus;
  readonly step: KycStep | 'done';
  readonly steps: readonly KycStep[];
  readonly card: { readonly attemptsLeft: number; readonly error: KycCardCode | null } | null;
  readonly liveness: { readonly attemptsLeft: number; readonly error: string | null } | null;
  readonly decision: { readonly status: KycOutcomeStatus; readonly reason: string | null } | null;
}

/** What `<fayda-kyc>` and `startFaydaKyc` report. Advisory: act on your server's own record (`onDecision`). */
export interface KycResult {
  readonly status: KycStatus;
  readonly application: KycApplicationView;
}

/** A screen of the flow. `card` and `face` hand over to <fayda-capture> and <fayda-liveness>. */
export type KycScreen =
  | { readonly kind: 'intro' }
  | { readonly kind: 'card' }
  | { readonly kind: 'card-error'; readonly code: KycCardCode; readonly attemptsLeft: number }
  | { readonly kind: 'card-again' }
  | { readonly kind: 'face' }
  | { readonly kind: 'face-again'; readonly reason: string; readonly attemptsLeft: number }
  | { readonly kind: 'result'; readonly status: KycOutcomeStatus; readonly reason: string | null };

const STEPS: ReadonlySet<string> = new Set(['card', 'liveness']);
const STATUSES: ReadonlySet<string> = new Set(['in-progress', 'approved', 'review', 'rejected']);
const CARD_CODES: ReadonlySet<string> = new Set(['CARD_UNREADABLE', 'NOT_FAYDA', 'CARD_NOT_GENUINE', 'CARD_EXPIRED', 'FAN_MISMATCH', 'GENDER_MISMATCH', 'UNDER_AGE']);
const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const steps = (v: unknown): KycStep[] => (Array.isArray(v) ? v.filter((s): s is KycStep => typeof s === 'string' && STEPS.has(s)) : []);
const left = (v: unknown): number => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? Math.min(v, 99) : 0);
const code = (v: unknown): string | null => (typeof v === 'string' && CODE.test(v) ? v : null);

/** The server's `config` answer, or null when it is not one. */
export function parseConfig(data: unknown): KycConfig | null {
  if (!isRecord(data)) return null;
  const s = steps(data['steps']);
  if (s.length === 0) return null;
  return { steps: s, consent: data['consent'] !== false, askFan: data['askFan'] === true };
}

/** An application as the server shows it, or null when it is not one. */
export function parseApplication(data: unknown): KycApplicationView | null {
  if (!isRecord(data) || typeof data['id'] !== 'string' || data['id'].length === 0 || data['id'].length > 128) return null;
  const status = typeof data['status'] === 'string' && STATUSES.has(data['status']) ? (data['status'] as KycStatus) : null;
  const s = steps(data['steps']);
  const step = data['step'] === 'done' || (typeof data['step'] === 'string' && s.includes(data['step'] as KycStep)) ? (data['step'] as KycStep | 'done') : null;
  if (status === null || step === null || s.length === 0) return null;
  const c = data['card'];
  const l = data['liveness'];
  const d = data['decision'];
  const decision =
    isRecord(d) && (d['status'] === 'approved' || d['status'] === 'review' || d['status'] === 'rejected') ? { status: d['status'] as KycOutcomeStatus, reason: code(d['reason']) } : null;
  // A decided application must say how; an undecided one must not.
  if ((status === 'in-progress') !== (decision === null) || (decision !== null && decision.status !== status) || (step === 'done') !== (decision !== null)) return null;
  return {
    id: data['id'],
    status,
    step,
    steps: s,
    card: isRecord(c) ? { attemptsLeft: left(c['attemptsLeft']), error: typeof c['error'] === 'string' && CARD_CODES.has(c['error']) ? (c['error'] as KycCardCode) : null } : null,
    liveness: isRecord(l) ? { attemptsLeft: left(l['attemptsLeft']), error: code(l['error']) } : null,
    decision,
  };
}

/** The screen an application calls for. */
export function screenFor(app: KycApplicationView | null): KycScreen {
  if (app === null) return { kind: 'intro' };
  if (app.decision !== null) return { kind: 'result', status: app.decision.status, reason: app.decision.reason };
  if (app.step === 'card') {
    const e = app.card?.error ?? null;
    return e === null ? { kind: 'card' } : { kind: 'card-error', code: e, attemptsLeft: app.card?.attemptsLeft ?? 0 };
  }
  const e = app.liveness?.error ?? null;
  return e === null ? { kind: 'face' } : { kind: 'face-again', reason: e, attemptsLeft: app.liveness?.attemptsLeft ?? 0 };
}

/** The share of the flow done, for the progress bar. */
export function progressFor(screen: KycScreen, config: KycConfig | null): number {
  const s = config?.steps ?? ['card', 'liveness'];
  const at = (step: KycStep): number => (s.indexOf(step) + 1) / (s.length + 1);
  switch (screen.kind) {
    case 'intro':
      return 0.08;
    case 'card':
    case 'card-error':
    case 'card-again':
      return at('card');
    case 'face':
    case 'face-again':
      return at('liveness');
    case 'result':
      return 1;
  }
}

export type KycTone = 'approved' | 'review' | 'rejected' | 'warn';

export interface KycMessage {
  readonly title: string;
  readonly body: string;
  /** Tries left, in words, or empty. */
  readonly note: string;
  readonly tone: KycTone;
  /** The button's label. */
  readonly action: string;
}

/** What a message or result screen says. */
export function messageFor(screen: KycScreen, t: KycStrings): KycMessage | null {
  const tries = (n: number): string => (n === 1 ? t.attemptLeft : fill(t.attemptsLeft, { n }));
  const say = (s: Say, tone: KycTone, action: string, note = ''): KycMessage => ({ title: s[0], body: s[1], note, tone, action });
  switch (screen.kind) {
    case 'card-error':
      return say(t.cardErrors[screen.code], 'warn', t.tryAgain, tries(screen.attemptsLeft));
    case 'card-again':
      return say(t.cardAgain, 'warn', t.resume);
    case 'face-again':
      return { title: t.faceAgain, body: t.faceReasons[screen.reason] ?? t.faceReasons['NOT_CONFIRMED'] ?? '', note: tries(screen.attemptsLeft), tone: 'warn', action: t.tryAgain };
    case 'result': {
      const [title, body] = t.outcomes[screen.status];
      const why = screen.status === 'rejected' && screen.reason !== null ? (t.rejectReasons as Record<string, string | undefined>)[screen.reason] : undefined;
      return { title, body: why ?? body, note: '', tone: screen.status, action: t.done };
    }
    default:
      return null;
  }
}

/** A FAN as typed, grouped in fours (`1234 5678 9012 3456`), at most 16 digits. */
export function formatFan(typed: string): string {
  return typed.replace(/\D/g, '').slice(0, 16).replace(/(\d{4})(?=\d)/g, '$1 ');
}

/** The 16 digits of a FAN, or null. */
export function fanDigits(typed: string): string | null {
  const d = typed.replace(/[\s-]/g, '');
  return /^\d{16}$/.test(d) ? d : null;
}
