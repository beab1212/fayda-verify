// Runs every conformance vector through the sync and async verification paths, and checks the
// signed region and signing input byte-for-byte via the codec.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFayda, verifyFayda, verifyFaydaAsync, serializeResult, toResultJson } from '../src/index.js';
import { faydaTextCodec } from '../src/codecs/fayda-text.js';
import { base64UrlDecode } from '../src/internal/base64.js';
import { trimAsciiBytes, utf8DecodeStrict, utf8Encode } from '../src/internal/bytes.js';
import type { FaydaResult } from '../src/types.js';
import { CODECS, RESULT_SCHEMA, sha256, validateSchema, VECTORS, vectorInput, vectorOptions, type Vector } from './helpers.js';

function assertMatches(v: Vector, r: FaydaResult): void {
  const e = v.expect;
  const at = `[${v.id}]`;
  assert.equal(r.parsed, e.parsed, `${at} parsed`);
  assert.equal(r.document, e.document, `${at} document`);
  assert.equal(r.format, e.format, `${at} format`);
  assert.equal(r.payloadVersion, e.payloadVersion, `${at} payloadVersion`);
  assert.equal(r.error?.code ?? null, e.error, `${at} error`);
  assert.deepEqual(r.fields, e.fields, `${at} fields`);
  assert.deepEqual(r.issues, e.issues, `${at} issues`);
  const { keyRef, ...sig } = e.signature;
  assert.deepEqual(r.signature, sig, `${at} signature`);
  if (keyRef !== null) assert.equal(r.signature.keyFingerprint, VECTORS.keys[keyRef]!.spkiSha256, `${at} keyRef`);
  if (e.face === null) {
    assert.equal(r.face, undefined, `${at} face absent`);
  } else {
    assert.ok(r.face, `${at} face present`);
    assert.equal(r.face.format, e.face.format);
    assert.equal(r.face.byteLength, e.face.byteLength);
    assert.equal(r.face.width, e.face.width);
    assert.equal(r.face.height, e.face.height);
    assert.equal(sha256(r.face.bytes), e.face.sha256, `${at} face bytes`);
    assert.equal(r.face.base64, Buffer.from(r.face.bytes).toString('base64'));
    assert.equal(r.face.dataUrl, `data:image/${e.face.format};base64,${r.face.base64}`);
  }
  assert.deepEqual(r.raw.map, e.rawMap, `${at} raw.map`);
  if (e.validity) assert.deepEqual(r.validity, e.validity, `${at} validity`);
  assert.equal(r.raw.payload, undefined, `${at} raw.payload is opt-in`);
  assert.deepEqual(validateSchema(RESULT_SCHEMA, toResultJson(r)), [], `${at} schema`);
}

for (const v of VECTORS.vectors) {
  test(`vector ${v.id} (sync)`, () => {
    const opts = vectorOptions(v);
    const r = v.options.verify === false ? parseFayda(vectorInput(v), opts) : verifyFayda(vectorInput(v), opts);
    assertMatches(v, r);
  });

  if (v.options.verify !== false) {
    test(`vector ${v.id} (async/WebCrypto)`, async () => {
      const r = await verifyFaydaAsync(vectorInput(v), vectorOptions(v));
      assertMatches(v, r);
      // Both paths must produce byte-identical stable JSON.
      const s = verifyFayda(vectorInput(v), vectorOptions(v));
      assert.equal(serializeResult(r, { stable: true }), serializeResult(s, { stable: true }));
    });
  }

  if (v.expect.signedRegion !== null && v.expect.format === 'fayda-text') {
    test(`vector ${v.id}: signed region and signing input are byte-exact`, () => {
      const raw = vectorInput(v);
      const bytes = trimAsciiBytes(typeof raw === 'string' ? utf8Encode(raw) : raw);
      const out = faydaTextCodec.decode({ bytes, text: utf8DecodeStrict(bytes) }, { acceptVersions: v.options.acceptVersions ?? [2, 3, 4] });
      assert.equal(out.kind, 'decoded');
      if (out.kind !== 'decoded') return;
      const env = out.credential.envelope;
      if (v.expect.signingInputSha256 === null) {
        assert.notEqual(env.status, 'ready', 'no signing input expected');
        return;
      }
      assert.equal(env.status, 'ready');
      if (env.status !== 'ready') return;
      assert.equal(sha256(env.signingInput), v.expect.signingInputSha256, 'signing input');
      // Round trip: the payload part of the signing input decodes to exactly the original bytes
      // before :SIGN:, never a re-serialisation of parsed fields.
      const signingText = Buffer.from(env.signingInput).toString('ascii');
      const external = base64UrlDecode(signingText.slice(signingText.indexOf('.') + 1));
      assert.ok(external);
      const signIdx = Buffer.from(bytes).indexOf(':SIGN:');
      assert.deepEqual(Buffer.from(external), Buffer.from(bytes.subarray(0, signIdx)), 'external is the original substring');
      assert.equal(external.length, v.expect.signedRegion!.byteLength);
      assert.equal(sha256(external), v.expect.signedRegion!.sha256);
    });
  }
}

for (const v of VECTORS.vectors.filter((x) => x.expect.format === 'mosip-claim169')) {
  test(`vector ${v.id}: COSE Sig_structure is byte-exact`, () => {
    const raw = vectorInput(v) as string;
    const bytes = utf8Encode(raw);
    const out = CODECS['mosip-claim169']!.decode({ bytes, text: raw }, { acceptVersions: [] });
    assert.equal(out.kind, 'decoded');
    if (out.kind !== 'decoded') return;
    const env = out.credential.envelope;
    if (v.expect.signingInputSha256 === null) {
      assert.notEqual(env.status, 'ready');
      return;
    }
    assert.equal(env.status, 'ready');
    if (env.status === 'ready') assert.equal(sha256(env.signingInput), v.expect.signingInputSha256);
  });
}

test('vector ids are unique', () => {
  const ids = VECTORS.vectors.map((v) => v.id);
  assert.equal(new Set(ids).size, ids.length);
});
