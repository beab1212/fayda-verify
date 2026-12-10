// The QR decoder itself: zxing-cpp (WebAssembly) reading camera frames and photos. It runs inside
// the worker, or on the main thread when no worker can be created.
//
// It keeps the last analysed frame on its canvas. `grab()` encodes exactly that frame, which is how
// the component can promise that the photo it hands out is one in which the QR code was decoded.

import { prepareZXingModule, readBarcodes, type ReaderOptions } from 'zxing-wasm/reader';

export interface RawSymbol {
  /** False when a QR code was located but its content could not be decoded. */
  valid: boolean;
  bytes: Uint8Array;
  /** x0, y0 ... x3, y3 in source pixels: top-left, top-right, bottom-right, bottom-left. */
  corners: number[];
}

export interface FrameResult {
  symbols: RawSymbol[];
  /** Mean brightness, 0 to 255. */
  luma: number;
  width: number;
  height: number;
  /** Time spent drawing and decoding, in milliseconds. */
  ms: number;
}

export interface GrabResult {
  blob: Blob;
  width: number;
  height: number;
}

export interface CropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

type AnyCanvas = OffscreenCanvas | HTMLCanvasElement;
type AnyContext = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;

/** Uploaded photos are decoded at up to this long edge; larger ones are scaled down first. */
export const MAX_STILL_EDGE = 3000;
/** Small photos get one more attempt, enlarged, up to this long edge. */
const MAX_UPSCALED_EDGE = 4500;

const LIVE: ReaderOptions = {
  formats: ['QRCode'],
  tryHarder: true,
  tryRotate: true,
  tryInvert: false,
  tryDownscale: true,
  binarizer: 'LocalAverage',
  maxNumberOfSymbols: 2,
  // Also report symbols that were located but not decoded: they drive "move closer" and "hold steady".
  returnErrors: true,
};
const STILL_A: ReaderOptions = { ...LIVE, tryInvert: true, maxNumberOfSymbols: 8 };
const STILL_B: ReaderOptions = { ...STILL_A, binarizer: 'GlobalHistogram', tryDownscale: false };

function makeCanvas(width: number, height: number): AnyCanvas {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height);
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  return c;
}

function context(canvas: AnyCanvas): AnyContext {
  const ctx = canvas.getContext('2d', { willReadFrequently: true }) as AnyContext | null;
  if (ctx === null) throw new Error('2D canvas is not available');
  return ctx;
}

function meanLuma(data: Uint8ClampedArray, width: number, height: number): number {
  const step = Math.max(1, Math.floor(Math.min(width, height) / 48));
  let sum = 0;
  let n = 0;
  for (let y = 0; y < height; y += step) {
    for (let x = 0, i = y * width * 4; x < width; x += step, i += step * 4) {
      sum += 0.299 * data[i]! + 0.587 * data[i + 1]! + 0.114 * data[i + 2]!;
      n++;
    }
  }
  return n === 0 ? 0 : sum / n;
}

export class DecoderCore {
  #canvas: AnyCanvas | null = null;
  #ctx: AnyContext | null = null;

  /** Instantiates the decoder from WebAssembly bytes the caller has already integrity-checked. */
  async init(wasm: ArrayBuffer): Promise<void> {
    await prepareZXingModule({
      overrides: {
        wasmBinary: wasm,
        // zxing-wasm's default is to download the binary from a CDN. With wasmBinary set nothing is
        // fetched; should the runtime ever ask for a URL anyway, it gets one that cannot be loaded.
        locateFile: () => 'about:invalid#the-decoder-is-embedded',
      },
      fireImmediately: true,
    });
  }

