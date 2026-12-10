import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { base45Decode, isBase45Text } from '../src/internal/base45.js';
import { CborMap, CborTag, cborDecode, cborEncode } from '../src/internal/cbor.js';
import { inflateBounded, MAX_INFLATED_BYTES } from '../src/internal/inflate.js';
import { jpegDimensions } from '../src/internal/image.js';
import { checkFayda, verifyFayda } from '../src/index.js';
import { CODECS, readRepo, vector, vectorInput, vectorOptions } from './helpers.js';

const hex = (s: string): Uint8Array => new Uint8Array(Buffer.from(s.replace(/\s+/g, ''), 'hex'));

test('base45: RFC 9285 examples and strictness', () => {
  assert.deepEqual(Buffer.from(base45Decode('BB8')!).toString(), 'AB');
  assert.deepEqual(Buffer.from(base45Decode('%69 VD92EX0')!).toString(), 'Hello!!');
  assert.deepEqual(Buffer.from(base45Decode('UJCLQE7W581')!).toString(), 'base-45');
  assert.deepEqual(Buffer.from(base45Decode('QED8WEX0')!).toString(), 'ietf!');
  assert.equal(base45Decode('GGW'), null, 'triple > 65535');
  assert.equal(base45Decode('ZZ'), null, 'pair > 255');
  assert.equal(base45Decode('A'), null, 'dangling character');
  assert.equal(base45Decode('ab'), null, 'lowercase is not Base45');
  assert.equal(isBase45Text('HELLO WORLD $%*+-./:'), true);
  assert.equal(isBase45Text('hello'), false);
});

test('cbor: RFC 8949 Appendix A examples', () => {
  const cases: [string, unknown][] = [
    ['00', 0], ['17', 23], ['1818', 24], ['1903e8', 1000], ['1a000f4240', 1000000], ['1b000000e8d4a51000', 1000000000000],
    ['1bffffffffffffffff', 18446744073709551615n], ['20', -1], ['3863', -100], ['f4', false], ['f5', true], ['f6', null], ['f7', undefined],
    ['f93c00', 1], ['f97bff', 65504], ['fa47c35000', 100000], ['fb3ff199999999999a', 1.1], ['60', ''], ['6161', 'a'], ['40', new Uint8Array()],
    ['83010203', [1, 2, 3]], ['9f018202039f0405ffff', [1, [2, 3], [4, 5]]], ['5f42010243030405ff', new Uint8Array([1, 2, 3, 4, 5])],
    ['7f657374726561646d696e67ff', 'streaming'],
  ];
  for (const [h, want] of cases) assert.deepEqual(cborDecode(hex(h))?.value, want, h);
  const m = cborDecode(hex('a201020304'))?.value;
  assert.ok(m instanceof CborMap);
  assert.equal(m.get(1), 2);
  assert.equal(m.get(3), 4);
  const t = cborDecode(hex('c11a514b67b0'))?.value;
  assert.ok(t instanceof CborTag && t.tag === 1 && t.value === 1363896240);
});

test('cbor: hostile input is rejected, never thrown', () => {
  const bad = [
    '', 'a2010201', // duplicate key
    'a1a0 01', // map key that is a map
    '5a ffffffff', // byte string longer than input
    '9b 00000001 00000000', // array claiming 2^32 items
    '1c', // reserved additional info
    'ff', // stray break
    '8201', // truncated array
    '62 c328', // invalid UTF-8 text
    '0000', // trailing bytes
    'f8 20', // unassigned simple value
    '81'.repeat(40) + '00', // nesting deeper than the limit
  ];
  for (const h of bad) assert.equal(cborDecode(hex(h)), null, h);
  // Exhaustive single-byte inputs and random short inputs: never throw.
  for (let i = 0; i < 256; i++) cborDecode(new Uint8Array([i]));
  let s = 7;
  for (let n = 0; n < 50000; n++) {
    const len = n % 24;
    const b = new Uint8Array(len);
    for (let i = 0; i < len; i++) b[i] = (s = (s * 1103515245 + 12345) & 0xff);
    cborDecode(b);
  }
});

