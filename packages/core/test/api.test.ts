import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  checkFayda,
  checkFaydaAsync,
  ERROR_CODES,
  ERROR_HINTS,
  FaydaUsageError,
  FaydaVerifier,
  LIBRARY_VERSION,
  parseFayda,
  redact,
  serializeResult,
  toPredicates,
  toResultJson,
  VERIFY_REASON_HINTS,
  VERIFY_REASONS,
  verifyFayda,
} from '../src/index.js';
import { ROOT, RESULT_SCHEMA, TEST_KEY_A, validateSchema, vector, vectorInput } from './helpers.js';

const VALID = vectorInput(vector('v4-valid')) as string;
const PII = ['Synthetic Test Person', '9000000000000001', '1990/05/17', '1990-05-17'];

test('the simple case: one call, read signatureValid', () => {
  const r = verifyFayda(VALID, { publicKeys: TEST_KEY_A });
  assert.equal(r.signature.signatureValid, true);
  assert.equal(r.fields.fullName, 'Synthetic Test Person');
});

test('face is opt-in, raw payload is opt-in', () => {
  const plain = verifyFayda(VALID, { publicKeys: TEST_KEY_A });
  assert.equal(plain.face, undefined);
  assert.equal(plain.raw.payload, undefined);
  assert.ok(!serializeResult(plain).includes('RIFF') && !serializeResult(plain).includes('UklGR'), 'no face bytes anywhere');
  const full = verifyFayda(VALID, { publicKeys: TEST_KEY_A, includeFace: true, includeRaw: true });
  assert.ok(full.face && full.face.bytes.length > 0);
  assert.equal(full.raw.payload, VALID);
});

test('returned face bytes do not alias the caller buffer', () => {
  const input = new Uint8Array(Buffer.from(VALID, 'utf8'));
  const r = verifyFayda(input, { publicKeys: TEST_KEY_A, includeFace: true });
  const before = Buffer.from(r.face!.bytes);
  input.fill(0);
  assert.deepEqual(Buffer.from(r.face!.bytes), before);
});

test('bad data never throws; wrong payload types are NOT_FAYDA', () => {
  for (const bad of [undefined, null, 42, {}, [], () => 1, Symbol('x'), new ArrayBuffer(4)]) {
    const r = verifyFayda(bad as never);
    assert.equal(r.parsed, false);
    assert.equal(r.error?.code, 'NOT_FAYDA');
  }
  assert.equal(parseFayda('a\ud800b:DLT:x:SIGN:y').error?.code, 'NOT_FAYDA');
});

test('invalid options are programmer errors', () => {
  const bad: unknown[] = [
    'x', { includeFace: 'yes' }, { maxPayloadLength: 0 }, { maxPayloadLength: 1e9 }, { maxPayloadLength: 1.5 },
    { acceptVersions: 4 }, { acceptVersions: [-1] }, { codecs: [] }, { codecs: [{}] }, { useBundledKeys: 1 },
    { now: 'today' }, { now: new Date(NaN) }, { publicKeys: 5 },
  ];
  for (const o of bad) assert.throws(() => verifyFayda(VALID, o as never), FaydaUsageError, JSON.stringify(o));
  assert.throws(() => checkFayda(VALID, { gender: 'X' } as never), FaydaUsageError);
  assert.throws(() => checkFayda(VALID, { fan: 1 } as never), FaydaUsageError);
});

test('maxPayloadLength lowers the cap; it cannot be raised above the hard cap', () => {
  assert.equal(parseFayda(VALID, { maxPayloadLength: 100 }).error?.code, 'INPUT_TOO_LARGE');
  assert.equal(parseFayda(new Uint8Array(200), { maxPayloadLength: 100 }).error?.code, 'INPUT_TOO_LARGE');
  // Multi-byte text: the cap also applies to the UTF-8 byte length.
  assert.equal(parseFayda('ሰ'.repeat(2000)).error?.code, 'INPUT_TOO_LARGE');
});

test('deterministic output: same input gives byte-identical stable JSON', () => {
  const a = serializeResult(verifyFayda(VALID, { publicKeys: TEST_KEY_A, includeFace: true }), { stable: true });
  const b = serializeResult(verifyFayda(VALID, { publicKeys: TEST_KEY_A, includeFace: true }), { stable: true });
  assert.equal(a, b);
  assert.ok(!a.includes('parsedAt') && !a.includes('durationMs'));
  const unstable = JSON.parse(serializeResult(verifyFayda(VALID, { publicKeys: TEST_KEY_A })));
  assert.equal(typeof unstable.meta.parsedAt, 'string');
  assert.equal(typeof unstable.meta.durationMs, 'number');
});

