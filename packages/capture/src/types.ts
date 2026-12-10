// Public types of @fayda-verify/capture.

import type { FaydaResult, VerifyOptions } from '@fayda-verify/core';
import type { StringOverrides } from './strings.js';
import type { CaptureTheme } from './theme.js';

export interface Point {
  readonly x: number;
  readonly y: number;
}

/** Corners of a detected QR symbol: top-left, top-right, bottom-right, bottom-left (symbol order). */
export type Quad = readonly [Point, Point, Point, Point];

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * Where the component is in its flow.
 * - `idle`: nothing running; the start sheet is shown.
 * - `starting`: asking for the camera and loading the decoder.
 * - `scanning`: live camera, looking for the QR code.
 * - `processing`: checking an uploaded photo.
 * - `review`: a photo was taken and awaits "use" or "retake".
 * - `done`: the capture was delivered through `fayda-capture`.
 * - `error`: the camera or the decoder could not be used; see the `fayda-error` event.
 */
export type CaptureState = 'idle' | 'starting' | 'scanning' | 'processing' | 'review' | 'done' | 'error';

/** What the user is being told to do while scanning. */
export type HintCode =
  | 'searching'
  | 'show-qr-side'
  | 'too-dark'
  | 'move-closer'
  | 'keep-in-frame'
  | 'hold-steady'
  | 'reading'
  | 'not-fayda'
  | 'signature-invalid'
  | 'captured';

export type CaptureErrorCode =
  /** The page is not a secure context (HTTPS or localhost), so the browser hides the camera. */
  | 'INSECURE_CONTEXT'
  /** The browser has no camera API. */
  | 'CAMERA_UNSUPPORTED'
  /** The user or a policy refused camera access. */
  | 'CAMERA_DENIED'
  /** No camera is attached. */
  | 'CAMERA_NOT_FOUND'
  /** Another app holds the camera, or the hardware failed. */
  | 'CAMERA_IN_USE'
  /** Any other getUserMedia failure. */
  | 'CAMERA_FAILED'
  /** The QR decoder (WebAssembly) could not be loaded or failed its integrity check. */
  | 'ENGINE_FAILED'
  /** An uploaded file is not a readable image. */
  | 'PHOTO_UNREADABLE'
  /** An uploaded photo contains no readable Fayda QR code. */
  | 'NO_QR_IN_PHOTO'
  /** An uploaded photo's QR signature is not valid while `requireValidSignature` is set. */
  | 'SIGNATURE_INVALID';

export interface CaptureError {
  readonly code: CaptureErrorCode;
  readonly message: string;
}

/**
 * A finished capture: the `detail` of the `fayda-capture` event and the value `captureFaydaCard`
 * resolves with.
 *
 * `image` is the very frame (or uploaded file) in which the QR code was decoded, so a server can
 * decode it again. `result` was computed in the browser and is therefore only a convenience for the
 * user interface: a server MUST verify `payloadBytes` (or `image`) itself before trusting anything.
 *
 * PRIVACY: `image`, `payload` and `result` contain personal data.
 */
export interface FaydaCapture {
  /** JPEG of the captured camera frame, or the uploaded file unchanged. */
  readonly image: Blob;
  readonly width: number;
  readonly height: number;
  readonly source: 'camera' | 'upload';
  /** The QR content exactly as stored in the symbol. Prefer this over `payload` for verification. */
  readonly payloadBytes: Uint8Array;
  /** `payloadBytes` decoded as UTF-8. */
  readonly payload: string;
  /** Parse and signature check done on this device with `verifyFaydaAsync`. Advisory only. */
  readonly result: FaydaResult;
  /** Corners of the QR code in `image` pixel coordinates. */
  readonly qr: Quad;
  /** Milliseconds since the Unix epoch. */
  readonly capturedAt: number;
}

/** Settings shared by the `<fayda-capture>` element (as properties) and `captureFaydaCard`. */
export interface CaptureOptions {
  /** UI language: `'en'` or `'am'`. Default: the nearest `lang` attribute, else English. */
  lang?: string;
  /** Colours, radii and font. See {@link CaptureTheme}; `--fayda-*` CSS custom properties work too. */
  theme?: CaptureTheme;
  /** Replacements for individual UI texts. */
  strings?: StringOverrides;
  /** Options for the on-device signature check, for example `publicKeys`. */
  verifyOptions?: VerifyOptions;
  /** Take the photo only when the QR signature verifies. Default false: capture, and report it. */
  requireValidSignature?: boolean;
  /** Show the "retake / use photo" step. Default true. */
  review?: boolean;
  /** Offer "upload a photo" as a fallback. Uploaded photos pass the same QR check. Default true. */
  allowUpload?: boolean;
  /** Preferred camera. Default `'environment'` (the back camera on phones). */
  facing?: 'environment' | 'user';
  /** `'frame'`: the whole camera frame (default). `'visible'`: only the part shown on screen. */
  crop?: 'frame' | 'visible';
  /** JPEG quality of the captured frame, 0.5 to 1. Default 0.92. */
  jpegQuality?: number;
  /** Ideal long edge of the camera stream in pixels. Default 1920. */
  resolution?: number;
  /** How long the QR must stay readable and still before the photo is taken. Default 600 ms. */
  holdMs?: number;
  /** Vibrate briefly on capture where supported. Default true. */
  haptics?: boolean;
  /** Load the decoder's WebAssembly from this URL instead of the copy embedded in the package. */
  wasmUrl?: string;
  /** Run the decoder from this worker script (for sites whose CSP forbids `blob:` workers). */
  workerUrl?: string;
}
