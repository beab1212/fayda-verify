// Request plumbing shared by the face liveness and identity check adapters (Express, Fastify, Next.js).

import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http';
import { headersOf, type FaydaKyc, type KycReply, type KycRequest } from '../kyc.js';
import { LIVENESS_SESSION_HEADER, LIVENESS_STEPS, type LivenessCall, type LivenessReply, type LivenessStep } from '../liveness.js';

/** The step a URL path ends with (`/fayda/liveness/frame?x=1` gives `frame`), or null. */
export function stepOf(url: string): LivenessStep | null {
  const path = url.split('?')[0] ?? '';
  const last = path.split('/').filter((s) => s !== '').pop() ?? '';
  return (LIVENESS_STEPS as readonly string[]).includes(last) ? (last as LivenessStep) : null;
}

export function headerOf(headers: IncomingHttpHeaders, name: string): string | null {
  const v = headers[name];
  return typeof v === 'string' ? v : Array.isArray(v) ? (v[0] ?? null) : null;
}

/**
 * Reads a Node request's body: one a framework already parsed (express.json, express.raw), or the
 * stream itself, up to `limit` bytes.
 */
export function readNode(req: IncomingMessage & { body?: unknown }, limit: number): Promise<{ body: Uint8Array | object | null; tooLarge: boolean }> {
  if (req.readableEnded || !req.readable) {
    // Another middleware read the stream already: use what it made of it, never wait on the stream.
    const b = req.body;
    if (b instanceof Uint8Array) return Promise.resolve({ body: b, tooLarge: b.length > limit });
    if (typeof b === 'string') {
      const bytes = new Uint8Array(Buffer.from(b));
      return Promise.resolve({ body: bytes, tooLarge: bytes.length > limit });
    }
    return Promise.resolve({ body: typeof b === 'object' && b !== null ? b : null, tooLarge: false });
  }
  if (Number(headerOf(req.headers, 'content-length') ?? '0') > limit) {
    req.resume(); // discard the body; the answer can go out before it has arrived
    return Promise.resolve({ body: null, tooLarge: true });
  }
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const onData = (chunk: Buffer): void => {
      size += chunk.length;
      if (size <= limit) {
        chunks.push(chunk);
        return;
      }
      req.off('data', onData);
      req.resume();
      resolve({ body: null, tooLarge: true });
    };
    req.on('data', onData);
    req.on('end', () => resolve({ body: new Uint8Array(Buffer.concat(chunks)), tooLarge: false }));
    req.on('error', reject);
  });
}

/** Reads a Node request into a {@link LivenessCall}. */
export async function nodeCall(req: IncomingMessage & { body?: unknown }, step: LivenessStep, limit: number): Promise<LivenessCall> {
  const { body, tooLarge } = await readNode(req, limit);
  return { step, body, contentType: headerOf(req.headers, 'content-type'), session: headerOf(req.headers, LIVENESS_SESSION_HEADER), tooLarge };
}

/** Reads a Node request into a {@link KycRequest}. `path` is the URL as the adapter sees it. */
export async function nodeKycRequest(kyc: Pick<FaydaKyc, 'limitFor'>, req: IncomingMessage & { body?: unknown; secure?: boolean }, path: string): Promise<KycRequest> {
  const method = req.method ?? 'GET';
  const { body, tooLarge } = method === 'POST' ? await readNode(req, kyc.limitFor(method, path)) : { body: null, tooLarge: false };
  const secure = req.secure === true || (req.socket as { encrypted?: boolean } | undefined)?.encrypted === true;
  return { method, path, headers: headersOf(req), body, tooLarge, secure };
}

export function sendKyc(res: ServerResponse, out: KycReply): void {
  const body = JSON.stringify(out.body);
  res.writeHead(out.status, { ...out.headers, 'content-length': Buffer.byteLength(body) });
  res.end(body);
}

export function sendNode(res: ServerResponse, out: LivenessReply): void {
  const body = JSON.stringify(out.body);
  res.writeHead(out.status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(body) });
  res.end(body);
}
