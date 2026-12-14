// Public types of @fayda-verify/capture.

import type { FaydaResult, VerifyOptions } from '@fayda-verify/core';
import type { LivenessStringOverrides } from './liveness-strings.js';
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

// ---- <fayda-liveness> ---------------------------------------------------------------------------

/**
 * Where `<fayda-liveness>` is in its flow.
 * - `idle`: nothing running; the start sheet is shown.
 * - `starting`: opening the front camera and a check on the server.
 * - `checking`: frames stream to the server, which says what to do next.
 * - `verifying`: the movements are over; waiting for the server's verdict.
 * - `done`: the verdict arrived through `fayda-liveness`, passed or not.
 * - `error`: the camera or the server could not be used; see the `fayda-error` event.
 */
export type LivenessState = 'idle' | 'starting' | 'checking' | 'verifying' | 'done' | 'error';

/** The movements a server may ask for. `look_up` and `look_down` are opt-in on the server. */
export type LivenessChallenge = 'turn_left' | 'turn_right' | 'closer' | 'look_up' | 'look_down';

/** Guidance from the server while checking, shown under the instruction. */
export type LivenessHint =
  | 'NO_FACE'
  | 'ONE_FACE'
  | 'COME_CLOSER'
  | 'MOVE_BACK'
  | 'CENTRE'
  | 'TOO_DARK'
  | 'DIM'
  | 'LOOK_STRAIGHT'
  | 'HOLD_STILL'
  | 'OTHER_WAY'
  | 'NOT_THAT'
  | 'AGAIN'
  | 'ANOTHER'
  | 'HOLD';

/**
 * Why a check did not pass, as far as the user is told. The server knows more; it deliberately says
 * only what helps an honest user try again.
 */
export type LivenessReason =
  /** Too many movements went unanswered in time. */
  | 'CHALLENGE_TIMEOUT'
  /** The face did not come back to the middle between movements. */
  | 'NO_RETURN'
  /** Movements other than the ones asked for. */
  | 'WRONG_MOVE'
  /** The face was never seen straight on. */
  | 'NO_BASELINE'
  /** The whole check took too long. */
  | 'SESSION_TIMEOUT'
  /** Live, but the card's photo has no usable face, so no comparison was made. */
  | 'NO_FACE_IN_CARD'
  /** Any other check failed. */
  | 'NOT_CONFIRMED';

export type LivenessErrorCode =
  | 'INSECURE_CONTEXT'
  | 'CAMERA_UNSUPPORTED'
  | 'CAMERA_DENIED'
  | 'CAMERA_NOT_FOUND'
  | 'CAMERA_IN_USE'
  | 'CAMERA_FAILED'
  /** The check could not be started: the server is unreachable or refused. */
  | 'SERVER_UNAVAILABLE'
  /** The server stopped taking frames mid-check (expired, restarted, network lost). */
  | 'SESSION_LOST';

export interface LivenessError {
  readonly code: LivenessErrorCode;
  readonly message: string;
}

/**
 * One step of the server's check, as a fayda-verify `LivenessGateway` sends it to the browser after
 * each frame. Only the current movement is ever named: the ones to come stay on the server.
 */
export interface LivenessView {
  readonly state: 'baseline' | 'challenge' | 'neutral' | 'done' | 'failed';
  /** Movements done so far. */
  readonly step: number;
  /** Movements in the check (it can grow when a missed one is replaced). */
  readonly total: number;
  readonly hint: LivenessHint | null;
  /** The movement asked for now, while `state` is `challenge`. */
  readonly challenge: LivenessChallenge | null;
  /** How far the movement (or the hold before it) has come: 0 to 1, below 0 the wrong way. */
  readonly progress: number;
  /** Time left for the current movement, while `state` is `challenge`. */
  readonly remainingMs: number | null;
  /** Why the check ended, when `state` is `failed`. */
  readonly reason: LivenessReason | null;
}

/**
 * The end of a check: the `detail` of the `fayda-liveness` event and what `checkFaydaLiveness`
 * resolves with.
 *
 * ADVISORY ONLY. The server that ran the check keeps its verdict; your server must look it up by
 * `session` (`gateway.take(session)` in fayda-verify) before acting on it. A page can be made to
 * fire this event with anything.
 */
export interface LivenessOutcome {
  /** The check's id on your server. */
  readonly session: string;
  /** Live, and the same person as the card's photo when the server compared one. Null when the server does not say. */
  readonly passed: boolean | null;
  /** Null when the server does not say (fayda-verify's `revealOutcome: false`). */
  readonly live: boolean | null;
  /** The comparison with the card's photo, or null when none was made. */
  readonly match: 'strong' | 'weak' | 'none' | null;
  readonly reason: LivenessReason | null;
}

/** Settings shared by the `<fayda-liveness>` element (as properties) and `checkFaydaLiveness`. */
export interface LivenessOptions {
  /**
   * Where the server's liveness routes are mounted: `start`, `frame` and `finish` are POSTed below it.
   * Default `/fayda/liveness`. Use your own origin: frames are personal data.
   */
  endpoint?: string;
  /** UI language: `'en'` or `'am'`. Default: the nearest `lang` attribute, else English. */
  lang?: string;
  /** Colours, radii and font: the same theme as `<fayda-capture>`, `--fayda-*` properties included. */
  theme?: CaptureTheme;
  /** Replacements for individual UI texts. */
  strings?: LivenessStringOverrides;
  /** Extra request headers for every call to `endpoint`, for example a CSRF token. */
  headers?: Record<string, string>;
  /** Vibrate briefly as each movement is done, where supported. Default true. */
  haptics?: boolean;
  /** Long edge of the frames sent, in pixels, 240 to 960. Default 480. */
  frameSize?: number;
  /** JPEG quality of the frames sent, 0.5 to 0.95. Default 0.72. */
  jpegQuality?: number;
  /**
   * Say on the done screen how the check went (live, matched with the card…). Default true. With
   * false, the done screen only says the check is complete and offers Continue; your page then shows
   * what your server decided. For flows where a person reviews what the checks could not settle, or
   * the result is not the user's to see.
   */
  showOutcome?: boolean;
}
