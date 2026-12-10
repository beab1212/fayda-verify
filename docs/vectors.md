# Conformance vectors

`testdata/vectors.json` lets an implementation in any language check that it parses and verifies Fayda credentials exactly as this library does. All data in it is synthetic, and all keys are **public test keys**: never trust them for real credentials.

Regenerate it with `npm run vectors`. Generation is byte-stable, so `npm run vectors:check` fails if the committed file and a fresh generation differ:

- RSA PKCS#1 v1.5 and Ed25519 signatures are deterministic.
- ECDSA signatures from Node are randomised, so the generator reuses the cached ones in `testdata/keys/ecdsa-signature-cache.json`, keyed by the SHA-256 of the signed bytes and re-verified before reuse. Expected values are written by the generator from what it minted, never by running the library under test.

## File format (formatVersion 1)

```jsonc
{
  "format": "fayda-verify-conformance-vectors",
  "formatVersion": 1,
  "keys": { "<ref>": { "spkiPem": "-----BEGIN PUBLIC KEY-----…", "spkiSha256": "<hex>" } },
  "defaults": { "maxPayloadLength": 4296, "acceptVersions": [2, 3, 4], "includeFace": false, "verify": true, "codecs": ["fayda-text"] },
  "vectors": [ { "id", "description", "tags", "input", "options", "expect" } ]
}
```

### `input`

Exactly one of:

- `{ "text": "<payload>" }`: the decoded QR text. Feed it as a string, or as its UTF-8 bytes.
- `{ "base64": "<bytes>" }`: raw QR bytes, which may be invalid UTF-8. Feed them as bytes.
- `{ "generate": { "repeat": "A", "count": 10485760 } }`: the string `repeat` concatenated `count` times. This keeps the 10 MiB vector small on disk.

### `options`

| Member | Meaning; default from `defaults` |
|---|---|
| `trustedKeys` | Ordered list of `{ ref, versions?, label? }`. `ref` names a key in `keys`. `versions` binds the key to those payload versions. Keys are tried in order. |
| `useBundledKeys` | Also trust the three bundled NIDP keys (each bound to its version). Default `false` in vectors. |
| `acceptVersions` | Accepted Fayda text versions. |
| `includeFace` | Whether the face is returned. |
| `verify` | `false`: parse only, so the signature is not checked. |
| `codecs` | Ordered credential formats to try (`fayda-text`, `mosip-claim169`, `mosip-pixelpass`). |
| `now` | ISO time at which validity windows are evaluated. |

### `expect`

| Member | Compare with |
|---|---|
| `parsed`, `document`, `format`, `payloadVersion` | Equality. |
| `error` | The error **code** (string) or `null`. Messages are not part of the contract. |
| `fields` | `{ fullName, gender, fan, dateOfBirth }`, by equality. |
| `issues` | An ordered list of `{ field, code }`. |
| `signature` | `{ checked, present, signatureValid, algorithm, keySource, keyRef, keyFingerprint, keyLabel, reason }`. `keyRef` names the key that verified; `keyFingerprint` is its SPKI SHA-256. |
| `face` | `null` when no face is returned; otherwise `{ format, byteLength, width, height, sha256 }`, where `sha256` is over the image bytes. |
| `rawMap` | The key/value map, compared order-insensitively. |
| `validity` | Present for MOSIP vectors: `{ issuedAt, notBefore, expiresAt, temporallyValid, reason }`. Times are ISO with milliseconds. |
| `signedRegion` | Fayda text only. `{ byteLength, sha256 }` of the bytes before the first `:SIGN:` (after trimming). A port must reproduce these bytes from the input, not re-serialise them. |
| `signingInputSha256` | SHA-256 of the exact bytes verified: the JWS signing input for Fayda text, or the COSE `Sig_structure` for Claim 169. `null` when there is no signing input (malformed or unsupported). |

## Running the suite

- `npm run conformance` runs every vector through the built package's public API, synchronously and with WebCrypto. The script, `scripts/conformance.mjs`, has no test framework, so it also runs under Bun (`bun scripts/conformance.mjs`) and Deno.
- A port should implement the same loop: build options from `options`, run the input, and compare each member of `expect` as described above.

## Tags

`positive`, `negative`, `tamper`, `signature`, `algorithm`, `version`, `downgrade`, `keys`, `field`, `face`, `name`, `utf8`, `bytes`, `base64`, `structure`, `size`, `trim`, `privacy`, `forward-compat`, `ambiguity`, `mosip`, `experimental`, `decode-only`, `validity`.
