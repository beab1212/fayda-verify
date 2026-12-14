import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { FaydaUsageError } from '@fayda-verify/core';
import { faceAsJpeg, FaydaVerifier, photoAsJpeg, scanFayda, verifyFaydaImage } from '../src/index.js';
import { card, DEGRADATIONS, pdfBlank, pdfWithImageQr, pdfWithVectorQr, qrPng, TEST_KEY_A } from './cards.js';

const opts = { publicKeys: TEST_KEY_A };
const pdfOpts = { ...opts, allowPdf: true };
let fetchCalls = 0;

before(() => {
  // Offline guarantee: any network attempt fails the suite.
  globalThis.fetch = (async () => {
    fetchCalls++;
    throw new Error('network access attempted');
  }) as typeof fetch;
});

test('clean card photo: found, verified, first attempt', async () => {
  const r = await scanFayda(await card(), opts);
  assert.equal(r.error, null);
  assert.equal(r.signature.signatureValid, true);
  assert.equal(r.fields.fan, '9000000000000001');
  assert.equal(r.meta.attempts, 1);
  assert.equal(r.face, undefined, 'face stays opt-in through the scanner');
});

for (const [name, degrade] of Object.entries(DEGRADATIONS)) {
  test(`degraded capture: ${name}`, async () => {
    const img = await degrade(await card());
    const r = await scanFayda(img, opts);
    assert.equal(r.error?.code ?? null, null, `${name}: ${r.error?.code} after ${r.meta.attempts} attempts`);
    assert.equal(r.signature.signatureValid, true);
    assert.ok((r.meta.attempts ?? 0) >= 1);
  });
}

test('the ladder escalates: a near-invisible low-contrast capture is rescued by the contrast step', async () => {
  const faint = await sharp(await card()).linear(0.035, 128).jpeg({ quality: 90 }).toBuffer();
  const r = await scanFayda(faint, opts);
  assert.equal(r.signature.signatureValid, true, `error ${r.error?.code}`);
  assert.equal(r.meta.attempts, 2, 'as-is failed, greyscale + contrast succeeded');
});

test('the ladder tries every step on an empty image: 1 + 1 + 2 + 2 attempts', async () => {
  const blank = await sharp({ create: { width: 900, height: 600, channels: 3, background: '#d0d0d0' } }).png().toBuffer();
  assert.equal((await scanFayda(blank, opts)).meta.attempts, 6);
});

test('the 4500 px cap collapses upscale steps that would repeat a scale', async () => {
  // 4000 px wide: 2x and 3x both cap at 1.125x, so the 3x step is skipped (1 + 1 + 2 attempts).
  const big = await sharp({ create: { width: 4000, height: 2400, channels: 3, background: '#d0d0d0' } }).jpeg().toBuffer();
  assert.equal((await scanFayda(big, opts)).meta.attempts, 4);
  // 6000 px wide is first downscaled to 4500; no upscale step fits at all (1 + 1 attempts).
  const huge = await sharp({ create: { width: 6000, height: 3000, channels: 3, background: '#d0d0d0' } }).jpeg().toBuffer();
  assert.equal((await scanFayda(huge, opts)).meta.attempts, 2);
});

test('multiple QR codes: the Fayda one is returned', async () => {
  const other = await qrPng('https://example.invalid/not-a-credential', 6, 3);
  const r = await scanFayda(await card(undefined, 5, [{ input: other, left: 20, top: 400 }]), opts);
  assert.equal(r.signature.signatureValid, true);
});

test('a QR code that is not a Fayda credential: NOT_FAYDA', async () => {
  const r = await scanFayda(await card('https://example.invalid/hello'), opts);
  assert.equal(r.error?.code, 'NOT_FAYDA');
  assert.equal(r.parsed, false);
});

test('no QR code at all: NO_QR_FOUND', async () => {
  const blank = await sharp({ create: { width: 800, height: 500, channels: 3, background: '#c8d0d8' } }).jpeg().toBuffer();
  const r = await scanFayda(blank, opts);
  assert.equal(r.error?.code, 'NO_QR_FOUND');
  assert.ok((r.meta.attempts ?? 0) >= 4, 'the whole ladder was tried');
});

test('bytes that are not an image: NO_QR_FOUND with a structural message', async () => {
  const r = await scanFayda(new Uint8Array(Buffer.from('definitely not an image')), opts);
  assert.equal(r.error?.code, 'NO_QR_FOUND');
  assert.match(r.error!.message, /could not be decoded/);
  assert.equal(r.meta.attempts, 0);
});

test('input size cap: INPUT_TOO_LARGE before decoding', async () => {
  const r = await scanFayda(new Uint8Array(2048), { ...opts, maxInputBytes: 1024 });
  assert.equal(r.error?.code, 'INPUT_TOO_LARGE');
});

