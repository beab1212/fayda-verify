// fayda-verify — everything in one install: the core parser/verifier, image and PDF scanning, a CLI
// (`npx fayda-verify`), and framework adapters (fayda-verify/express, /fastify, /next).
// Not affiliated with or endorsed by the National ID Program (NIDP).

export * from '@fayda-verify/core';
// The scanning FaydaVerifier extends the core one with scan(); it deliberately shadows the core export.
export { FaydaVerifier, scanFayda, verifyFaydaImage, faceAsJpeg, DEFAULT_MAX_INPUT_BYTES, MAX_EDGE } from '@fayda-verify/scan';
export type { ScanInput, ScanOptions, FaceJpegOptions } from '@fayda-verify/scan';
