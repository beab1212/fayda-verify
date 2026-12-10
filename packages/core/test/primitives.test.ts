import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base64Decode, base64Encode, base64UrlDecode, base64UrlEncode } from '../src/internal/base64.js';
import { hasLoneSurrogate, indexOfAscii, trimAsciiBytes, utf8DecodeStrict } from '../src/internal/bytes.js';
import { hasReachedAge, parseCompactDate, parseDashDate, parseSlashDate, toIsoDate } from '../src/internal/dates.js';
import { sniffImage, webpDimensions } from '../src/internal/image.js';
import { readRepo } from './helpers.js';

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

test('base64: RFC 4648 test vectors round-trip', () => {
  const cases: [string, string][] = [['', ''], ['f', 'Zg=='], ['fo', 'Zm8='], ['foo', 'Zm9v'], ['foob', 'Zm9vYg=='], ['fooba', 'Zm9vYmE='], ['foobar', 'Zm9vYmFy']];
  for (const [plain, b64] of cases) {
    assert.equal(base64Encode(enc(plain)), b64);
    assert.deepEqual(base64Decode(b64), enc(plain));
    const url = b64.replace(/=+$/, '');
    assert.equal(base64UrlEncode(enc(plain)), url);
    assert.deepEqual(base64UrlDecode(url), enc(plain));
  }
});

test('base64url: strict rejection', () => {
  assert.equal(base64UrlDecode('Zm9v YmFy'), null, 'whitespace');
  assert.equal(base64UrlDecode('Zm9v\nYmFy'), null, 'newline');
  assert.equal(base64UrlDecode('Zm9+'), null, 'standard alphabet char');
  assert.equal(base64UrlDecode('Zm9/'), null, 'standard alphabet char');
  assert.equal(base64UrlDecode('Zg=='), null, 'padding forbidden by default');
  assert.deepEqual(base64UrlDecode('Zg==', 'optional'), enc('f'), 'padding optional');
  assert.equal(base64UrlDecode('Zg=', 'optional'), null, 'wrong padding count');
  assert.equal(base64UrlDecode('Z', 'optional'), null, 'length 1 mod 4');
  assert.equal(base64UrlDecode('Zh'), null, 'non-zero unused bits (Zg canonical)');
  assert.equal(base64UrlDecode('Zm9'), null, 'non-zero unused bits (Zm8 canonical)');
  assert.equal(base64UrlDecode('Zmév'), null, 'non-ASCII');
  assert.equal(base64UrlDecode('Zm=v', 'optional'), null, 'padding in the middle');
  assert.deepEqual(base64UrlDecode('-_8'), new Uint8Array([0xfb, 0xff]));
});

test('base64: standard requires padding by default', () => {
  assert.equal(base64Decode('Zg'), null);
  assert.deepEqual(base64Decode('Zg', 'optional'), enc('f'));
  assert.equal(base64Decode('Zm9-'), null, 'url alphabet rejected');
});

test('bytes helpers', () => {
  assert.equal(indexOfAscii(enc('ab:DLT:cd'), ':DLT:'), 2);
  assert.equal(indexOfAscii(enc(':DL'), ':DLT:'), -1);
  assert.deepEqual(trimAsciiBytes(enc('\0 \r\nx y\t\n')), enc('x y'));
  assert.deepEqual(trimAsciiBytes(enc('   ')), new Uint8Array());
  assert.equal(utf8DecodeStrict(new Uint8Array([0xff])), null);
  assert.equal(utf8DecodeStrict(enc('ሰላም')), 'ሰላም');
  assert.equal(hasLoneSurrogate('a\ud800b'), true);
  assert.equal(hasLoneSurrogate('a\udc00'), true);
  assert.equal(hasLoneSurrogate('😀'), false);
  assert.equal(hasLoneSurrogate('plain'), false);
});

