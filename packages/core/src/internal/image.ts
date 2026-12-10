// Container sniffing and intrinsic-dimension parsing for face images. No image library, no decoding
// of pixel data: only header fields are read, with every offset bounds-checked.

import type { FaceFormat } from '../generated/result-schema.js';

export interface ImageInfo {
  format: FaceFormat;
  width?: number;
  height?: number;
}

function u16le(b: Uint8Array, o: number): number {
  return (b[o] as number) | ((b[o + 1] as number) << 8);
}
function u24le(b: Uint8Array, o: number): number {
  return (b[o] as number) | ((b[o + 1] as number) << 8) | ((b[o + 2] as number) << 16);
}
function u32be(b: Uint8Array, o: number): number {
  return (((b[o] as number) << 24) >>> 0) + ((b[o + 1] as number) << 16) + ((b[o + 2] as number) << 8) + (b[o + 3] as number);
}
function ascii(b: Uint8Array, o: number, s: string): boolean {
  if (o + s.length > b.length) return false;
  for (let i = 0; i < s.length; i++) if (b[o + i] !== s.charCodeAt(i)) return false;
  return true;
}

/** True when the bytes are a RIFF/WEBP container. */
export function isWebp(b: Uint8Array): boolean {
  return ascii(b, 0, 'RIFF') && ascii(b, 8, 'WEBP');
}

/**
 * Reads the canvas size from a WebP file's first chunk (VP8, VP8L or VP8X).
 * Returns null when the header is truncated or inconsistent.
 */
export function webpDimensions(b: Uint8Array): { width: number; height: number } | null {
  if (!isWebp(b) || b.length < 30) return null;
  if (ascii(b, 12, 'VP8X')) {
    // Extended format: 24-bit canvas width-1 and height-1 at offsets 24 and 27.
    return { width: u24le(b, 24) + 1, height: u24le(b, 27) + 1 };
  }
  if (ascii(b, 12, 'VP8L')) {
    // Lossless: signature byte 0x2f, then 14-bit width-1 and 14-bit height-1, little-endian bit packed.
    if (b[20] !== 0x2f) return null;
    const bits = (b[21] as number) | ((b[22] as number) << 8) | ((b[23] as number) << 16) | ((b[24] as number) << 24);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (ascii(b, 12, 'VP8 ')) {
    // Lossy: 3-byte frame tag, start code 9d 01 2a, then 14-bit width and height (top 2 bits are scale).
    if (b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a) return null;
    const w = u16le(b, 26) & 0x3fff;
    const h = u16le(b, 28) & 0x3fff;
    return w > 0 && h > 0 ? { width: w, height: h } : null;
  }
  return null;
}

/** Walks JPEG marker segments to the first start-of-frame and reads its size. Bounded by the input length. */
export function jpegDimensions(b: Uint8Array): { width: number; height: number } | null {
  let p = 2;
  while (p + 9 < b.length) {
    if (b[p] !== 0xff) return null;
    const marker = b[p + 1] as number;
    if (marker === 0xff) {
      p++; // fill byte
      continue;
    }
    const len = ((b[p + 2] as number) << 8) | (b[p + 3] as number);
    if (len < 2) return null;
    // SOF0-SOF15 except DHT (C4), JPG (C8) and DAC (CC).
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      const h = ((b[p + 5] as number) << 8) | (b[p + 6] as number);
      const w = ((b[p + 7] as number) << 8) | (b[p + 8] as number);
      return w > 0 && h > 0 ? { width: w, height: h } : null;
    }
    if (marker === 0xd9 || marker === 0xda) return null; // end of image / start of scan before any frame
    p += 2 + len;
  }
  return null;
}

/** Identifies a face image container by magic bytes. Used for MOSIP codecs where the format may vary. */
export function sniffImage(b: Uint8Array): ImageInfo | null {
  if (isWebp(b)) {
    const d = webpDimensions(b);
    return d ? { format: 'webp', ...d } : { format: 'webp' };
  }
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    const d = jpegDimensions(b);
    return d ? { format: 'jpeg', ...d } : { format: 'jpeg' };
  }
  if (b.length >= 24 && ascii(b, 0, '\x89PNG\r\n\x1a\n') && ascii(b, 12, 'IHDR')) {
    return { format: 'png', width: u32be(b, 16), height: u32be(b, 20) };
  }
  // JPEG 2000: JP2 signature box, or a raw codestream (SOC + SIZ markers).
  if (b.length >= 12 && u32be(b, 0) === 12 && ascii(b, 4, 'jP  ')) return { format: 'jp2' };
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0x4f && b[2] === 0xff && b[3] === 0x51) return { format: 'jp2' };
  // AVIF: ISO-BMFF ftyp box with an avif/avis brand.
  if (b.length >= 12 && ascii(b, 4, 'ftyp') && (ascii(b, 8, 'avif') || ascii(b, 8, 'avis'))) return { format: 'avif' };
  return null;
}

export const FACE_MIME: Record<FaceFormat, string> = {
  webp: 'image/webp',
  jpeg: 'image/jpeg',
  jp2: 'image/jp2',
  avif: 'image/avif',
  png: 'image/png',
};
