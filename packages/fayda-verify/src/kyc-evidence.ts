// What FaydaKyc keeps for reviewers when `evidence` is on: the card photos, the photo in the verified
// card's QR code, and each face check as the frames the server judged, with their timing. Off by
// default: without it, no photo, face or frame outlives the check.

import { FaydaUsageError } from '@fayda-verify/core';

type Awaitable<T> = T | Promise<T>;

export type KycEvidenceKind = 'card-photo' | 'card-face' | 'face-frame';

/** What the face check was asking for when a frame arrived: as the check's screen showed it. */
export interface KycFrameView {
  readonly state: string;
  readonly step: number;
  readonly total: number;
  /** The movement asked for (`turn_left`, `turn_right`, `closer`…), during a challenge. */
  readonly challenge: string | null;
  readonly hint: string | null;
}

/** One piece of evidence, without its bytes. */
export interface KycEvidenceInfo {
  /** Unique within its application, and safe in a URL path: `card-1-photo`, `card-1-face`, `face-2-0041`. */
  readonly id: string;
  readonly application: string;
  readonly kind: KycEvidenceKind;
  /** The card attempt (`card-photo`, `card-face`) or face check (`face-frame`) it belongs to: its `n`. */
  readonly attempt: number;
  /** The face check's session (`face-frame`), as in the application's `liveness.attempts`. */
  readonly session: string | null;
  /** The frame's place in its check, from 0 (`face-frame`). */
  readonly index: number | null;
  /** When the frame arrived, in milliseconds since its check started (`face-frame`): play the frames back with it. */
  readonly offsetMs: number | null;
  readonly at: string;
  readonly contentType: 'image/jpeg';
  readonly size: number;
  /** For a frame: what the check was asking for. */
  readonly view: KycFrameView | null;
}

export interface KycEvidence extends KycEvidenceInfo {
  readonly bytes: Uint8Array;
}

/**
 * Where evidence is kept. The default keeps it in memory ({@link MemoryKycEvidenceStore}); give your
 * own to keep it in object storage or a database, under your own retention rules.
 */
export interface KycEvidenceStore {
  put(item: KycEvidence): Awaitable<void>;
  /** An application's evidence, without bytes, in the order it was kept. */
  list(application: string): Awaitable<readonly KycEvidenceInfo[]>;
  get(application: string, id: string): Awaitable<KycEvidence | null>;
  /** Forgets all of an application's evidence. */
  delete(application: string): Awaitable<void>;
}

function info(item: KycEvidence): KycEvidenceInfo {
  const { bytes, ...rest } = item;
  void bytes;
  return rest;
}

/**
 * Evidence in memory, forgotten after `ttlMs`, at most `maxBytes` in all. When full, the evidence of
 * the application recorded longest ago is dropped first, never that of the application being recorded.
 * One process only; returns copies.
 */
export class MemoryKycEvidenceStore implements KycEvidenceStore {
  readonly #apps = new Map<string, { since: number; items: Map<string, KycEvidence>; bytes: number }>();
  readonly #ttl: number;
  readonly #max: number;
  #bytes = 0;

  constructor(options: { ttlMs?: number; maxBytes?: number } = {}) {
    const n = (name: string, v: unknown, dflt: number): number => {
      if (v === undefined) return dflt;
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) throw new FaydaUsageError(`${name} must be a positive integer`);
      return v;
    };
    this.#ttl = n('ttlMs', options.ttlMs, 24 * 60 * 60 * 1000);
    this.#max = n('maxBytes', options.maxBytes, 512 * 1024 * 1024);
  }

  put(item: KycEvidence): void {
    this.#sweep();
    const size = item.bytes.length;
    if (size > this.#max) return;
    let app = this.#apps.get(item.application);
    if (app === undefined) {
      app = { since: Date.now(), items: new Map(), bytes: 0 };
      this.#apps.set(item.application, app);
    }
    const old = app.items.get(item.id);
    if (old !== undefined) this.#drop(app, old);
    while (this.#bytes + size > this.#max) {
      const oldest = [...this.#apps].filter(([id]) => id !== item.application).sort((a, b) => a[1].since - b[1].since)[0];
      if (oldest === undefined) return; // this application alone fills the store: the rest is not kept
      this.delete(oldest[0]);
    }
    app.items.set(item.id, { ...item, bytes: Uint8Array.from(item.bytes) });
    app.bytes += size;
    this.#bytes += size;
  }

  list(application: string): KycEvidenceInfo[] {
    this.#sweep();
    return [...(this.#apps.get(application)?.items.values() ?? [])].map(info);
  }

  get(application: string, id: string): KycEvidence | null {
    this.#sweep();
    const item = this.#apps.get(application)?.items.get(id);
    return item === undefined ? null : { ...item, bytes: Uint8Array.from(item.bytes) };
  }

  delete(application: string): void {
    const app = this.#apps.get(application);
    if (app === undefined) return;
    this.#bytes -= app.bytes;
    this.#apps.delete(application);
  }

  /** Bytes held in all: for monitoring. */
  get size(): number {
    return this.#bytes;
  }

  #drop(app: { items: Map<string, KycEvidence>; bytes: number }, item: KycEvidence): void {
    app.items.delete(item.id);
    app.bytes -= item.bytes.length;
    this.#bytes -= item.bytes.length;
  }

  #sweep(): void {
    const old = Date.now() - this.#ttl;
    for (const [id, app] of this.#apps) if (app.since < old) this.delete(id);
  }
}
