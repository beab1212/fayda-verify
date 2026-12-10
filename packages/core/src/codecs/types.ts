import type {
  CredentialFormat,
  ErrorCode,
  FaceFormat,
  FaydaFields,
  FaydaIssue,
  VerifyReason,
} from '../generated/result-schema.js';
import type { SignatureAlgorithm } from '../types.js';

/** The input as handed to codecs: trimmed bytes plus their strict UTF-8 decoding (null if invalid). */
export interface CodecInput {
  readonly bytes: Uint8Array;
  readonly text: string | null;
}

export interface DecodeContext {
  readonly acceptVersions: readonly number[];
}

/**
 * What the codec extracted for signature verification. The codec only locates the signed bytes and
 * the signature; the core decides which keys and algorithms may verify them. A codec can never
 * report a signature as valid by itself.
 */
export type SignatureEnvelope =
  | { readonly status: 'missing' }
  | { readonly status: 'malformed'; readonly reason: Extract<VerifyReason, 'MALFORMED_JWS' | 'MALFORMED_SIGNATURE'>; readonly declaredAlgorithm: string | null }
  | { readonly status: 'unsupported'; readonly declaredAlgorithm: string | null }
  | {
      readonly status: 'ready';
      readonly algorithm: SignatureAlgorithm;
      /** The exact bytes the signature covers. */
      readonly signingInput: Uint8Array;
      readonly signature: Uint8Array;
    };

export interface DecodedFace {
  readonly format: FaceFormat;
  readonly bytes: Uint8Array;
  readonly width?: number;
  readonly height?: number;
}

/** Times are seconds since the epoch. */
export interface DeclaredValidity {
  readonly issuedAt: number | null;
  readonly notBefore: number | null;
  readonly expiresAt: number | null;
}

export interface DecodedCredential {
  readonly format: Exclude<CredentialFormat, null>;
  readonly payloadVersion: number | null;
  readonly fields: FaydaFields;
  readonly issues: readonly FaydaIssue[];
  readonly face: DecodedFace | null;
  readonly rawMap: Readonly<Record<string, string>>;
  readonly validity: DeclaredValidity | null;
  readonly envelope: SignatureEnvelope;
  /**
   * A top-level problem that still allows a partial result (currently only UNSUPPORTED_VERSION).
   * When set, `fields` and `face` are empty: data from an unmodelled version is never interpreted.
   */
  readonly error: { readonly code: ErrorCode; readonly message: string } | null;
}

export type CodecOutput =
  | { readonly kind: 'decoded'; readonly credential: DecodedCredential }
  | { readonly kind: 'error'; readonly code: ErrorCode; readonly message: string };

/**
 * A credential format. Codecs are passed explicitly (there is no global registry), so no
 * dependency can silently add a format. A codec is trusted code: it decides which bytes are signed.
 */
export interface FaydaCodec {
  readonly id: Exclude<CredentialFormat, null>;
  /** True for formats whose decoding is not yet validated against real credentials. */
  readonly experimental: boolean;
  /** Cheap structural check. Must not throw. */
  detect(input: CodecInput): boolean;
  /** Full decode. Must not throw on any input; the caller also guards against it. */
  decode(input: CodecInput, ctx: DecodeContext): CodecOutput;
}
