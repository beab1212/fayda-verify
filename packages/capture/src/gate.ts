// The auto-capture gate: decides, frame by frame, whether the photo may be taken.
//
// The rule it enforces: a photo is taken only on a frame in which the QR code was located AND decoded
// AND recognised as a Fayda credential, after it has stayed readable, inside the picture and still for
// a short moment. Because the decision is made on the frame that was just analysed, and that same
// frame becomes the photo, the captured image is known to contain a readable QR code.
//
// Pure logic (no DOM, no clock): the caller passes timestamps, so it is unit-tested under Node.

import { quadInside, quadShift, quadSide } from './geometry.js';
import type { HintCode, Quad, Rect } from './types.js';

export type SymbolStatus =
  /** A QR code was located but its content could not be decoded (too small, blurred, moving). */
  | 'unreadable'
  /** Decoded, but it is not a Fayda credential. */
  | 'foreign'
  /** A Fayda credential whose signature check has not finished yet. */
  | 'pending'
  /** A Fayda credential that fails a required check (signature not valid while one is required). */
  | 'rejected'
  /** A Fayda credential that may be captured. */
  | 'accepted';

export interface GateSymbol {
  readonly quad: Quad;
  readonly status: SymbolStatus;
  /** Identifies the decoded content, so a different card resets the countdown. Null if unreadable. */
  readonly key: string | null;
}

export interface GateFrame {
  /** Monotonic time of the frame in milliseconds. */
  readonly t: number;
  /** The part of the frame the user can see, in frame pixels. */
  readonly visible: Rect;
  readonly symbols: readonly GateSymbol[];
  /** Mean brightness of the frame, 0 to 255, or null if unknown. */
  readonly luma: number | null;
}

export interface GateOptions {
  /** The QR must stay good for at least this long. */
  holdMs: number;
  /** ...and for at least this many analysed frames. */
  minGoodFrames: number;
  /** Largest corner movement between two frames, as a fraction of the QR's size, still called "still". */
  maxShift: number;
  /** Smallest QR size, as a fraction of the visible picture's shorter side. Smaller means "move closer". */
  minQrSize: number;
  /**
   * An unreadable QR whose side is under this many frame pixels is blamed on distance; a larger one
   * on blur or motion. Fayda symbols are about 109 modules wide and need well over 2 pixels per module.
   */
  readableQrPx: number;
  /** Corners must keep this distance from the visible edge, as a fraction of the shorter side. */
  edgeMargin: number;
  /** Below this mean brightness, with nothing detected, the hint is "too dark". */
  darkLuma: number;
  /** With nothing detected for this long, remind the user which side of the card has the QR code. */
  showSideAfterMs: number;
}

export const DEFAULT_GATE_OPTIONS: Readonly<GateOptions> = Object.freeze({
  holdMs: 600,
  minGoodFrames: 3,
  maxShift: 0.1,
  minQrSize: 0.12,
  readableQrPx: 300,
  edgeMargin: 0.005,
  darkLuma: 45,
  showSideAfterMs: 4000,
});

export interface GateOutput {
  readonly hint: HintCode;
  /** 0 to 1: how far the hold-still countdown has come. */
  readonly progress: number;
  /** True exactly when this frame should become the photo. */
  readonly capture: boolean;
  /** The symbol the hint is about (for drawing its outline), or null. */
  readonly target: GateSymbol | null;
}

const RANK: Record<SymbolStatus, number> = { unreadable: 1, foreign: 2, rejected: 3, pending: 4, accepted: 5 };

function pick(symbols: readonly GateSymbol[]): GateSymbol | null {
  let best: GateSymbol | null = null;
  for (const s of symbols) {
    if (best === null || RANK[s.status] > RANK[best.status] || (RANK[s.status] === RANK[best.status] && quadSide(s.quad) > quadSide(best.quad))) best = s;
  }
  return best;
}

export class CaptureGate {
  readonly #o: GateOptions;
  #first: number | null = null;
  #lastSeen: number | null = null;
  #streak = 0;
  #streakStart = 0;
  #anchor: Quad | null = null;
  #anchorKey: string | null = null;

  constructor(options?: Partial<GateOptions>) {
    this.#o = { ...DEFAULT_GATE_OPTIONS, ...(options ?? {}) };
  }

  reset(): void {
    this.#first = null;
    this.#lastSeen = null;
    this.#clearStreak();
  }

  #clearStreak(): void {
    this.#streak = 0;
    this.#anchor = null;
    this.#anchorKey = null;
  }

  /** One missed frame costs one step instead of the whole countdown, so a single dropout does not restart it. */
  #decay(): void {
    this.#streak = Math.max(0, this.#streak - 1);
    if (this.#streak === 0) this.#clearStreak();
  }

  #progress(t: number): number {
    if (this.#streak === 0) return 0;
    const byFrames = this.#streak / this.#o.minGoodFrames;
    const byTime = this.#o.holdMs <= 0 ? 1 : (t - this.#streakStart) / this.#o.holdMs;
    return Math.max(0, Math.min(1, byFrames, byTime));
  }

  push(frame: GateFrame): GateOutput {
    const o = this.#o;
    if (this.#first === null) this.#first = frame.t;
    const target = pick(frame.symbols);
    const out = (hint: HintCode, capture = false): GateOutput => ({ hint, progress: capture ? 1 : this.#progress(frame.t), capture, target });

    if (target === null) {
      this.#decay();
      if (frame.luma !== null && frame.luma < o.darkLuma) return out('too-dark');
      return out(frame.t - (this.#lastSeen ?? this.#first) >= o.showSideAfterMs ? 'show-qr-side' : 'searching');
    }

    this.#lastSeen = frame.t;
    const short = Math.min(frame.visible.width, frame.visible.height);
    const side = quadSide(target.quad);
    const size = short > 0 ? side / short : 0;
    const inside = quadInside(target.quad, frame.visible, short * o.edgeMargin);

    switch (target.status) {
      case 'unreadable':
        this.#decay();
        return out(!inside ? 'keep-in-frame' : side < o.readableQrPx || size < o.minQrSize ? 'move-closer' : 'hold-steady');
      case 'foreign':
        this.#clearStreak();
        return out('not-fayda');
      case 'rejected':
        this.#clearStreak();
        return out('signature-invalid');
      case 'pending':
        return out('reading');
      case 'accepted': {
        if (!inside) {
          this.#clearStreak();
          return out('keep-in-frame');
        }
        if (size < o.minQrSize) {
          this.#clearStreak();
          return out('move-closer');
        }
        const still = this.#anchor !== null && this.#anchorKey === target.key && quadShift(this.#anchor, target.quad) <= o.maxShift * side;
        if (still) {
          this.#streak++;
        } else {
          this.#streak = 1;
          this.#streakStart = frame.t;
        }
        this.#anchor = target.quad;
        this.#anchorKey = target.key;
        const capture = this.#streak >= o.minGoodFrames && frame.t - this.#streakStart >= o.holdMs;
        return out(capture ? 'captured' : 'hold-steady', capture);
      }
    }
  }
}
