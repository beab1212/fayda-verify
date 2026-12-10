// Main-thread side of the decoder: loads the WebAssembly, checks its integrity, and talks to the
// worker. If a worker cannot be created (for example a Content-Security-Policy without `blob:`
// workers), decoding falls back to the main thread with the same code.
//
// Nothing here uses the network unless the caller passes `wasmUrl` or `workerUrl`. By default both
// the worker script and the WebAssembly binary come from this package's own (lazily loaded) modules.

import type { CropRect, DecoderCore, FrameResult, GrabResult } from './decoder-core.js';
import { FaydaCaptureError } from './errors.js';
import { WASM_SHA256 } from './generated/meta.js';
import type { WorkerRequest, WorkerResponse } from './worker.js';

export interface Decoder {
  /** Where decoding runs. */
  readonly mode: 'worker' | 'main';
  /** Analyses the video's current frame and keeps it for `grab`. */
  frame(video: HTMLVideoElement): Promise<FrameResult>;
  /** Analyses a photo. */
  still(photo: ImageBitmap): Promise<FrameResult>;
  /** JPEG of the frame last passed to `frame`. */
  grab(crop: CropRect | null, quality: number): Promise<GrabResult>;
  /** Drops the kept frame. */
  clear(): void;
  dispose(): void;
}

export interface DecoderOptions {
  wasmUrl?: string | undefined;
  workerUrl?: string | undefined;
}

const WORKER_READY_TIMEOUT_MS = 10_000;

function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The decoder's WebAssembly: the copy embedded in this package, or `wasmUrl` when given. Either way
 * it must match the SHA-256 that zxing-wasm publishes for the version this package was built with.
 */
async function loadWasm(wasmUrl: string | undefined): Promise<Uint8Array> {
  let bytes: Uint8Array;
  if (wasmUrl !== undefined) {
    const res = await fetch(wasmUrl, { credentials: 'same-origin' });
    if (!res.ok) throw new Error(`the decoder could not be downloaded (HTTP ${res.status})`);
    bytes = new Uint8Array(await res.arrayBuffer());
  } else {
    bytes = fromBase64((await import('./generated/wasm.js')).WASM_BASE64);
  }
  const subtle = (globalThis.crypto as Crypto | undefined)?.subtle;
  if (subtle === undefined) {
    // No WebCrypto outside secure contexts. The embedded copy is part of this script, so it is as
    // trustworthy as the code running it; a downloaded one cannot be checked and is refused.
    if (wasmUrl !== undefined) throw new Error('the decoder from wasmUrl cannot be integrity-checked outside a secure context');
  } else if ((await sha256Hex(bytes)) !== WASM_SHA256) {
    throw new Error('the decoder WebAssembly does not match its published checksum');
  }
  return bytes;
}

class MainDecoder implements Decoder {
  readonly mode = 'main';
  readonly #core: DecoderCore;

  constructor(core: DecoderCore) {
    this.#core = core;
  }

  frame(video: HTMLVideoElement): Promise<FrameResult> {
    return this.#core.frame(video, video.videoWidth, video.videoHeight);
  }
  still(photo: ImageBitmap): Promise<FrameResult> {
    return this.#core.still(photo, photo.width, photo.height);
  }
  grab(crop: CropRect | null, quality: number): Promise<GrabResult> {
    return this.#core.grab(crop, quality);
  }
  clear(): void {
    this.#core.clear();
  }
  dispose(): void {
    this.#core.clear();
  }
}

class WorkerDecoder implements Decoder {
  readonly mode = 'worker';
  readonly #worker: Worker;
  readonly #release: () => void;
  readonly #pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  #nextId = 1;
  #dead: Error | null = null;

  constructor(worker: Worker, release: () => void) {
    this.#worker = worker;
    this.#release = release;
    worker.onmessage = (e: MessageEvent<WorkerResponse>) => {
      const m = e.data;
      const p = this.#pending.get(m.id);
      if (p === undefined) return;
      this.#pending.delete(m.id);
      if (m.ok) p.resolve(m.value);
      else p.reject(new Error(m.error));
    };
    worker.onerror = (e) => {
      e.preventDefault();
      this.#fail(new Error('the decoder worker failed'));
    };
  }

  #fail(err: Error): void {
    this.#dead = err;
    for (const p of this.#pending.values()) p.reject(err);
    this.#pending.clear();
  }

  call<T>(message: Record<string, unknown> & { type: WorkerRequest['type'] }, transfer: Transferable[] = []): Promise<T> {
    if (this.#dead !== null) return Promise.reject(this.#dead);
    const id = this.#nextId++;
    return new Promise<T>((resolve, reject) => {
      this.#pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.#worker.postMessage({ ...message, id }, transfer);
    });
  }

  async frame(video: HTMLVideoElement): Promise<FrameResult> {
    const bitmap = await createImageBitmap(video);
    return this.call<FrameResult>({ type: 'frame', bitmap, width: bitmap.width, height: bitmap.height }, [bitmap]);
  }
  still(photo: ImageBitmap): Promise<FrameResult> {
    return this.call<FrameResult>({ type: 'still', bitmap: photo, width: photo.width, height: photo.height }, [photo]);
  }
  grab(crop: CropRect | null, quality: number): Promise<GrabResult> {
    return this.call<GrabResult>({ type: 'grab', crop, quality });
  }
  clear(): void {
    void this.call({ type: 'clear' }).catch(() => undefined);
  }
  dispose(): void {
    this.#fail(new Error('the decoder was disposed'));
    this.#worker.terminate();
    this.#release();
  }
}

async function startWorker(wasm: Uint8Array, workerUrl: string | undefined): Promise<Decoder | null> {
  if (typeof Worker === 'undefined' || typeof createImageBitmap === 'undefined') return null;
  let decoder: WorkerDecoder | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    let url = workerUrl;
    let release = (): void => undefined;
    if (url === undefined) {
      const { WORKER_CODE } = await import('./generated/worker-code.js');
      const blobUrl = URL.createObjectURL(new Blob([WORKER_CODE], { type: 'text/javascript' }));
      url = blobUrl;
      release = () => URL.revokeObjectURL(blobUrl);
    }
    decoder = new WorkerDecoder(new Worker(url), release);
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('the decoder worker did not start')), WORKER_READY_TIMEOUT_MS);
    });
    // The bytes are copied, not transferred: the main-thread fallback may still need them.
    const ready = await Promise.race([decoder.call<{ offscreen: boolean }>({ type: 'init', wasm: wasm.buffer }), timeout]);
    if (!ready.offscreen) throw new Error('the worker cannot draw frames');
    return decoder;
  } catch {
    decoder?.dispose();
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Loads the decoder. Rejects with ENGINE_FAILED if the WebAssembly cannot be loaded or verified. */
export async function createDecoder(options: DecoderOptions = {}): Promise<Decoder> {
  try {
    const wasm = await loadWasm(options.wasmUrl);
    const worker = await startWorker(wasm, options.workerUrl);
    if (worker !== null) return worker;
    const { DecoderCore } = await import('./decoder-core.js');
    const core = new DecoderCore();
    await core.init(wasm.buffer as ArrayBuffer);
    return new MainDecoder(core);
  } catch (err) {
    throw new FaydaCaptureError('ENGINE_FAILED', err instanceof Error ? err.message : 'the QR decoder could not be started');
  }
}