test('file path and data: URL inputs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fayda-test-'));
  try {
    const img = await card();
    const path = join(dir, 'card.png');
    writeFileSync(path, img);
    assert.equal((await verifyFaydaImage(path, opts)).signature.signatureValid, true);
    const url = `data:image/png;base64,${img.toString('base64')}`;
    assert.equal((await verifyFaydaImage(url, opts)).signature.signatureValid, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('programmer errors throw FaydaUsageError', async () => {
  await assert.rejects(scanFayda('/no/such/file.jpg', opts), FaydaUsageError);
  await assert.rejects(scanFayda(42 as never, opts), FaydaUsageError);
  await assert.rejects(scanFayda('data:image/png;base64,@@@', opts), FaydaUsageError);
  assert.throws(() => new FaydaVerifier({ maxInputBytes: 0 }), FaydaUsageError);
  assert.throws(() => new FaydaVerifier({ verify: 'yes' as never }), FaydaUsageError);
  assert.throws(() => new FaydaVerifier({ allowPdf: 1 as never }), FaydaUsageError);
});

test('verify: false parses without checking the signature', async () => {
  const r = await scanFayda(await card(), { ...opts, verify: false });
  assert.equal(r.parsed, true);
  assert.equal(r.signature.checked, false);
});

test('PDFs are off by default: PDF_NOT_ALLOWED before any PDF parsing', async () => {
  for (const pdf of [pdfWithImageQr(), Buffer.from('%PDF-1.4\nthis is not really a pdf\n%%EOF\n')]) {
    const r = await scanFayda(pdf, opts);
    assert.equal(r.error?.code, 'PDF_NOT_ALLOWED');
    assert.equal(r.meta.attempts, 0);
  }
  assert.equal((await scanFayda(pdfWithImageQr(), { ...opts, allowPdf: false })).error?.code, 'PDF_NOT_ALLOWED');
  assert.equal((await scanFayda(await card(), opts)).signature.signatureValid, true, 'images are unaffected');
});

test('PDF with the QR as an embedded image', async () => {
  const r = await scanFayda(pdfWithImageQr(), pdfOpts);
  assert.equal(r.error, null);
  assert.equal(r.signature.signatureValid, true);
});

test('PDF with the QR drawn as vectors (found by rendering the page)', async () => {
  const r = await scanFayda(pdfWithVectorQr(), pdfOpts);
  assert.equal(r.error, null, `error ${r.error?.code}`);
  assert.equal(r.signature.signatureValid, true);
});

test('a blank PDF page: NO_QR_FOUND; a corrupt PDF: NO_QR_FOUND, never a throw', async () => {
  assert.equal((await scanFayda(pdfBlank(), pdfOpts)).error?.code, 'NO_QR_FOUND');
  const corrupt = await scanFayda(Buffer.from('%PDF-1.4\nthis is not really a pdf\n%%EOF\n'), pdfOpts);
  assert.equal(corrupt.error?.code, 'NO_QR_FOUND');
  assert.match(corrupt.error!.message, /could not be decoded/);
});

test('face extraction through the scanner, and JPEG re-encoding in memory', async () => {
  const v = new FaydaVerifier({ ...opts, includeFace: true });
  const r = await v.scan(await card());
  assert.ok(r.face);
  assert.equal(r.face.format, 'webp');
  const jpeg = await faceAsJpeg(r.face, { size: 64, quality: 80 });
  const meta = await sharp(jpeg).metadata();
  assert.equal(meta.format, 'jpeg');
  assert.equal(meta.width, 64);
  await assert.rejects(faceAsJpeg(r.face, { size: 1 }), FaydaUsageError);
});

test('photoAsJpeg: upright, within maxEdge, and without metadata (no EXIF, no GPS)', async () => {
  // A 1200x800 photo taken "sideways" (EXIF orientation 6: rotate 90° to view), with a GPS position.
  const photo = await sharp({ create: { width: 1200, height: 800, channels: 3, background: '#7a9' } })
    .jpeg()
    .withMetadata({ orientation: 6, exif: { IFD0: { Make: 'PhoneMaker', Model: 'Phone 9' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '9/1 1/1 30/1' } } })
    .toBuffer();
  assert.ok((await sharp(photo).metadata()).exif, 'the input carries EXIF');
  const out = await photoAsJpeg(new Uint8Array(photo), { maxEdge: 600 });
  const meta = await sharp(out).metadata();
  assert.equal(meta.format, 'jpeg');
  assert.deepEqual([meta.width, meta.height], [400, 600], 'turned upright, then fitted inside 600 px');
  assert.equal(meta.exif, undefined, 'no EXIF');
  assert.equal(meta.orientation, undefined);
  assert.equal(Buffer.from(out).includes('PhoneMaker'), false);
  const small = await photoAsJpeg(new Uint8Array(await sharp({ create: { width: 100, height: 50, channels: 3, background: '#000' } }).png().toBuffer()));
  assert.equal((await sharp(small).metadata()).width, 100, 'never enlarged');
  await assert.rejects(photoAsJpeg(new Uint8Array(photo), { maxEdge: 1 }), FaydaUsageError);
  await assert.rejects(photoAsJpeg(new Uint8Array([1, 2, 3])), 'not an image');
});

test('offline and zero persistence: no network attempts, no temp files', async () => {
  const before = new Set(readdirSync(tmpdir()));
  await scanFayda(await DEGRADATIONS['messaging-app']!(await card()), opts);
  await scanFayda(pdfWithVectorQr(), pdfOpts);
  const created = readdirSync(tmpdir()).filter((f) => !before.has(f) && !f.startsWith('fayda-test-'));
  assert.deepEqual(created, []);
  assert.equal(fetchCalls, 0);
});
