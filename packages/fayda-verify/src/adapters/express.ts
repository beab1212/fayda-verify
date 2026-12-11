// Express middleware. Accepts multipart/form-data with a card photo (field `card`; also a PDF with
// allowPdf) or decoded QR text (field `payload`), verifies it, and attaches the outcome as
// `req.fayda`. It never sends a response itself; your handler decides. Works with Express 4 and 5
// (and any connect-style stack).
//
//   import { faydaExpress } from 'fayda-verify/express';
//   app.post('/kyc/fayda', faydaExpress({ mode: 'predicate' }), (req, res) => {
//     res.status(req.fayda.signatureValid ? 200 : 422).json(req.fayda);
//   });

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Expectations } from '@fayda-verify/core';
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
