// The face models in a worker thread, so detection and embeddings never block the server's event loop.
// Each worker has its own WebAssembly memory with YuNet and SFace (about 60 MB).

import { parentPort, workerData } from 'node:worker_threads';
import { faceLight, FaceModels, type FaceRow, type Rgb } from './vision.js';

export type Job =
  /** Faces in a frame, largest first, and the light on the largest. */
  | { op: 'detect'; img: Rgb; score: number }
  /** The embedding of one face of an image. */
  | { op: 'embed'; img: Rgb; face: FaceRow }
  /** A card's QR photo: found in `big` (the photo enlarged `scale` times), embedded from `img`. */
  | { op: 'card'; img: Rgb; big: Rgb; scale: number };

export interface DetectResult {
  faces: FaceRow[];
  light: number | null;
}

export interface CardResult {
  face: FaceRow | null;
  emb: Float32Array | null;
}

const area = (f: FaceRow): number => (f[2] as number) * (f[3] as number);

function handle(models: FaceModels, job: Job): DetectResult | Float32Array | CardResult {
  switch (job.op) {
    case 'detect': {
      const faces = models.detect(job.img, job.score).sort((a, b) => area(b) - area(a));
      return { faces, light: faces[0] === undefined ? null : faceLight(job.img, faces[0]) };
    }
    case 'embed':
      return models.embed(job.img, job.face);
    case 'card': {
      // The face nearest the middle (a QR photo holds one face; anything else is noise), back in the
      // photo's own coordinates.
      const faces = models.detect(job.big, 0.6);
      if (faces.length === 0) return { face: null, emb: null };
      const cx = job.big.width / 2;
      const cy = job.big.height / 2;
      const dist = (f: FaceRow): number => ((f[0] as number) + (f[2] as number) / 2 - cx) ** 2 + ((f[1] as number) + (f[3] as number) / 2 - cy) ** 2;
      const best = faces.reduce((a, b) => (dist(b) < dist(a) ? b : a));
      const face = best.map((v, i) => (i < 14 ? v / job.scale : v));
      return { face, emb: models.embed(job.img, face) };
    }
  }
}

if (parentPort !== null) {
  const port = parentPort;
  const models = new FaceModels(new URL((workerData as { modelDir: string }).modelDir));
  port.on('message', ({ id, job }: { id: number; job: Job }) => {
    try {
      const result = handle(models, job);
      port.postMessage({ id, result }, result instanceof Float32Array ? [result.buffer as ArrayBuffer] : []);
    } catch (err) {
      port.postMessage({ id, error: err instanceof Error ? err.message : 'worker failed' });
    }
  });
  port.postMessage({ ready: true });
}
