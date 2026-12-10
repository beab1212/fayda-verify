import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createPublicKey, generateKeyPairSync } from 'node:crypto';
import { BUNDLED_KEYS, FaydaUsageError, FaydaVerifier, verifyFayda, verifyFaydaAsync } from '../src/index.js';
import { parseSpki, pemToSpkiDer } from '../src/internal/spki.js';
import { readRepo, TEST_KEY_A, TEST_KEY_B, vector, vectorInput } from './helpers.js';

// The v4 fingerprint is fixed by the project brief and must never change silently.
const PINNED_V4 = '803dcd26057edc1423a5b9655f03c945b84a146be28caa754bc460a3fea6624a';
const PINNED = {
  'nidp-fayda-text-v4': PINNED_V4,
  'nidp-fayda-text-v3': 'a4d7304c0a620ec302413eedb3dce24a93269945864c53b778a55b4617978a95',
  'nidp-fayda-text-v2': '2248b22d726ac680f3bd7357babf5dcabbcfa0e1d214bb4ed287c7a25941b7c1',
};

test('bundled keys: SPKI SHA-256 fingerprints are pinned', () => {
  assert.equal(BUNDLED_KEYS.length, 3);
  for (const k of BUNDLED_KEYS) {
    const der = createPublicKey(k.pem).export({ format: 'der', type: 'spki' });
    const fp = createHash('sha256').update(der).digest('hex');
    assert.equal(fp, PINNED[k.label as keyof typeof PINNED], `${k.label} fingerprint`);
    assert.equal(k.spkiSha256, fp, `${k.label} declared fingerprint`);
  }
  assert.equal(BUNDLED_KEYS.find((k) => k.label === 'nidp-fayda-text-v4')?.spkiSha256, PINNED_V4);
});

test('bundled keys: each is RSA-2048 bound to exactly one version of the text format', () => {
  for (const k of BUNDLED_KEYS) {
    const f = parseSpki(pemToSpkiDer(k.pem)!);
    assert.deepEqual(f, { kind: 'rsa', modulusBits: 2048, exponent: 65537n });
    assert.equal(k.versions.length, 1);
    assert.deepEqual(k.formats, ['fayda-text']);
    assert.ok(Object.isFrozen(k) && Object.isFrozen(k.versions));
  }
  assert.deepEqual(BUNDLED_KEYS.map((k) => k.versions[0]).sort(), [2, 3, 4]);
});

test('FaydaVerifier reports the bundled trust set by default', () => {
  const info = new FaydaVerifier().trustedKeys();
  assert.deepEqual(info.map((k) => [k.source, k.label, k.versions]), [
    ['bundled', 'nidp-fayda-text-v4', [4]],
    ['bundled', 'nidp-fayda-text-v3', [3]],
    ['bundled', 'nidp-fayda-text-v2', [2]],
  ]);
  assert.equal(info[0]!.fingerprint, PINNED_V4);
});

test('caller keys replace the bundled set unless useBundledKeys is true', () => {
  assert.deepEqual(new FaydaVerifier({ publicKeys: TEST_KEY_A }).trustedKeys().map((k) => k.source), ['caller']);
  assert.deepEqual(new FaydaVerifier({ publicKeys: [TEST_KEY_A], useBundledKeys: true }).trustedKeys().map((k) => k.source), ['caller', 'bundled', 'bundled', 'bundled']);
  assert.deepEqual(new FaydaVerifier({ useBundledKeys: false }).trustedKeys(), []);
});

test('unusable keys are programmer errors and throw FaydaUsageError', () => {
  const weak = readRepo('testdata/keys/test-rsa-weak-1024.pub.pem').toString();
  const priv = readRepo('testdata/keys/test-rsa-a.key.pem').toString();
  const cases: unknown[] = [
    'not a pem',
    weak,
    priv,
    TEST_KEY_A.replace('MIIB', 'MI!B'),
    '-----BEGIN RSA PUBLIC KEY-----\nAAAA\n-----END RSA PUBLIC KEY-----',
    42,
    { key: TEST_KEY_A, versions: ['4'] },
    { key: TEST_KEY_A, formats: ['jwt'] },
    { key: TEST_KEY_A, label: '' },
    { versions: [4] },
  ];
  for (const k of cases) {
    assert.throws(() => verifyFayda('x', { publicKeys: k as never }), FaydaUsageError);
    assert.throws(() => new FaydaVerifier({ publicKeys: k as never }), FaydaUsageError);
  }
});

test('async path rejects unusable keys the same way', async () => {
  const weak = readRepo('testdata/keys/test-rsa-weak-1024.pub.pem').toString();
  await assert.rejects(verifyFaydaAsync('x', { publicKeys: weak }), FaydaUsageError);
  await assert.rejects(verifyFaydaAsync('x', { publicKeys: 'nope' }), FaydaUsageError);
});

test('usage error messages never echo key material', () => {
  try {
    verifyFayda('x', { publicKeys: TEST_KEY_A.replace('MIIB', 'MI!B') });
    assert.fail('expected throw');
  } catch (e) {
    assert.ok(e instanceof FaydaUsageError);
    assert.ok(!e.message.includes('MI!B'));
    assert.equal(e.code, 'FAYDA_USAGE');
  }
});

test('a public KeyObject is accepted in Node', () => {
  const v = vector('v4-valid');
  const r = verifyFayda(vectorInput(v), { publicKeys: [{ key: createPublicKey(TEST_KEY_A), label: 'kobj' }] });
  assert.equal(r.signature.signatureValid, true);
  assert.equal(r.signature.keyLabel, 'kobj');
});

test('a resolver supplies keys per credential, with format/version/algorithm context', () => {
  const v = vector('v4-valid');
  const seen: unknown[] = [];
  const r = verifyFayda(vectorInput(v), {
    publicKeys: (ctx) => {
      seen.push(ctx);
      return ctx.payloadVersion === 4 ? [TEST_KEY_B, { key: TEST_KEY_A, label: 'resolved' }] : [];
    },
  });
  assert.deepEqual(seen, [{ format: 'fayda-text', payloadVersion: 4, algorithm: 'RS256' }]);
  assert.equal(r.signature.signatureValid, true);
  assert.equal(r.signature.keyLabel, 'resolved');
  assert.equal(r.signature.keySource, 'caller');
});

test('a resolver returning a non-array is a usage error', () => {
  assert.throws(() => verifyFayda(vectorInput(vector('v4-valid')), { publicKeys: (() => 'x') as never }), FaydaUsageError);
});

test('keys of other types never verify RS256 credentials (algorithm chosen by key, not token)', () => {
  const ed = readRepo('testdata/keys/test-ed25519.pub.pem').toString();
  const ec = readRepo('testdata/keys/test-p256.pub.pem').toString();
  const r = verifyFayda(vectorInput(vector('v4-valid')), { publicKeys: [ed, ec] });
  assert.equal(r.signature.reason, 'NO_TRUSTED_KEY');
});

test('RSA exponent policy', () => {
  const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048, publicExponent: 3 });
  const pem = publicKey.export({ format: 'pem', type: 'spki' }).toString();
  assert.throws(() => new FaydaVerifier({ publicKeys: pem }), /exponent/);
});