test('cbor: encoder produces the Sig_structure layout', () => {
  assert.deepEqual(Buffer.from(cborEncode(['Signature1', new Uint8Array([0xa1, 0x01, 0x27]), new Uint8Array(), new Uint8Array([1])])).toString('hex'),
    '846a5369676e61747572653143a10127404101');
});

test('inflate: bounded output, ratio cap, strict framing', () => {
  const ok = inflateBounded(new Uint8Array(deflateSync(Buffer.from('hello hello hello'))));
  assert.ok(ok.ok && Buffer.from(ok.bytes).toString() === 'hello hello hello');
  const bomb = inflateBounded(new Uint8Array(deflateSync(Buffer.alloc(MAX_INFLATED_BYTES + 1))));
  assert.deepEqual(bomb, { ok: false, reason: 'too-large' });
  // 10 KiB of zeros compresses to ~30 bytes: under the absolute cap but over the 50:1 ratio.
  assert.deepEqual(inflateBounded(new Uint8Array(deflateSync(Buffer.alloc(10 * 1024)))), { ok: false, reason: 'too-large' });
  assert.deepEqual(inflateBounded(new Uint8Array([1, 2, 3, 4, 5, 6, 7])), { ok: false, reason: 'malformed' });
  const raw = new Uint8Array(deflateSync(Buffer.from('x'.repeat(50)), { level: 9 }));
  assert.deepEqual(inflateBounded(Buffer.concat([raw, Buffer.from([0])])), { ok: false, reason: 'malformed' }, 'trailing byte');
  assert.deepEqual(inflateBounded(raw.subarray(0, raw.length - 2)), { ok: false, reason: 'malformed' }, 'truncated');
});

test('jpeg: dimensions from the first start-of-frame marker', () => {
  assert.deepEqual(jpegDimensions(readRepo('testdata/fixtures/face-a.jpg')), { width: 96, height: 96 });
  assert.equal(jpegDimensions(new Uint8Array([0xff, 0xd8, 0xff, 0xd9, 0, 0, 0, 0, 0, 0, 0, 0])), null);
  const jpg = readRepo('testdata/fixtures/face-a.jpg');
  for (let n = 0; n < 200; n += 7) jpegDimensions(jpg.subarray(0, n));
});

test('predicates: an expired credential yields no predicates, with the validity reason as the code', () => {
  const v = vector('claim169-expired');
  const p = checkFayda(vectorInput(v), { gender: 'F', now: new Date('2026-12-09T00:00:00Z') }, vectorOptions(v));
  assert.deepEqual(p, { signatureValid: true, isOver18: null, genderMatches: null, fanMatchesExpected: null, code: 'EXPIRED' });
  const ok = vector('claim169-eddsa-valid');
  const q = checkFayda(vectorInput(ok), { gender: 'F', now: new Date('2026-12-09T00:00:00Z') }, vectorOptions(ok));
  assert.deepEqual(q, { signatureValid: true, isOver18: true, genderMatches: true, fanMatchesExpected: null, code: null });
});

test('validity is evaluated at the caller-supplied time', () => {
  const v = vector('claim169-eddsa-valid');
  const later = verifyFayda(vectorInput(v), { ...vectorOptions(v), now: new Date('2032-01-01T00:00:00Z') });
  assert.equal(later.validity.reason, 'EXPIRED');
  assert.equal(later.signature.signatureValid, true, 'expiry never changes the signature verdict');
});

test('codec order: the first codec that decodes wins; experimental codecs are flagged', () => {
  for (const id of ['mosip-claim169', 'mosip-pixelpass']) assert.equal(CODECS[id]!.experimental, true);
  assert.equal(CODECS['fayda-text']!.experimental, false);
  const v = vector('pixelpass-cbor');
  // Claim 169 first: it rejects the VC shape, so PixelPass decodes it.
  assert.equal(verifyFayda(vectorInput(v), vectorOptions(v)).format, 'mosip-pixelpass');
});
