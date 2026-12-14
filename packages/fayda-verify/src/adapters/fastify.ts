// Fastify plugin. Registers a multipart/form-data body parser that verifies the uploaded card photo
// (field `card`; also a PDF with allowPdf) or QR text (field `payload`) and decorates the request
// with `fayda`.
//
//   import { faydaFastify } from 'fayda-verify/fastify';
//   await app.register(faydaFastify, { mode: 'predicate' });
//   app.post('/kyc/fayda', async (req, reply) => reply.code(req.fayda.signatureValid ? 200 : 422).send(req.fayda));
//
// faydaLivenessFastify registers the face liveness routes of a LivenessGateway (see ../liveness.ts), and
// faydaKycFastify the whole identity check of a FaydaKyc (see ../kyc.ts).

import type { IncomingMessage } from 'node:http';
import { FaydaUsageError, type Expectations } from '@fayda-verify/core';
import { FaydaKyc, headersOf } from '../kyc.js';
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

/** A Fastify request as the identity check's routes see it (and as `owner()` and the hooks receive it). */
export interface FastifyKycRequest extends FastifyLivenessRequest {
  method: string;
  url: string;
  protocol?: string;
}

/** The subset of the Fastify instance API the identity check plugin uses, typed structurally. */
interface FastifyKycRoutesLike {
  removeAllContentTypeParsers(): unknown;
  addContentTypeParser(type: string, opts: { parseAs: 'buffer'; bodyLimit: number }, fn: (req: unknown, body: Buffer, done: (err: Error | null, body?: unknown) => void) => void): unknown;
  route(opts: { method: string[]; url: string; bodyLimit: number; handler: (req: FastifyKycRequest, reply: FastifyReplyLike) => Promise<unknown> }): unknown;
  setErrorHandler(fn: (err: { statusCode?: number; code?: string }, req: unknown, reply: FastifyReplyLike & { log?: { error(o: unknown): void } }) => unknown): unknown;
}

export interface FaydaKycFastifyOptions<R extends FastifyKycRequest = FastifyKycRequest> {
  kyc: FaydaKyc<R>;
}

/**
 * Registers the identity check's routes for a {@link FaydaKyc}. Give it the prefix `<fayda-kyc>`'s
 * `endpoint` points at:
 *
 *   await app.register(faydaKycFastify, { kyc, prefix: '/kyc' });
 *
 * The plugin is encapsulated: its body parsers (raw, with the check's own size limits) apply to its
 * own routes only.
 */
export function faydaKycFastify(fastify: FastifyKycRoutesLike, opts: FaydaKycFastifyOptions, done: (err?: Error) => void): void {
  try {
    const kyc = opts?.kyc;
    if (!(kyc instanceof FaydaKyc)) throw new FaydaUsageError('kyc must be a FaydaKyc');
    fastify.removeAllContentTypeParsers();
    const raw = (type: string, path: string): void => {
      fastify.addContentTypeParser(type, { parseAs: 'buffer', bodyLimit: kyc.limitFor('POST', path) }, (_req, body, finish) => finish(null, body));
    };
    raw('application/json', '/application');
    raw('multipart/form-data', '/card');
    raw('image/jpeg', '/liveness/frame');
    const handler = async (req: FastifyKycRequest, reply: FastifyReplyLike): Promise<unknown> => {
      const body = req.body instanceof Uint8Array ? req.body : null;
      const out = await kyc.handle({ method: req.method, path: req.url, headers: headersOf(req), body, secure: req.protocol === 'https' }, req);
      reply.code(out.status);
      for (const [name, value] of Object.entries(out.headers)) reply.header(name, value);
      return reply.send(out.body);
    };
    // Each route's own size limit, whatever the body's type claims.
    const route = (method: string[], url: string): void => void fastify.route({ method, url, bodyLimit: kyc.limitFor('POST', url), handler });
    route(['GET'], '/config');
    route(['GET', 'POST'], '/application');
    route(['POST'], '/card');
    for (const step of LIVENESS_STEPS) route(['POST'], `/liveness/${step}`);
    // Errors as codes, never as messages: a failing store or hook must not show its insides.
    fastify.setErrorHandler((err, _req, reply) => {
      const status = typeof err.statusCode === 'number' && err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 500;
      if (status === 500) reply.log?.error(err);
      const code = status === 413 ? 'TOO_LARGE' : status === 415 ? 'UNSUPPORTED_TYPE' : status === 500 ? 'INTERNAL' : 'BAD_REQUEST';
      return reply.code(status).header('cache-control', 'no-store').send({ error: code });
    });
    done();
  } catch (e) {
    done(e as Error);
  }
}
