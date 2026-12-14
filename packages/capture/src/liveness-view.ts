// What <fayda-liveness> shows for each answer from the server: pure functions, no DOM, so they are
// unit-tested under Node. Everything from the server is checked here before the element uses it,
// and unknown values fall back to safe ones: a newer server must never break an older page.

import { fill, type LivenessStrings, type Say } from './liveness-strings.js';
import type { LivenessChallenge, LivenessHint, LivenessOutcome, LivenessReason, LivenessState, LivenessView } from './types.js';

export type Tone = 'neutral' | 'good' | 'warn' | 'bad';

const STATES: ReadonlySet<string> = new Set(['baseline', 'challenge', 'neutral', 'done', 'failed']);
const CHALLENGES: ReadonlySet<string> = new Set(['turn_left', 'turn_right', 'closer', 'look_up', 'look_down']);
const HINT_TONE: Readonly<Record<LivenessHint, Tone>> = {
  NO_FACE: 'neutral',
  ONE_FACE: 'warn',
  COME_CLOSER: 'neutral',
  MOVE_BACK: 'neutral',
  CENTRE: 'neutral',
  TOO_DARK: 'warn',
  DIM: 'warn',
  LOOK_STRAIGHT: 'neutral',
  HOLD_STILL: 'good',
  OTHER_WAY: 'warn',
  NOT_THAT: 'warn',
  AGAIN: 'warn',
  ANOTHER: 'warn',
  HOLD: 'good',
};
const REASONS: ReadonlySet<string> = new Set(['CHALLENGE_TIMEOUT', 'NO_RETURN', 'WRONG_MOVE', 'NO_BASELINE', 'SESSION_TIMEOUT', 'NO_FACE_IN_CARD', 'NOT_CONFIRMED']);

const isHint = (v: unknown): v is LivenessHint => typeof v === 'string' && Object.prototype.hasOwnProperty.call(HINT_TONE, v);
const count = (v: unknown, max: number): number => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? Math.min(v, max) : 0);
const reasonOf = (v: unknown): LivenessReason => (typeof v === 'string' && REASONS.has(v) ? (v as LivenessReason) : 'NOT_CONFIRMED');

/** A server's answer to `start` or `frame` as a {@link LivenessView}, or null when it is not one. */
export function parseView(data: unknown): LivenessView | null {
  if (typeof data !== 'object' || data === null) return null;
  const d = data as Record<string, unknown>;
  if (typeof d['state'] !== 'string' || !STATES.has(d['state'])) return null;
  const state = d['state'] as LivenessView['state'];
  const total = count(d['total'], 64);
  const raw = d['challenge'];
  const id = typeof raw === 'string' ? raw : typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>)['id'] : undefined;
  const progress = typeof d['progress'] === 'number' && Number.isFinite(d['progress']) ? Math.max(-1, Math.min(1, d['progress'])) : 0;
  const remaining = d['remainingMs'] ?? d['remaining_ms'];
  return {
    state,
    step: Math.min(count(d['step'], 64), total),
    total,
    hint: isHint(d['hint']) ? d['hint'] : null,
    challenge: state === 'challenge' && typeof id === 'string' && CHALLENGES.has(id) ? (id as LivenessChallenge) : null,
    progress,
    remainingMs: state === 'challenge' && typeof remaining === 'number' && Number.isFinite(remaining) ? Math.max(0, remaining) : null,
    reason: state === 'failed' ? reasonOf(d['reason']) : null,
  };
}

/** A server's answer to `finish` as a {@link LivenessOutcome}, or null when it is not one. */
export function parseOutcome(data: unknown, session: string): LivenessOutcome | null {
  if (typeof data !== 'object' || data === null) return null;
  const d = data as Record<string, unknown>;
  // The server may keep the result to itself: then the check is only known to be complete.
  if (d['passed'] === null && d['live'] === null) return { session, passed: null, live: null, match: null, reason: null };
  if (typeof d['passed'] !== 'boolean' || typeof d['live'] !== 'boolean') return null;
  const match = d['match'] === 'strong' || d['match'] === 'weak' || d['match'] === 'none' ? d['match'] : null;
  // Whatever the server says, "passed" never stands without "live".
  const passed = d['passed'] && d['live'];
  return { session, passed, live: d['live'], match, reason: passed ? null : reasonOf(d['reason']) };
}

