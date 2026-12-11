// PDF input (eFayda is distributed as an A4/A5 PDF), used only when the caller sets allowPdf: true.
// Uses pdf.js, an optional peer dependency, with eval, font loading and every network-capable feature
// disabled. For each page it first extracts the embedded raster images (exact pixels, best for QR
// decoding), then renders the page if a canvas implementation (@napi-rs/canvas, pulled in by
// pdfjs-dist) is available, for QR codes drawn as vectors.

import { FaydaUsageError } from '@fayda-verify/core';
import type { Raster } from './zxing.js';

export const DEFAULT_MAX_PDF_PAGES = 4;
const MIN_IMAGE_EDGE = 64;
const RENDER_LONG_EDGE = 4000;

type PdfJs = typeof import('pdfjs-dist/legacy/build/pdf.mjs');

async function loadPdfJs(): Promise<PdfJs> {
  try {
    return await import('pdfjs-dist/legacy/build/pdf.mjs');
  } catch {
    throw new FaydaUsageError(
      'PDF input needs the optional peer dependency pdfjs-dist (npm install pdfjs-dist), which needs Node >= 22.13',
    );
  }
}

export function isPdf(bytes: Uint8Array): boolean {
  const head = Buffer.from(bytes.subarray(0, 1024)).toString('latin1');
  return head.includes('%PDF-');
}

interface PdfImage {
  width?: number;
  height?: number;
  kind?: number;
  data?: Uint8Array | Uint8ClampedArray;
}

/** Converts pdf.js decoded image data (kind 1: 1bpp grey, 2: RGB, 3: RGBA) to RGBA. */
function imageToRgba(img: PdfImage): Raster | null {
  const { width: w, height: h, kind, data } = img;
  if (!w || !h || !data || Math.max(w, h) < MIN_IMAGE_EDGE) return null;
  const out = new Uint8ClampedArray(w * h * 4);
  if (kind === 3 && data.length >= w * h * 4) {
    out.set(data.subarray(0, w * h * 4));
  } else if (kind === 2 && data.length >= w * h * 3) {
    for (let i = 0, j = 0; i < w * h; i++, j += 3) {
      out[i * 4] = data[j]!;
      out[i * 4 + 1] = data[j + 1]!;
      out[i * 4 + 2] = data[j + 2]!;
      out[i * 4 + 3] = 255;
    }
  } else if (kind === 1) {
    const rowBytes = (w + 7) >> 3;
    if (data.length < rowBytes * h) return null;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const bit = (data[y * rowBytes + (x >> 3)]! >> (7 - (x & 7))) & 1;
        const v = bit ? 255 : 0;
        const o = (y * w + x) * 4;
        out[o] = out[o + 1] = out[o + 2] = v;
        out[o + 3] = 255;
      }
    }
  } else {
    return null;
  }
  return { data: out, width: w, height: h };
}

function getObj(store: { get(id: string, cb: (v: unknown) => void): unknown; has?(id: string): boolean }, id: string): Promise<unknown> {
  return new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => !done && resolve(null), 5000);
    store.get(id, (v) => {
      done = true;
      clearTimeout(timer);
      resolve(v);
    });
  });
}

/** Yields candidate rasters from a PDF, page by page: embedded images first, then a page render. */
export async function* pdfRasters(bytes: Uint8Array, maxPages: number): AsyncGenerator<Raster> {
  const pdfjs = await loadPdfJs();
  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    useWorkerFetch: false,
    disableAutoFetch: true,
    disableStream: true,
    isOffscreenCanvasSupported: false,
    isImageDecoderSupported: false,
    enableXfa: false,
    stopAtErrors: false,
    verbosity: 0,
  } as Parameters<PdfJs['getDocument']>[0]);
  let doc;
  try {
    doc = await task.promise;
  } catch {
    await task.destroy().catch(() => undefined);
    return;
  }
  try {
    const pages = Math.min(doc.numPages, maxPages);
    for (let n = 1; n <= pages; n++) {
      const page = await doc.getPage(n);
      try {
        const ops = await page.getOperatorList();
        for (let i = 0; i < ops.fnArray.length; i++) {
          const fn = ops.fnArray[i];
          if (fn !== pdfjs.OPS.paintImageXObject && fn !== pdfjs.OPS.paintInlineImageXObject) continue;
          const arg = ops.argsArray[i]?.[0];
          let img: unknown = null;
          if (typeof arg === 'string') {
            const store = arg.startsWith('g_') ? page.commonObjs : page.objs;
            img = await getObj(store as never, arg);
          } else if (arg && typeof arg === 'object') {
            img = arg;
          }
          const r = img ? imageToRgba(img as PdfImage) : null;
          if (r) yield r;
        }
        const rendered = await renderPage(doc, page);
        if (rendered) yield rendered;
      } finally {
        page.cleanup();
      }
    }
  } finally {
    await task.destroy().catch(() => undefined);
  }
}

interface CanvasFactory {
  create(w: number, h: number): { canvas: unknown; context: { getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray } } };
  destroy(c: unknown): void;
}

async function renderPage(doc: { canvasFactory: object }, page: { getViewport(o: { scale: number }): { width: number; height: number }; render(o: object): { promise: Promise<void> } }): Promise<Raster | null> {
  try {
    const base = page.getViewport({ scale: 1 });
    const scale = RENDER_LONG_EDGE / Math.max(base.width, base.height);
    const viewport = page.getViewport({ scale });
    const w = Math.ceil(viewport.width);
    const h = Math.ceil(viewport.height);
    const factory = doc.canvasFactory as CanvasFactory;
    const cc = factory.create(w, h);
    try {
      await page.render({ canvas: cc.canvas, canvasContext: cc.context, viewport, background: 'white' }).promise;
      const data = cc.context.getImageData(0, 0, w, h).data;
      return { data: new Uint8ClampedArray(data), width: w, height: h };
    } finally {
      factory.destroy(cc);
    }
  } catch {
    // No canvas implementation available, or the page cannot be rendered.
    return null;
  }
}
