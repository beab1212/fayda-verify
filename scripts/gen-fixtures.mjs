// One-off generator for committed test fixtures: synthetic face images and TEST-ONLY keypairs.
// Existing files are never overwritten (pass --force to regenerate), so vectors stay stable.
//
// Nothing here is real personal data. The "faces" are abstract gradients and shapes.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateKeyPairSync } from 'node:crypto';
import sharp from 'sharp';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const fx = join(root, 'testdata/fixtures');
const keys = join(root, 'testdata/keys');
mkdirSync(fx, { recursive: true });
mkdirSync(keys, { recursive: true });
const force = process.argv.includes('--force');

function write(path, data) {
  if (existsSync(path) && !force) return console.log('keep ', path);
  writeFileSync(path, data);
  console.log('wrote', path);
}

function svg(hueA, hueB, shape) {
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="hsl(${hueA},60%,55%)"/><stop offset="1" stop-color="hsl(${hueB},60%,35%)"/>
  </linearGradient></defs>
  <rect width="96" height="96" fill="url(#g)"/>${shape}
</svg>`);
}

const faceA = svg(200, 260, '<circle cx="48" cy="40" r="20" fill="#eee"/><rect x="18" y="66" width="60" height="30" rx="14" fill="#ddd"/>');
const faceB = svg(20, 340, '<rect x="28" y="20" width="40" height="40" fill="#f5f5f5"/><circle cx="48" cy="80" r="22" fill="#ccc"/>');

write(join(fx, 'face-a-lossy.webp'), await sharp(faceA).webp({ quality: 30, effort: 6 }).toBuffer());
write(join(fx, 'face-b-lossy.webp'), await sharp(faceB).webp({ quality: 30, effort: 6 }).toBuffer());
write(join(fx, 'face-a-lossless.webp'), await sharp(faceA).resize(64, 48).webp({ lossless: true }).toBuffer());
// Extended (VP8X) container: wrap a lossy VP8 chunk with a VP8X header declaring an 80x72 canvas.
{
  const lossy = await sharp(faceA).resize(80, 72).webp({ quality: 30 }).toBuffer();
  const vp8Chunk = lossy.subarray(12); // 'VP8 ' + size + data (+ pad)
  const vp8x = Buffer.alloc(18);
  vp8x.write('VP8X', 0, 'ascii');
  vp8x.writeUInt32LE(10, 4);
  vp8x.writeUIntLE(80 - 1, 12, 3);
  vp8x.writeUIntLE(72 - 1, 15, 3);
  const body = Buffer.concat([Buffer.from('WEBP'), vp8x, vp8Chunk]);
  const riff = Buffer.alloc(8);
  riff.write('RIFF', 0, 'ascii');
  riff.writeUInt32LE(body.length, 4);
  write(join(fx, 'face-a-extended.webp'), Buffer.concat([riff, body]));
}
write(join(fx, 'face-a.png'), await sharp(faceA).png().toBuffer());
write(join(fx, 'face-a.jpg'), await sharp(faceA).jpeg({ quality: 40 }).toBuffer());

const banner = '# TEST ONLY. This key is public and must never be trusted for real credentials.\n';
function rsa(name, bits) {
  const priv = join(keys, `${name}.key.pem`);
  if (existsSync(priv) && !force) return console.log('keep ', priv);
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: bits, publicExponent: 65537 });
  writeFileSync(priv, banner + privateKey.export({ format: 'pem', type: 'pkcs8' }));
  writeFileSync(join(keys, `${name}.pub.pem`), publicKey.export({ format: 'pem', type: 'spki' }));
  console.log('wrote', priv);
}
function other(name, type, opts) {
  const priv = join(keys, `${name}.key.pem`);
  if (existsSync(priv) && !force) return console.log('keep ', priv);
  const { privateKey, publicKey } = generateKeyPairSync(type, opts);
  writeFileSync(priv, banner + privateKey.export({ format: 'pem', type: 'pkcs8' }));
  writeFileSync(join(keys, `${name}.pub.pem`), publicKey.export({ format: 'pem', type: 'spki' }));
  console.log('wrote', priv);
}
rsa('test-rsa-a', 2048);
rsa('test-rsa-b', 2048);
rsa('test-rsa-weak-1024', 1024);
other('test-ed25519', 'ed25519', {});
other('test-p256', 'ec', { namedCurve: 'P-256' });
