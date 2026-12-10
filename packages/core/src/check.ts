import { resolveExpectations } from './internal/options.js';
import { toPredicates } from './predicates.js';
import type { Expectations, FaydaPredicates, VerifyOptions } from './types.js';
import { verifyFayda } from './verify.js';
import { verifyFaydaAsync } from './verify-async.js';

function noPii(opts: VerifyOptions | undefined): VerifyOptions {
  return { ...(opts ?? {}), includeFace: false, includeRaw: false };
}

/**
 * Predicate mode: verifies the credential and returns only `{ signatureValid, isOver18, genderMatches,
 * fanMatchesExpected, code }`. No personal data leaves this function, which makes it the safe choice
 * behind an HTTP endpoint.
 */
export function checkFayda(input: string | Uint8Array, expect?: Expectations, opts?: VerifyOptions): FaydaPredicates {
  const e = resolveExpectations(expect);
  return toPredicates(verifyFayda(input, noPii(opts)), e);
}

/** Asynchronous (WebCrypto) {@link checkFayda}. */
export async function checkFaydaAsync(input: string | Uint8Array, expect?: Expectations, opts?: VerifyOptions): Promise<FaydaPredicates> {
  const e = resolveExpectations(expect);
  return toPredicates(await verifyFaydaAsync(input, noPii(opts)), e);
}
