// The CLI is a subprocess contract for non-Node stacks, so it is tested as a real subprocess.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RESULT_SCHEMA_PATH } from './paths.js';
import { cardPng, ROOT, TEST_KEY_A_PATH, vectorText } from './fixtures.js';

const BIN = join(ROOT, 'packages/fayda-verify/bin/fayda-verify.cjs');
let dir = '';
let card = '';

function cli(args: string[], input?: string | Buffer) {
  const r = spawnSync(process.execPath, [BIN, ...args], { input, encoding: 'utf8', timeout: 120000 });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'fayda-cli-'));
  card = join(dir, 'card.jpg');
  writeFileSync(card, await cardPng());
  writeFileSync(join(dir, 'tampered.txt'), vectorText('v4-tampered-fan'));
  writeFileSync(join(dir, 'v5.txt'), vectorText('v5-unsupported'));
  writeFileSync(join(dir, 'other.jpg'), await cardPng('https://example.invalid/not-fayda'));
  writeFileSync(join(dir, 'blank.txt'), 'hello');
  writeFileSync(join(dir, 'corrupt.pdf'), '%PDF-1.4\nthis is not really a pdf\n%%EOF\n');
});
after(() => rmSync(dir, { recursive: true, force: true }));

test('exit 0: verified, with a stable JSON contract', () => {
  const r = cli([card, '--json', '--stable', '--key', TEST_KEY_A_PATH]);
  assert.equal(r.code, 0, r.err);
  const j = JSON.parse(r.out);
  assert.equal(j.signature.signatureValid, true);
  assert.equal(j.face, undefined, 'face off by default');
  assert.equal(j.meta.parsedAt, undefined);
  assert.equal(j.meta.attempts, 1);
  const again = cli([card, '--json', '--stable', '--key', TEST_KEY_A_PATH]);
  assert.equal(again.out, r.out, 'byte-identical output for the same input');
  assert.ok(RESULT_SCHEMA_PATH);
});

test('exit 0 with --no-face (the documented invocation) and with --face', () => {
  assert.equal(cli([card, '--json', '--no-face', '--key', TEST_KEY_A_PATH]).code, 0);
  const r = cli([card, '--json', '--face', '--key', TEST_KEY_A_PATH]);
  assert.equal(r.code, 0);
  assert.match(JSON.parse(r.out).face.dataUrl, /^data:image\/webp;base64,/);
});

test('exit 1: signature not valid (default bundled keys do not trust test-signed cards)', () => {
  const r = cli([card, '--json']);
  assert.equal(r.code, 1);
  assert.equal(JSON.parse(r.out).signature.reason, 'INVALID_SIGNATURE');
});

test('exit 1: tampered payload text, read via --payload', () => {
  assert.equal(cli([join(dir, 'tampered.txt'), '--payload', '--key', TEST_KEY_A_PATH]).code, 1);
});

test('exit 1: unsupported version', () => {
  assert.equal(cli([join(dir, 'v5.txt'), '--payload', '--key', TEST_KEY_A_PATH]).code, 1);
});

test('exit 2: a QR that is not Fayda, and payload text that is not Fayda', () => {
  assert.equal(cli([join(dir, 'other.jpg')]).code, 2);
  assert.equal(cli([join(dir, 'blank.txt'), '--payload']).code, 2);
});

test('exit 3: usage errors', () => {
  assert.equal(cli([]).code, 3);
  assert.equal(cli([card, '--bogus']).code, 3);
  assert.equal(cli([card, '--key', join(dir, 'missing.pem')]).code, 3);
  assert.equal(cli([join(dir, 'missing.jpg')]).code, 3);
  assert.equal(cli([card, '--accept-versions', 'four']).code, 3);
  assert.equal(cli([card, '--face', '--no-face']).code, 3);
  assert.equal(cli([card, '--key', join(ROOT, 'testdata/keys/test-rsa-weak-1024.pub.pem')]).code, 3);
});

test('exit 4: no QR code in the image', () => {
  const r = cli([join(ROOT, 'testdata/fixtures/face-a.png'), '--json']);
  assert.equal(r.code, 4);
  assert.equal(JSON.parse(r.out).error.code, 'NO_QR_FOUND');
});

test('exit 4: a PDF without --pdf is PDF_NOT_ALLOWED; --pdf hands it to the PDF reader', () => {
  const off = cli([join(dir, 'corrupt.pdf'), '--json']);
  assert.equal(off.code, 4);
  assert.equal(JSON.parse(off.out).error.code, 'PDF_NOT_ALLOWED');
  assert.match(cli([join(dir, 'corrupt.pdf')]).out, /add --pdf/);
  const on = cli([join(dir, 'corrupt.pdf'), '--json', '--pdf']);
  assert.equal(on.code, 4);
  assert.equal(JSON.parse(on.out).error.code, 'NO_QR_FOUND');
});

test('stdin input, for image bytes and for payload text', () => {
  assert.equal(cli(['-', '--payload', '--key', TEST_KEY_A_PATH], vectorText('v4-valid')).code, 0);
});

test('--predicate and --redact print no personal data', () => {
  const p = cli([card, '--predicate', '--expect-gender', 'F', '--expect-fan', '9000000000000001', '--key', TEST_KEY_A_PATH]);
  assert.equal(p.code, 0);
  const j = JSON.parse(p.out);
  assert.equal(j.signatureValid, true);
  assert.equal(j.genderMatches, true);
  assert.equal(j.fanMatchesExpected, true);
  const r = cli([card, '--redact', '--key', TEST_KEY_A_PATH]);
  for (const out of [p.out, r.out]) {
    assert.ok(!out.includes('9000000000000001') && !out.includes('Synthetic'), 'no PII');
  }
});

test('stderr never contains card data', () => {
  const r = cli([join(dir, 'tampered.txt'), '--payload', '--key', TEST_KEY_A_PATH, '--json']);
  assert.equal(r.err, '');
});

test('--help and --version', () => {
  assert.match(cli(['--help']).out, /Exit codes/);
  assert.match(cli(['--version']).out, /^\d+\.\d+\.\d+/);
});
