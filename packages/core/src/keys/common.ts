import type { CredentialFormat, KeySource } from '../generated/result-schema.js';
import { FaydaUsageError } from '../errors.js';
import type { KeyFamily } from '../internal/spki.js';
import type {
  CredentialFormatId,
  KeyObjectLike,
  KeyResolverContext,
  PublicKeyInput,
  PublicKeysOption,
  SignatureAlgorithm,
} from '../types.js';

/** A validated, ready-to-use key. `H` is the runtime's key handle (KeyObject or CryptoKey). */
export interface CandidateKey<H> {
  readonly handle: H;
  readonly family: KeyFamily;
  readonly algorithm: SignatureAlgorithm;
  readonly fingerprint: string;
  readonly source: Exclude<KeySource, null>;
  readonly label: string | null;
  readonly versions: readonly number[] | null;
  readonly formats: readonly CredentialFormatId[] | null;
}

export interface KeyShape {
  readonly key: string | KeyObjectLike;
  readonly versions: readonly number[] | null;
  readonly formats: readonly CredentialFormatId[] | null;
  readonly label: string | null;
}

const FORMATS: readonly Exclude<CredentialFormat, null>[] = ['fayda-text', 'mosip-claim169', 'mosip-pixelpass'];

/** Validates the shape of one key entry. `where` names it in error messages (never key material). */
export function keyShape(input: PublicKeyInput, where: string): KeyShape {
  if (typeof input === 'string') return { key: input, versions: null, formats: null, label: null };
  if (typeof input !== 'object' || input === null) throw new FaydaUsageError(`${where} must be a PEM string or a TrustedKey object`);
  const t = input as unknown as Record<string, unknown>;
  const key = t['key'];
  if (typeof key !== 'string' && (typeof key !== 'object' || key === null)) {
    throw new FaydaUsageError(`${where}.key must be a PEM string or a public KeyObject`);
  }
  let versions: number[] | null = null;
  if (t['versions'] !== undefined) {
    const v = t['versions'];
    if (!Array.isArray(v) || !v.every((x) => typeof x === 'number' && Number.isInteger(x) && x >= 0)) {
      throw new FaydaUsageError(`${where}.versions must be an array of non-negative integers`);
    }
    versions = [...(v as number[])];
  }
  let formats: CredentialFormatId[] | null = null;
  if (t['formats'] !== undefined) {
    const f = t['formats'];
    if (!Array.isArray(f) || !f.every((x) => FORMATS.includes(x as CredentialFormatId))) {
      throw new FaydaUsageError(`${where}.formats must be an array of known credential format ids`);
    }
    formats = [...(f as CredentialFormatId[])];
  }
  let label: string | null = null;
  if (t['label'] !== undefined) {
    const l = t['label'];
    if (typeof l !== 'string' || l.length === 0 || l.length > 128) throw new FaydaUsageError(`${where}.label must be a string of 1-128 characters`);
    label = l;
  }
  return { key: key as string | KeyObjectLike, versions, formats, label };
}

/** Rejects private key material passed where a public key is expected. */
export function assertNotPrivatePem(pem: string, where: string): void {
  if (pem.includes('PRIVATE KEY')) {
    throw new FaydaUsageError(`${where} contains private key material; pass only the public key`);
  }
}

/** Static key entries from the publicKeys option (a resolver contributes nothing here). */
export function staticKeyInputs(opt: PublicKeysOption | undefined): readonly PublicKeyInput[] {
  if (opt === undefined || typeof opt === 'function') return [];
  if (Array.isArray(opt)) return opt as readonly PublicKeyInput[];
  return [opt as PublicKeyInput];
}

/** Calls the resolver (if any) and validates that it returned an array. */
export function resolvedKeyInputs(opt: PublicKeysOption | undefined, ctx: KeyResolverContext): readonly PublicKeyInput[] {
  if (typeof opt !== 'function') return [];
  const out = opt(ctx);
  if (!Array.isArray(out)) throw new FaydaUsageError('the publicKeys resolver must return an array of keys');
  return out;
}

/** Keys allowed to verify this credential: matching algorithm, format binding and version binding. */
export function applicableKeys<H>(
  keys: readonly CandidateKey<H>[],
  format: CredentialFormatId,
  payloadVersion: number | null,
  algorithm: SignatureAlgorithm,
): CandidateKey<H>[] {
  return keys.filter(
    (k) =>
      k.algorithm === algorithm &&
      (k.formats === null || k.formats.includes(format)) &&
      (k.versions === null || (payloadVersion !== null && k.versions.includes(payloadVersion))),
  );
}
