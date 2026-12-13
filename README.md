# fayda-verify

Offline verifier for Ethiopian **Fayda** national ID QR credentials. It parses the QR payload, checks the issuer's digital signature, and optionally extracts the embedded face photo. It works from decoded QR text, a photo of the card, or the eFayda PDF, with **zero network calls**.

> **Not affiliated with or endorsed by the National ID Program (NIDP).** NIDP has not published the QR format; this library implements a reverse-engineered specification. See [SPEC.md](SPEC.md).

```js
import { verifyFaydaImage } from 'fayda-verify';

const result = await verifyFaydaImage('./card.jpg');
console.log(result.signature.signatureValid);              // true: signed by the issuer's key and unaltered
console.log(result.error?.code ?? result.signature.reason); // otherwise why, e.g. NO_QR_FOUND or INVALID_SIGNATURE
```

## What this does and does not prove

Read this before you rely on `signatureValid`.

**A valid signature proves** that the QR payload was produced by the holder of the signing key and has not been altered since. Every byte of the name, sex, card number, date and face is covered by the signature.

**A valid signature does NOT prove any of the following:**

| Not proven | Why | What you must do instead |
|---|---|---|
| The person in front of you is the card's subject | Anyone can present a photo or copy of someone else's card. The QR verifies identically. | Compare the embedded face with the presenter: a trained human, or a liveness and face-matching system such as the [face liveness check](docs/liveness.md). **This is the single biggest misuse risk of this library.** |
| The card is still valid | NIDP publishes no revocation or status service. A revoked or replaced card still verifies. | Use NIDP's online services (eKYC / VeriFayda) where current status matters. |
| The card has not expired | The Fayda text format carries no expiry date. | Same as above. |
| The card itself is genuine | The check covers the QR data, not the plastic. A printed copy of a genuine QR verifies. | Physical inspection if your process requires it. |
| The key is NIDP's | The bundled keys were recovered from NIDP's public scanner and are pinned by fingerprint. NIDP publishes no key directory. | Verify the key out of band and pin it yourself (see [Trust and keys](#trust-and-keys)). |

The field is called `signatureValid`, never `isValid` or `verified`, so that code reading it says exactly what was checked.

## Packages

| Package | What it is | Runtime dependencies |
|---|---|---|
| [`@fayda-verify/core`](packages/core) | Parse, verify, redact, predicates. Node, Bun, Deno, browsers. | **none** |
| [`@fayda-verify/scan`](packages/scan) | Image input, and PDF input when you turn it on: finds and decodes the QR with zxing-cpp (WebAssembly), loaded from local disk | `zxing-wasm`, `sharp`; optional `pdfjs-dist` for PDFs |
| [`@fayda-verify/capture`](packages/capture) | Browser components: `<fayda-capture>` photographs the card automatically, only once its QR code has been read; `<fayda-liveness>` runs the face liveness check | `@fayda-verify/core`, `zxing-wasm` (decoder embedded) |
| [`@fayda-verify/liveness`](packages/liveness) | The face liveness engine, in Node.js only: finds and compares faces (YuNet, SFace) with its own WebAssembly SIMD runtime, decides from the frames | `sharp`; models shipped (39 MB) |
| [`fayda-verify`](packages/fayda-verify) | Everything above except the browser components and the liveness engine, plus the CLI, the Express, Fastify and Next.js adapters, and the liveness gateway | core and scan, `busboy`; optional `@fayda-verify/liveness` |

```sh
npm install fayda-verify          # everything
npm install @fayda-verify/core    # just the zero-dependency verifier (you already have the QR text)
npm install pdfjs-dist            # only if you scan eFayda PDFs (with allowPdf: true)
npm install @fayda-verify/capture # browser: captureFaydaCard() / <fayda-capture>, checkFaydaLiveness() / <fayda-liveness>
npm install @fayda-verify/liveness # server: the face liveness engine behind LivenessGateway
```

Requirements: Node.js 22 or newer (ESM or CommonJS), Bun, or Deno. The core also runs in browsers through `verifyFaydaAsync`. PDF scanning needs Node 22.13 or newer, the minimum of pdf.js.

## Usage

The library has three layers. Each can be used on its own, and none needs construction ceremony.

```js
import { parseFayda, verifyFayda, scanFayda } from 'fayda-verify';

// Layer 1: parse only. Pure, synchronous, no crypto. signature.checked is false.
const parsed = parseFayda(qrText);

// Layer 2: parse and verify (node:crypto, synchronous). The 90% entry point when you have QR text.
const result = verifyFayda(qrText);

// Layer 3: photo or scan of the card (Buffer, file path or data: URL).
const scanned = await scanFayda(uploadBuffer);
```

**PDFs are off by default.** A PDF comes back as `PDF_NOT_ALLOWED`, and no PDF parser runs. To accept the eFayda PDF, install `pdfjs-dist` and set `allowPdf: true` (on `scanFayda`, `FaydaVerifier` or an adapter; `--pdf` in the CLI). pdf.js then runs with eval, fonts and network features disabled, and reads at most `maxPdfPages` pages (default 4).

`verifyFayda` also accepts the QR's raw bytes as a `Uint8Array`. Prefer that when your scanner exposes them: the signed bytes are then exactly the bytes in the symbol. In browsers, use `verifyFaydaAsync` (WebCrypto); it has identical semantics.

**Servers:** configure once at boot, so a bad key fails at startup and not on the first request.

```js
import { FaydaVerifier } from 'fayda-verify';

const verifier = new FaydaVerifier({ publicKeys: [pinnedPem], acceptVersions: [4] });
const result = await verifier.scan(buffer);   // or verifier.verify(qrText)
```

**Bad data never throws.** Unreadable photos, forged payloads and wrong documents all come back as a result, so you can write `if (!result.parsed)` with no try/catch. Only programmer errors throw (`FaydaUsageError`): an invalid option, an unparseable or too-weak public key, or a missing file path.

### Predicate mode: the safe default behind an HTTP endpoint

When your server needs an answer, not the data, use predicate mode. It returns only these members and no personal data:

```js
import { checkFayda } from 'fayda-verify';

checkFayda(qrText, { gender: 'F', fan: '1234 5678 9012 3456' });
// { signatureValid: true, isOver18: true, genderMatches: true, fanMatchesExpected: true, code: null }
```

Every predicate is `null` unless the signature is valid; treat `null` as "not satisfied". `isOver18` relies on the `D` field being the Gregorian date of birth. That is observed but not confirmed by NIDP; see [SPEC.md](SPEC.md#d-field).

### Logging: `redact()`

```js
import { redact } from 'fayda-verify';
logger.info({ fayda: redact(result) }); // codes, booleans, versions, timings, key fingerprints. No PII.
```

Never log `result` itself, `result.fields`, `result.raw` or `result.face`.

## The result

Every entry point returns the same shape. The JSON Schema ships in the package as `fayda-verify/schema/result.schema.json`, and the TypeScript types are generated from it, so the two cannot drift.

```ts
{
  parsed: boolean;                 // decoded without a top-level error. NOT a statement about authenticity
  document: 'fayda' | null;
  format: 'fayda-text' | 'mosip-claim169' | 'mosip-pixelpass' | null;
  payloadVersion: number | null;
  fields: { fullName, gender: 'M'|'F'|'O'|null, fan, dateOfBirth /* yyyy-mm-dd */ };  // each null if malformed
  issues: { field, code: 'MISSING'|'MALFORMED'|'DUPLICATE'|'UNSUPPORTED_FORMAT' }[];
  signature: { checked, present, signatureValid, algorithm, keySource: 'bundled'|'caller'|null,
               keyFingerprint, keyLabel, reason };
  validity: { issuedAt, notBefore, expiresAt, temporallyValid, reason };  // MOSIP formats only
  face?: { format, bytes, base64, dataUrl, width, height, byteLength };   // only with includeFace: true
  raw: { map: Record<string,string>, payload?: string };                  // payload only with includeRaw: true
  meta: { library, version, parsedAt, durationMs, attempts? };
  error: { code, message } | null;
}
```

`serializeResult(result, { stable: true })` gives byte-identical JSON for identical input: it drops `meta.parsedAt` and `meta.durationMs`, and omits `face.bytes`.

### Error codes and what to tell the user

| `error.code` | Meaning | Tell the person |
|---|---|---|
| `NO_QR_FOUND` | No QR code in the image | Retake the photo with the whole QR code in frame. |
| `QR_UNREADABLE` | A QR was found but could not be decoded | Move closer, hold steady, improve the lighting, avoid glare. |
| `NOT_FAYDA` | The input is not a Fayda credential | It is likely the wrong side of the card, or a different document. |
| `UNSUPPORTED_VERSION` | A payload version this software does not accept | Update the software, or use another verification channel. |
| `INPUT_TOO_LARGE` | Larger than any genuine credential or allowed upload | Send only the card photo, PDF or QR text. |
| `PDF_NOT_ALLOWED` | A PDF was given, and `allowPdf` is off | Send a photo of the side of the card with the QR code instead. |

`signature.reason` explains a `false` signatureValid: `SIGNATURE_MISSING`, `MALFORMED_JWS`, `MALFORMED_SIGNATURE`, `UNSUPPORTED_ALGORITHM`, `UNSUPPORTED_VERSION`, `NO_TRUSTED_KEY` or `INVALID_SIGNATURE`. These enums are stable: new members may be added, but none is ever renamed or removed. See [docs/errors.md](docs/errors.md).

## Trust and keys

The package bundles three RSA-2048 issuer keys. They were recovered on 2026-12-09 from the JavaScript of NIDP's official offline scanner at `https://id.et/scanId`, which selects a key by the payload's `V` field. Each key is **bound to its version**, so it can never verify a payload declaring another version:

| Label | Version | SPKI SHA-256 |
|---|---|---|
| `nidp-fayda-text-v4` | 4 | `803dcd26057edc1423a5b9655f03c945b84a146be28caa754bc460a3fea6624a` |
| `nidp-fayda-text-v3` | 3 | `a4d7304c0a620ec302413eedb3dce24a93269945864c53b778a55b4617978a95` |
| `nidp-fayda-text-v2` | 2 | `2248b22d726ac680f3bd7357babf5dcabbcfa0e1d214bb4ed287c7a25941b7c1` |

A unit test asserts these fingerprints, so a key cannot be swapped silently. NIDP publishes no key directory (JWKS), rotation mechanism or revocation list. Verify a key through a channel you trust and pin it yourself:

```js
verifyFayda(qrText, {
  publicKeys: [{ key: pinnedPem, versions: [4], label: 'nidp-v4-verified-2026-12' }],
});
```

- `publicKeys` **replaces** the bundled keys. Pass `useBundledKeys: true` to use both.
- Keys are tried in order. The result reports which one verified (`keySource`, `keyFingerprint`, `keyLabel`), so a key rotation is a configuration change, not a code change.
- `publicKeys` may also be a synchronous resolver `(ctx) => keys` that picks keys per format and version. It must never fetch keys implicitly.
- Keys are validated before use. RSA keys need at least 2048 bits and an exponent of at least 65537; EC keys must be P-256, P-384 or P-521; Ed25519 is accepted. The key's type decides the algorithm. The token's `alg` header is only ever read to **reject** anything other than RS256.

## CLI

For Python, Go, PHP and Java services, run the CLI as a subprocess: JSON on stdout, meaningful exit codes, and diagnostics on stderr that never contain card data.

```sh
npx fayda-verify ./card.jpg --json --no-face
npx fayda-verify ./efayda.pdf --pdf --predicate --expect-fan 1234567890123456
echo -n "$QR_TEXT" | npx fayda-verify - --payload --json --key ./nidp-v4.pem
```

| Exit code | Meaning |
|---|---|
| 0 | Verified (signature valid) |
| 1 | Parsed, but the signature is not valid or the version is unsupported |
| 2 | Not a Fayda credential |
| 3 | Usage error (bad arguments, unreadable key file, missing input) |
| 4 | Could not read the input (no QR code, unreadable QR code, too large, a PDF without `--pdf`) |

```python
import json, subprocess
p = subprocess.run(["npx", "fayda-verify", path, "--json", "--stable"], capture_output=True, text=True)
result = json.loads(p.stdout) if p.returncode in (0, 1, 2, 4) else None
verified = p.returncode == 0
```

The face photo is off by default (`--face` turns it on). `--redact` prints only the log-safe summary.

## Framework adapters

```js
// Express: attaches req.fayda (the full result by default; keep it server-side)
import { faydaExpress } from 'fayda-verify/express';
app.post('/kyc/fayda', faydaExpress({ mode: 'predicate' }), (req, res) => res.json(req.fayda));

// Fastify: decorates request.fayda
import { faydaFastify } from 'fayda-verify/fastify';
await app.register(faydaFastify, { mode: 'predicate' });

// Next.js App Router: app/api/fayda/route.ts. Responds 200 when verified, 422 when not, 413 when too large,
// 415 for a PDF unless allowPdf is on.
import { faydaRouteHandler } from 'fayda-verify/next';
export const runtime = 'nodejs';
export const POST = faydaRouteHandler(); // predicate mode by default
```

The adapters accept `multipart/form-data` with the card photo in field `card` (or the PDF, with `allowPdf: true`), or already-decoded QR text in field `payload`. Uploads are streamed with a size limit (`maxFileSize`, default 10 MiB). Recipes: [docs/integration/](docs/integration/).

Each adapter also serves the face liveness check: `faydaLivenessExpress`, `faydaLivenessFastify` and `faydaLivenessRoute` mount a `LivenessGateway` for `<fayda-liveness>`. The gateway runs the engine (`@fayda-verify/liveness`, in the same Node.js process), compares the live face with a card you verified, and keeps the verdict on your server. See [docs/liveness.md](docs/liveness.md).

## Privacy and data minimisation

This library handles a national ID number and a face image, which are personal data under Ethiopia's Digital Identification Proclamation No. 1284/2023 and your other obligations.

- **Collect the minimum.** If you need a yes/no answer, use predicate mode. Nothing personal then leaves the verifier.
- **The face is opt-in** (`includeFace: true`). Request it only when a person must compare it with the presenter.
- **Verifying a signature is not consent to store the subject's biometrics.** Storing the face, or the full result, needs its own lawful basis and, where required, the person's informed consent.
- **Retention:** keep what your legal basis requires and no longer. A verification log normally needs `redact(result)`, not the result itself.
- **The library itself never logs, caches or persists anything.** No telemetry, no temp files, no disk writes. Error messages are structural and never contain input data. The image scanner disables libvips's in-memory operation cache process-wide, so decoded card images are not retained.

## Non-goals

So that integrators don't assume them:

- **No revocation or validity checking.** No public endpoint exists. A valid signature on a revoked card still verifies.
- **No face detection or matching in the verifier itself.** The face check is separate and opt-in: [`@fayda-verify/liveness`](docs/liveness.md) with `LivenessGateway` and `<fayda-liveness>`. It stops photos, screens and replays, not deepfakes or masks; keep a human review path.
- **No online eKYC.** NIDP's online services (VeriFayda / eSignet OIDC) are a different product and the right complement when you need current status. This package stays offline-only.
- **No QR generation.** This library verifies; it cannot mint credentials. The test-vector generator in `scripts/` signs only with public test keys and is never published.

## Experimental credential formats

MOSIP, the platform Fayda is built on, is moving to newer credential formats. Two codecs are included, both **experimental** and **opt-in**:

```js
import { verifyFayda, faydaTextCodec, claim169Codec, pixelPassCodec } from '@fayda-verify/core';
verifyFayda(qrText, { codecs: [faydaTextCodec, claim169Codec, pixelPassCodec], publicKeys: [issuerEd25519Pem] });
```

- **MOSIP Claim 169** (CWT / COSE_Sign1, EdDSA or ECDSA). Decoded and verified against caller-supplied keys, with `exp`/`nbf` reported in `validity`. No issuer key is bundled.
- **MOSIP PixelPass** (JSON-LD Verifiable Credential). **Decoded only.** Its Linked Data proof is not verified, so `signatureValid` is always `false` for this format.

Every format returns the same result shape, so verification code written once picks up new formats when you upgrade.

## Conformance vectors for other languages

[`testdata/vectors.json`](testdata/vectors.json) is a cross-language conformance suite: synthetic credentials, test keys, and expected results, including negative cases such as tampering, `alg: none`, HS256 key confusion and decompression bombs. Ports in Go, Python, PHP, Java or Rust can validate against it. The format is documented in [docs/vectors.md](docs/vectors.md), and `npm run vectors` regenerates it deterministically.

## More

- [SPEC.md](SPEC.md): the payload format as implemented, with every claim marked *verified*, *observed* or *assumed*
- [SECURITY.md](SECURITY.md): threat model and how to report a vulnerability
- [docs/integration/](docs/integration/): bank KYC, telco SIM registration, field agent offline check, REST microservice

## Licence

Apache-2.0. See [LICENSE](LICENSE). Not affiliated with or endorsed by NIDP; "Fayda" is used only to describe the credentials this software reads.
