// Image decoding and the preprocessing ladder. sharp (libvips) decodes every common format, applies
// EXIF orientation, and resamples with a bilinear kernel. Nothing touches the disk.

import sharp from 'sharp';
import type { Raster } from './zxing.js';

/** Long-edge cap for any raster handed to the decoder. */
export const MAX_EDGE = 4500;
/** libvips refuses inputs above this many pixels (decompression-bomb guard). */
export const MAX_INPUT_PIXELS = 100_000_000;

let cacheDisabled = false;

/**
 * libvips keeps an in-memory cache of recent operations. It would hold decoded card images after a
 * scan, so it is switched off (process-wide) before the first decode.
 */
function noCache(): void {
  if (!cacheDisabled) {
    sharp.cache(false);
    cacheDisabled = true;
  }
}

function toRaster(data: Buffer, width: number, height: number): Raster {
  return { data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength), width, height };
}

/** Decodes an encoded image to oriented RGBA, downscaling if its long edge exceeds MAX_EDGE. */
export async function decodeImage(bytes: Uint8Array): Promise<Raster | null> {
  noCache();
  try {
    const img = sharp(bytes, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'none', sequentialRead: true }).rotate();
    const meta = await sharp(bytes, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'none' }).metadata();
    let w = meta.autoOrient?.width ?? meta.width;
    let h = meta.autoOrient?.height ?? meta.height;
    if (!w || !h) return null;
    const long = Math.max(w, h);
    if (long > MAX_EDGE) {
      const s = MAX_EDGE / long;
      w = Math.max(1, Math.round(w * s));
      h = Math.max(1, Math.round(h * s));
      img.resize(w, h, { kernel: 'linear', fit: 'fill' });
    }
    const { data, info } = await img.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    return toRaster(data, info.width, info.height);
  } catch {
    return null;
  }
}

/** Wraps already-decoded RGBA (e.g. from a PDF) and applies the long-edge cap. */
export async function fromRgba(rgba: Raster): Promise<Raster> {
  const long = Math.max(rgba.width, rgba.height);
  if (long <= MAX_EDGE) return rgba;
  return transform(rgba, MAX_EDGE / long, false, false);
}

/** Bilinear rescale, optional greyscale and optional contrast boost, returning RGBA. */
export async function transform(src: Raster, scale: number, grey: boolean, contrast: boolean): Promise<Raster> {
  noCache();
  let p = sharp(Buffer.from(src.data.buffer, src.data.byteOffset, src.data.byteLength), {
    raw: { width: src.width, height: src.height, channels: 4 },
    limitInputPixels: MAX_INPUT_PIXELS,
  });
  if (scale !== 1) {
    p = p.resize(Math.max(1, Math.round(src.width * scale)), Math.max(1, Math.round(src.height * scale)), { kernel: 'linear', fit: 'fill' });
  }
  if (grey) p = p.greyscale();
  if (contrast) p = p.normalise({ lower: 1, upper: 99 }).linear(1.3, -38);
  const { data, info } = await p.toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return toRaster(data, info.width, info.height);
}

/** Largest scale <= `want` keeping the long edge within MAX_EDGE. */
export function cappedScale(r: Raster, want: number): number {
  return Math.min(want, MAX_EDGE / Math.max(r.width, r.height));
}
