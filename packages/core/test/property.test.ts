// Property: changing any single byte before :SIGN: of a validly signed payload must make verification
// fail. Exhaustive over every position, with several replacement values per position.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FaydaVerifier } from '../src/index.js';
import { TEST_KEY_A, vector } from './helpers.js';

const verifier = new FaydaVerifier({ publicKeys: TEST_KEY_A });

for (const id of ['v4-valid', 'v4-valid-unicode-name', 'v4-valid-colon-in-name', 'v3-valid']) {
  test(`property: every single-byte change before :SIGN: fails verification (${id})`, () => {
    const original = Buffer.from(vector(id).input.text!, 'utf8');
    assert.equal(verifier.verify(new Uint8Array(original)).signature.signatureValid, true, 'baseline verifies');
    const signAt = original.indexOf(':SIGN:');
    let checked = 0;
    for (let i = 0; i < signAt; i++) {
      for (const delta of [0x01, 0x20, 0x80, 0xff]) {
        const b = Buffer.from(original);
        b[i] = (b[i]! ^ delta) & 0xff;
        const r = verifier.verify(new Uint8Array(b));
        if (r.signature.signatureValid) assert.fail(`byte ${i} ^ ${delta} still verified`);
        checked++;
      }
    }
    assert.ok(checked >= signAt * 4);
  });
}

test('property: dropping or inserting a byte before :SIGN: fails verification', () => {
  const original = Buffer.from(vector('v4-valid').input.text!, 'utf8');
  const signAt = original.indexOf(':SIGN:');
  for (let i = 0; i < signAt; i++) {
    const dropped = Buffer.concat([original.subarray(0, i), original.subarray(i + 1)]);
    assert.equal(verifier.verify(new Uint8Array(dropped)).signature.signatureValid, false, `drop ${i}`);
    const inserted = Buffer.concat([original.subarray(0, i), Buffer.from('A'), original.subarray(i)]);
    assert.equal(verifier.verify(new Uint8Array(inserted)).signature.signatureValid, false, `insert ${i}`);
  }
});

test('property: any single-bit change in the signature fails verification', () => {
  const original = Buffer.from(vector('v4-valid').input.text!, 'utf8');
  const sigAt = original.lastIndexOf('.') + 1;
  for (let i = sigAt; i < original.length; i++) {
    const b = Buffer.from(original);
    b[i] = b[i] === 0x41 ? 0x42 : 0x41;
    assert.equal(verifier.verify(new Uint8Array(b)).signature.signatureValid, false, `sig char ${i}`);
  }
});
