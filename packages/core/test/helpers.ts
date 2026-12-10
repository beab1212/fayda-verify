import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import type { PublicKeyInput, VerifyOptions } from '../src/types.js';
import type { FaydaCodec } from '../src/codecs/types.js';
import { faydaTextCodec } from '../src/codecs/fayda-text.js';
import { claim169Codec } from '../src/codecs/claim169.js';
import { pixelPassCodec } from '../src/codecs/pixelpass.js';

export function repoRoot(): string {
  let d = process.cwd();
  while (!existsSync(join(d, 'testdata', 'vectors.json'))) {
    const up = dirname(d);
    if (up === d) throw new Error('repository root (testdata/vectors.json) not found');
    d = up;
  }
  return d;
}

export const ROOT = repoRoot();
export const readRepo = (p: string): Buffer => readFileSync(join(ROOT, p));
export const sha256 = (b: Uint8Array | string): string => createHash('sha256').update(b).digest('hex');

export interface VectorKey { ref: string; versions?: number[]; label?: string }
export interface Vector {
  id: string;
  description: string;
  tags: string[];
  input: { text?: string; base64?: string; generate?: { repeat: string; count: number } };
  options: { trustedKeys?: VectorKey[]; useBundledKeys?: boolean; acceptVersions?: number[]; includeFace?: boolean; verify?: boolean; codecs?: string[]; now?: string };
  expect: {
    parsed: boolean;
    document: string | null;
    format: string | null;
    payloadVersion: number | null;
    error: string | null;
    fields: Record<string, unknown>;
    issues: { field: string; code: string }[];
    signature: {
      checked: boolean; present: boolean; signatureValid: boolean; algorithm: string | null;
      keySource: string | null; keyRef: string | null; keyFingerprint: string | null; keyLabel: string | null; reason: string | null;
    };
    face: null | { format: string; byteLength: number; width: number; height: number; sha256: string };
    rawMap: Record<string, string>;
    validity?: { issuedAt: string | null; notBefore: string | null; expiresAt: string | null; temporallyValid: boolean | null; reason: string | null };
    signedRegion: null | { byteLength: number; sha256: string };
    signingInputSha256: string | null;
  };
}
export interface VectorFile {
  keys: Record<string, { spkiPem: string; spkiSha256: string }>;
  vectors: Vector[];
}

export const VECTORS: VectorFile = JSON.parse(readRepo('testdata/vectors.json').toString('utf8'));

export function vectorInput(v: Vector): string | Uint8Array {
  if (v.input.text !== undefined) return v.input.text;
  if (v.input.base64 !== undefined) return new Uint8Array(Buffer.from(v.input.base64, 'base64'));
  const g = v.input.generate!;
  return g.repeat.repeat(g.count);
}

export function vectorOptions(v: Vector): VerifyOptions {
  const o = v.options;
  const keys: PublicKeyInput[] = (o.trustedKeys ?? []).map((k) => ({
    key: VECTORS.keys[k.ref]!.spkiPem,
    ...(k.versions ? { versions: k.versions } : {}),
    ...(k.label ? { label: k.label } : {}),
  }));
  return {
    publicKeys: keys,
    useBundledKeys: o.useBundledKeys ?? false,
    includeFace: o.includeFace ?? false,
    ...(o.acceptVersions ? { acceptVersions: o.acceptVersions } : {}),
    ...(o.codecs ? { codecs: o.codecs.map((id) => CODECS[id]!) } : {}),
    ...(o.now ? { now: new Date(o.now) } : {}),
  };
}

export const CODECS: Record<string, FaydaCodec> = {
  'fayda-text': faydaTextCodec,
  'mosip-claim169': claim169Codec,
  'mosip-pixelpass': pixelPassCodec,
};

export const TEST_KEY_A = readRepo('testdata/keys/test-rsa-a.pub.pem').toString('utf8');
export const TEST_KEY_B = readRepo('testdata/keys/test-rsa-b.pub.pem').toString('utf8');
export const TEST_PRIV_A = readRepo('testdata/keys/test-rsa-a.key.pem').toString('utf8').replace(/^#.*\n/, '');

export function vector(id: string): Vector {
  const v = VECTORS.vectors.find((x) => x.id === id);
  if (!v) throw new Error(`no vector ${id}`);
  return v;
}

// ---- A minimal JSON Schema (2020-12 subset) validator, enough for schema/result.schema.json ----
type Schema = Record<string, unknown>;
export function validateSchema(root: Schema, value: unknown): string[] {
  const errors: string[] = [];
  const resolve = (ref: string): Schema => {
    const parts = ref.replace(/^#\//, '').split('/');
    let s: unknown = root;
    for (const p of parts) s = (s as Record<string, unknown>)[p];
    return s as Schema;
  };
  const typeOf = (v: unknown): string =>
    v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v === 'number' ? (Number.isInteger(v) ? 'integer' : 'number') : typeof v;
  const check = (s: Schema, v: unknown, path: string): boolean => {
    const before = errors.length;
    if (typeof s['$ref'] === 'string') return check(resolve(s['$ref'] as string), v, path);
    if (Array.isArray(s['oneOf'])) {
      const ok = (s['oneOf'] as Schema[]).filter((sub) => {
        const save = errors.length;
        const r = check(sub, v, path);
        errors.length = save;
        return r;
      }).length;
      if (ok !== 1) errors.push(`${path}: matches ${ok} oneOf branches`);
    }
    if (s['type'] !== undefined) {
      const types = Array.isArray(s['type']) ? (s['type'] as string[]) : [s['type'] as string];
      const t = typeOf(v);
      if (!types.includes(t) && !(t === 'integer' && types.includes('number'))) errors.push(`${path}: type ${t} not in ${types.join('|')}`);
    }
    if (Array.isArray(s['enum']) && !(s['enum'] as unknown[]).includes(v)) errors.push(`${path}: ${JSON.stringify(v)} not in enum`);
    if ('const' in s && s['const'] !== v) errors.push(`${path}: not const`);
    if (typeof v === 'string') {
      if (typeof s['pattern'] === 'string' && !new RegExp(s['pattern'] as string, 'u').test(v)) errors.push(`${path}: pattern`);
      if (typeof s['maxLength'] === 'number' && [...v].length > (s['maxLength'] as number)) errors.push(`${path}: maxLength`);
    }
    if (typeof v === 'number' && typeof s['minimum'] === 'number' && v < (s['minimum'] as number)) errors.push(`${path}: minimum`);
    if (typeOf(v) === 'object') {
      const o = v as Record<string, unknown>;
      for (const r of (s['required'] as string[] | undefined) ?? []) if (!(r in o)) errors.push(`${path}: missing ${r}`);
      const props = (s['properties'] as Record<string, Schema> | undefined) ?? {};
      for (const [k, val] of Object.entries(o)) {
        if (props[k]) check(props[k]!, val, `${path}.${k}`);
        else if (s['additionalProperties'] === false) errors.push(`${path}: unexpected ${k}`);
        else if (typeof s['additionalProperties'] === 'object') check(s['additionalProperties'] as Schema, val, `${path}.${k}`);
      }
    }
    if (Array.isArray(v) && s['items']) v.forEach((x, i) => check(s['items'] as Schema, x, `${path}[${i}]`));
    return errors.length === before;
  };
  check(root, value, '$');
  return errors;
}

export const RESULT_SCHEMA: Schema = JSON.parse(readRepo('packages/core/schema/result.schema.json').toString('utf8'));
