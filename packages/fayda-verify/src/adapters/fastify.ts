// Fastify plugin. Registers a multipart/form-data body parser that verifies the uploaded card photo
// (field `card`; also a PDF with allowPdf) or QR text (field `payload`) and decorates the request
// with `fayda`.
//
//   import { faydaFastify } from 'fayda-verify/fastify';
//   await app.register(faydaFastify, { mode: 'predicate' });
//   app.post('/kyc/fayda', async (req, reply) => reply.code(req.fayda.signatureValid ? 200 : 422).send(req.fayda));

import type { IncomingMessage } from 'node:http';
import type { Expectations } from '@fayda-verify/core';
import { handleUpload, readMultipart, resolveAdapter, type AdapterOptions, type AdapterOutput } from './shared.js';

export type { AdapterMode, AdapterOptions, AdapterOutput } from './shared.js';

export interface FaydaFastifyOptions extends AdapterOptions {
  /** Expectations for predicate mode, derived from the request. */
  expect?: (req: { raw: IncomingMessage; headers: IncomingMessage['headers'] }) => Expectations | undefined;
}

/** The subset of the Fastify instance API this plugin uses, typed structurally (no fastify dependency). */
interface FastifyLike {
  decorateRequest(name: string, value: unknown): unknown;
  addContentTypeParser(
    type: string,
    fn: (req: { raw: IncomingMessage; headers: IncomingMessage['headers']; fayda?: AdapterOutput | null }, payload: IncomingMessage, done: (err: Error | null, body?: unknown) => void) => void,
  ): unknown;
}

/**
 * The plugin. Its decorations apply to the scope it is registered in and its children (it is not
 * encapsulated), so register it in the scope of the routes that receive card uploads.
 *
 * PRIVACY: in `result` mode `request.fayda` holds personal data. Do not log it; use `redact()`.
 */
export function faydaFastify(fastify: FastifyLike, opts: FaydaFastifyOptions, done: (err?: Error) => void): void {
  try {
    const a = resolveAdapter(opts, 'result');
    fastify.decorateRequest('fayda', null);
    fastify.addContentTypeParser('multipart/form-data', (req, payload, finish) => {
      // Busboy needs the original headers alongside the body stream Fastify hands us.
      const stream = Object.assign(payload, { headers: req.headers }) as IncomingMessage;
      readMultipart(stream, a.fileField, a.payloadField, a.maxFileSize)
        .then((upload) => handleUpload(upload, a, opts.expect?.(req)))
        .then((out) => {
          req.fayda = out;
          finish(null, {});
        })
        .catch((e: unknown) => finish(e instanceof Error ? e : new Error('multipart parsing failed')));
    });
    done();
  } catch (e) {
    done(e as Error);
  }
}

// Equivalent of wrapping with fastify-plugin: do not encapsulate, so the decoration is visible to the
// routes registered alongside it.
(faydaFastify as unknown as Record<symbol, unknown>)[Symbol.for('skip-override')] = true;
(faydaFastify as unknown as Record<symbol, unknown>)[Symbol.for('fastify.display-name')] = 'fayda-verify';