  #surface(width: number, height: number): AnyContext {
    if (this.#canvas === null || this.#ctx === null || this.#canvas.width !== width || this.#canvas.height !== height) {
      this.#canvas = makeCanvas(width, height);
      this.#ctx = context(this.#canvas);
    }
    return this.#ctx;
  }

  async #read(ctx: AnyContext, width: number, height: number, options: ReaderOptions, scale: number): Promise<{ symbols: RawSymbol[]; luma: number }> {
    const image = ctx.getImageData(0, 0, width, height);
    const results = await readBarcodes(image, options);
    const symbols = results.map((r): RawSymbol => {
      const p = r.position;
      const corners = [p.topLeft.x, p.topLeft.y, p.topRight.x, p.topRight.y, p.bottomRight.x, p.bottomRight.y, p.bottomLeft.x, p.bottomLeft.y];
      return { valid: r.isValid, bytes: r.isValid ? new Uint8Array(r.bytes) : new Uint8Array(0), corners: corners.map((v) => v / scale) };
    });
    return { symbols, luma: meanLuma(image.data, width, height) };
  }

  /**
   * Analyses one camera frame at full resolution and keeps it for `grab()`. A passed ImageBitmap is
   * closed.
   */
  async frame(source: CanvasImageSource, width: number, height: number): Promise<FrameResult> {
    const t0 = performance.now();
    const ctx = this.#surface(width, height);
    ctx.drawImage(source, 0, 0, width, height);
    closeBitmap(source);
    const { symbols, luma } = await this.#read(ctx, width, height, LIVE, 1);
    return { symbols, luma, width, height, ms: performance.now() - t0 };
  }

  /**
   * Analyses an uploaded photo, trying harder than for live frames: two decoder configurations, then
   * an enlarged copy if the photo is small. Corners are reported in the photo's own pixels.
   */
  async still(source: CanvasImageSource, width: number, height: number): Promise<FrameResult> {
    const t0 = performance.now();
    const long = Math.max(width, height);
    const scales = [Math.min(1, MAX_STILL_EDGE / long)];
    if (long * 2 <= MAX_UPSCALED_EDGE) scales.push(2);
    let best: { symbols: RawSymbol[]; luma: number } = { symbols: [], luma: 0 };
    try {
      for (const scale of scales) {
        const w = Math.max(1, Math.round(width * scale));
        const h = Math.max(1, Math.round(height * scale));
        const ctx = this.#surface(w, h);
        ctx.drawImage(source, 0, 0, w, h);
        for (const options of [STILL_A, STILL_B]) {
          const r = await this.#read(ctx, w, h, options, scale);
          if (r.symbols.some((s) => s.valid)) return { ...r, width, height, ms: performance.now() - t0 };
          if (r.symbols.length > best.symbols.length) best = r;
        }
      }
      return { ...best, width, height, ms: performance.now() - t0 };
    } finally {
      closeBitmap(source);
      this.clear(); // the photo itself is the result; nothing needs to stay on the canvas
    }
  }

  /** Encodes the last analysed frame, or a part of it, as JPEG. */
  async grab(crop: CropRect | null, quality: number): Promise<GrabResult> {
    let canvas = this.#canvas;
    if (canvas === null) throw new Error('no frame has been analysed');
    if (crop !== null) {
      const x = Math.max(0, Math.min(canvas.width - 1, Math.round(crop.x)));
      const y = Math.max(0, Math.min(canvas.height - 1, Math.round(crop.y)));
      const w = Math.max(1, Math.min(canvas.width - x, Math.round(crop.width)));
      const h = Math.max(1, Math.min(canvas.height - y, Math.round(crop.height)));
      const part = makeCanvas(w, h);
      context(part).drawImage(canvas, x, y, w, h, 0, 0, w, h);
      canvas = part;
    }
    const blob = await toJpeg(canvas, quality);
    return { blob, width: canvas.width, height: canvas.height };
  }

  /** Drops the kept frame. */
  clear(): void {
    if (this.#canvas !== null) {
      this.#canvas.width = 1;
      this.#canvas.height = 1;
    }
    this.#canvas = null;
    this.#ctx = null;
  }
}

function closeBitmap(source: CanvasImageSource): void {
  if (typeof ImageBitmap !== 'undefined' && source instanceof ImageBitmap) source.close();
}

function toJpeg(canvas: AnyCanvas, quality: number): Promise<Blob> {
  if ('convertToBlob' in canvas) return canvas.convertToBlob({ type: 'image/jpeg', quality });
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('the frame could not be encoded'))), 'image/jpeg', quality);
  });
}
