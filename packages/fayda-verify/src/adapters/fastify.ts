// Fastify plugin. Registers a multipart/form-data body parser that verifies the uploaded card photo
// (field `card`; also a PDF with allowPdf) or QR text (field `payload`) and decorates the request
// with `fayda`.
//
//   import { faydaFastify } from 'fayda-verify/fastify';
//   await app.register(faydaFastify, { mode: 'predicate' });
//   app.post('/kyc/fayda', async (req, reply) => reply.code(req.fayda.signatureValid ? 200 : 422).send(req.fayda));
//
// faydaLivenessFastify registers the face liveness routes of a LivenessGateway (see ../liveness.ts).

import type { IncomingMessage } from 'node:http';
import { FaydaUsageError, type Expectations } from '@fayda-verify/core';
import { LIVENESS_SESSION_HEADER, LIVENESS_STEPS, LivenessGateway } from '../liveness.js';
import { headerOf } from './liveness-shared.js';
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

/** A Fastify request as the liveness routes see it (and as the gateway's hooks receive it). */
export interface FastifyLivenessRequest {
  body?: unknown;
  headers: IncomingMessage['headers'];
  raw: IncomingMessage;
}

interface FastifyReplyLike {
  code(status: number): FastifyReplyLike;
  header(name: string, value: string): FastifyReplyLike;
  send(payload: unknown): unknown;
}

/** The subset of the Fastify instance API the liveness plugin uses, typed structurally. */
interface FastifyRoutesLike {
  addContentTypeParser(type: string, opts: { parseAs: 'buffer'; bodyLimit: number }, fn: (req: unknown, body: Buffer, done: (err: Error | null, body?: unknown) => void) => void): unknown;
  post(path: string, handler: (req: FastifyLivenessRequest, reply: FastifyReplyLike) => Promise<unknown>): unknown;
}

export interface FaydaLivenessFastifyOptions<R extends FastifyLivenessRequest = FastifyLivenessRequest> {
  gateway: LivenessGateway<R>;
}

/**
 * Registers `POST /start`, `/frame` and `/finish` for a {@link LivenessGateway}. Give it the prefix
 * `<fayda-liveness>`'s `endpoint` points at:
 *
 *   await app.register(faydaLivenessFastify, { gateway: liveness, prefix: '/fayda/liveness' });
 *
 * The plugin is encapsulated: the JPEG body parser it adds applies to its own routes only.
 */
export function faydaLivenessFastify(fastify: FastifyRoutesLike, opts: FaydaLivenessFastifyOptions, done: (err?: Error) => void): void {
  try {
    const gateway = opts?.gateway;
    if (!(gateway instanceof LivenessGateway)) throw new FaydaUsageError('gateway must be a LivenessGateway');
    fastify.addContentTypeParser('image/jpeg', { parseAs: 'buffer', bodyLimit: gateway.maxFrameBytes }, (_req, body, finish) => finish(null, body));
    for (const step of LIVENESS_STEPS) {
      fastify.post(`/${step}`, async (req, reply) => {
        const body = req.body instanceof Uint8Array || (typeof req.body === 'object' && req.body !== null) ? req.body : null;
        const out = await gateway.handle({ step, body, contentType: headerOf(req.headers, 'content-type'), session: headerOf(req.headers, LIVENESS_SESSION_HEADER) }, req);
        return reply.code(out.status).header('cache-control', 'no-store').send(out.body);
      });
    }
    done();
  } catch (e) {
    done(e as Error);
  }
}
