// Express middleware. Accepts multipart/form-data with a card photo (field `card`; also a PDF with
// allowPdf) or decoded QR text (field `payload`), verifies it, and attaches the outcome as
// `req.fayda`. It never sends a response itself; your handler decides. Works with Express 4 and 5
// (and any connect-style stack).
//
//   import { faydaExpress } from 'fayda-verify/express';
//   app.post('/kyc/fayda', faydaExpress({ mode: 'predicate' }), (req, res) => {
//     res.status(req.fayda.signatureValid ? 200 : 422).json(req.fayda);
//   });
//
// faydaLivenessExpress mounts the face liveness routes of a LivenessGateway (see ../liveness.ts), and
// faydaKycExpress the whole identity check of a FaydaKyc (see ../kyc.ts).

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Expectations } from '@fayda-verify/core';
import { kycRouteOf, type FaydaKyc } from '../kyc.js';
import type { LivenessGateway } from '../liveness.js';
import { nodeCall, nodeKycRequest, sendKyc, sendNode, stepOf } from './liveness-shared.js';
import { handleUpload, readMultipart, resolveAdapter, type AdapterOptions, type AdapterOutput } from './shared.js';

export type { AdapterMode, AdapterOptions, AdapterOutput } from './shared.js';

export interface FaydaExpressOptions extends AdapterOptions {
  /** Expectations for predicate mode, derived from the request (e.g. the FAN typed into a form). */
  expect?: (req: IncomingMessage) => Expectations | undefined;
}

/** A request after the middleware has run. */
export type FaydaRequest = IncomingMessage & { fayda?: AdapterOutput };

type Next = (err?: unknown) => void;

/**
 * Creates the middleware. Default mode is `result` (the full result, kept server-side on `req.fayda`);
 * use `predicate` when the outcome is sent to a client.
 *
 * PRIVACY: in `result` mode `req.fayda` holds personal data. Do not log it; use `redact()`.
 */
export function faydaExpress(opts?: FaydaExpressOptions): (req: FaydaRequest, res: ServerResponse, next: Next) => void {
  const a = resolveAdapter(opts, 'result');
  const expect = opts?.expect;
  return (req, _res, next) => {
    readMultipart(req, a.fileField, a.payloadField, a.maxFileSize)
      .then((upload) => handleUpload(upload, a, expect?.(req)))
      .then((out) => {
        req.fayda = out;
        next();
      })
      .catch(next);
  };
}

/**
 * The face liveness routes of a {@link LivenessGateway}, as middleware: answers `POST …/start`,
 * `…/frame` and `…/finish` with JSON and passes anything else on. Mount it where
 * `<fayda-liveness>`'s `endpoint` points. Needs no body parser; one that ran already is fine.
 *
 *   const liveness = new LivenessGateway({ engine: 'http://127.0.0.1:8000', owner: (req) => req.session.id });
 *   app.use('/fayda/liveness', faydaLivenessExpress(liveness));
 */
export function faydaLivenessExpress<R extends IncomingMessage = IncomingMessage>(gateway: LivenessGateway<R>): (req: R, res: ServerResponse, next: Next) => void {
  return (req, res, next) => {
    const step = req.method === 'POST' ? stepOf(req.url ?? '') : null;
    if (step === null) {
      next();
      return;
    }
    nodeCall(req, step, gateway.limitFor(step))
      .then((call) => gateway.handle(call, req))
      .then((out) => sendNode(res, out))
      .catch(next);
  };
}

/**
 * The identity check's routes, as middleware: answers what `<fayda-kyc>` asks for below the mount
 * point and passes anything else on. Needs no body parser; one that ran already is fine.
 *
 *   const kyc = new FaydaKyc({ card: { minAge: 18 }, onDecision: (application) => save(application) });
 *   app.use('/kyc', faydaKycExpress(kyc));
 */
export function faydaKycExpress<R extends IncomingMessage = IncomingMessage>(kyc: FaydaKyc<R>): (req: R, res: ServerResponse, next: Next) => void {
  return (req, res, next) => {
    const path = req.url ?? '';
    if (kycRouteOf(req.method ?? 'GET', path) === null) {
      next();
      return;
    }
    nodeKycRequest(kyc, req, path)
      .then((request) => kyc.handle(request, req))
      .then((out) => sendKyc(res, out))
      .catch(next);
  };
}
