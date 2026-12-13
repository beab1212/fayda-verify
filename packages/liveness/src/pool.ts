// A few worker threads running the face models (worker.ts). Jobs go to the least busy one. Idle
// workers do not keep the process alive; a crashed one is replaced and its jobs fail.

import { Worker } from 'node:worker_threads';
import type { Job } from './worker.js';

interface Slot {
  worker: Worker;
  busy: number;
  ready: Promise<void>;
}

export class WorkerPool {
  readonly #modelDir: URL;
  readonly #slots: Slot[] = [];
  readonly #pending = new Map<number, { slot: Slot; resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  #id = 0;
  #closed = false;

  constructor(size: number, modelDir: URL) {
    this.#modelDir = modelDir;
    for (let i = 0; i < size; i++) this.#slots.push(this.#spawn());
  }

  get size(): number {
    return this.#slots.length;
  }

  /** Resolves once every worker has loaded its models; rejects if one could not. */
  async ready(): Promise<void> {
    await Promise.all(this.#slots.map((s) => s.ready));
  }

  #spawn(): Slot {
    const worker = new Worker(new URL('./worker.js', import.meta.url), { workerData: { modelDir: this.#modelDir.href } });
    let started: () => void = () => undefined;
    let failed: (e: Error) => void = () => undefined;
    const slot: Slot = { worker, busy: 0, ready: new Promise<void>((res, rej) => ((started = res), (failed = rej))) };
    slot.ready.catch(() => undefined); // reported to the jobs that wait on it
    worker.unref();
    worker.on('message', (msg: { ready?: true; id?: number; result?: unknown; error?: string }) => {
      if (msg.ready) {
        started();
        return;
      }
      const p = this.#pending.get(msg.id as number);
      if (p === undefined) return;
      this.#pending.delete(msg.id as number);
      this.#done(slot);
      if (msg.error !== undefined) p.reject(new Error(msg.error));
      else p.resolve(msg.result);
    });
    const crash = (err: Error): void => {
      failed(err);
      for (const [id, p] of this.#pending) {
        if (p.slot !== slot) continue;
        this.#pending.delete(id);
        p.reject(err);
      }
      const i = this.#slots.indexOf(slot);
      if (i >= 0 && !this.#closed) this.#slots[i] = this.#spawn();
    };
    worker.on('error', crash);
    worker.on('exit', (code) => {
      if (!this.#closed) crash(new Error(`face worker exited (${code})`));
    });
    return slot;
  }

  #done(slot: Slot): void {
    slot.busy -= 1;
    if (slot.busy === 0) slot.worker.unref();
  }

  /** Runs a job; `transfer` lists buffers handed over to the worker (unusable here afterwards). */
  async run<T>(job: Job, transfer: ArrayBuffer[] = []): Promise<T> {
    if (this.#closed) throw new Error('the face engine is closed');
    const slot = this.#slots.reduce((a, b) => (b.busy < a.busy ? b : a));
    slot.busy += 1;
    slot.worker.ref(); // a job in progress keeps the process alive
    try {
      await slot.ready;
    } catch (err) {
      this.#done(slot);
      throw err;
    }
    const id = ++this.#id;
    return new Promise<T>((resolve, reject) => {
      this.#pending.set(id, { slot, resolve: resolve as (v: unknown) => void, reject });
      slot.worker.postMessage({ id, job }, transfer);
    });
  }

  async close(): Promise<void> {
    this.#closed = true;
    for (const [, p] of this.#pending) p.reject(new Error('the face engine is closed'));
    this.#pending.clear();
    await Promise.all(this.#slots.map((s) => s.worker.terminate()));
  }
}
