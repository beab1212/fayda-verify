// Option validation. Invalid options are programmer errors and throw FaydaUsageError; nothing here
// ever sees credential data.

import { faydaTextCodec } from '../codecs/fayda-text.js';
import type { FaydaCodec } from '../codecs/types.js';
import { FaydaUsageError } from '../errors.js';
import type { Expectations, ParseOptions, PublicKeysOption, VerifyOptions } from '../types.js';

/** The largest payload any QR symbol can carry (version 40-L, alphanumeric mode). */
export const DEFAULT_MAX_PAYLOAD_LENGTH = 4296;
/** Upper bound for the maxPayloadLength option. */
export const HARD_MAX_PAYLOAD_LENGTH = 16384;
/** Fayda text-format versions accepted by default: 4 (current cards), and 2 and 3 (keys present in NIDP's scanner). */
export const DEFAULT_ACCEPT_VERSIONS: readonly number[] = Object.freeze([2, 3, 4]);
/** Codecs used when none are passed: the Fayda text format only. MOSIP codecs are opt-in. */
export const DEFAULT_CODECS: readonly FaydaCodec[] = Object.freeze([faydaTextCodec]);

export interface ResolvedParseOptions {
  readonly includeFace: boolean;
  readonly includeRaw: boolean;
  readonly maxPayloadLength: number;
  readonly acceptVersions: readonly number[];
  readonly codecs: readonly FaydaCodec[];
}

export interface ResolvedVerifyOptions extends ResolvedParseOptions {
  readonly publicKeys: PublicKeysOption | undefined;
  readonly useBundledKeys: boolean;
  readonly now: Date | undefined;
}

function optBool(o: Record<string, unknown>, name: string, dflt: boolean): boolean {
  const v = o[name];
  if (v === undefined) return dflt;
  if (typeof v !== 'boolean') throw new FaydaUsageError(`option ${name} must be a boolean`);
  return v;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function resolveParseOptions(opts: ParseOptions | undefined): ResolvedParseOptions {
  if (opts === undefined) {
    return { includeFace: false, includeRaw: false, maxPayloadLength: DEFAULT_MAX_PAYLOAD_LENGTH, acceptVersions: DEFAULT_ACCEPT_VERSIONS, codecs: DEFAULT_CODECS };
  }
  if (!isObject(opts)) throw new FaydaUsageError('options must be an object');
  const o = opts as Record<string, unknown>;

  let maxPayloadLength = DEFAULT_MAX_PAYLOAD_LENGTH;
  if (o['maxPayloadLength'] !== undefined) {
    const v = o['maxPayloadLength'];
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > HARD_MAX_PAYLOAD_LENGTH) {
      throw new FaydaUsageError(`option maxPayloadLength must be an integer between 1 and ${HARD_MAX_PAYLOAD_LENGTH}`);
    }
    maxPayloadLength = v;
  }

  let acceptVersions = DEFAULT_ACCEPT_VERSIONS;
  if (o['acceptVersions'] !== undefined) {
    const v = o['acceptVersions'];
    if (!Array.isArray(v) || !v.every((x) => typeof x === 'number' && Number.isInteger(x) && x >= 0)) {
      throw new FaydaUsageError('option acceptVersions must be an array of non-negative integers');
    }
    acceptVersions = Object.freeze([...(v as number[])]);
  }

  let codecs = DEFAULT_CODECS;
  if (o['codecs'] !== undefined) {
    const v = o['codecs'];
    if (!Array.isArray(v) || v.length === 0) throw new FaydaUsageError('option codecs must be a non-empty array');
    for (const c of v) {
      if (!isObject(c) || typeof c['id'] !== 'string' || typeof c['detect'] !== 'function' || typeof c['decode'] !== 'function') {
        throw new FaydaUsageError('each codec must have an id, detect() and decode()');
      }
    }
    codecs = Object.freeze([...(v as FaydaCodec[])]);
  }

  return {
    includeFace: optBool(o, 'includeFace', false),
    includeRaw: optBool(o, 'includeRaw', false),
    maxPayloadLength,
    acceptVersions,
    codecs,
  };
}

export function resolveVerifyOptions(opts: VerifyOptions | undefined): ResolvedVerifyOptions {
  const base = resolveParseOptions(opts);
  const o = (opts ?? {}) as Record<string, unknown>;
  const publicKeys = o['publicKeys'] as PublicKeysOption | undefined;
  if (publicKeys !== undefined && typeof publicKeys !== 'string' && typeof publicKeys !== 'function' && typeof publicKeys !== 'object') {
    throw new FaydaUsageError('option publicKeys must be a PEM string, a TrustedKey, an array of those, or a resolver function');
  }
  const now = o['now'];
  if (now !== undefined && !(now instanceof Date && !Number.isNaN(now.getTime()))) {
    throw new FaydaUsageError('option now must be a valid Date');
  }
  return {
    ...base,
    publicKeys,
    useBundledKeys: optBool(o, 'useBundledKeys', publicKeys === undefined),
    now: now as Date | undefined,
  };
}

export function resolveExpectations(expect: Expectations | undefined): Expectations {
  if (expect === undefined) return {};
  if (!isObject(expect)) throw new FaydaUsageError('expectations must be an object');
  const e = expect as Record<string, unknown>;
  if (e['gender'] !== undefined && e['gender'] !== 'M' && e['gender'] !== 'F' && e['gender'] !== 'O') {
    throw new FaydaUsageError("expectation gender must be 'M', 'F' or 'O'");
  }
  if (e['fan'] !== undefined && typeof e['fan'] !== 'string') throw new FaydaUsageError('expectation fan must be a string');
  if (e['now'] !== undefined && !(e['now'] instanceof Date && !Number.isNaN(e['now'].getTime()))) {
    throw new FaydaUsageError('expectation now must be a valid Date');
  }
  return expect;
}
