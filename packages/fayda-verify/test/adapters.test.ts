import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from 'express';
import Fastify from 'fastify';
import { faydaExpress, type FaydaRequest } from '../src/adapters/express.js';
import { faydaFastify } from '../src/adapters/fastify.js';
import { faydaRouteHandler } from '../src/adapters/next.js';
import { FaydaVerifier } from '../src/index.js';
import { cardPng, PAYLOAD, TEST_KEY_A, vectorText } from './fixtures.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = (r: Response): Promise<any> => r.json() as Promise<any>;

function form(fields: Record<string, string | Blob>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) {
    if (typeof v === 'string') f.append(k, v);
    else f.append(k, v, 'card.jpg');
  }
  return f;
}

async function withServer(app: { listen: (...a: never[]) => unknown } & object, kind: 'express' | 'fastify', fn: (url: string) => Promise<void>): Promise<void> {
  if (kind === 'express') {
    const server = (app as unknown as express.Express).listen(0);
    await new Promise((r) => server.once('listening', r));
    try {
      await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    } finally {
      server.close();
    }
  } else {
    const f = app as unknown as ReturnType<typeof Fastify>;
    await f.listen({ port: 0, host: '127.0.0.1' });
    try {
      await fn(`http://127.0.0.1:${(f.server.address() as AddressInfo).port}`);
    } finally {
      await f.close();
    }
  }
}

test('express: card upload in result mode attaches the full result to req.fayda', async () => {
  const app = express();
  app.post('/verify', faydaExpress({ publicKeys: TEST_KEY_A }), (req, res) => {
    const out = (req as unknown as FaydaRequest).fayda as { signature: { signatureValid: boolean }; fields: { fan: string } };
    res.json({ valid: out.signature.signatureValid, fan: out.fields.fan });
  });
  await withServer(app, 'express', async (url) => {
    const res = await fetch(`${url}/verify`, { method: 'POST', body: form({ card: new Blob([await cardPng()]) }) });
    assert.deepEqual(await json(res), { valid: true, fan: '9000000000000001' });
  });
});

test('express: predicate mode with expectations from the request', async () => {
  const app = express();
  app.post('/check', faydaExpress({ publicKeys: TEST_KEY_A, mode: 'predicate', expect: (req) => ({ fan: String(req.headers['x-expected-fan'] ?? '') }) }), (req, res) => {
    res.json((req as unknown as FaydaRequest).fayda);
  });
  await withServer(app, 'express', async (url) => {
    const res = await fetch(`${url}/check`, { method: 'POST', body: form({ payload: PAYLOAD }), headers: { 'x-expected-fan': '9000 0000 0000 0001' } });
    const body = await json(res);
    assert.equal(body.signatureValid, true);
    assert.equal(body.fanMatchesExpected, true);
    assert.equal(JSON.stringify(body).includes('Synthetic'), false);
  });
});

test('express: oversize upload is INPUT_TOO_LARGE, missing upload is NO_QR_FOUND, tampered payload is invalid', async () => {
  const app = express();
  app.post('/v', faydaExpress({ publicKeys: TEST_KEY_A, mode: 'redacted', maxFileSize: 1000 }), (req, res) => res.json((req as unknown as FaydaRequest).fayda));
  await withServer(app, 'express', async (url) => {
    const big = await json(await fetch(`${url}/v`, { method: 'POST', body: form({ card: new Blob([new Uint8Array(5000)]) }) }));
    assert.equal(big.error.code, 'INPUT_TOO_LARGE');
    const none = await json(await fetch(`${url}/v`, { method: 'POST', body: form({ other: 'x' }) }));
    assert.equal(none.error.code, 'NO_QR_FOUND');
    const notMultipart = await json(await fetch(`${url}/v`, { method: 'POST', body: 'x', headers: { 'content-type': 'text/plain' } }));
    assert.equal(notMultipart.error.code, 'NO_QR_FOUND');
    const tampered = await json(await fetch(`${url}/v`, { method: 'POST', body: form({ payload: vectorText('v4-tampered-fan') }) }));
    assert.equal(tampered.signature.reason, 'INVALID_SIGNATURE');
    assert.equal(JSON.stringify(tampered).includes('9000000000000002'), false, 'redacted mode carries no PII');
  });
});

test('express: invalid client-supplied expectations yield null predicates, not a server error', async () => {
  const app = express();
  app.post('/check', faydaExpress({ publicKeys: TEST_KEY_A, mode: 'predicate', expect: (req) => ({ gender: req.headers['x-g'] as never, fan: req.headers['x-f'] as never }) }), (req, res) => {
    res.json((req as unknown as FaydaRequest).fayda);
  });
  await withServer(app, 'express', async (url) => {
    const res = await fetch(`${url}/check`, { method: 'POST', body: form({ payload: PAYLOAD }), headers: { 'x-g': 'X' } });
    assert.equal(res.status, 200);
    const body = await json(res);
    assert.equal(body.signatureValid, true);
    assert.equal(body.genderMatches, null);
    assert.equal(body.fanMatchesExpected, null);
  });
});