test('JSON output follows schema member order and validates', () => {
  const r = verifyFayda(VALID, { publicKeys: TEST_KEY_A, includeFace: true, includeRaw: true });
  const j = toResultJson(r);
  assert.deepEqual(Object.keys(j), ['parsed', 'document', 'format', 'payloadVersion', 'fields', 'issues', 'signature', 'validity', 'face', 'raw', 'meta', 'error']);
  assert.deepEqual(validateSchema(RESULT_SCHEMA, j), []);
  assert.ok(!('bytes' in (j.face as object)));
  assert.deepEqual(validateSchema(RESULT_SCHEMA, toResultJson(r, { stable: true })), []);
  assert.deepEqual(validateSchema(RESULT_SCHEMA, toResultJson(parseFayda('nope'))), []);
});

test('the schema validator itself rejects bad documents', () => {
  const j = toResultJson(parseFayda('nope')) as unknown as Record<string, unknown>;
  assert.notDeepEqual(validateSchema(RESULT_SCHEMA, { ...j, extra: 1 }), []);
  assert.notDeepEqual(validateSchema(RESULT_SCHEMA, { ...j, parsed: 'no' }), []);
  assert.notDeepEqual(validateSchema(RESULT_SCHEMA, { ...j, error: { code: 'NOPE', message: '' } }), []);
});

test('redact() output contains no personal data, for every vector shape', () => {
  for (const id of ['v4-valid', 'v4-tampered-fan', 'v5-unsupported', 'v4-invalid-date']) {
    const r = verifyFayda(vectorInput(vector(id)), { publicKeys: TEST_KEY_A, includeFace: true, includeRaw: true });
    const s = JSON.stringify(redact(r));
    for (const p of [...PII, '9000000000000002', 'UklGR', 'eyJ']) assert.ok(!s.includes(p), `${id}: leaked ${p}`);
    assert.equal(redact(r).signature.signatureValid, r.signature.signatureValid);
  }
  const red = redact(verifyFayda(VALID, { publicKeys: TEST_KEY_A, includeFace: true }));
  assert.deepEqual(red.fieldsPresent, { fullName: true, gender: true, fan: true, dateOfBirth: true });
  assert.equal(red.facePresent, true);
});

test('error messages never contain input data', () => {
  for (const id of ['empty-name', 'sign-before-dlt', 'colon-in-face', 'v5-unsupported', 'no-version', 'random-text', 'just-over-limit']) {
    const r = verifyFayda(vectorInput(vector(id)), { publicKeys: TEST_KEY_A });
    const msg = r.error?.message ?? '';
    for (const p of PII) assert.ok(!msg.includes(p), `${id}`);
    assert.ok(msg.length < 120);
  }
});

test('predicate mode answers without personal data', () => {
  const now = new Date('2026-12-09T00:00:00Z');
  const p = checkFayda(VALID, { gender: 'F', fan: '9000 0000 0000 0001', now }, { publicKeys: TEST_KEY_A });
  assert.deepEqual(p, { signatureValid: true, isOver18: true, genderMatches: true, fanMatchesExpected: true, code: null });
  assert.deepEqual(Object.keys(p).sort(), ['code', 'fanMatchesExpected', 'genderMatches', 'isOver18', 'signatureValid']);
  for (const v of PII) assert.ok(!JSON.stringify(p).includes(v));

  const q = checkFayda(VALID, { gender: 'M', fan: '9000-0000-0000-0002', now: new Date('2000-01-01T00:00:00Z') }, { publicKeys: TEST_KEY_A });
  assert.deepEqual(q, { signatureValid: true, isOver18: false, genderMatches: false, fanMatchesExpected: false, code: null });

  const none = checkFayda(VALID, {}, { publicKeys: TEST_KEY_A });
  assert.equal(none.genderMatches, null);
  assert.equal(none.fanMatchesExpected, null);
  assert.equal(checkFayda(VALID, { fan: 'garbage' }, { publicKeys: TEST_KEY_A }).fanMatchesExpected, false);
});

test('predicates are null whenever the signature is not valid', () => {
  const tampered = vectorInput(vector('v4-tampered-fan')) as string;
  const p = checkFayda(tampered, { gender: 'F', fan: '9000000000000002' }, { publicKeys: TEST_KEY_A });
  assert.deepEqual(p, { signatureValid: false, isOver18: null, genderMatches: null, fanMatchesExpected: null, code: 'INVALID_SIGNATURE' });
  assert.equal(checkFayda('garbage').code, 'NOT_FAYDA');
  const parsedOnly = parseFayda(VALID);
  assert.equal(toPredicates(parsedOnly, { gender: 'F' }).genderMatches, null, 'an unverified parse yields no predicates');
});

