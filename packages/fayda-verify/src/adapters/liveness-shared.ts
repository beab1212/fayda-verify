// Request plumbing shared by the face liveness adapters (Express, Fastify, Next.js).

import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http';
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
 * Reads a Node request into a {@link LivenessCall}: a body a framework already parsed (express.json,
 * express.raw), or the stream itself, up to `limit` bytes.
 */
export function nodeCall(req: IncomingMessage & { body?: unknown }, step: LivenessStep, limit: number): Promise<LivenessCall> {
  const base = { step, contentType: headerOf(req.headers, 'content-type'), session: headerOf(req.headers, LIVENESS_SESSION_HEADER) };
  if (req.body !== undefined && req.body !== null && (req.readableEnded || !req.readable)) {
    if (req.body instanceof Uint8Array) return Promise.resolve({ ...base, body: req.body, tooLarge: req.body.length > limit });
    if (typeof req.body === 'object') return Promise.resolve({ ...base, body: req.body });
  }
  if (Number(headerOf(req.headers, 'content-length') ?? '0') > limit) {
    req.resume(); // discard the body; the answer can go out before it has arrived
    return Promise.resolve({ ...base, body: null, tooLarge: true });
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
      resolve({ ...base, body: null, tooLarge: true });
    };
    req.on('data', onData);
    req.on('end', () => resolve({ ...base, body: new Uint8Array(Buffer.concat(chunks)) }));
    req.on('error', reject);
  });
}

export function sendNode(res: ServerResponse, out: LivenessReply): void {
  const body = JSON.stringify(out.body);
  res.writeHead(out.status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(body) });
  res.end(body);
}
