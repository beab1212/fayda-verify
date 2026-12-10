import type { CredentialFormatId, Expectations, FaydaPredicates, FaydaResult, SignatureAlgorithm, VerifyOptions } from './types.js';
import { resolveExpectations, resolveVerifyOptions, type ResolvedVerifyOptions } from './internal/options.js';
import type { NodeKey } from './keys/node.js';
import { decodeInput } from './parse.js';
import { toPredicates } from './predicates.js';
import { clock, credentialResult, errorResult, UNCHECKED_SIGNATURE } from './result.js';
import { staticNodeKeys, verifyWithResolved } from './verify.js';

/** Options for {@link FaydaVerifier}: the same as {@link VerifyOptions}, fixed at construction. */
export type VerifierOptions = VerifyOptions;

/** A log-safe description of one trusted key. */
export interface TrustedKeyInfo {
  readonly source: 'bundled' | 'caller';
  readonly fingerprint: string;
  readonly label: string | null;
  readonly algorithm: SignatureAlgorithm;
  readonly versions: readonly number[] | null;
  readonly formats: readonly CredentialFormatId[] | null;
}

/**
 * A reusable verifier for servers: options are validated and keys imported once, at construction,
 * so a bad key fails at boot rather than on the first request.
 *
 * ```ts
 * const verifier = new FaydaVerifier({ publicKeys: [pinnedPem], acceptVersions: [4] });
 * const result = verifier.verify(qrText);
 * if (result.signature.signatureValid) { ... }
 * ```
 */
export class FaydaVerifier {
  readonly #o: ResolvedVerifyOptions;
  readonly #keys: readonly NodeKey[];

  constructor(opts?: VerifierOptions) {
    this.#o = resolveVerifyOptions(opts);
    this.#keys = staticNodeKeys(this.#o.publicKeys, this.#o.useBundledKeys);
  }

  /** Parse without verifying. See {@link parseFayda}. */
  parse(payload: string | Uint8Array): FaydaResult {
    const start = clock();
    const d = decodeInput(payload, this.#o);
    if (d.kind === 'error') return errorResult(d.code, d.message, start);
    const env = d.credential.envelope;
    const signature = {
      ...UNCHECKED_SIGNATURE,
      present: env.status !== 'missing',
      algorithm: env.status === 'ready' ? env.algorithm : env.status === 'missing' ? null : env.declaredAlgorithm,
    };
    return credentialResult(d.credential, signature, { includeFace: this.#o.includeFace, includeRaw: this.#o.includeRaw, rawPayload: d.rawPayload, evaluateAt: null }, start);
  }

  /** Parse and verify. See {@link verifyFayda}. */
  verify(payload: string | Uint8Array | FaydaResult): FaydaResult {
    return verifyWithResolved(payload, this.#o, this.#keys, clock());
  }

  /** Predicate mode; never returns personal data. See {@link checkFayda}. */
  check(payload: string | Uint8Array, expect?: Expectations): FaydaPredicates {
    const e = resolveExpectations(expect);
    const o = { ...this.#o, includeFace: false, includeRaw: false };
    return toPredicates(verifyWithResolved(payload, o, this.#keys, clock()), e);
  }

  /** The statically configured trusted keys (resolver keys are per-request and not listed). Log-safe. */
  trustedKeys(): readonly TrustedKeyInfo[] {
    return this.#keys.map((k) => ({
      source: k.source,
      fingerprint: k.fingerprint,
      label: k.label,
      algorithm: k.algorithm,
      versions: k.versions,
      formats: k.formats,
    }));
  }
}
