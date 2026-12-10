// TEST-ONLY synthetic cards and camera footage, built in memory from the repository's synthetic,
// test-key-signed vectors. Nothing here is real card data and nothing here ships in the package.
// Used by the end-to-end test (run.mjs) and by the local demo server (../../demo/serve.mjs).
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';
import sharp from 'sharp';

function repoRoot() {
  let d = dirname(fileURLToPath(import.meta.url));
  while (!existsSync(join(d, 'testdata', 'vectors.json'))) {
    const up = dirname(d);
    if (up === d) throw new Error('repo root not found');
    d = up;
  }
  return d;
}

export const ROOT = repoRoot();
const vectors = JSON.parse(readFileSync(join(ROOT, 'testdata/vectors.json'), 'utf8'));
const vector = (id) => vectors.vectors.find((v) => v.id === id).input.text;

/** The public half of the repository's TEST key. Never trust it for real credentials. */
export const TEST_KEY_PEM = vectors.keys['test-rsa-a'].spkiPem;
export const PAYLOAD_VALID = vector('v4-valid');
export const PAYLOAD_TAMPERED = vector('v4-tampered-fan');
export const FOREIGN_TEXT = 'https://example.org/this-is-not-a-fayda-card';

// ISO/IEC 7810 ID-1 at about 300 dpi.
const CARD_W = 1012;
const CARD_H = 638;

/** A QR code as a greyscale PNG, `px` pixels per module with a 4-module quiet zone. */
async function qrPng(text, px, version) {
  const qr = QRCode.create(text, { errorCorrectionLevel: 'L', ...(version ? { version } : {}) });
  const size = qr.modules.size;
  const n = (size + 8) * px;
  const raw = Buffer.alloc(n * n, 255);
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (qr.modules.get(r, c) !== 1) continue;
      for (let y = 0; y < px; y++) raw.fill(0, ((r + 4) * px + y) * n + (c + 4) * px, ((r + 4) * px + y) * n + (c + 5) * px);
    }
  }
  return sharp(raw, { raw: { width: n, height: n, channels: 1 } }).png().toBuffer();
}

const cardSvg = (inner) => `<svg xmlns="http://www.w3.org/2000/svg" width="${CARD_W}" height="${CARD_H}">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#e6eef2"/><stop offset="1" stop-color="#dfe9df"/></linearGradient>
    <clipPath id="c"><rect width="${CARD_W}" height="${CARD_H}" rx="38"/></clipPath>
  </defs>
  <g clip-path="url(#c)">
    <rect width="${CARD_W}" height="${CARD_H}" fill="url(#g)"/>
    <rect width="${CARD_W}" height="74" fill="#2f6b4f"/>
    <rect x="44" y="24" width="300" height="26" rx="6" fill="#e9f2ec" opacity=".9"/>
    ${inner}
  </g>
</svg>`;

/**
 * The QR side of a synthetic card. The symbol uses the parameters observed on Fayda cards
 * (version 23, error correction L) unless `version` is null.
 */
export async function cardBack(text = PAYLOAD_VALID, version = 23) {
  const lines = Array.from({ length: 6 }, (_, i) => `<rect x="48" y="${128 + i * 70}" width="${[360, 260, 320, 220, 340, 180][i]}" height="${i % 2 ? 18 : 26}" rx="5" fill="#33423b" opacity="${i % 2 ? 0.45 : 0.8}"/>`).join('');
  // A square of at most 468 px: 4 px per module for a version-23 symbol with its quiet zone.
  let qr = await qrPng(text, 4, version ?? undefined);
  const side = (await sharp(qr).metadata()).width;
  if (side !== 468) qr = await sharp(qr).resize(468, 468, { kernel: 'nearest' }).png().toBuffer();
  return sharp(Buffer.from(cardSvg(lines)))
    .composite([{ input: qr, left: CARD_W - 468 - 48, top: 74 + Math.round((CARD_H - 74 - 468) / 2) }])
    .png()
    .toBuffer();
}

/** The portrait side of a synthetic card: no QR code anywhere. */
export async function cardFront() {
  const lines = Array.from({ length: 5 }, (_, i) => `<rect x="380" y="${150 + i * 84}" width="${[420, 300, 360, 240, 380][i]}" height="${i % 2 ? 20 : 30}" rx="6" fill="#33423b" opacity="${i % 2 ? 0.45 : 0.8}"/>`).join('');
  const photo = `<rect x="56" y="130" width="270" height="350" rx="14" fill="#b7c4cc"/><circle cx="191" cy="262" r="66" fill="#8fa0aa"/><path d="M86 480c8-92 52-128 105-128s97 36 105 128z" fill="#8fa0aa"/>`;
  return sharp(Buffer.from(cardSvg(photo + lines))).png().toBuffer();
}

