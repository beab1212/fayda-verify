import { hasReachedAge } from './internal/dates.js';
import { resolveExpectations } from './internal/options.js';
import type { Expectations, FaydaPredicates, FaydaResult } from './types.js';

const FAN_RE = /^[0-9]{10,20}$/;

/**
 * Reduces a verified result to predicate answers with no personal data. Every predicate is null
 * unless the signature is valid and the credential is inside any declared validity window.
 */
export function toPredicates(result: FaydaResult, expect?: Expectations): FaydaPredicates {
  const e = resolveExpectations(expect);
  const signatureValid = result.signature.signatureValid === true;
  const inWindow = result.validity.temporallyValid !== false;
  const code = result.error?.code ?? result.signature.reason ?? result.validity.reason ?? null;
  if (!signatureValid || !inWindow || result.error !== null) {
    return { signatureValid, isOver18: null, genderMatches: null, fanMatchesExpected: null, code };
  }
  const f = result.fields;
  const dob = f.dateOfBirth;
  let fanMatchesExpected: boolean | null = null;
  if (e.fan !== undefined && f.fan !== null) {
    const expected = e.fan.replace(/[ \-]/g, '');
    fanMatchesExpected = FAN_RE.test(expected) && expected === f.fan;
  }
  return {
    signatureValid,
    isOver18: dob === null ? null : hasReachedAge(dob, 18, e.now ?? new Date()),
    genderMatches: e.gender === undefined || f.gender === null ? null : e.gender === f.gender,
    fanMatchesExpected,
    code,
  };
}
