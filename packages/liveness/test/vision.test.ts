// Detection decoding, face alignment and the QR photo's compression, without real faces.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { conditionFor, conditionForQuantizer, vp8Quantizer } from '../src/card.js';
import type { Tensor } from '../src/onnx.js';
import { alignedFace, decodeYunet, faceLight, similarity } from '../src/vision.js';

test('similarity recovers a known rotation, scale and shift exactly', () => {
  const [a, b, tx, ty] = [1.3 * Math.cos(0.4), 1.3 * Math.sin(0.4), 12.5, -7];
  const src = [[10, 20], [55, 18], [33, 40], [15, 70], [52, 69]];
  const dst = src.map(([x, y]) => [a * (x as number) - b * (y as number) + tx, b * (x as number) + a * (y as number) + ty]);
  const got = similarity(src, dst);
  for (const [i, v] of [a, b, tx, ty].entries()) assert.ok(Math.abs((got[i] as number) - v) < 1e-9, `${i}: ${got[i]} vs ${v}`);
});

test('a face already in the template position is copied pixel for pixel into the crop', () => {
  const W = 112;
  const data = new Uint8Array(W * W * 3).map((_, i) => (i * 7) % 251);
  const face = [0, 0, 112, 112, 38.2946, 51.6963, 73.5318, 51.5014, 56.0252, 71.7366, 41.5493, 92.3655, 70.7299, 92.2041, 0.9];
  const crop = alignedFace({ data, width: W, height: W }, face);
  for (const [x, y, c] of [[0, 0, 0], [50, 60, 1], [111, 111, 2], [7, 99, 0]] as const) {
    assert.ok(Math.abs((crop[c * W * W + y * W + x] as number) - (data[(y * W + x) * 3 + c] as number)) < 1e-3, `${x},${y},${c}`);
  }
});

test('YuNet outputs decode to boxes and landmarks in pixels, with overlapping ones suppressed', () => {
  // 64 x 32 input: strides 8, 16, 32 give 8x4, 4x2 and 2x1 cells.
  const sizes = { 8: 32, 16: 8, 32: 2 } as const;
  const out: Record<string, Tensor> = {};
  for (const [s, n] of Object.entries(sizes)) {
    out[`cls_${s}`] = { shape: [1, n, 1], data: new Float32Array(n) };
    out[`obj_${s}`] = { shape: [1, n, 1], data: new Float32Array(n) };
    out[`bbox_${s}`] = { shape: [1, n, 4], data: new Float32Array(n * 4) };
    out[`kps_${s}`] = { shape: [1, n, 10], data: new Float32Array(n * 10) };
  }
  const put = (s: 8 | 16 | 32, i: number, score: number, dx: number, w: number): void => {
    (out[`cls_${s}`] as Tensor).data[i] = score;
    (out[`obj_${s}`] as Tensor).data[i] = score;
    const b = (out[`bbox_${s}`] as Tensor).data;
    b.set([dx, 0.5, Math.log(w), Math.log(w)], i * 4);
    (out[`kps_${s}`] as Tensor).data.set([0.25, 0.25, 0.75, 0.25, 0.5, 0.5, 0.3, 0.75, 0.7, 0.75], i * 10);
  };
  put(8, 9, 0.9, 0.5, 2); // cell (row 1, col 1): centre (12, 12), 16 px
  put(16, 0, 0.8, 0.75, 1); // overlaps the first: suppressed
  put(8, 14, 0.3, 0.5, 1); // below the threshold
  const faces = decodeYunet(out, 64, 32, 0.5);
  assert.equal(faces.length, 1);
  const [f] = faces as [number[]];
  assert.ok(Math.abs((f[14] as number) - 0.9) < 1e-6, 'score: the geometric mean of class and objectness');
  assert.deepEqual(f.slice(0, 4).map((v) => Math.round(v * 100) / 100), [4, 4, 16, 16]);
  assert.deepEqual(f.slice(4, 8).map((v) => Math.round(v * 100) / 100), [10, 10, 14, 10], 'eyes, in pixels');
});

test('the light on a face is the mean brightness of its middle', () => {
  const W = 40;
  const data = new Uint8Array(W * W * 3).fill(200);
  for (let y = 10; y < 20; y++) for (let x = 10; x < 20; x++) data.fill(20, (y * W + x) * 3, (y * W + x) * 3 + 3);
  assert.equal(faceLight({ data, width: W, height: W }, [5, 5, 20, 20]), 20);
  assert.equal(faceLight({ data, width: W, height: W }, [-50, -50, 2, 2]), 255, 'a face off the image is not called dark');
});

test("the QR photo's compression decides its condition; anything but a lossy WebP gets the mildest", async () => {
  const photo = await sharp({ create: { width: 64, height: 80, channels: 3, background: { r: 120, g: 90, b: 70 } } })
    .composite([{ input: Buffer.from('<svg width="64" height="80"><circle cx="32" cy="36" r="20" fill="#d9a"/><rect x="20" y="30" width="8" height="4"/><rect x="36" y="30" width="8" height="4"/></svg>') }])
    .png()
    .toBuffer();
  const q: number[] = [];
  for (const quality of [95, 60, 25, 5]) {
    const webp = new Uint8Array(await sharp(photo).webp({ quality }).toBuffer());
    const v = vp8Quantizer(webp);
    assert.ok(v !== null, `quality ${quality}`);
    q.push(v.base);
  }
  assert.ok(q.every((v, i) => i === 0 || v >= (q[i - 1] as number)), `lower quality, coarser quantizer: ${q}`);
  assert.equal(conditionFor(new Uint8Array(await sharp(photo).webp({ quality: 95 }).toBuffer())), 'ied17_q25');
  assert.equal(conditionFor(new Uint8Array(await sharp(photo).webp({ quality: 10 }).toBuffer())), 'ied17_q17');
  // libwebp through sharp stops short of the coarsest quantizers some cards carry (115 and up).
  assert.deepEqual([60, 76, 77, 114, 115, 127].map(conditionForQuantizer), ['ied17_q25', 'ied17_q25', 'ied17_q17', 'ied17_q17', 'ied14_q0', 'ied14_q0']);
  assert.equal(conditionFor(new Uint8Array(photo)), 'ied17_q25', 'PNG');
  assert.equal(vp8Quantizer(new Uint8Array(10)), null, 'too short to be anything');
});