export interface Instruction {
  /** The large line: what to do now. */
  readonly title: string;
  /** The line under it: how it is going. */
  readonly body: string;
  readonly tone: Tone;
}

/** What to say for one view of the check. */
export function instructionFor(view: LivenessView, t: LivenessStrings): Instruction {
  const hint: Say | undefined = view.hint === null ? undefined : t.hints[view.hint];
  const tone: Tone = view.hint === null ? 'neutral' : HINT_TONE[view.hint];
  switch (view.state) {
    case 'baseline':
      return hint === undefined ? { title: t.baseline[0], body: t.baseline[1], tone: 'neutral' } : { title: hint[0], body: hint[1], tone };
    case 'challenge': {
      const title = view.challenge === null ? t.anyChallenge : t.challenges[view.challenge];
      if (hint !== undefined) return { title, body: hint[0], tone };
      return { title, body: view.progress >= 0.3 ? t.keepGoing : t.slowly, tone: view.progress >= 1 ? 'good' : 'neutral' };
    }
    case 'neutral':
      if (view.hint === 'ANOTHER') return { title: t.hints.ANOTHER[0], body: t.hints.ANOTHER[1], tone: 'warn' };
      return { title: t.neutral[0], body: hint?.[0] ?? t.neutral[1], tone: 'good' };
    case 'done':
      return { title: t.verifying, body: '', tone: 'good' };
    case 'failed':
      return { title: t.outcomes.failed[0], body: t.reasons[view.reason ?? 'NOT_CONFIRMED'], tone: 'bad' };
  }
}

/** "Step 2 of 3", counting the movement in progress. Empty before the first movement. */
export function stepLabel(view: LivenessView, t: LivenessStrings): string {
  if (view.total === 0 || view.state === 'baseline') return '';
  return fill(t.stepOf, { step: Math.min(view.total, view.step + (view.state === 'challenge' ? 1 : 0)), total: view.total });
}

/** Seconds left for the movement, rounded up; null when no movement is timed. */
export function secondsLeft(view: LivenessView): number | null {
  return view.remainingMs === null ? null : Math.ceil(view.remainingMs / 1000);
}

/** The step progress bar, 0 to 1: the flow's states, and inside `checking` the movements done. */
export function overallProgress(state: LivenessState, view: LivenessView | null): number {
  switch (state) {
    case 'idle':
    case 'error':
      return 0.15;
    case 'starting':
      return 0.2;
    case 'verifying':
      return 0.95;
    case 'done':
      return 1;
    case 'checking':
      break;
  }
  if (view === null || view.total === 0) return 0.25;
  if (view.state === 'done') return 0.9;
  const within = view.state === 'challenge' ? Math.max(0, view.progress) * 0.8 : 0;
  return 0.25 + 0.65 * (Math.min(view.total, view.step + within) / view.total);
}

/** The done screen: which text, and the shield's tone. With `show` false, only that the check is complete. */
export function outcomeScreen(outcome: LivenessOutcome, t: LivenessStrings, show = true): { say: Say; tone: 'pass' | 'warn' | 'fail' | 'complete' } {
  if (!show || outcome.passed === null) return { say: t.outcomes.complete, tone: 'complete' };
  if (outcome.passed) return { say: outcome.match === null ? t.outcomes.passed : t.outcomes.matched, tone: 'pass' };
  if (outcome.live && outcome.match === 'weak') return { say: t.outcomes.weak, tone: 'warn' };
  if (outcome.live && outcome.match === 'none') return { say: t.outcomes.mismatch, tone: 'fail' };
  if (outcome.live && outcome.reason === 'NO_FACE_IN_CARD') return { say: [t.outcomes.weak[0], t.reasons.NO_FACE_IN_CARD], tone: 'warn' };
  return { say: [t.outcomes.failed[0], t.reasons[outcome.reason ?? 'NOT_CONFIRMED']], tone: 'fail' };
}

export interface Oval {
  readonly cx: number;
  readonly cy: number;
  readonly rx: number;
  readonly ry: number;
}

/**
 * The face guide in a w x h camera box. Sized so that a head filling it gives the server a face about
 * 40% of the frame's width: room to come 25% closer and to turn, inside the server's framing limits.
 */
export function faceOval(w: number, h: number): Oval {
  const rx = Math.max(0, Math.min(w * 0.26, (h * 0.36) / 1.3));
  return { cx: w / 2, cy: h * 0.47, rx, ry: rx * 1.3 };
}
