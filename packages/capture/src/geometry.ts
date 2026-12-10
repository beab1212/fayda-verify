// Pure geometry for the capture view: no DOM, so it is unit-tested under Node.

import type { Point, Quad, Rect } from './types.js';

/** ISO/IEC 7810 ID-1, the size of the Fayda card: 85.60 mm by 53.98 mm. */
export const CARD_ASPECT = 85.6 / 53.98;

export interface CoverTransform {
  /** View pixels per frame pixel. */
  readonly scale: number;
  /** Offset of the frame's origin in view pixels (negative when the frame overflows the view). */
  readonly dx: number;
  readonly dy: number;
  /** The part of the frame that is visible, in frame pixels. */
  readonly visible: Rect;
}

/** How a frame is laid out by `object-fit: cover`: scaled to fill the view, centred, overflow cut off. */
export function coverTransform(frameW: number, frameH: number, viewW: number, viewH: number): CoverTransform {
  if (frameW <= 0 || frameH <= 0 || viewW <= 0 || viewH <= 0) {
    return { scale: 1, dx: 0, dy: 0, visible: { x: 0, y: 0, width: Math.max(0, frameW), height: Math.max(0, frameH) } };
  }
  const scale = Math.max(viewW / frameW, viewH / frameH);
  const dx = (viewW - frameW * scale) / 2;
  const dy = (viewH - frameH * scale) / 2;
  const width = Math.min(frameW, viewW / scale);
  const height = Math.min(frameH, viewH / scale);
  return { scale, dx, dy, visible: { x: (frameW - width) / 2, y: (frameH - height) / 2, width, height } };
}

/** Maps a frame point to view pixels. `mirror` flips horizontally, as a mirrored selfie preview does. */
export function toView(p: Point, t: CoverTransform, viewW: number, mirror: boolean): Point {
  const x = p.x * t.scale + t.dx;
  return { x: mirror ? viewW - x : x, y: p.y * t.scale + t.dy };
}

/** The card-shaped guide, centred in the camera box with a margin all round. */
export function guideRect(viewW: number, viewH: number): Rect {
  const width = Math.max(0, Math.min(viewW * 0.86, viewH * 0.8 * CARD_ASPECT, 720));
  const height = width / CARD_ASPECT;
  return { x: (viewW - width) / 2, y: (viewH - height) / 2, width, height };
}

/** How a frame is laid out by `object-fit: contain`: scaled to fit inside the view, centred. */
export function containTransform(frameW: number, frameH: number, viewW: number, viewH: number): CoverTransform {
  if (frameW <= 0 || frameH <= 0 || viewW <= 0 || viewH <= 0) {
    return { scale: 1, dx: 0, dy: 0, visible: { x: 0, y: 0, width: Math.max(0, frameW), height: Math.max(0, frameH) } };
  }
  const scale = Math.min(viewW / frameW, viewH / frameH);
  return { scale, dx: (viewW - frameW * scale) / 2, dy: (viewH - frameH * scale) / 2, visible: { x: 0, y: 0, width: frameW, height: frameH } };
}

export function quadOf(flat: ArrayLike<number>): Quad {
  const p = (i: number): Point => ({ x: flat[i * 2] ?? 0, y: flat[i * 2 + 1] ?? 0 });
  return [p(0), p(1), p(2), p(3)];
}

const dist = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);

/** Mean edge length: the size of the symbol on screen, whatever its rotation. */
export function quadSide(q: Quad): number {
  return (dist(q[0], q[1]) + dist(q[1], q[2]) + dist(q[2], q[3]) + dist(q[3], q[0])) / 4;
}

export function quadCenter(q: Quad): Point {
  return { x: (q[0].x + q[1].x + q[2].x + q[3].x) / 4, y: (q[0].y + q[1].y + q[2].y + q[3].y) / 4 };
}

/**
 * Largest distance any corner moved between two detections. Corners are matched by nearest
 * neighbour, not by index, because the decoder may report a rotated symbol's corners in another order.
 */
export function quadShift(a: Quad, b: Quad): number {
  let worst = 0;
  for (const p of a) worst = Math.max(worst, Math.min(dist(p, b[0]), dist(p, b[1]), dist(p, b[2]), dist(p, b[3])));
  return worst;
}

/** True when every corner lies inside `r`, shrunk by `margin` on each side. */
export function quadInside(q: Quad, r: Rect, margin = 0): boolean {
  return q.every((p) => p.x >= r.x + margin && p.x <= r.x + r.width - margin && p.y >= r.y + margin && p.y <= r.y + r.height - margin);
}

export function translateQuad(q: Quad, dx: number, dy: number): Quad {
  const m = (p: Point): Point => ({ x: p.x + dx, y: p.y + dy });
  return [m(q[0]), m(q[1]), m(q[2]), m(q[3])];
}

/** Moves `from` a fraction `k` of the way to `to` (for smooth on-screen tracking). */
export function lerpQuad(from: Quad, to: Quad, k: number): Quad {
  const m = (a: Point, b: Point): Point => ({ x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k });
  return [m(from[0], to[0]), m(from[1], to[1]), m(from[2], to[2]), m(from[3], to[3])];
}
