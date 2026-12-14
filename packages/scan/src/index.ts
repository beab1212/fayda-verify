// @fayda-verify/scan — image and PDF input for @fayda-verify/core. Fully offline: the QR decoder
// (zxing-cpp compiled to WebAssembly) is loaded from local disk, never from a CDN.
// Not affiliated with or endorsed by the National ID Program (NIDP).

export { FaydaVerifier, scanFayda, verifyFaydaImage, DEFAULT_MAX_INPUT_BYTES } from './scanner.js';
export type { ScanInput, ScanOptions } from './scanner.js';
export { faceAsJpeg, photoAsJpeg } from './face.js';
export type { FaceJpegOptions, PhotoJpegOptions } from './face.js';
export { MAX_EDGE } from './raster.js';
