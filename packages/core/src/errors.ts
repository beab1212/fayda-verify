import type { ErrorCode, VerifyReason } from './generated/result-schema.js';

/** Every {@link ErrorCode}, in a stable order. Codes are never renamed or removed. */
export const ERROR_CODES: readonly ErrorCode[] = Object.freeze([
  'NO_QR_FOUND',
  'QR_UNREADABLE',
  'NOT_FAYDA',
  'UNSUPPORTED_VERSION',
  'INPUT_TOO_LARGE',
  'PDF_NOT_ALLOWED',
]);

/** Every {@link VerifyReason}, in a stable order. Reasons are never renamed or removed. */
export const VERIFY_REASONS: readonly VerifyReason[] = Object.freeze([
  'SIGNATURE_MISSING',
  'MALFORMED_JWS',
  'MALFORMED_SIGNATURE',
  'UNSUPPORTED_ALGORITHM',
  'UNSUPPORTED_VERSION',
  'NO_TRUSTED_KEY',
  'INVALID_SIGNATURE',
]);

/**
 * A short, user-displayable remediation hint for each error code. Safe to show to the person
 * holding the card: hints never contain input data.
 */
export const ERROR_HINTS: Readonly<Record<ErrorCode, string>> = Object.freeze({
  NO_QR_FOUND: 'No QR code was found. Ask the person to retake the photo with the whole QR code in frame.',
  QR_UNREADABLE: 'A QR code was found but could not be read. Move closer, hold the camera steady, improve lighting and avoid glare.',
  NOT_FAYDA: 'This is not a Fayda credential. It is likely the wrong side of the card or a different document.',
  UNSUPPORTED_VERSION: 'This Fayda credential uses a format version this software does not accept. Update the software or use another verification channel.',
  INPUT_TOO_LARGE: 'The input is larger than any genuine Fayda credential. Provide only the card photo, PDF or QR text.',
  PDF_NOT_ALLOWED: 'PDF files are not accepted here. Send a photo of the side of the card with the QR code instead.',
});

/** Operator-facing explanations for each verification reason. Never contain input data. */
export const VERIFY_REASON_HINTS: Readonly<Record<VerifyReason, string>> = Object.freeze({
  SIGNATURE_MISSING: 'The credential carries no signature. Treat it as unverified.',
  MALFORMED_JWS: 'The signature segment is not a well-formed detached JWS. Treat the credential as unverified.',
  MALFORMED_SIGNATURE: 'The signature structure is malformed. Treat the credential as unverified.',
  UNSUPPORTED_ALGORITHM: 'The credential declares a signature algorithm outside the allow-list. Treat it as unverified.',
  UNSUPPORTED_VERSION: 'The payload version is not accepted, so no key is bound to it. Treat the credential as unverified.',
  NO_TRUSTED_KEY: 'No configured trusted key applies to this credential format and version.',
  INVALID_SIGNATURE: 'The signature does not match the credential under any trusted key. It may be altered or forged.',
});

/** Fixed, structural error messages. Messages never embed input data. */
export const ERROR_MESSAGES = Object.freeze({
  tooLarge: 'input exceeds the maximum accepted length',
  notWellFormedText: 'input is not well-formed Unicode text',
  notFaydaShape: 'input does not have the structure of any enabled credential format',
  missingMarkers: 'input lacks the :DLT: and :SIGN: delimiters of the Fayda text format',
  markerOrder: 'the :SIGN: delimiter precedes the :DLT: delimiter',
  faceSegmentShape: 'the segment before :DLT: contains a colon',
  emptyName: 'the positional full-name segment is empty',
  notUtf8: 'the field section is not valid UTF-8',
  versionMissing: 'the payload declares no V (version) field',
  versionMalformed: 'the V (version) field is not a decimal integer',
  versionDuplicate: 'the V (version) field appears more than once',
  versionNotAccepted: 'the payload version is not among the accepted versions',
  internal: 'internal decoder failure on malformed input',
  base45: 'input is not valid Base45',
  inflate: 'compressed content is malformed',
  inflateTooLarge: 'compressed content expands beyond the permitted size or ratio',
  cbor: 'content is not well-formed CBOR within limits',
  cwtShape: 'content is not a COSE_Sign1-wrapped CWT carrying claim 169',
  vcShape: 'content is not a JSON-LD verifiable credential with a credentialSubject',
});

/**
 * Thrown only for programmer errors: invalid options, an unparseable or too-weak public key, a
 * wrong argument type. Never thrown for bad credential data, which is reported in the result.
 * Messages never contain credential data.
 */
export class FaydaUsageError extends TypeError {
  readonly code = 'FAYDA_USAGE' as const;
  constructor(message: string) {
    super(message);
    this.name = 'FaydaUsageError';
  }
}
