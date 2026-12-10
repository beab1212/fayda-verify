import type { CaptureError, CaptureErrorCode } from './types.js';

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
