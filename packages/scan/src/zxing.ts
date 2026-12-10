// zxing-cpp (WebAssembly) QR reader, loaded strictly from local disk.
//
// zxing-wasm's default is to download its .wasm from a CDN. We never allow that: the binary is read
// from the installed zxing-wasm package and checked against the SHA-256 that package declares, then
// handed to the Emscripten module as `wasmBinary`, so no fetch is ever attempted.

import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { prepareZXingModule, readBarcodes, ZXING_WASM_SHA256, type ReaderOptions, type ReadResult } from 'zxing-wasm/reader';
import { moduleUrl } from './module-url.js';

let ready: Promise<unknown> | null = null;

function ensureModule(): Promise<unknown> {
  if (ready === null) {
    const path = createRequire(moduleUrl).resolve('zxing-wasm/reader/zxing_reader.wasm');
    const bytes = readFileSync(path);
    const digest = createHash('sha256').update(bytes).digest('hex');
    if (digest !== ZXING_WASM_SHA256) {
      throw new Error('the installed zxing_reader.wasm does not match the checksum published by zxing-wasm; reinstall dependencies');
    }
    const wasmBinary = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    ready = prepareZXingModule({
      overrides: {
        wasmBinary,
        // Belt and braces: if the runtime ever asked for a URL anyway, point it at the local file.
        locateFile: () => path,
      },
      fireImmediately: true,
    });
  }
  return ready;
}

export interface Raster {
  readonly data: Uint8ClampedArray; // RGBA
  readonly width: number;
  readonly height: number;
}

export interface Symbol {
  readonly valid: boolean;
  readonly bytes: Uint8Array;
  readonly text: string;
}

/** Two decoder configurations; the ladder tries both on upscaled images. */
export const READER_A: ReaderOptions = {
  formats: ['QRCode'],
  tryHarder: true,
  tryRotate: true,
  tryInvert: true,
  tryDownscale: true,
  binarizer: 'LocalAverage',
  maxNumberOfSymbols: 8,
  returnErrors: true,
};
export const READER_B: ReaderOptions = { ...READER_A, binarizer: 'GlobalHistogram', tryDownscale: false };

export async function readSymbols(raster: Raster, options: ReaderOptions): Promise<Symbol[]> {
  await ensureModule();
  // zxing-wasm duck-types {data, width, height} RGBA pixel data; there is no DOM ImageData in Node.
  const pixels = { data: raster.data, width: raster.width, height: raster.height } as unknown as Parameters<typeof readBarcodes>[0];
  const results: ReadResult[] = await readBarcodes(pixels, options);
  return results.map((r) => ({ valid: r.isValid, bytes: new Uint8Array(r.bytes), text: r.isValid ? r.text : '' }));
}
