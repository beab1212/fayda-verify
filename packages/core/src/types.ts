import type {
  CredentialFormat,
  ErrorCode,
  FaydaFaceJson,
  FaydaResultJson,
  ValidityReason,
  VerifyReason,
} from './generated/result-schema.js';
import type { FaydaCodec } from './codecs/types.js';

export type {
  CredentialFormat,
  ErrorCode,
  FaceFormat,
  FaydaError,
  FaydaFaceJson,
  FaydaFields,
  FaydaIssue,
  FaydaMeta,
  FaydaRaw,
  FaydaResultJson,
  FaydaSignature,
  FaydaValidity,
  Gender,
  IssueCode,
  KeySource,
  ValidityReason,
  VerifyReason,
} from './generated/result-schema.js';

/** A credential format identifier, i.e. the id of a codec. */
export type CredentialFormatId = Exclude<CredentialFormat, null>;

/**
 * The embedded face photograph.
 *
 * PRIVACY: biometric-adjacent personal data. Only present when `includeFace: true` was passed.
 * Never log it, never cache it, never persist it without a lawful basis and the subject's
 * informed consent. Verifying a signature is not consent to store the subject's biometrics.
 */
export interface FaydaFace extends FaydaFaceJson {
  /** The image file bytes exactly as embedded in the credential. Omitted from JSON output. */
  readonly bytes: Uint8Array;
}

/**
 * The single result shape returned by every parse, verify and scan entry point.
 *
 * - `parsed` says the input was decoded. It says nothing about authenticity.
 * - `signature.signatureValid` says the credential is unaltered and was signed by a trusted key.
 *   It does NOT say the card is current, unrevoked, unexpired, or that the presenter is its subject.
 *
 * PRIVACY: `fields`, `raw` and `face` contain personal data. Use {@link redact} before logging.
 */
export interface FaydaResult extends Omit<FaydaResultJson, 'face'> {
  face?: FaydaFace;
}

/** Signature algorithms on the allow-list. The key's type decides which one is used, never the token. */
export type SignatureAlgorithm = 'RS256' | 'EdDSA' | 'ES256' | 'ES384' | 'ES512';

/** Structural stand-in for Node's KeyObject, so these types do not depend on @types/node. */
export interface KeyObjectLike {
  readonly type: string;
  readonly asymmetricKeyType?: string | undefined;
}

/**
 * A public key the caller trusts, with optional binding.
 *
 * Bind keys as narrowly as you can: a key bound to `versions: [4]` can never verify a payload that
 * declares another version, which defeats downgrade and cross-version substitution.
 */
export interface TrustedKey {
  /** PEM SubjectPublicKeyInfo (`-----BEGIN PUBLIC KEY-----`). In Node, a public KeyObject is also accepted. */
  readonly key: string | KeyObjectLike;
  /** Payload versions this key may verify. Omitted: any version. */
  readonly versions?: readonly number[];
  /** Credential formats this key may verify. Omitted: any format whose algorithm matches the key type. */
  readonly formats?: readonly CredentialFormatId[];
  /** Free-text label echoed back as `signature.keyLabel`. Must not contain personal data. */
  readonly label?: string;
}

/** A PEM string or a {@link TrustedKey}. */
export type PublicKeyInput = string | TrustedKey;

export interface KeyResolverContext {
  readonly format: CredentialFormatId;
  readonly payloadVersion: number | null;
  readonly algorithm: SignatureAlgorithm;
}

/**
 * Called once per verification to supply candidate keys. Must be synchronous and must not perform
 * network I/O implicitly: fetch and verify keys out of band, then return them from memory.
 */
export type KeyResolver = (ctx: KeyResolverContext) => readonly PublicKeyInput[];

export type PublicKeysOption = PublicKeyInput | readonly PublicKeyInput[] | KeyResolver;

export interface ParseOptions {
  /**
   * Return the face photograph in `result.face`. Default `false`.
   * PRIVACY: request it only when your process needs to display it to a human verifier.
   */
  includeFace?: boolean;
  /** Return the full input text as `result.raw.payload`. Default `false`: it embeds the face. */
  includeRaw?: boolean;
  /**
   * Maximum accepted input length in characters, and in UTF-8 bytes. Default 4296, the largest
   * payload a QR symbol can carry; cannot exceed 16384.
   */
  maxPayloadLength?: number;
  /** Fayda text-format versions to accept. Default `[2, 3, 4]`. */
  acceptVersions?: readonly number[];
  /**
   * Codecs to try, in order. Default: the Fayda text codec only. The experimental MOSIP codecs
   * (claim169Codec, pixelPassCodec) are opt-in. A codec is trusted code: it decides which bytes are
   * signed, so pass only codecs you have reviewed.
   */
  codecs?: readonly FaydaCodec[];
}

export interface VerifyOptions extends ParseOptions {
  /**
   * Keys to trust. When given, they REPLACE the bundled NIDP keys unless `useBundledKeys: true`.
   * Keys are tried in order; the first that verifies is reported.
   */
  publicKeys?: PublicKeysOption;
  /** Also trust the bundled keys. Default: `true` when `publicKeys` is absent, otherwise `false`. */
  useBundledKeys?: boolean;
  /** Clock used for credential validity windows (MOSIP formats). Default: the current time. */
  now?: Date;
}

/** What the integrator expects of the credential, for predicate mode. */
export interface Expectations {
  /** Expected gender. */
  gender?: 'M' | 'F' | 'O';
  /** Expected card number (FAN). Spaces and hyphens are ignored. */
  fan?: string;
  /** Clock for the age predicate. Default: the current time. */
  now?: Date;
}

/**
 * Predicate-mode answer: the decisions a server usually needs, with no personal data.
 *
 * Every predicate is `null` unless the signature is valid, and `null` when the credential lacks the
 * field or no expectation was given. Treat `null` as "not satisfied".
 */
export interface FaydaPredicates {
  readonly signatureValid: boolean;
  /**
   * The subject has reached 18 years on today's UTC calendar date.
   * CAVEAT: for the Fayda text format this relies on the D field being the Gregorian date of birth,
   * which is observed but not confirmed by NIDP.
   */
  readonly isOver18: boolean | null;
  readonly genderMatches: boolean | null;
  readonly fanMatchesExpected: boolean | null;
  /** The error code, verification reason or validity reason behind a null/negative answer, if any. */
  readonly code: ErrorCode | VerifyReason | ValidityReason | null;
}