test('async predicate mode matches sync', async () => {
  const now = new Date('2026-12-09T00:00:00Z');
  const a = await checkFaydaAsync(VALID, { gender: 'F', now }, { publicKeys: TEST_KEY_A });
  assert.deepEqual(a, checkFayda(VALID, { gender: 'F', now }, { publicKeys: TEST_KEY_A }));
});

test('FaydaVerifier: configure once, reuse', () => {
  const v = new FaydaVerifier({ publicKeys: [{ key: TEST_KEY_A, versions: [4], label: 'ops-pinned' }], acceptVersions: [4], includeFace: true });
  const r = v.verify(VALID);
  assert.equal(r.signature.signatureValid, true);
  assert.equal(r.signature.keyLabel, 'ops-pinned');
  assert.ok(r.face);
  assert.equal(v.parse(VALID).signature.checked, false);
  assert.equal(v.check(VALID, { gender: 'F' }).genderMatches, true);
  assert.equal(v.verify(vectorInput(vector('v3-valid'))).error?.code, 'UNSUPPORTED_VERSION');
});

test('a FaydaResult can be re-verified only if it carries its raw payload', () => {
  const withRaw = parseFayda(VALID, { includeRaw: true });
  assert.equal(verifyFayda(withRaw, { publicKeys: TEST_KEY_A }).signature.signatureValid, true);
  assert.throws(() => verifyFayda(parseFayda(VALID), { publicKeys: TEST_KEY_A }), FaydaUsageError);
});

test('error taxonomy: every code and reason has a hint', () => {
  assert.deepEqual([...ERROR_CODES], ['NO_QR_FOUND', 'QR_UNREADABLE', 'NOT_FAYDA', 'UNSUPPORTED_VERSION', 'INPUT_TOO_LARGE', 'PDF_NOT_ALLOWED']);
  for (const c of ERROR_CODES) assert.ok(ERROR_HINTS[c].length > 10);
  for (const r of VERIFY_REASONS) assert.ok(VERIFY_REASON_HINTS[r].length > 10);
  const schemaCodes = (RESULT_SCHEMA['$defs'] as Record<string, { enum: string[] }>)['ErrorCode']!.enum;
  assert.deepEqual(schemaCodes, [...ERROR_CODES]);
  const schemaReasons = (RESULT_SCHEMA['$defs'] as Record<string, { enum: string[] }>)['VerifyReason']!.enum;
  assert.deepEqual(schemaReasons, [...VERIFY_REASONS]);
});

test('LIBRARY_VERSION matches package.json', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'packages/core/package.json'), 'utf8'));
  assert.equal(LIBRARY_VERSION, pkg.version);
  assert.equal(pkg.dependencies, undefined, 'core has zero runtime dependencies');
  assert.equal(pkg.sideEffects, false);
  assert.equal(pkg.scripts.postinstall, undefined);
  assert.equal(pkg.scripts.install, undefined);
});

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) out.push(...sourceFiles(p));
    else if (n.endsWith('.ts')) out.push(p);
  }
  return out;
}

test('source hygiene: no logging, eval, dynamic require, network or filesystem access', () => {
  for (const f of sourceFiles(join(ROOT, 'packages/core/src'))) {
    const code = readFileSync(f, 'utf8').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const banned of [/\bconsole\./, /\beval\s*\(/, /\bnew Function\b/, /\brequire\s*\(/, /\bfetch\s*\(/, /node:(fs|net|http|https|dns|child_process|os|tls)\b/, /\bimport\s*\(/, /XMLHttpRequest|WebSocket/]) {
      assert.ok(!banned.test(code), `${f} matches ${banned}`);
    }
    assert.ok(!/export default/.test(code), `${f}: named exports only`);
  }
});

test('browser entry: its whole import graph is free of node: modules', () => {
  const src = join(ROOT, 'packages/core/src');
  const seen = new Set<string>();
  const visit = (file: string): void => {
    if (seen.has(file)) return;
    seen.add(file);
    const code = readFileSync(file, 'utf8');
    for (const m of code.matchAll(/^(?:import|export)\s[^'"]*?from\s+'([^']+)'/gm)) {
      const spec = m[1]!;
      assert.ok(!spec.startsWith('node:'), `${file} imports ${spec}`);
      if (spec.startsWith('.')) visit(join(file, '..', spec.replace(/\.js$/, '.ts')));
    }
  };
  visit(join(src, 'index.browser.ts'));
  assert.ok(seen.size > 10);
  assert.ok(![...seen].some((f) => f.endsWith('keys/node.ts') || f.endsWith('/verify.ts')));
});
