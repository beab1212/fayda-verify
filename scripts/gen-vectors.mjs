// Regenerates testdata/vectors.json, the cross-language conformance suite (format: docs/vectors.md).
//   npm run vectors          rewrite the file
//   npm run vectors:check    exit 1 if the committed file differs from a fresh generation
//
// Expectations are written here from what was minted, never by running the library under test.
// All data is synthetic; all keys are the TEST-ONLY keys in testdata/keys.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPublicKey } from 'node:crypto';
import { b64url, external, hs256, headerSegment, payload, rs256, sha256, signingInput } from './lib/mint.mjs';
import { base45, cbor, claim169, saveSignatureCache, Tag, useSignatureCache, zlib9 } from './lib/mosip.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p));
useSignatureCache(join(root, 'testdata/keys/ecdsa-signature-cache.json'));

const KEYS = {};
for (const ref of ['test-rsa-a', 'test-rsa-b', 'test-rsa-weak-1024', 'test-ed25519', 'test-p256']) {
  const pub = read(`testdata/keys/${ref}.pub.pem`).toString('utf8');
  const priv = read(`testdata/keys/${ref}.key.pem`).toString('utf8').replace(/^#.*\n/, '');
  const der = createPublicKey(pub).export({ format: 'der', type: 'spki' });
  KEYS[ref] = { pub, priv, fp: sha256(der) };
}
const FACE = {
  a: read('testdata/fixtures/face-a-lossy.webp'),
  b: read('testdata/fixtures/face-b-lossy.webp'),
  lossless: read('testdata/fixtures/face-a-lossless.webp'),
  extended: read('testdata/fixtures/face-a-extended.webp'),
  png: read('testdata/fixtures/face-a.png'),
};
const FACE_DIMS = { a: [96, 96], b: [96, 96], lossless: [64, 48], extended: [80, 72] };

const RS = { alg: 'RS256' };
const NAME = 'Synthetic Test Person';
const FAN = '9000000000000001';
const STD_FIELDS = [['V', '4'], ['G', 'F'], ['A', FAN], ['D', '1990/05/17']];
const STD_EXPECT_FIELDS = { fullName: NAME, gender: 'F', fan: FAN, dateOfBirth: '1990-05-17' };
const STD_MAP = { A: FAN, D: '1990/05/17', G: 'F', V: '4' };
const NULL_FIELDS = { fullName: null, gender: null, fan: null, dateOfBirth: null };

const DEFAULT_OPTIONS = { trustedKeys: [{ ref: 'test-rsa-a' }], useBundledKeys: false, includeFace: true };

function sigValid(ref = 'test-rsa-a', label = null) {
  return { checked: true, present: true, signatureValid: true, algorithm: 'RS256', keySource: 'caller', keyRef: ref, keyFingerprint: KEYS[ref].fp, keyLabel: label, reason: null };
}
function sigFail(reason, { algorithm = 'RS256', present = true } = {}) {
  return { checked: true, present, signatureValid: false, algorithm, keySource: null, keyRef: null, keyFingerprint: null, keyLabel: null, reason };
}
const SIG_UNCHECKED = { checked: false, present: false, signatureValid: false, algorithm: null, keySource: null, keyRef: null, keyFingerprint: null, keyLabel: null, reason: null };

function faceExpect(key) {
  const bytes = FACE[key];
  const [width, height] = FACE_DIMS[key];
  return { format: 'webp', byteLength: bytes.length, width, height, sha256: sha256(bytes) };
}

/** Mints a payload; returns everything needed to describe expectations. */
function mint({ face = FACE.a, name = NAME, fields = STD_FIELDS, header = RS, key = 'test-rsa-a' } = {}) {
  const ext = external({ face, name, fields });
  const h = headerSegment(header);
  const sig = rs256(KEYS[key].priv, h, ext);
  return {
    ext,
    h,
    sig,
    text: payload(ext, h, sig),
    signedRegion: { byteLength: Buffer.byteLength(ext, 'utf8'), sha256: sha256(Buffer.from(ext, 'utf8')) },
    signingInputSha256: sha256(signingInput(h, ext)),
  };
}

function decodedExpect(m, over = {}) {
  return {
    parsed: true,
    document: 'fayda',
    format: 'fayda-text',
    payloadVersion: 4,
    error: null,
    fields: STD_EXPECT_FIELDS,
    issues: [],
    signature: sigValid(),
    face: faceExpect('a'),
    rawMap: STD_MAP,
    signedRegion: m.signedRegion,
    signingInputSha256: m.signingInputSha256,
    ...over,
  };
}

function errorExpect(code, over = {}) {
  return {
    parsed: false,
    document: null,
    format: null,
    payloadVersion: null,
    error: code,
    fields: NULL_FIELDS,
    issues: [],
    signature: SIG_UNCHECKED,
    face: null,
    rawMap: {},
    signedRegion: null,
    signingInputSha256: null,
    ...over,
  };
}

const vectors = [];
function add(id, description, tags, input, expect, options = DEFAULT_OPTIONS) {
  vectors.push({ id, description, tags, input, options, expect });
}
const text = (s) => ({ text: s });

// ---------------------------------------------------------------- positive
{
  const m = mint();
  add('v4-valid', 'Well-formed v4 payload signed by the trusted test key.', ['positive'], text(m.text), decodedExpect(m));
  add('v4-valid-parse-only', 'Same payload, parse only: nothing about authenticity is established.', ['positive', 'parse-only'], text(m.text),
    decodedExpect(m, { signature: { ...SIG_UNCHECKED, present: true, algorithm: 'RS256' } }), { ...DEFAULT_OPTIONS, verify: false });
  add('v4-valid-no-face-by-default', 'Face is excluded unless explicitly requested.', ['positive', 'privacy'], text(m.text),
    decodedExpect(m, { face: null }), { trustedKeys: [{ ref: 'test-rsa-a' }], useBundledKeys: false });
  add('v4-valid-trailing-crlf', 'Trailing CR LF (as appended by some scanners) is trimmed; the signed region is unchanged.', ['positive', 'trim'],
    text(`${m.text}\r\n`), decodedExpect(m));
  add('v4-valid-leading-space', 'Leading whitespace is trimmed before locating the signed region.', ['positive', 'trim'], text(`  ${m.text}`), decodedExpect(m));
  add('v4-valid-bytes-input', 'The same payload supplied as raw QR bytes (base64 here) verifies identically.', ['positive', 'bytes'],
    { base64: Buffer.from(m.text, 'utf8').toString('base64') }, decodedExpect(m));
  add('v4-valid-second-key', 'Keys are tried in order; the first that verifies is reported.', ['positive', 'keys'], text(m.text),
    decodedExpect(m, { signature: sigValid('test-rsa-a', 'second') }),
    { ...DEFAULT_OPTIONS, trustedKeys: [{ ref: 'test-rsa-b', label: 'first' }, { ref: 'test-rsa-a', label: 'second' }] });
  add('v4-valid-version-bound-key', 'A key bound to versions [4] verifies a V:4 payload.', ['positive', 'keys'], text(m.text),
    decodedExpect(m), { ...DEFAULT_OPTIONS, trustedKeys: [{ ref: 'test-rsa-a', versions: [4] }] });
  add('v4-test-key-not-trusted-by-bundled', 'A payload signed with a test key must not verify against the bundled NIDP keys.', ['negative', 'keys'], text(m.text),
    decodedExpect(m, { signature: sigFail('INVALID_SIGNATURE') }), { trustedKeys: [], useBundledKeys: true, includeFace: true });
  add('v4-no-keys', 'With bundled keys disabled and no caller keys there is nothing to verify against.', ['negative', 'keys'], text(m.text),
    decodedExpect(m, { signature: sigFail('NO_TRUSTED_KEY') }), { trustedKeys: [], useBundledKeys: false, includeFace: true });
  add('v4-wrong-key', 'Signed by a different key than the one trusted.', ['negative', 'keys'], text(m.text),
    decodedExpect(m, { signature: sigFail('INVALID_SIGNATURE') }), { ...DEFAULT_OPTIONS, trustedKeys: [{ ref: 'test-rsa-b' }] });
  add('v4-key-bound-to-other-version', 'A key bound to versions [3] may not verify a V:4 payload.', ['negative', 'keys', 'downgrade'], text(m.text),
    decodedExpect(m, { signature: sigFail('NO_TRUSTED_KEY') }), { ...DEFAULT_OPTIONS, trustedKeys: [{ ref: 'test-rsa-a', versions: [3] }] });
  add('v4-not-accepted', 'Version 4 excluded by acceptVersions: no field is interpreted.', ['negative', 'version'], text(m.text),
    decodedExpect(m, { parsed: false, error: 'UNSUPPORTED_VERSION', fields: NULL_FIELDS, face: null, signature: sigFail('UNSUPPORTED_VERSION') }),
    { ...DEFAULT_OPTIONS, acceptVersions: [2, 3] });
}
{
  const m = mint({ fields: [['D', '1990/05/17'], ['A', FAN], ['V', '4'], ['G', 'F']] });
  add('v4-valid-field-order', 'Fields in a different order are parsed by key, not position.', ['positive'], text(m.text), decodedExpect(m));
}
{
  const name = 'Synthetic: Colon Name';
  const m = mint({ name });
  add('v4-valid-colon-in-name', 'A colon inside the name is part of the name (the name runs to the first :V:/:G:/:A:/:D: marker).', ['positive', 'name'],
    text(m.text), decodedExpect(m, { fields: { ...STD_EXPECT_FIELDS, fullName: name } }));
}
{
  const name = 'ሙከራ ሰው';
  const m = mint({ name });
  add('v4-valid-unicode-name', 'Non-ASCII (Ge\'ez script) name; the signing input uses its UTF-8 bytes.', ['positive', 'name', 'utf8'],
    text(m.text), decodedExpect(m, { fields: { ...STD_EXPECT_FIELDS, fullName: name } }));
}
{
  const m = mint({ fields: [...STD_FIELDS, ['X', 'future-field']] });
  add('v4-valid-unknown-key', 'Keys this parser does not model are kept in the raw map.', ['positive', 'forward-compat'], text(m.text),
    decodedExpect(m, { rawMap: { ...STD_MAP, X: 'future-field' } }));
}
{
  const m = mint({ fields: [['V', '4'], ['G', 'M'], ['A', FAN], ['D', '2000/02/29']] });
  add('v4-valid-leap-day', '29 February in a leap year is a real date.', ['positive', 'date'], text(m.text),
    decodedExpect(m, { fields: { ...STD_EXPECT_FIELDS, gender: 'M', dateOfBirth: '2000-02-29' }, rawMap: { ...STD_MAP, G: 'M', D: '2000/02/29' } }));
}
for (const [key, id] of [['lossless', 'v4-valid-face-vp8l'], ['extended', 'v4-valid-face-vp8x']]) {
  const m = mint({ face: FACE[key] });
  add(id, `Face in the WebP ${key === 'lossless' ? 'lossless (VP8L)' : 'extended (VP8X)'} container; dimensions read from the header.`, ['positive', 'face'],
    text(m.text), decodedExpect(m, { face: faceExpect(key) }));
}
for (const v of [2, 3]) {
  const fields = [['V', String(v)], ...STD_FIELDS.slice(1)];
  const m = mint({ fields });
  add(`v${v}-valid`, `Version ${v} payload (layout observed in NIDP's scanner) signed by a caller key.`, ['positive', 'version'], text(m.text),
    decodedExpect(m, { payloadVersion: v, rawMap: { ...STD_MAP, V: String(v) } }));
}

// ---------------------------------------------------------------- field-level problems (parse continues)
{
  const m = mint({ fields: [['V', '4'], ['G', 'F'], ['A', FAN], ['D', '2024/02/30']] });
  add('v4-invalid-date', '2024/02/30 is not a real date: dateOfBirth is null, nothing else fails.', ['field', 'date'], text(m.text),
    decodedExpect(m, { fields: { ...STD_EXPECT_FIELDS, dateOfBirth: null }, issues: [{ field: 'dateOfBirth', code: 'MALFORMED' }], rawMap: { ...STD_MAP, D: '2024/02/30' } }));
}
{
  const m = mint({ fields: [['V', '4'], ['G', 'X'], ['A', '12345'], ['D', '1990/05/17']] });
  add('v4-invalid-gender-and-fan', 'Invalid gender and too-short FAN are independently null.', ['field'], text(m.text),
    decodedExpect(m, {
      fields: { ...STD_EXPECT_FIELDS, gender: null, fan: null },
      issues: [{ field: 'gender', code: 'MALFORMED' }, { field: 'fan', code: 'MALFORMED' }],
      rawMap: { ...STD_MAP, G: 'X', A: '12345' },
    }));
}
{
  const m = mint({ fields: [['V', '4'], ['G', 'F'], ['A', FAN]] });
  add('v4-missing-date', 'A missing field is null and reported as MISSING.', ['field'], text(m.text),
    decodedExpect(m, { fields: { ...STD_EXPECT_FIELDS, dateOfBirth: null }, issues: [{ field: 'dateOfBirth', code: 'MISSING' }], rawMap: { A: FAN, G: 'F', V: '4' } }));
}
{
  const m = mint({ fields: [['V', '4'], ['G', 'F'], ['A', FAN], ['G', 'M'], ['D', '1990/05/17']] });
  add('v4-duplicate-gender', 'A duplicated key is ambiguous: the field is null and DUPLICATE is reported.', ['field', 'ambiguity'], text(m.text),
    decodedExpect(m, { fields: { ...STD_EXPECT_FIELDS, gender: null }, issues: [{ field: 'gender', code: 'DUPLICATE' }] }));
}
{
  const m = mint({ face: '' });
  add('v4-empty-face', 'Empty face segment: face is MISSING, the signature still covers the (empty) segment.', ['face'], text(m.text),
    decodedExpect(m, { face: null, issues: [{ field: 'face', code: 'MISSING' }] }));
}
{
  const m = mint({ face: FACE.png });
  add('v4-non-webp-face', 'A PNG where WebP is expected: face is dropped as UNSUPPORTED_FORMAT, the signature still verifies.', ['face'], text(m.text),
    decodedExpect(m, { face: null, issues: [{ field: 'face', code: 'UNSUPPORTED_FORMAT' }] }));
}
{
  const faceText = b64url(FACE.a).slice(0, -1); // length now 1 mod 4 or non-canonical
  const m = mint({ face: faceText.length % 4 === 1 ? faceText : faceText.slice(0, -1) });
  add('v4-truncated-face', 'Truncated base64url face: face is MALFORMED (strict decoding), the signature still verifies.', ['face', 'base64'], text(m.text),
    decodedExpect(m, { face: null, issues: [{ field: 'face', code: 'MALFORMED' }] }));
}

// ---------------------------------------------------------------- tampering and signature attacks
{
  const m = mint();
  const tampered = m.text.replace(`:A:${FAN}:`, ':A:9000000000000002:');
  add('v4-tampered-fan', 'Card number changed after signing; the original signature is kept.', ['negative', 'tamper'], text(tampered),
    decodedExpect(m, {
      fields: { ...STD_EXPECT_FIELDS, fan: '9000000000000002' },
      rawMap: { ...STD_MAP, A: '9000000000000002' },
      signature: sigFail('INVALID_SIGNATURE'),
      signedRegion: { byteLength: m.signedRegion.byteLength, sha256: sha256(Buffer.from(tampered.split(':SIGN:')[0], 'utf8')) },
      signingInputSha256: sha256(signingInput(m.h, tampered.split(':SIGN:')[0])),
    }));

  const downgraded = m.text.replace(':V:4:', ':V:3:');
  add('v4-downgraded-to-v3', 'Version changed from 4 to 3 after signing.', ['negative', 'tamper', 'downgrade'], text(downgraded),
    decodedExpect(m, {
      payloadVersion: 3,
      rawMap: { ...STD_MAP, V: '3' },
      signature: sigFail('INVALID_SIGNATURE'),
      signedRegion: { byteLength: m.signedRegion.byteLength, sha256: sha256(Buffer.from(downgraded.split(':SIGN:')[0], 'utf8')) },
      signingInputSha256: sha256(signingInput(m.h, downgraded.split(':SIGN:')[0])),
    }));

  const swapped = m.text.replace(b64url(FACE.a), b64url(FACE.b));
  const swExt = swapped.split(':SIGN:')[0];
  add('v4-swapped-face', 'Face replaced with another image; identity fields and signature kept.', ['negative', 'tamper', 'face'], text(swapped),
    decodedExpect(m, {
      face: faceExpect('b'),
      signature: sigFail('INVALID_SIGNATURE'),
      signedRegion: { byteLength: Buffer.byteLength(swExt), sha256: sha256(Buffer.from(swExt, 'utf8')) },
      signingInputSha256: sha256(signingInput(m.h, swExt)),
    }));

  add('v4-stripped-sign', 'The :SIGN: delimiter and signature removed entirely.', ['negative', 'signature'], text(m.ext), errorExpect('NOT_FAYDA'));
  add('v4-empty-signature', 'The :SIGN: delimiter present with nothing after it.', ['negative', 'signature'], text(`${m.ext}:SIGN:`),
    decodedExpect(m, { signature: sigFail('SIGNATURE_MISSING', { algorithm: null, present: false }), signingInputSha256: null }));

  const sigText = b64url(m.sig);
  add('v4-truncated-signature', 'Signature base64url truncated by one character.', ['negative', 'signature', 'base64'],
    text(payload(m.ext, m.h, sigText.slice(0, -1))), decodedExpect(m, { signature: sigFail('MALFORMED_JWS'), signingInputSha256: null }));

  // Non-canonical: flip the unused low bits of the final character. A lenient decoder would accept it
  // and produce the same signature bytes, giving two payloads for one signature.
  const last = sigText.at(-1);
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const idx = alphabet.indexOf(last);
  const unused = (sigText.length % 4) === 2 ? 0x0f : 0x03;
  const flipped = sigText.slice(0, -1) + alphabet[(idx & ~unused) | (((idx & unused) + 1) & unused)];
  add('v4-noncanonical-signature', 'Signature base64url with non-zero unused trailing bits.', ['negative', 'signature', 'base64'],
    text(payload(m.ext, m.h, flipped)), decodedExpect(m, { signature: sigFail('MALFORMED_JWS'), signingInputSha256: null }));

  add('v4-nonempty-jws-payload', 'A JWS with a non-empty payload segment is not the detached form.', ['negative', 'signature'],
    text(`${m.ext}:SIGN:${m.h}.${b64url(Buffer.from('x'))}.${sigText}`), decodedExpect(m, { signature: sigFail('MALFORMED_JWS', { algorithm: null }), signingInputSha256: null }));

  add('v4-second-sign-marker', 'A second :SIGN: inside the signature makes the JWS malformed.', ['negative', 'signature'],
    text(`${m.text}:SIGN:x`), decodedExpect(m, { signature: sigFail('MALFORMED_JWS', { algorithm: null }), signingInputSha256: null }));

  add('v4-signature-base64-padding', 'JWS segments must not be padded.', ['negative', 'signature', 'base64'],
    text(`${m.text}==`), decodedExpect(m, { signature: sigFail('MALFORMED_JWS', { algorithm: null }), signingInputSha256: null }));
}
{
  const ext = external({ face: FACE.a, name: NAME, fields: STD_FIELDS });
  const m = { signedRegion: { byteLength: Buffer.byteLength(ext), sha256: sha256(Buffer.from(ext)) } };
  const hNone = headerSegment({ alg: 'none' });
  add('v4-alg-none', 'alg "none" with an empty signature.', ['negative', 'algorithm'], text(`${ext}:SIGN:${hNone}..`),
    decodedExpect(m, { signature: sigFail('UNSUPPORTED_ALGORITHM', { algorithm: 'none' }), signingInputSha256: null }));

  const hHs = headerSegment({ alg: 'HS256' });
  const hmac = hs256(Buffer.from(KEYS['test-rsa-a'].pub, 'utf8'), hHs, ext);
  add('v4-alg-hs256-key-confusion', 'HS256 "signed" with the trusted RSA public key PEM as the HMAC secret.', ['negative', 'algorithm'],
    text(payload(ext, hHs, hmac)), decodedExpect(m, { signature: sigFail('UNSUPPORTED_ALGORITHM', { algorithm: 'HS256' }), signingInputSha256: null }));

  const hPs = headerSegment({ alg: 'PS256' });
  const sigPs = rs256(KEYS['test-rsa-a'].priv, hPs, ext);
  add('v4-alg-ps256', 'Any algorithm other than RS256 is rejected, even another RSA scheme.', ['negative', 'algorithm'],
    text(payload(ext, hPs, sigPs)), decodedExpect(m, { signature: sigFail('UNSUPPORTED_ALGORITHM', { algorithm: 'PS256' }), signingInputSha256: null }));

  const hCrit = headerSegment({ alg: 'RS256', crit: ['exp'], exp: 1 });
  const sigCrit = rs256(KEYS['test-rsa-a'].priv, hCrit, ext);
  add('v4-header-crit', 'A header with "crit" extensions is refused rather than partially understood.', ['negative', 'algorithm'],
    text(payload(ext, hCrit, sigCrit)), decodedExpect(m, { signature: sigFail('MALFORMED_JWS'), signingInputSha256: null }));

  const hB64 = headerSegment({ alg: 'RS256', b64: false });
  const sigB64 = rs256(KEYS['test-rsa-a'].priv, hB64, ext);
  add('v4-header-b64-false', 'RFC 7797 unencoded-payload mode is refused.', ['negative', 'algorithm'],
    text(payload(ext, hB64, sigB64)), decodedExpect(m, { signature: sigFail('MALFORMED_JWS'), signingInputSha256: null }));

  const hExtra = headerSegment({ alg: 'RS256', typ: 'JWT' });
  const sigExtra = rs256(KEYS['test-rsa-a'].priv, hExtra, ext);
  add('v4-header-extra-member', 'Unrecognised, non-critical header members are allowed; the header segment is signed verbatim.', ['positive', 'algorithm'],
    text(payload(ext, hExtra, sigExtra)), decodedExpect(m, { signingInputSha256: sha256(signingInput(hExtra, ext)) }));

  add('v4-header-not-json', 'A header that is not JSON.', ['negative', 'signature'],
    text(`${ext}:SIGN:${b64url(Buffer.from('not json'))}..${b64url(Buffer.alloc(256, 1))}`),
    decodedExpect(m, { signature: sigFail('MALFORMED_JWS', { algorithm: null }), signingInputSha256: null }));
}

// ---------------------------------------------------------------- version
{
  const m = mint({ fields: [['V', '5'], ...STD_FIELDS.slice(1)] });
  add('v5-unsupported', 'Version 5 is unknown: UNSUPPORTED_VERSION, fields are not interpreted, the raw map is kept.', ['negative', 'version'], text(m.text),
    decodedExpect(m, { parsed: false, payloadVersion: 5, error: 'UNSUPPORTED_VERSION', fields: NULL_FIELDS, face: null, rawMap: { ...STD_MAP, V: '5' }, signature: sigFail('UNSUPPORTED_VERSION') }));
}
{
  const m = mint({ fields: STD_FIELDS.slice(1) });
  add('no-version', 'No V field (legacy layout): UNSUPPORTED_VERSION.', ['negative', 'version'], text(m.text),
    decodedExpect(m, { parsed: false, payloadVersion: null, error: 'UNSUPPORTED_VERSION', fields: NULL_FIELDS, face: null, issues: [{ field: 'payloadVersion', code: 'MISSING' }], rawMap: { A: FAN, D: '1990/05/17', G: 'F' }, signature: sigFail('UNSUPPORTED_VERSION') }));
}
{
  const m = mint({ fields: [['V', '04'], ...STD_FIELDS.slice(1)] });
  add('version-leading-zero', 'V must be a canonical decimal integer; "04" is malformed.', ['negative', 'version'], text(m.text),
    decodedExpect(m, { parsed: false, payloadVersion: null, error: 'UNSUPPORTED_VERSION', fields: NULL_FIELDS, face: null, issues: [{ field: 'payloadVersion', code: 'MALFORMED' }], rawMap: { ...STD_MAP, V: '04' }, signature: sigFail('UNSUPPORTED_VERSION') }));
}
{
  const m = mint({ fields: [['V', '4'], ...STD_FIELDS.slice(1), ['V', '2']] });
  add('version-duplicate', 'A duplicated V is ambiguous and treated as unsupported.', ['negative', 'version', 'ambiguity'], text(m.text),
    decodedExpect(m, { parsed: false, payloadVersion: null, error: 'UNSUPPORTED_VERSION', fields: NULL_FIELDS, face: null, issues: [{ field: 'payloadVersion', code: 'DUPLICATE' }], signature: sigFail('UNSUPPORTED_VERSION') }));
}

// ---------------------------------------------------------------- not Fayda / structural
add('random-text', 'Arbitrary text.', ['negative', 'structure'], text('hello world'), errorExpect('NOT_FAYDA'));
add('empty-input', 'Empty string.', ['negative', 'structure'], text(''), errorExpect('NOT_FAYDA'));
{
  const ext = external({ face: FACE.a, name: '', fields: STD_FIELDS });
  const h = headerSegment(RS);
  add('empty-name', 'Empty positional name segment.', ['negative', 'name'], text(payload(ext, h, rs256(KEYS['test-rsa-a'].priv, h, ext))), errorExpect('NOT_FAYDA'));
}
{
  const m = mint();
  const [ext, jws] = m.text.split(':SIGN:');
  const [face, rest] = ext.split(':DLT:');
  add('sign-before-dlt', ':SIGN: appears before :DLT:.', ['negative', 'structure'], text(`${face}:SIGN:${jws}:DLT:${rest}`), errorExpect('NOT_FAYDA'));
  add('colon-in-face', 'A colon in the face segment cannot come from base64url.', ['negative', 'structure'], text(`ab:cd${m.text}`), errorExpect('NOT_FAYDA'));
  const bytes = Buffer.from(m.text, 'utf8');
  const nameAt = bytes.indexOf(Buffer.from(':DLT:')) + 5;
  const bad = Buffer.concat([bytes.subarray(0, nameAt), Buffer.from([0xff, 0xfe]), bytes.subarray(nameAt)]);
  add('invalid-utf8-fields', 'Bytes input whose field section is not valid UTF-8.', ['negative', 'bytes', 'utf8'], { base64: bad.toString('base64') }, errorExpect('NOT_FAYDA'));
}
add('oversize-10mb', 'A 10 MiB payload is rejected by length before any parsing.', ['negative', 'size'],
  { generate: { repeat: 'A', count: 10 * 1024 * 1024 } }, errorExpect('INPUT_TOO_LARGE'));
{
  const m = mint();
  add('just-over-limit', 'Valid payload padded with spaces to 4297 characters (one more than any QR symbol holds): rejected by length even though trimming would shrink it.', ['negative', 'size'],
    text(m.text + ' '.repeat(4297 - m.text.length)), errorExpect('INPUT_TOO_LARGE'));
}

// ---------------------------------------------------------------- MOSIP Claim 169 (experimental)
{
  const JPEG = read('testdata/fixtures/face-a.jpg');
  const jpegFace = { format: 'jpeg', byteLength: JPEG.length, width: 96, height: 96, sha256: sha256(JPEG) };
  const NOW = '2026-12-09T00:00:00Z';
  const IAT = Date.parse('2026-01-01T00:00:00Z') / 1000;
  const EXP = Date.parse('2031-01-01T00:00:00Z') / 1000;
  const iso = (s) => new Date(s * 1000).toISOString();
  const attrs = new Map([
    [1, 'ID-SYNTHETIC-0001'], [2, '1.0'], [3, 'eng'], [4, 'Synthetic Claim Person'], [8, '19900517'], [9, 2], [13, 'ETH'],
    [62, new Map([[0, JPEG], [1, 0], [2, 1], [3, 1]])],
  ]);
  const rawMap = { 1: 'ID-SYNTHETIC-0001', 2: '1.0', 3: 'eng', 4: 'Synthetic Claim Person', 8: '19900517', 9: '2', 13: 'ETH', 'cwt.iss': 'https://issuer.example.invalid' };
  const claims = { 1: 'https://issuer.example.invalid', 4: EXP, 5: IAT, 6: IAT };
  const ED = KEYS['test-ed25519'].priv;
  const P256 = KEYS['test-p256'].priv;
  const C169 = { trustedKeys: [{ ref: 'test-ed25519' }, { ref: 'test-p256' }], useBundledKeys: false, includeFace: true, codecs: ['mosip-claim169'], now: NOW };
  const validity = { issuedAt: iso(IAT), notBefore: iso(IAT), expiresAt: iso(EXP), temporallyValid: true, reason: null };
  const c169 = (over = {}) => ({
    parsed: true, document: 'fayda', format: 'mosip-claim169', payloadVersion: null, error: null,
    fields: { fullName: 'Synthetic Claim Person', gender: 'F', fan: null, dateOfBirth: '1990-05-17' },
    issues: [], face: jpegFace, rawMap, validity, signedRegion: null, ...over,
  });
  const sigOk = (ref, alg) => ({ checked: true, present: true, signatureValid: true, algorithm: alg, keySource: 'caller', keyRef: ref, keyFingerprint: KEYS[ref].fp, keyLabel: null, reason: null });
  const sigBad = (reason, algorithm, present = true) => ({ checked: true, present, signatureValid: false, algorithm, keySource: null, keyRef: null, keyFingerprint: null, keyLabel: null, reason });

  const ed = claim169({ attributes: attrs, claims, coseAlg: -8, privatePem: ED });
  add('claim169-eddsa-valid', 'Claim 169 CWT signed with Ed25519 (COSE alg -8); face as biometric 62.', ['positive', 'mosip', 'experimental'], text(ed.text),
    c169({ signature: sigOk('test-ed25519', 'EdDSA'), signingInputSha256: sha256(ed.sigStructure) }), C169);

  const namesAttrs = new Map([[1, 'ID-SYNTHETIC-0002'], [5, 'Synthetic'], [6, 'Middle'], [7, 'Person'], [8, '19851231'], [9, 1], [16, JPEG], [17, 1]]);
  const es = claim169({ attributes: namesAttrs, claims, coseAlg: -7, privatePem: P256, tag61: false });
  add('claim169-es256-valid', 'Claim 169 COSE_Sign1 (no CWT tag) signed with ECDSA P-256; name from parts; face as attribute 16.', ['positive', 'mosip', 'experimental'], text(es.text),
    c169({
      fields: { fullName: 'Synthetic Middle Person', gender: 'M', fan: null, dateOfBirth: '1985-12-31' },
      rawMap: { 1: 'ID-SYNTHETIC-0002', 5: 'Synthetic', 6: 'Middle', 7: 'Person', 8: '19851231', 9: '1', 17: '1', 'cwt.iss': 'https://issuer.example.invalid' },
      signature: sigOk('test-p256', 'ES256'), signingInputSha256: sha256(es.sigStructure),
    }), C169);

  add('claim169-not-enabled', 'MOSIP codecs are opt-in: with the default codec list a Claim 169 QR is NOT_FAYDA.', ['negative', 'mosip'], text(ed.text),
    errorExpect('NOT_FAYDA'), { ...C169, codecs: undefined });

  const tamperedAttrs = new Map(attrs);
  tamperedAttrs.set(8, '19700101');
  const tampered = claim169({ attributes: attrs, claims, coseAlg: -8, privatePem: ED, mutatePayload: () => cbor(new Map([...Object.entries(claims).map(([k, v]) => [Number(k), v]), [169, tamperedAttrs]])) });
  const tamperedSig = cbor(['Signature1', cbor(new Map([[1, -8]])), new Uint8Array(0), cbor(new Map([...Object.entries(claims).map(([k, v]) => [Number(k), v]), [169, tamperedAttrs]]))]);
  add('claim169-tampered', 'Date of birth changed after signing.', ['negative', 'mosip', 'tamper'], text(tampered.text),
    c169({ fields: { fullName: 'Synthetic Claim Person', gender: 'F', fan: null, dateOfBirth: '1970-01-01' }, rawMap: { ...rawMap, 8: '19700101' }, signature: sigBad('INVALID_SIGNATURE', 'EdDSA'), signingInputSha256: sha256(tamperedSig) }), C169);

  const expired = claim169({ attributes: attrs, claims: { ...claims, 4: Date.parse('2026-06-01T00:00:00Z') / 1000 }, coseAlg: -8, privatePem: ED });
  add('claim169-expired', 'Valid signature, but exp is in the past: signatureValid stays true, validity reports EXPIRED.', ['mosip', 'validity'], text(expired.text),
    c169({ signature: sigOk('test-ed25519', 'EdDSA'), signingInputSha256: sha256(expired.sigStructure), validity: { ...validity, expiresAt: '2026-06-01T00:00:00.000Z', temporallyValid: false, reason: 'EXPIRED' } }), C169);

  const future = Date.parse('2027-06-01T00:00:00Z') / 1000;
  const notYet = claim169({ attributes: attrs, claims: { ...claims, 5: future }, coseAlg: -8, privatePem: ED });
  add('claim169-not-yet-valid', 'Valid signature, nbf in the future: NOT_YET_VALID.', ['mosip', 'validity'], text(notYet.text),
    c169({ signature: sigOk('test-ed25519', 'EdDSA'), signingInputSha256: sha256(notYet.sigStructure), validity: { ...validity, notBefore: iso(future), temporallyValid: false, reason: 'NOT_YET_VALID' } }), C169);

  const rsaAlg = claim169({ attributes: attrs, claims, coseAlg: -257, privatePem: ED });
  add('claim169-alg-not-allowed', 'COSE alg -257 (RS256) is not on the Claim 169 allow-list.', ['negative', 'mosip', 'algorithm'], text(rsaAlg.text),
    c169({ signature: sigBad('UNSUPPORTED_ALGORITHM', 'COSE:-257'), signingInputSha256: null }), C169);

  const unprot = claim169({ attributes: attrs, claims, coseAlg: -8, privatePem: ED, protectedHeader: new Uint8Array(0), unprotected: new Map([[1, -8]]) });
  add('claim169-alg-unprotected', 'The algorithm only in the unprotected header is refused: it must be integrity-protected.', ['negative', 'mosip', 'algorithm'], text(unprot.text),
    c169({ signature: sigBad('MALFORMED_SIGNATURE', null), signingInputSha256: null }), C169);

  add('claim169-rsa-key-only', 'Only an RSA key is trusted: no key may verify EdDSA.', ['negative', 'mosip', 'keys'], text(ed.text),
    c169({ signature: sigBad('NO_TRUSTED_KEY', 'EdDSA'), signingInputSha256: sha256(ed.sigStructure) }), { ...C169, trustedKeys: [{ ref: 'test-rsa-a' }] });

  const untagged = claim169({ attributes: attrs, claims, coseAlg: -8, privatePem: ED, tag61: false, tag18: false });
  add('claim169-untagged', 'An untagged COSE array is not accepted as Claim 169.', ['negative', 'mosip', 'structure'], text(untagged.text), errorExpect('NOT_FAYDA'), C169);

  add('zlib-bomb', 'Base45(zlib) expanding to 1 MiB: refused at the inflate cap (64 KiB, 50:1).', ['negative', 'mosip', 'size'],
    text(base45(zlib9(Buffer.alloc(1024 * 1024)))), errorExpect('INPUT_TOO_LARGE'), C169);

  const okZ = zlib9(cbor(new Tag(61, new Tag(18, []))));
  add('zlib-trailing-garbage', 'Bytes after the end of the zlib stream are rejected.', ['negative', 'mosip', 'structure'],
    text(base45(Buffer.concat([okZ, Buffer.from('XYZ')]))), errorExpect('NOT_FAYDA'), C169);

  add('base45-invalid', 'Base45 triple whose value exceeds 65535 ("GGW").', ['negative', 'mosip', 'base45'], text('GGW'.repeat(8)), errorExpect('NOT_FAYDA'), C169);

  // ---------------------------------------------------------------- PixelPass (experimental, decode-only)
  const PP = { ...C169, codecs: ['mosip-claim169', 'mosip-pixelpass'] };
  const vc = {
    '@context': ['https://www.w3.org/2018/credentials/v1'],
    type: ['VerifiableCredential', 'MOSIPVerifiableCredential'],
    issuanceDate: '2026-01-01T00:00:00Z',
    expirationDate: '2031-01-01T00:00:00Z',
    credentialSubject: {
      fullName: [{ language: 'eng', value: 'Synthetic Vc Person' }, { language: 'amh', value: 'ሙከራ' }],
      gender: [{ language: 'eng', value: 'Female' }],
      dateOfBirth: '1992/03/04',
      UIN: '0000000000',
      face: `data:image/jpeg;base64,${JPEG.toString('base64')}`,
    },
    proof: { type: 'Ed25519Signature2020', proofValue: 'zSYNTHETIC', verificationMethod: 'did:example:issuer#key-1' },
  };
  const ppExpect = (over = {}) => ({
    parsed: true, document: 'fayda', format: 'mosip-pixelpass', payloadVersion: null, error: null,
    fields: { fullName: 'Synthetic Vc Person', gender: 'F', fan: null, dateOfBirth: '1992-03-04' },
    issues: [], face: jpegFace,
    rawMap: { fullName: 'Synthetic Vc Person', gender: 'Female', dateOfBirth: '1992/03/04', UIN: '0000000000' },
    validity: { issuedAt: '2026-01-01T00:00:00.000Z', notBefore: null, expiresAt: '2031-01-01T00:00:00.000Z', temporallyValid: true, reason: null },
    signature: sigBad('UNSUPPORTED_ALGORITHM', 'Ed25519Signature2020'),
    signedRegion: null, signingInputSha256: null, ...over,
  });
  add('pixelpass-cbor', 'PixelPass (JSON VC -> CBOR -> zlib -> Base45): decoded; the LD proof is never reported valid.', ['mosip', 'experimental', 'decode-only'],
    text(base45(zlib9(cbor(vc)))), ppExpect(), PP);
  add('pixelpass-json', 'Older PixelPass without the CBOR step (JSON text -> zlib -> Base45).', ['mosip', 'experimental', 'decode-only'],
    text(base45(zlib9(Buffer.from(JSON.stringify(vc))))), ppExpect(), PP);
  const { proof: _p, ...noProof } = vc;
  add('pixelpass-no-proof', 'A VC without a proof: SIGNATURE_MISSING.', ['mosip', 'negative'],
    text(base45(zlib9(cbor(noProof)))), ppExpect({ signature: sigBad('SIGNATURE_MISSING', null, false) }), PP);
}

const doc = {
  format: 'fayda-verify-conformance-vectors',
  formatVersion: 1,
  spec: 'docs/vectors.md',
  note: 'All data is synthetic. All keys are TEST-ONLY and public; never trust them for real credentials.',
  keys: Object.fromEntries(Object.entries(KEYS).map(([ref, k]) => [ref, { spkiPem: k.pub, spkiSha256: k.fp }])),
  defaults: { maxPayloadLength: 4296, acceptVersions: [2, 3, 4], includeFace: false, verify: true, codecs: ['fayda-text'] },
  vectors,
};
const out = JSON.stringify(doc, null, 2) + '\n';
const path = join(root, 'testdata/vectors.json');
if (process.argv.includes('--check')) {
  let current = '';
  try { current = readFileSync(path, 'utf8'); } catch {}
  if (current !== out) {
    console.error('testdata/vectors.json differs from a fresh generation. Run `npm run vectors`.');
    process.exit(1);
  }
  console.log(`vectors up to date (${vectors.length})`);
} else {
  writeFileSync(path, out);
  saveSignatureCache();
  console.log(`wrote ${vectors.length} vectors to testdata/vectors.json`);
}