test('fastify: plugin decorates request.fayda', async () => {
  const app = Fastify();
  await app.register(faydaFastify as never, { publicKeys: TEST_KEY_A, mode: 'predicate' });
  app.post('/check', async (req, reply) => {
    const out = (req as unknown as { fayda: { signatureValid: boolean } }).fayda;
    return reply.code(out.signatureValid ? 200 : 422).send(out);
  });
  await withServer(app as never, 'fastify', async (url) => {
    const ok = await fetch(`${url}/check`, { method: 'POST', body: form({ card: new Blob([await cardPng()]) }) });
    assert.equal(ok.status, 200);
    assert.equal((await json(ok)).signatureValid, true);
    const bad = await fetch(`${url}/check`, { method: 'POST', body: form({ payload: vectorText('v4-tampered-fan') }) });
    assert.equal(bad.status, 422);
    assert.equal((await json(bad)).code, 'INVALID_SIGNATURE');
  });
});

test('next: route handler defaults to predicate mode and maps status codes', async () => {
  const POST = faydaRouteHandler({ publicKeys: TEST_KEY_A, expect: () => ({ gender: 'F' }) });
  const ok = await POST(new Request('http://x/api/fayda', { method: 'POST', body: form({ card: new Blob([await cardPng()]) }) }));
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('cache-control'), 'no-store');
  const body = await json(ok);
  assert.deepEqual(Object.keys(body).sort(), ['code', 'fanMatchesExpected', 'genderMatches', 'isOver18', 'signatureValid']);
  assert.equal(body.genderMatches, true);

  const viaJson = await POST(new Request('http://x/api/fayda', { method: 'POST', body: JSON.stringify({ payload: PAYLOAD }), headers: { 'content-type': 'application/json' } }));
  assert.equal(viaJson.status, 200);

  const bad = await POST(new Request('http://x/api/fayda', { method: 'POST', body: JSON.stringify({ payload: vectorText('v4-tampered-fan') }), headers: { 'content-type': 'application/json' } }));
  assert.equal(bad.status, 422);

  const small = faydaRouteHandler({ publicKeys: TEST_KEY_A, maxFileSize: 100 });
  const big = await small(new Request('http://x/api/fayda', { method: 'POST', body: form({ card: new Blob([new Uint8Array(5000)]) }) }));
  assert.equal(big.status, 413);

  const garbage = await POST(new Request('http://x/api/fayda', { method: 'POST', body: '{nope', headers: { 'content-type': 'application/json' } }));
  assert.equal(garbage.status, 422);
  assert.equal((await json(garbage)).code, 'NO_QR_FOUND');
});

test('next: a PDF upload is PDF_NOT_ALLOWED (415) by default, and reaches the PDF reader with allowPdf', async () => {
  const pdf = () => form({ card: new Blob([Buffer.from('%PDF-1.4\nthis is not really a pdf\n%%EOF\n')]) });
  const off = await faydaRouteHandler({ publicKeys: TEST_KEY_A })(new Request('http://x/api/fayda', { method: 'POST', body: pdf() }));
  assert.equal(off.status, 415);
  assert.equal((await json(off)).code, 'PDF_NOT_ALLOWED');
  const on = await faydaRouteHandler({ publicKeys: TEST_KEY_A, allowPdf: true })(new Request('http://x/api/fayda', { method: 'POST', body: pdf() }));
  assert.equal(on.status, 422);
  assert.equal((await json(on)).code, 'NO_QR_FOUND', 'parsed as a PDF, which holds no QR code');
});

test('a shared, pre-configured verifier can be passed to adapters', async () => {
  const verifier = new FaydaVerifier({ publicKeys: TEST_KEY_A, acceptVersions: [4] });
  const POST = faydaRouteHandler({ verifier });
  const r = await POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ payload: vectorText('v3-valid') }), headers: { 'content-type': 'application/json' } }));
  assert.equal((await json(r)).code, 'UNSUPPORTED_VERSION');
});

test('umbrella index re-exports core and the scanning verifier', async () => {
  const m = await import('../src/index.js');
  assert.equal(typeof m.verifyFayda, 'function');
  assert.equal(typeof m.scanFayda, 'function');
  assert.equal(typeof new m.FaydaVerifier({ publicKeys: TEST_KEY_A }).scan, 'function', 'FaydaVerifier is the scanning one');
});
