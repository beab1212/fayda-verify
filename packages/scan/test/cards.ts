// TEST-ONLY synthetic card images, built in memory. QR symbols are generated with the `qrcode`
// dev dependency from synthetic, test-key-signed vectors; nothing here ships in any package.
import { deflateSync } from 'node:zlib';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import QRCode from 'qrcode';
import sharp from 'sharp';

export function repoRoot(): string {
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
export const TEST_KEY_A: string = vectors.keys['test-rsa-a'].spkiPem;
export const PAYLOAD: string = vectors.vectors.find((v: { id: string }) => v.id === 'v4-valid').input.text;

/** QR module matrix at the observed Fayda parameters: version 23, error correction L. */
export function qrMatrix(text: string, version = 23): { size: number; dark: (r: number, c: number) => boolean } {
  const qr = QRCode.create(text, { errorCorrectionLevel: 'L', version });
  const size = qr.modules.size;
  return { size, dark: (r, c) => qr.modules.get(r, c) === 1 };
}

/** Renders a QR as a greyscale PNG with `px` pixels per module and a 4-module quiet zone. */
export async function qrPng(text: string, px: number, version = 23): Promise<Buffer> {
  const m = qrMatrix(text, version);
  const n = (m.size + 8) * px;
  const raw = Buffer.alloc(n * n, 255);
  for (let r = 0; r < m.size; r++) {
    for (let c = 0; c < m.size; c++) {
      if (!m.dark(r, c)) continue;
      for (let y = 0; y < px; y++) raw.fill(0, ((r + 4) * px + y) * n + (c + 4) * px, ((r + 4) * px + y) * n + (c + 5) * px);
    }
  }
  return sharp(raw, { raw: { width: n, height: n, channels: 1 } }).png().toBuffer();
}

/** A synthetic ID-card-like image with the QR on the right. */
export async function card(text = PAYLOAD, px = 5, extra: { input: Buffer; left: number; top: number }[] = []): Promise<Buffer> {
  const qr = await qrPng(text, px);
  const qrSize = (await sharp(qr).metadata()).width!;
  const W = qrSize + 900;
  const H = Math.max(qrSize + 200, 700);
  const bg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#cfe3f0"/><stop offset="1" stop-color="#e9dcc4"/></linearGradient></defs>
    <rect width="${W}" height="${H}" fill="url(#g)"/>
    <rect x="40" y="40" width="260" height="320" fill="#b9c4cf"/>
    ${Array.from({ length: 7 }, (_, i) => `<rect x="340" y="${70 + i * 60}" width="${300 - (i % 3) * 60}" height="22" fill="#55606b"/>`).join('')}
  </svg>`);
  return sharp(bg)
    .composite([{ input: qr, left: W - qrSize - 60, top: Math.round((H - qrSize) / 2) }, ...extra])
    .png()
    .toBuffer();
}

/** Adds deterministic pseudo-random noise of amplitude `amp` to every channel. */
async function noise(img: Buffer, amp: number): Promise<Buffer> {
  const { data, info } = await sharp(img).raw().toBuffer({ resolveWithObject: true });
  let s = 12345;
  for (let i = 0; i < data.length; i++) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    data[i] = Math.max(0, Math.min(255, data[i]! + ((s % (2 * amp + 1)) - amp)));
  }
  return sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels } }).png().toBuffer();
}

export type Degradation = (img: Buffer) => Promise<Buffer>;

export const DEGRADATIONS: Record<string, Degradation> = {
  'jpeg-q25': (img) => sharp(img).jpeg({ quality: 25 }).toBuffer(),
  'rotated-7deg': (img) => sharp(img).rotate(7, { background: '#777' }).jpeg({ quality: 80 }).toBuffer(),
  'rotated-90deg': (img) => sharp(img).rotate(90).jpeg({ quality: 85 }).toBuffer(),
  'upside-down-exif': (img) => sharp(img).rotate(180).withMetadata({ orientation: 3 }).jpeg({ quality: 85 }).toBuffer(),
  skewed: (img) => sharp(img).affine([[1, 0.12], [0.06, 1]], { background: '#888', interpolator: 'bilinear' }).jpeg({ quality: 80 }).toBuffer(),
  'low-light': async (img) => sharp(await noise(await sharp(img).linear(0.28, 8).png().toBuffer(), 6)).jpeg({ quality: 70 }).toBuffer(),
  glare: async (img) => {
    const m = await sharp(img).metadata();
    const glare = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${m.width}" height="${m.height}">
      <defs><radialGradient id="r"><stop offset="0" stop-color="#fff" stop-opacity="0.75"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient></defs>
      <ellipse cx="${m.width! - 330}" cy="${m.height! / 2 + 40}" rx="230" ry="150" fill="url(#r)"/></svg>`);
    return sharp(img).composite([{ input: glare }]).jpeg({ quality: 80 }).toBuffer();
  },
  'partially-cropped': async (img) => {
    const m = await sharp(img).metadata();
    // Cut the card's right edge so the QR keeps only about one module of quiet zone.
    return sharp(img).extract({ left: 0, top: 30, width: m.width! - 75, height: m.height! - 60 }).jpeg({ quality: 85 }).toBuffer();
  },
  'messaging-app': async (img) => {
    // Typical chat-app pipeline: downscale to 1280 long edge, JPEG ~q50, forwarded and recompressed again.
    const once = await sharp(img).resize(1280, 1280, { fit: 'inside' }).jpeg({ quality: 50, chromaSubsampling: '4:2:0' }).toBuffer();
    return sharp(once).resize(1100, 1100, { fit: 'inside' }).jpeg({ quality: 55 }).toBuffer();
  },
  'screenshot-recompressed': async (img) => {
    // A phone screenshot of the card shown in an image viewer: dark UI bars, scaled, then sent as JPEG.
    const shown = await sharp(img).resize(1080, 1080, { fit: 'inside' }).toBuffer();
    const meta = await sharp(shown).metadata();
    const screen = await sharp({ create: { width: 1080, height: 2340, channels: 3, background: '#111' } })
      .composite([{ input: shown, left: 0, top: Math.round((2340 - meta.height!) / 2) }])
      .png()
      .toBuffer();
    return sharp(screen).jpeg({ quality: 45 }).toBuffer();
  },
  'low-resolution': (img) => sharp(img).resize({ width: 820, kernel: 'linear' }).jpeg({ quality: 80 }).toBuffer(),
};