let deskCache = new Map();

/** A plain "desk" for the card to lie on, with a little texture so the picture is not synthetic-flat. */
async function desk(width, height) {
  const key = `${width}x${height}`;
  if (!deskCache.has(key)) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
      <defs><radialGradient id="d" cx="50%" cy="38%" r="80%"><stop offset="0" stop-color="#8a7a66"/><stop offset="1" stop-color="#4d4338"/></radialGradient></defs>
      <rect width="${width}" height="${height}" fill="url(#d)"/></svg>`;
    const { data, info } = await sharp(Buffer.from(svg)).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    let s = 99;
    for (let i = 0; i < data.length; i++) {
      s = (s * 1103515245 + 12345) & 0x7fffffff;
      data[i] = Math.max(0, Math.min(255, data[i] + (s % 13) - 6));
    }
    deskCache.set(key, await sharp(data, { raw: info }).png().toBuffer());
  }
  return deskCache.get(key);
}

/**
 * One camera frame: the card lying on a desk. `cardWidth` is the card's width as a fraction of the
 * frame's width; `dx`/`dy` move it off centre, in pixels. Pass `card: null` for an empty desk.
 */
export async function frame({ card, width, height, cardWidth = 0.8, rotate = 0, dx = 0, dy = 0, blur = 0, dark = 1, quality = 86 }) {
  let img = sharp(await desk(width, height));
  if (card) {
    const w = Math.round(width * cardWidth);
    let placed = sharp(card).resize({ width: w });
    if (rotate) placed = sharp(await placed.png().toBuffer()).rotate(rotate, { background: { r: 0, g: 0, b: 0, alpha: 0 } });
    const buf = await placed.png().toBuffer();
    const m = await sharp(buf).metadata();
    img = img.composite([{ input: buf, left: Math.round((width - m.width) / 2 + dx), top: Math.round((height - m.height) / 2 + dy) }]);
  }
  let out = sharp(await img.png().toBuffer());
  if (blur) out = out.blur(blur);
  if (dark !== 1) out = out.linear(dark, 0);
  return out.jpeg({ quality, chromaSubsampling: '4:2:0' }).toBuffer();
}

/**
 * Motion-JPEG footage for Chrome's fake camera (30 frames per second, looped).
 *   kind 'steady'    the card lies still, filling the part of the picture the camera box shows
 *   kind 'approach'  an empty desk, then the card comes closer from far away, then lies still
 *   kind 'aside'     the card lies still, pushed to the right: its QR code is outside the box's view
 *   kind 'empty'     an empty desk
 */
export async function footage({ card, kind = 'steady', width, height }) {
  // The component shows the middle of the frame in a 5:4 box, and a person fills that box with
  // the card: 80% of the visible width.
  const visibleWidth = Math.min(width, height * 1.25);
  const full = (0.8 * visibleWidth) / width;
  const frames = [];
  const repeat = (buf, n) => {
    for (let i = 0; i < n; i++) frames.push(buf);
  };
  if (kind === 'empty') {
    repeat(await frame({ card: null, width, height }), 30);
  } else if (kind === 'steady') {
    repeat(await frame({ card, width, height, cardWidth: full, rotate: 2 }), 30);
  } else if (kind === 'aside') {
    repeat(await frame({ card, width, height, cardWidth: full, rotate: 2, dx: visibleWidth * 0.3 }), 30);
  } else {
    repeat(await frame({ card: null, width, height }), 24);
    const steps = 40;
    for (let i = 0; i < steps; i++) {
      const k = i / (steps - 1);
      const ease = k * k * (3 - 2 * k);
      frames.push(await frame({ card, width, height, cardWidth: full * (0.3 + 0.7 * ease), rotate: 8 - 6 * ease, dx: (1 - ease) * width * 0.12, dy: (1 - ease) * -height * 0.08, blur: 0.3 + (1 - ease) * 1.2 }));
    }
    repeat(await frame({ card, width, height, cardWidth: full, rotate: 2 }), 150);
  }
  return Buffer.concat(frames);
}
