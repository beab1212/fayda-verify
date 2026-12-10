// Runs testdata/vectors.json against the BUILT @fayda-verify/core package using only its public API.
// No test framework, so it runs unchanged under Node, Bun and Deno:
//   node scripts/conformance.mjs
//   bun scripts/conformance.mjs
//   deno run --allow-read --allow-env scripts/conformance.mjs
// It is also the reference harness for ports to other languages (see docs/vectors.md).
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { claim169Codec, faydaTextCodec, parseFayda, pixelPassCodec, verifyFayda, verifyFaydaAsync } from '@fayda-verify/core';

const CODECS = { 'fayda-text': faydaTextCodec, 'mosip-claim169': claim169Codec, 'mosip-pixelpass': pixelPassCodec };

const doc = JSON.parse(readFileSync(new URL('../testdata/vectors.json', import.meta.url), 'utf8'));
const sha256 = (b) => createHash('sha256').update(b).digest('hex');

function input(v) {
  if (v.input.text !== undefined) return v.input.text;
  if (v.input.base64 !== undefined) return new Uint8Array(Buffer.from(v.input.base64, 'base64'));
  return v.input.generate.repeat.repeat(v.input.generate.count);
}

function options(v) {
  const o = v.options;
  return {
    publicKeys: (o.trustedKeys ?? []).map((k) => ({
      key: doc.keys[k.ref].spkiPem,
      ...(k.versions ? { versions: k.versions } : {}),
      ...(k.label ? { label: k.label } : {}),
    })),
    useBundledKeys: o.useBundledKeys ?? false,
    includeFace: o.includeFace ?? doc.defaults.includeFace,
    ...(o.acceptVersions ? { acceptVersions: o.acceptVersions } : {}),
    ...(o.codecs ? { codecs: o.codecs.map((id) => CODECS[id]) } : {}),
    ...(o.now ? { now: new Date(o.now) } : {}),
  };
}

function compare(v, r) {
  const e = v.expect;
  const problems = [];
  const eq = (name, a, b) => {
    if (JSON.stringify(a) !== JSON.stringify(b)) problems.push(`${name}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);
  };
  eq('parsed', r.parsed, e.parsed);
  eq('document', r.document, e.document);
  eq('format', r.format, e.format);
  eq('payloadVersion', r.payloadVersion, e.payloadVersion);
  eq('error', r.error?.code ?? null, e.error);
  eq('fields', r.fields, e.fields);
  eq('issues', r.issues, e.issues);
  const { keyRef, ...sig } = e.signature;
  eq('signature', r.signature, sig);
  if (keyRef !== null) eq('keyRef', r.signature.keyFingerprint, doc.keys[keyRef].spkiSha256);
  if (e.face === null) eq('face', r.face ?? null, null);
  else if (!r.face) problems.push('face: missing');
  else {
    eq('face', { format: r.face.format, byteLength: r.face.byteLength, width: r.face.width, height: r.face.height, sha256: sha256(r.face.bytes) }, e.face);
  }
  const sortKeys = (m) => Object.fromEntries(Object.entries(m).sort(([a], [b]) => (a < b ? -1 : 1)));
  eq('raw.map', sortKeys(r.raw.map), sortKeys(e.rawMap));
  if (e.validity) eq('validity', r.validity, e.validity);
  return problems;
}

let failures = 0;
for (const v of doc.vectors) {
  const runs = v.options.verify === false
    ? [['parse', parseFayda(input(v), options(v))]]
    : [['sync', verifyFayda(input(v), options(v))], ['async', await verifyFaydaAsync(input(v), options(v))]];
  for (const [mode, r] of runs) {
    const problems = compare(v, r);
    if (problems.length > 0) {
      failures++;
      console.log(`FAIL ${v.id} (${mode})\n  ${problems.join('\n  ')}`);
    }
  }
}
const runtime = typeof Bun !== 'undefined' ? `bun ${Bun.version}` : typeof Deno !== 'undefined' ? `deno ${Deno.version.deno}` : `node ${process.version}`;
console.log(`${doc.vectors.length} vectors, ${failures} failures (${runtime})`);
if (failures > 0) process.exit(1);
