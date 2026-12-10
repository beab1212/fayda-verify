// TEST-ONLY helpers: a synthetic card image carrying a test-key-signed vector.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import QRCode from 'qrcode';
import sharp from 'sharp';

function repoRoot(): string {
  let d = process.cwd();
  while (!existsSync(join(d, 'testdata', 'vectors.json'))) {
    const up = dirname(d);
    if (up === d) throw new Error('repo root not found');
    d = up;
  }
  return d;
}
export const ROOT = repoRoot();
const vectors = JSON.parse(readFileSync(join(ROOT, 'testdata/vectors.json'), 'utf8'));
export const vectorText = (id: string): string => vectors.vectors.find((v: { id: string }) => v.id === id).input.text;
export const TEST_KEY_A_PATH = join(ROOT, 'testdata/keys/test-rsa-a.pub.pem');
export const TEST_KEY_A: string = readFileSync(TEST_KEY_A_PATH, 'utf8');
export const PAYLOAD = vectorText('v4-valid');

export async function cardPng(text = PAYLOAD): Promise<Buffer> {
  const png = await QRCode.toBuffer(text, { errorCorrectionLevel: 'L', version: 23, scale: 5, margin: 4 });
  return sharp(png).extend({ top: 80, bottom: 80, left: 300, right: 80, background: '#dfe6ec' }).jpeg({ quality: 85 }).toBuffer();
}
