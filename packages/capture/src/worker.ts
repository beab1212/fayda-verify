// Worker entry: runs DecoderCore off the main thread so decoding never stalls the camera preview.
// The build bundles this file with the decoder into one script and embeds it in the package
// (src/generated/worker-code.ts), so no separate worker file has to be hosted.

import { DecoderCore, type CropRect } from './decoder-core.js';

export type WorkerRequest =
  | { id: number; type: 'init'; wasm: ArrayBuffer }
  | { id: number; type: 'frame'; bitmap: ImageBitmap; width: number; height: number }
  | { id: number; type: 'still'; bitmap: ImageBitmap; width: number; height: number }
  | { id: number; type: 'grab'; crop: CropRect | null; quality: number }
  | { id: number; type: 'clear' };

export type WorkerResponse = { id: number; ok: true; value: unknown } | { id: number; ok: false; error: string };

interface WorkerScope {
  onmessage: ((e: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(message: WorkerResponse): void;
}

const scope = self as unknown as WorkerScope;
const core = new DecoderCore();

async function handle(m: WorkerRequest): Promise<unknown> {
  switch (m.type) {
    case 'init':
      await core.init(m.wasm);
      // Without OffscreenCanvas the worker cannot draw frames; the client then decodes on the main thread.
      return { offscreen: typeof OffscreenCanvas !== 'undefined' };
    case 'frame':
      return core.frame(m.bitmap, m.width, m.height);
    case 'still':
      return core.still(m.bitmap, m.width, m.height);
    case 'grab':
      return core.grab(m.crop, m.quality);
    case 'clear':
      core.clear();
      return null;
  }
}

// One request at a time, in order: a grab must see the frame of the request before it.
let queue: Promise<void> = Promise.resolve();
scope.onmessage = (e) => {
  const m = e.data;
  queue = queue.then(async () => {
    try {
      scope.postMessage({ id: m.id, ok: true, value: await handle(m) });
    } catch (err) {
      // Decoder errors describe the failure, never the image or its content.
      scope.postMessage({ id: m.id, ok: false, error: err instanceof Error ? err.message : 'decoder failure' });
    }
  });
};
