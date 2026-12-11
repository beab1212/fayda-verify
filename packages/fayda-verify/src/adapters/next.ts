// Next.js App Router route handler (also any runtime with web-standard Request/Response on Node).
//
//   // app/api/fayda/route.ts
//   import { faydaRouteHandler } from 'fayda-verify/next';
//   export const runtime = 'nodejs'; // image decoding needs Node, not the Edge runtime
//   export const POST = faydaRouteHandler({ mode: 'predicate' });
//
// Accepts multipart/form-data (field `card` = image, or PDF with allowPdf, or `payload` = QR text) or JSON
// `{ "payload": "..." }`. Expectations for predicate mode come from the `expect` option, e.g. from
// headers or the session; never trust the client to say what it expects of its own card.

import type { Expectations } from '@fayda-verify/core';
import { handleUpload, resolveAdapter, statusFor, type AdapterOptions, type Upload } from './shared.js';

export type { AdapterMode, AdapterOptions, AdapterOutput } from './shared.js';

export interface FaydaRouteOptions extends AdapterOptions {
  /** Expectations for predicate mode, derived from the request. */
  expect?: (req: Request) => Expectations | undefined | Promise<Expectations | undefined>;
}

/**
 * Creates a `POST` handler. Default mode is `predicate`, because the output is sent to the client:
 * no personal data leaves the server unless you choose `mode: 'result'`.
 * Responds 200 when the signature is valid, 422 when not, 413 when the upload is too large, 415 for
 * a PDF unless `allowPdf` is on.
 */
export function faydaRouteHandler(opts?: FaydaRouteOptions): (req: Request) => Promise<Response> {
  const a = resolveAdapter(opts, 'predicate');
  return async (req) => {
    const upload: Upload = { file: null, payload: null, tooLarge: false };
    const declared = Number(req.headers.get('content-length') ?? '0');
    if (declared > a.maxFileSize + 64 * 1024) {
      upload.tooLarge = true;
    } else {
      const type = req.headers.get('content-type') ?? '';
      try {
        if (type.startsWith('multipart/form-data')) {
          const form = await req.formData();
          const file = form.get(a.fileField);
          const payload = form.get(a.payloadField);
          if (file && typeof file !== 'string') {
            if (file.size > a.maxFileSize) upload.tooLarge = true;
            else upload.file = new Uint8Array(await file.arrayBuffer());
          } else if (typeof payload === 'string') {
            upload.payload = payload;
          }
        } else if (type.startsWith('application/json')) {
          const body = (await req.json()) as Record<string, unknown>;
          if (typeof body[a.payloadField] === 'string') upload.payload = body[a.payloadField] as string;
        }
      } catch {
        // Malformed body: treated as "nothing uploaded" below.
      }
    }
    const out = await handleUpload(upload, a, await opts?.expect?.(req));
    return new Response(JSON.stringify(out), {
      status: statusFor(out),
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    });
  };
}