// ---- minimal PDF writer (test-only) --------------------------------------------------------------

function pdf(objects: (string | Buffer)[]): Buffer {
  const parts: Buffer[] = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  const offsets: number[] = [];
  let len = parts[0]!.length;
  objects.forEach((o, i) => {
    offsets.push(len);
    const b = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), typeof o === 'string' ? Buffer.from(o, 'latin1') : o, Buffer.from('\nendobj\n')]);
    parts.push(b);
    len += b.length;
  });
  const xref = [`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`, ...offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`)].join('');
  parts.push(Buffer.from(`${xref}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${len}\n%%EOF\n`));
  return Buffer.concat(parts);
}

function stream(dict: string, data: Buffer): Buffer {
  return Buffer.concat([Buffer.from(`<< ${dict} /Length ${data.length} >>\nstream\n`), data, Buffer.from('\nendstream')]);
}

/** An A5 page with the QR embedded as a greyscale FlateDecode image XObject. */
export function pdfWithImageQr(text = PAYLOAD): Buffer {
  const m = qrMatrix(text);
  const px = 4;
  const n = (m.size + 8) * px;
  const raw = Buffer.alloc(n * n, 255);
  for (let r = 0; r < m.size; r++) for (let c = 0; c < m.size; c++) if (m.dark(r, c)) for (let y = 0; y < px; y++) raw.fill(0, ((r + 4) * px + y) * n + (c + 4) * px, ((r + 4) * px + y) * n + (c + 5) * px);
  const content = Buffer.from('q 220 0 0 220 100 250 cm /Im1 Do Q');
  return pdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 420 595] /Resources << /XObject << /Im1 5 0 R >> >> /Contents 4 0 R >>',
    stream('', content),
    stream(`/Type /XObject /Subtype /Image /Width ${n} /Height ${n} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode`, deflateSync(raw)),
  ]);
}

/** An A5 page with a little text-like drawing and no QR code. */
export function pdfBlank(): Buffer {
  return pdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 420 595] /Contents 4 0 R >>',
    stream('', Buffer.from('0.3 g 40 500 200 12 re 40 470 150 12 re f')),
  ]);
}

/** An A5 page with the QR drawn as vector rectangles (no image), so it can only be found by rendering. */
export function pdfWithVectorQr(text = PAYLOAD): Buffer {
  const m = qrMatrix(text);
  const unit = 2.2; // points per module: ~24 mm symbol, as on a printed card
  const ox = 90;
  const oy = 220;
  const ops: string[] = ['0 g'];
  for (let r = 0; r < m.size; r++) for (let c = 0; c < m.size; c++) if (m.dark(r, c)) ops.push(`${(ox + c * unit).toFixed(2)} ${(oy + (m.size - 1 - r) * unit).toFixed(2)} ${unit} ${unit} re`);
  ops.push('f');
  return pdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 420 595] /Contents 4 0 R >>',
    stream('/Filter /FlateDecode', deflateSync(Buffer.from(ops.join('\n')))),
  ]);
}
