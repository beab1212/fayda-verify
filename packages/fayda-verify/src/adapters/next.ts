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
//
// faydaLivenessRoute serves the face liveness routes of a LivenessGateway (see ../liveness.ts):
//
//   // app/fayda/liveness/[step]/route.ts
//   import { faydaLivenessRoute } from 'fayda-verify/next';
//   import { liveness } from '@/lib/liveness'; // one LivenessGateway for the whole process
//   export const runtime = 'nodejs';
//   export const POST = faydaLivenessRoute(liveness);
//
// faydaKycRoute serves the whole identity check of a FaydaKyc (see ../kyc.ts):
//
//   // app/kyc/[...fayda]/route.ts
//   import { faydaKycRoute } from 'fayda-verify/next';
//   import { kyc } from '@/lib/kyc'; // one FaydaKyc for the whole process
//   export const runtime = 'nodejs';
//   export const { GET, POST } = faydaKycRoute(kyc);
//
// With the face check, next.config must not bundle the server packages (the engine reads its models
// from disk and runs worker threads):
//
//   serverExternalPackages: ['fayda-verify', '@fayda-verify/core', '@fayda-verify/scan', '@fayda-verify/liveness']

import type { Expectations } from '@fayda-verify/core';
import type { FaydaKyc } from '../kyc.js';
import { LIVENESS_SESSION_HEADER, type LivenessCall, type LivenessGateway } from '../liveness.js';
import { stepOf } from './liveness-shared.js';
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

/**
 * A `POST` handler for a dynamic route ending in the step (`…/[step]/route.ts`), answering
 * `<fayda-liveness>`'s `start`, `frame` and `finish` calls through a {@link LivenessGateway}.
 */
export function faydaLivenessRoute(gateway: LivenessGateway<Request>): (req: Request) => Promise<Response> {
  const respond = (status: number, body: unknown): Response =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
  return async (req) => {
    const step = req.method === 'POST' ? stepOf(new URL(req.url).pathname) : null;
    if (step === null) return respond(404, { error: 'UNKNOWN_STEP' });
    const limit = gateway.limitFor(step);
    let call: LivenessCall = { step, body: null, contentType: req.headers.get('content-type'), session: req.headers.get(LIVENESS_SESSION_HEADER) };
    if (Number(req.headers.get('content-length') ?? '0') > limit) {
      call = { ...call, tooLarge: true };
    } else {
      const bytes = new Uint8Array(await req.arrayBuffer());
      call = bytes.length > limit ? { ...call, tooLarge: true } : { ...call, body: bytes };
    }
    const out = await gateway.handle(call, req);
    return respond(out.status, out.body);
  };
}

/**
 * `GET` and `POST` handlers for a catch-all route (`app/kyc/[...fayda]/route.ts`), answering
 * everything `<fayda-kyc>` asks for through a {@link FaydaKyc}.
 */
export function faydaKycRoute(kyc: FaydaKyc<Request>): { GET: (req: Request) => Promise<Response>; POST: (req: Request) => Promise<Response> } {
  return { GET: kyc.fetch, POST: kyc.fetch };
}
