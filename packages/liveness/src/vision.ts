// Face detection (YuNet) and face embeddings (SFace) on raw RGB pixels: the pre- and post-processing
// around the models, as OpenCV's FaceDetectorYN and FaceRecognizerSF do it. Runs in a worker thread.

import { readFileSync } from 'node:fs';
import { Kernels } from './kernels.js';
import { OnnxModel, type Tensor } from './onnx.js';

/** A face: x, y, w, h, five landmarks (eye on the image's left, eye on its right, nose tip, mouth corners left and right) as x, y pairs, then the detector's score. */
export type FaceRow = number[];

/** An RGB image, 3 bytes a pixel, rows top to bottom. */
export interface Rgb {
  readonly data: Uint8Array;
  readonly width: number;
  readonly height: number;
}

const STRIDES = [8, 16, 32] as const;

/** SFace's input: the five landmarks of a 112 x 112 face crop (the ArcFace template). */
const TEMPLATE = [
  [38.2946, 51.6963],
  [73.5318, 51.5014],
  [56.0252, 71.7366],
  [41.5493, 92.3655],
  [70.7299, 92.2041],
] as const;

function iou(a: FaceRow, b: FaceRow): number {
  // Integer boxes, as OpenCV's NMSBoxes compares them.
  const [ax, ay, aw, ah] = [Math.trunc(a[0] as number), Math.trunc(a[1] as number), Math.trunc(a[2] as number), Math.trunc(a[3] as number)];
  const [bx, by, bw, bh] = [Math.trunc(b[0] as number), Math.trunc(b[1] as number), Math.trunc(b[2] as number), Math.trunc(b[3] as number)];
  const w = Math.min(ax + aw, bx + bw) - Math.max(ax, bx);
  const h = Math.min(ay + ah, by + bh) - Math.max(ay, by);
  if (w <= 0 || h <= 0) return 0;
  const inter = w * h;
  return inter / (aw * ah + bw * bh - inter);
}

/** The faces YuNet's twelve outputs describe, above `score`, after non-maximum suppression. */
export function decodeYunet(out: Record<string, Tensor>, padW: number, padH: number, score: number, nms = 0.3, topK = 5000): FaceRow[] {
  const faces: FaceRow[] = [];
  for (const s of STRIDES) {
    const cols = padW / s;
    const rows = padH / s;
    const cls = out[`cls_${s}`]?.data;
    const obj = out[`obj_${s}`]?.data;
    const bbox = out[`bbox_${s}`]?.data;
    const kps = out[`kps_${s}`]?.data;
    if (!cls || !obj || !bbox || !kps) throw new Error('not a YuNet model: missing outputs');
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        const sc = Math.sqrt(Math.min(1, Math.max(0, cls[i] as number)) * Math.min(1, Math.max(0, obj[i] as number)));
        if (sc < score) continue;
        const cx = (c + (bbox[i * 4] as number)) * s;
        const cy = (r + (bbox[i * 4 + 1] as number)) * s;
        const w = Math.exp(bbox[i * 4 + 2] as number) * s;
        const h = Math.exp(bbox[i * 4 + 3] as number) * s;
        const row: FaceRow = [cx - w / 2, cy - h / 2, w, h];
        for (let n = 0; n < 5; n++) row.push(((kps[i * 10 + 2 * n] as number) + c) * s, ((kps[i * 10 + 2 * n + 1] as number) + r) * s);
        row.push(sc);
        faces.push(row);
      }
    }
  }
  faces.sort((a, b) => (b[14] as number) - (a[14] as number));
  const kept: FaceRow[] = [];
  for (const f of faces) {
    if (kept.length >= topK) break;
    if (kept.every((k) => iou(k, f) <= nms)) kept.push(f);
  }
  return kept;
}

/**
 * The similarity transform (rotation, uniform scale, translation) that best maps `src` onto `dst`,
 * as [a, b, tx, ty] for x' = a x - b y + tx, y' = b x + a y + ty (least squares).
 */
export function similarity(src: ReadonlyArray<readonly number[]>, dst: ReadonlyArray<readonly number[]>): [number, number, number, number] {
  const n = src.length;
  let sx = 0, sy = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i++) {
    sx += (src[i]?.[0] as number) / n;
    sy += (src[i]?.[1] as number) / n;
    dx += (dst[i]?.[0] as number) / n;
    dy += (dst[i]?.[1] as number) / n;
  }
  let num = 0, cross = 0, den = 0;
  for (let i = 0; i < n; i++) {
    const px = (src[i]?.[0] as number) - sx, py = (src[i]?.[1] as number) - sy;
    const qx = (dst[i]?.[0] as number) - dx, qy = (dst[i]?.[1] as number) - dy;
    num += px * qx + py * qy;
    cross += px * qy - py * qx;
    den += px * px + py * py;
  }
  const a = den ? num / den : 1;
  const b = den ? cross / den : 0;
  return [a, b, dx - (a * sx - b * sy), dy - (b * sx + a * sy)];
}

