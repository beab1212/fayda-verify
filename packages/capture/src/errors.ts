import type { CaptureError, CaptureErrorCode, LivenessError, LivenessErrorCode } from './types.js';

/** An expected failure of the capture flow, carrying a stable code. Messages never contain card data. */
export class FaydaCaptureError extends Error implements CaptureError {
  readonly code: CaptureErrorCode;

  constructor(code: CaptureErrorCode, message: string) {
    super(message);
    this.name = 'FaydaCaptureError';
    this.code = code;
  }
}

export function toCaptureError(err: unknown, fallback: CaptureErrorCode): FaydaCaptureError {
  if (err instanceof FaydaCaptureError) return err;
  return new FaydaCaptureError(fallback, err instanceof Error ? err.message : 'unexpected failure');
}

/** An expected failure of the face liveness check, carrying a stable code. Messages never contain personal data. */
export class FaydaLivenessError extends Error implements LivenessError {
  readonly code: LivenessErrorCode;

  constructor(code: LivenessErrorCode, message: string) {
    super(message);
    this.name = 'FaydaLivenessError';
    this.code = code;
  }
}

const CAMERA_CODES: ReadonlySet<string> = new Set(['INSECURE_CONTEXT', 'CAMERA_UNSUPPORTED', 'CAMERA_DENIED', 'CAMERA_NOT_FOUND', 'CAMERA_IN_USE', 'CAMERA_FAILED']);

/** Camera failures keep their code (the camera is shared with the card capture); anything else gets `fallback`. */
export function toLivenessError(err: unknown, fallback: LivenessErrorCode): FaydaLivenessError {
  if (err instanceof FaydaLivenessError) return err;
  if (err instanceof FaydaCaptureError && CAMERA_CODES.has(err.code)) return new FaydaLivenessError(err.code as LivenessErrorCode, err.message);
  return new FaydaLivenessError(fallback, err instanceof Error ? err.message : 'unexpected failure');
}