test('dates: real calendar dates only', () => {
  assert.equal(parseSlashDate('1990/05/17'), '1990-05-17');
  assert.equal(parseSlashDate('2024/02/29'), '2024-02-29');
  assert.equal(parseSlashDate('2023/02/29'), null);
  assert.equal(parseSlashDate('2024/02/30'), null);
  assert.equal(parseSlashDate('1900/02/29'), null, '1900 is not a leap year');
  assert.equal(parseSlashDate('2000/02/29'), '2000-02-29', '2000 is a leap year');
  assert.equal(parseSlashDate('2024/13/01'), null, 'no month 13 (Ethiopian Pagume is not Gregorian)');
  assert.equal(parseSlashDate('2024/04/31'), null);
  assert.equal(parseSlashDate('2024/00/10'), null);
  assert.equal(parseSlashDate('0999/01/01'), null);
  assert.equal(parseSlashDate('1990-05-17'), null);
  assert.equal(parseSlashDate(' 1990/05/17'), null);
  assert.equal(parseSlashDate('1990/5/17'), null);
  assert.equal(parseDashDate('1990-05-17'), '1990-05-17');
  assert.equal(parseCompactDate('19900517'), '1990-05-17');
  assert.equal(parseCompactDate('19900230'), null);
  assert.equal(toIsoDate(2024, 2, 29), '2024-02-29');
  assert.equal(toIsoDate(2024.5, 2, 1), null);
});

test('dates: age is reached on the birthday (UTC), 29 Feb rolls to 1 Mar', () => {
  const at = (s: string): Date => new Date(s);
  assert.equal(hasReachedAge('2006-12-09', 18, at('2024-12-09T00:00:00Z')), true);
  assert.equal(hasReachedAge('2006-12-09', 18, at('2024-12-08T23:59:59Z')), false);
  assert.equal(hasReachedAge('2006-02-28', 18, at('2024-02-28T00:00:00Z')), true);
  assert.equal(hasReachedAge('2004-02-29', 18, at('2022-02-28T12:00:00Z')), false);
  assert.equal(hasReachedAge('2004-02-29', 18, at('2022-03-01T00:00:00Z')), true);
  assert.equal(hasReachedAge('2004-02-29', 20, at('2024-02-29T00:00:00Z')), true, 'leap target year keeps 29 Feb');
  assert.equal(hasReachedAge('2010-01-01', 18, at('2026-12-09T00:00:00Z')), false);
  assert.equal(hasReachedAge('not a date', 18, at('2026-12-09T00:00:00Z')), null);
  assert.equal(hasReachedAge('2000-01-01', 18, new Date(NaN)), null);
});

test('webp: dimensions from VP8, VP8L and VP8X headers', () => {
  assert.deepEqual(webpDimensions(readRepo('testdata/fixtures/face-a-lossy.webp')), { width: 96, height: 96 });
  assert.deepEqual(webpDimensions(readRepo('testdata/fixtures/face-a-lossless.webp')), { width: 64, height: 48 });
  assert.deepEqual(webpDimensions(readRepo('testdata/fixtures/face-a-extended.webp')), { width: 80, height: 72 });
});

test('webp: truncated or foreign headers yield null, never throw', () => {
  const full = readRepo('testdata/fixtures/face-a-lossy.webp');
  for (let n = 0; n < 40; n++) {
    const d = webpDimensions(full.subarray(0, n));
    assert.ok(d === null || (d.width > 0 && d.height > 0));
  }
  assert.equal(webpDimensions(readRepo('testdata/fixtures/face-a.png')), null);
  const bad = Buffer.from(full);
  bad[23] = 0; // break the VP8 start code
  assert.equal(webpDimensions(bad), null);
});

test('image sniffing', () => {
  assert.equal(sniffImage(readRepo('testdata/fixtures/face-a-lossy.webp'))?.format, 'webp');
  assert.deepEqual(sniffImage(readRepo('testdata/fixtures/face-a.png')), { format: 'png', width: 96, height: 96 });
  assert.equal(sniffImage(readRepo('testdata/fixtures/face-a.jpg'))?.format, 'jpeg');
  assert.equal(sniffImage(new Uint8Array([0, 0, 0, 12, 0x6a, 0x50, 0x20, 0x20, 0x0d, 0x0a, 0x87, 0x0a]))?.format, 'jp2');
  assert.equal(sniffImage(new Uint8Array([0xff, 0x4f, 0xff, 0x51]))?.format, 'jp2');
  assert.equal(sniffImage(new Uint8Array([0, 0, 0, 0x1c, ...enc('ftypavif')]))?.format, 'avif');
  assert.equal(sniffImage(enc('hello world')), null);
});