/** The 112 x 112 crop SFace reads, as planar RGB floats (0-255), aligned on the face's landmarks. */
export function alignedFace(img: Rgb, face: FaceRow): Float32Array {
  const src = [0, 1, 2, 3, 4].map((k) => [face[4 + 2 * k] as number, face[5 + 2 * k] as number]);
  const [a, b, tx, ty] = similarity(src, TEMPLATE);
  // Sample the source at the inverse transform of each crop pixel: bilinear, black outside.
  const k = a * a + b * b || 1;
  const out = new Float32Array(3 * 112 * 112);
  const { data, width: W, height: H } = img;
  for (let y = 0; y < 112; y++) {
    for (let x = 0; x < 112; x++) {
      const ux = x - tx, uy = y - ty;
      const fx = (a * ux + b * uy) / k;
      const fy = (-b * ux + a * uy) / k;
      const x0 = Math.floor(fx), y0 = Math.floor(fy);
      const ax = fx - x0, ay = fy - y0;
      const o = y * 112 + x;
      for (let c = 0; c < 3; c++) {
        const p = (xx: number, yy: number): number => (xx < 0 || yy < 0 || xx >= W || yy >= H ? 0 : (data[(yy * W + xx) * 3 + c] as number));
        const top = p(x0, y0) * (1 - ax) + p(x0 + 1, y0) * ax;
        const bottom = p(x0, y0 + 1) * (1 - ax) + p(x0 + 1, y0 + 1) * ax;
        out[c * 112 * 112 + o] = top * (1 - ay) + bottom * ay;
      }
    }
  }
  return out;
}

/** Mean brightness (0-255) of the middle of a face: too dark, and neither detector nor matcher is reliable. */
export function faceLight(img: Rgb, face: FaceRow): number {
  const [x, y, w, h] = [Math.round(face[0] as number), Math.round(face[1] as number), Math.round(face[2] as number), Math.round(face[3] as number)];
  const x0 = Math.max(0, x + Math.floor(w / 4)), y0 = Math.max(0, y + Math.floor(h / 4));
  const x1 = Math.min(img.width, x + Math.floor((3 * w) / 4)), y1 = Math.min(img.height, y + Math.floor((3 * h) / 4));
  if (x1 <= x0 || y1 <= y0) return 255;
  let sum = 0;
  for (let yy = y0; yy < y1; yy++) for (let i = (yy * img.width + x0) * 3; i < (yy * img.width + x1) * 3; i++) sum += img.data[i] as number;
  return sum / ((x1 - x0) * (y1 - y0) * 3);
}

/**
 * YuNet and SFace in one thread's kernels, both loaded at once: loading SFace (39 MB) takes a moment,
 * and in the middle of a check it would hold up that thread's next frames.
 */
export class FaceModels {
  readonly #k = new Kernels();
  readonly #yunet: OnnxModel;
  readonly #sface: OnnxModel;

  constructor(dir: URL) {
    this.#yunet = OnnxModel.parse(readFileSync(new URL('yunet.onnx', dir)), this.#k);
    this.#sface = OnnxModel.parse(readFileSync(new URL('sface.onnx', dir)), this.#k);
  }

  /** Every face in `img` scoring at least `score`, in its pixel coordinates, highest score first. */
  detect(img: Rgb, score: number): FaceRow[] {
    const { width: w, height: h, data } = img;
    const padW = Math.ceil(w / 32) * 32;
    const padH = Math.ceil(h / 32) * 32;
    // Planar BGR, as OpenCV feeds YuNet; the padding (right and bottom) stays black.
    const input = new Float32Array(3 * padW * padH);
    const plane = padW * padH;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const s = (y * w + x) * 3;
        const d = y * padW + x;
        input[d] = data[s + 2] as number;
        input[plane + d] = data[s + 1] as number;
        input[2 * plane + d] = data[s] as number;
      }
    }
    return decodeYunet(this.#yunet.run({ [this.#yunet.inputs[0] as string]: { shape: [1, 3, padH, padW], data: input } }), padW, padH, score);
  }

  /** The face's SFace embedding, unit length. */
  embed(img: Rgb, face: FaceRow): Float32Array {
    const out = this.#sface.run({ [this.#sface.inputs[0] as string]: { shape: [1, 3, 112, 112], data: alignedFace(img, face) } });
    const e = Object.values(out)[0]?.data ?? new Float32Array(0);
    let n = 0;
    for (const v of e) n += v * v;
    n = Math.sqrt(n) || 1;
    return e.map((v) => v / n);
  }
}
