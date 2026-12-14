import sharp from 'sharp';
import { FaydaUsageError, type FaydaFace } from '@fayda-verify/core';

export interface FaceJpegOptions {
  /** Output edge length in pixels (square, centre-cropped). Default: keep the original size. */
  size?: number;
  /** JPEG quality 1-100. Default 85. */
  quality?: number;
}

/**
 * Re-encodes the embedded face (WebP on Fayda cards) as JPEG, for systems that cannot display WebP.
 * In memory only; nothing is written to disk.
 *
 * PRIVACY: the output is biometric-adjacent personal data. Do not log or persist it without a lawful
 * basis. Verifying a signature is not consent to store the subject's biometrics.
 */
export async function faceAsJpeg(face: FaydaFace | Uint8Array, opts: FaceJpegOptions = {}): Promise<Uint8Array> {
  const bytes = face instanceof Uint8Array ? face : face.bytes;
  if (!(bytes instanceof Uint8Array)) throw new FaydaUsageError('faceAsJpeg needs result.face (requested with includeFace: true) or image bytes');
  const { size, quality = 85 } = opts;
  if (size !== undefined && (!Number.isInteger(size) || size < 8 || size > 2048)) throw new FaydaUsageError('size must be an integer between 8 and 2048');
  if (!Number.isInteger(quality) || quality < 1 || quality > 100) throw new FaydaUsageError('quality must be an integer between 1 and 100');
  let p = sharp(bytes, { limitInputPixels: 16_000_000 });
  if (size !== undefined) p = p.resize(size, size, { fit: 'cover', kernel: 'linear' });
  return new Uint8Array(await p.jpeg({ quality }).toBuffer());
}

export interface PhotoJpegOptions {
  /** Longest edge of the output, in pixels; smaller photos keep their size. Default 1600. */
  maxEdge?: number;
  /** JPEG quality 1-100. Default 82. */
  quality?: number;
}

/**
 * Re-encodes a photo (JPEG, PNG, WebP, AVIF…) as JPEG for keeping: turned upright by its EXIF
 * orientation, at most `maxEdge` pixels, and without metadata. The output carries no EXIF, GPS
 * position, camera details or embedded thumbnail. In memory only.
 *
 * PRIVACY: a photo of an ID card is personal data. Keep it only with a lawful basis, and only as long
 * as you need it.
 */
export async function photoAsJpeg(photo: Uint8Array, opts: PhotoJpegOptions = {}): Promise<Uint8Array> {
  if (!(photo instanceof Uint8Array)) throw new FaydaUsageError('photoAsJpeg needs image bytes');
  const { maxEdge = 1600, quality = 82 } = opts;
  if (!Number.isInteger(maxEdge) || maxEdge < 16 || maxEdge > 8192) throw new FaydaUsageError('maxEdge must be an integer between 16 and 8192');
  if (!Number.isInteger(quality) || quality < 1 || quality > 100) throw new FaydaUsageError('quality must be an integer between 1 and 100');
  const p = sharp(photo, { limitInputPixels: 40_000_000 })
    .rotate() // EXIF orientation, before the metadata goes
    .resize(maxEdge, maxEdge, { fit: 'inside', withoutEnlargement: true });
  return new Uint8Array(await p.jpeg({ quality }).toBuffer()); // sharp writes no metadata unless asked
}
