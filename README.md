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
| [`@fayda-verify/capture`](packages/capture) | Browser components: `<fayda-capture>` photographs the card automatically, only once its QR code has been read; `<fayda-liveness>` runs the face liveness check; `<fayda-kyc>` runs the whole identity check | `@fayda-verify/core`, `zxing-wasm` (decoder embedded) |
| [`@fayda-verify/liveness`](packages/liveness) | The face liveness engine, in Node.js only: finds and compares faces (YuNet, SFace) with its own WebAssembly SIMD runtime, decides from the frames | `sharp`; models shipped (39 MB) |
| [`fayda-verify`](packages/fayda-verify) | Everything above except the browser components and the liveness engine, plus the CLI, the Express, Fastify and Next.js adapters, the liveness gateway, and `FaydaKyc`: the whole identity check behind one mount point | core and scan, `busboy`; optional `@fayda-verify/liveness` |

```sh
npm install fayda-verify          # everything
npm install @fayda-verify/core    # just the zero-dependency verifier (you already have the QR text)
npm install pdfjs-dist            # only if you scan eFayda PDFs (with allowPdf: true)
npm install @fayda-verify/capture # browser: <fayda-kyc>, <fayda-capture>, <fayda-liveness>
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

## Integrations

Pick the row that matches what you have; each links to a working example below.

| You have, or need | Use | Runs on |
|---|---|---|
| [**A complete identity check (KYC), in a few lines**](#the-whole-identity-check-in-one-object) | `FaydaKyc` and `<fayda-kyc>` / `startFaydaKyc()` | Node and browsers |
| [QR text from your own scanner](#qr-text-any-javascript-runtime) | `verifyFayda`, `checkFayda` (`@fayda-verify/core`) | Node, Bun, Deno, browsers |
| [A card photo or eFayda PDF on your server](#a-card-photo-or-pdf-on-your-server) | `FaydaVerifier.scan` | Node |
| [An HTTP endpoint in Express, Fastify or Next.js](#express-fastify-and-nextjs) | `fayda-verify/express`, `/fastify`, `/next` | Node |
| [Card capture in a web page](#card-capture-in-the-browser) | `<fayda-capture>`, `captureFaydaCard()` | Browsers |
| [The card and face steps, wired yourself](#card-and-face-step-by-step) | `<fayda-liveness>`, `LivenessGateway`, `@fayda-verify/liveness` | Browsers and Node |
| [A service in Python, Go, PHP, Java or anything else](#other-languages) | The CLI as a subprocess, or one verification service over HTTP | Any |
| [A mobile app](#mobile-apps) | Upload to your server, or a WebView | Any |
| [No connectivity at all](#offline-and-air-gapped) | Everything above: nothing is fetched at run time | |

### QR text (any JavaScript runtime)

When your own scanner already gives you the QR content, the zero-dependency core is all you need.

```js
import { verifyFayda, checkFayda } from '@fayda-verify/core'; // Deno: 'npm:@fayda-verify/core'

const result = verifyFayda(qrBytesOrText);                  // the full result, personal data included
const answer = checkFayda(qrBytesOrText, { fan: '1234 5678 9012 3456', gender: 'F' });
// { signatureValid, isOver18, genderMatches, fanMatchesExpected, code }: no personal data
```

In a browser use `verifyFaydaAsync` (WebCrypto), which behaves identically. It needs no server, for a kiosk that checks cards on the device. The core uses only standard JavaScript and WebCrypto, so edge runtimes should work too; they have not been tested.

### A card photo or PDF on your server

Configure one verifier when the process starts, so a bad key fails at boot, then scan uploads with it:

```js
import { FaydaVerifier, toPredicates, redact } from 'fayda-verify';

const verifier = new FaydaVerifier({
  publicKeys: [{ key: pinnedNidpV4Pem, versions: [4] }], // or leave out to use the bundled keys
  acceptVersions: [4],
  maxInputBytes: 10 * 1024 * 1024,
});

const result = await verifier.scan(uploadBuffer);           // JPEG, PNG, WebP…; PDFs with allowPdf: true
logger.info({ fayda: redact(result) });                     // safe to log
return toPredicates(result, { fan: declaredFan });          // what most endpoints should answer
```

The same verifier works without a framework, here on plain `node:http`, taking the image as the request body:

```js
import { createServer } from 'node:http';

createServer(async (req, res) => {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    if ((size += c.length) > 10 * 1024 * 1024) return res.writeHead(413).end();
    chunks.push(c);
  }
  const p = toPredicates(await verifier.scan(Buffer.concat(chunks)));
  res.writeHead(p.signatureValid ? 200 : 422, { 'content-type': 'application/json' }).end(JSON.stringify(p));
}).listen(3000); // curl --data-binary @card.jpg http://127.0.0.1:3000
```

### Express, Fastify and Next.js

The adapters take `multipart/form-data` with the card photo in field `card` (the PDF too, with `allowPdf: true`), or decoded QR text in field `payload`. They stream uploads with a size limit (`maxFileSize`, default 10 MiB).

```js
// Express: attaches req.fayda. Default mode 'result' (keep it server-side); 'predicate' for client answers.
import { faydaExpress } from 'fayda-verify/express';
app.post('/kyc/fayda', faydaExpress({ mode: 'predicate' }), (req, res) => res.status(req.fayda.signatureValid ? 200 : 422).json(req.fayda));

// Fastify: decorates request.fayda.
import { faydaFastify } from 'fayda-verify/fastify';
await app.register(faydaFastify, { mode: 'predicate' });
app.post('/kyc/fayda', async (req, reply) => reply.code(req.fayda.signatureValid ? 200 : 422).send(req.fayda));

// Next.js App Router, app/api/fayda/route.ts: 200 verified, 422 not, 413 too large, 415 a PDF without allowPdf.
import { faydaRouteHandler } from 'fayda-verify/next';
export const runtime = 'nodejs';
export const POST = faydaRouteHandler(); // predicate mode by default
```

```sh
curl -F card=@card.jpg http://localhost:3000/kyc/fayda
curl -F payload="$QR_TEXT" http://localhost:3000/kyc/fayda
```

Expectations such as the FAN come from your server-side session (`expect: (req) => ({ fan: … })`), never from what the client says about its own card. Recipes: [docs/integration/](docs/integration/).

### Card capture in the browser

`@fayda-verify/capture` opens the camera and takes the photo by itself, only once the card's QR code has been read. The QR decoder is embedded, and the component makes no network request.

```js
import { captureFaydaCard } from '@fayda-verify/capture';

const shot = await captureFaydaCard({ lang: 'am', requireValidSignature: true }); // full screen; null if closed
if (shot) {
  const form = new FormData();
  form.append('card', shot.image);                                    // the very frame the QR was read in
  await fetch('/kyc/fayda', { method: 'POST', body: form });          // verified again on the server
}
```

To embed it in the page instead, use the element. It works in any framework, because it is a standard custom element:

```html
<fayda-capture lang="am" style="max-width: 420px"></fayda-capture>
<script type="module">
  import '@fayda-verify/capture/define';
  document.querySelector('fayda-capture').addEventListener('fayda-capture', (e) => upload(e.detail.image));
</script>
```

- **Without a bundler:** copy `node_modules/@fayda-verify/capture/dist/standalone/fayda-capture.js` to your site and load it with `<script type="module" src="/vendor/fayda-capture.js"></script>`. It registers all three elements.
- **React:** `'use client'`, then `<fayda-capture ref={ref} />` with `ref.current.addEventListener('fayda-capture', …)` in an effect. Importing the package on the server is safe: it registers nothing there.
- **Vue:** `<fayda-capture @fayda-capture="onCapture" />`, with `compilerOptions.isCustomElement = (tag) => tag.startsWith('fayda-')`.
- **Svelte and Angular:** bind the event the same way. Angular needs `CUSTOM_ELEMENTS_SCHEMA`.
- **Theme:** `theme: { accent: '#0a7c55', mode: 'auto' }`, or the `--fayda-*` CSS properties. Texts are in English and Amharic, and any can be replaced through `strings`.

`shot.result` was computed in the browser, so it is only a hint for the user interface: always verify `shot.image` or `shot.payloadBytes` again on your server. Details: [packages/capture](packages/capture).

### The whole identity check, in one object

`FaydaKyc` runs the whole check on your server: consent, the card and the face check. It records every attempt and decides: approved, review or rejected. `<fayda-kyc>` is the page side, in the same look as the card capture.

```sh
npm install fayda-verify @fayda-verify/liveness @fayda-verify/capture
```

```js
// Server
import { FaydaKyc } from 'fayda-verify';
import { faydaKycExpress } from 'fayda-verify/express';    // also faydaKycFastify, faydaKycRoute (Next.js), kyc.fetch

const kyc = new FaydaKyc({ card: { minAge: 18 }, onDecision: (application) => db.save(application) });
app.use('/kyc', faydaKycExpress(kyc));
```

```js
// Page
import { startFaydaKyc } from '@fayda-verify/capture';     // or <fayda-kyc endpoint="/kyc"></fayda-kyc>

const result = await startFaydaKyc({ endpoint: '/kyc' });  // full screen: consent, card, face, decision
if (result?.status === 'approved') location.assign('/welcome');
```

With Next.js, mount it with `export const { GET, POST } = faydaKycRoute(kyc)` in `app/kyc/[...fayda]/route.ts`. Also list the server packages in `serverExternalPackages` ([setup](docs/kyc.md#other-frameworks)).

Everything is configurable: which steps run (`card: false`, `liveness: false`, `faceMatch: false`), the FAN, sex and age the card must show, attempts, and what each outcome leads to. For example, a face that does not match can go to review (the default), be rejected (`faceMatch: { onMismatch: 'reject' }`), or get another try. Applicants are identified by your `owner(req)`, or by a built-in `HttpOnly` cookie for onboarding before they have an account.

It is secure by default:

- Steps are enforced in order, and attempt limits hold under concurrent requests.
- An application belongs to its owner. Requests from other sites are refused.
- The applicant never sees scores or why they were sent to review.
- Every decision is made on the server.

An attack suite and a browser test cover each of these. The guide covers every option, the stored application, your own database, reviews, the HTTP routes for a custom or mobile UI, and what is left to you: [docs/kyc.md](docs/kyc.md).

### Card and face, step by step

For full control over each request, wire the pieces yourself. This is what `FaydaKyc` does for you.

A valid card proves the data is genuine, not that the person holding it is its subject. The face check covers that. `<fayda-liveness>` asks for a few head movements in a random order, and `LivenessGateway` has them judged by `@fayda-verify/liveness` in your Node process. It also compares the live face with the photo in the QR code of the card your server just verified. There is nothing else to run: no Python, no cloud service.

```sh
npm install fayda-verify @fayda-verify/liveness @fayda-verify/capture
```

Server, with Express and your own session middleware (any framework works):

```js
import express from 'express';
import { LivenessGateway, toPredicates } from 'fayda-verify';
import { faydaExpress, faydaLivenessExpress } from 'fayda-verify/express';

const liveness = new LivenessGateway({ owner: (req) => req.session.id }); // a check belongs to its user
await liveness.warmUp();                                                  // load the face models at boot

// 1. The card: verified here, and its face kept for this user's face check (in memory, 10 minutes).
app.post('/kyc/card', faydaExpress({ includeFace: true }), (req, res) => {
  const card = req.fayda;
  if (card.signature.signatureValid) liveness.attachCard(req.session.id, card);
  res.status(card.signature.signatureValid ? 200 : 422).json(toPredicates(card));
});

// 2. The face check's own routes, where <fayda-liveness> sends its frames.
app.use('/kyc/liveness', faydaLivenessExpress(liveness));

// 3. The decision, on the server's verdict, never on what the page reports.
app.post('/kyc/finish', express.json(), (req, res) => {
  const verdict = liveness.take(req.body.session, req.session.id); // once, and only for this user
  if (!verdict?.passed) return res.status(403).json({ reason: verdict?.reason ?? 'NO_CHECK' });
  res.json({ ok: true }); // verdict.live, verdict.match.score, verdict.challenges are yours to record
});
```

Browser:

```js
import { captureFaydaCard, checkFaydaLiveness } from '@fayda-verify/capture';

async function verifyCustomer() {
  const shot = await captureFaydaCard({ requireValidSignature: true });
  if (!shot) return false; // closed without a card
  const form = new FormData();
  form.append('card', shot.image);
  if (!(await fetch('/kyc/card', { method: 'POST', body: form })).ok) return false;
  const face = await checkFaydaLiveness({ endpoint: '/kyc/liveness' }); // same look as the card capture
  if (!face?.passed) return false; // the page's view; the server decides in /kyc/finish
  const res = await fetch('/kyc/finish', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session: face.session }) });
  return res.ok;
}
```

With Fastify, register `faydaLivenessFastify` with `{ gateway: liveness, prefix: '/kyc/liveness' }`. With Next.js, export `POST = faydaLivenessRoute(liveness)` from `app/kyc/liveness/[step]/route.ts`, and list the server packages in `serverExternalPackages` ([how](docs/kyc.md#other-frameworks)).

To keep every attempt on record, use `onStart` and `onVerdict`, which give each check its own session and run before the browser hears anything. To send a face that doesn't match to manual review without ever telling the applicant, add `showOutcome: false`, which ends the check on a neutral "complete" screen. See [Recording every attempt](docs/liveness.md#recording-every-attempt-and-reviewing-a-mismatch).

It stops a photo or a screen held up to the camera, a replayed video and someone taking over mid-check. It does not stop a real-time deepfake or a good mask, so keep a human review path. Run one long-lived process, because the state is in memory. The guide, with the verdict's fields, the engine's options and what was measured: [docs/liveness.md](docs/liveness.md).

### Other languages

Services in other languages can run the CLI as a subprocess. It prints JSON on stdout, and the exit code says what happened (0 verified, 1 not valid, 2 not Fayda, 3 usage error, 4 unreadable; see [CLI](#cli)). Install `fayda-verify` in the project first, so that `npx` runs the local copy instead of downloading one.

```python
# Python
p = subprocess.run(["npx", "fayda-verify", path, "--json", "--stable"], capture_output=True, text=True)
result, verified = (json.loads(p.stdout) if p.returncode in (0, 1, 2, 4) else None), p.returncode == 0
```

```go
// Go
out, err := exec.Command("npx", "fayda-verify", path, "--json", "--stable").Output()
verified := err == nil // a non-zero exit is an *exec.ExitError; out still holds the JSON
```

```php
// PHP
exec('npx fayda-verify ' . escapeshellarg($path) . ' --json --stable', $lines, $code);
$result = json_decode(implode("\n", $lines), true); $verified = $code === 0;
```

```java
// Java
Process p = new ProcessBuilder("npx", "fayda-verify", path, "--json", "--stable").start();
String json = new String(p.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
boolean verified = p.waitFor() == 0;
```

Use `--predicate` to get only the yes/no answers, `--payload` to pass QR text on stdin, and `--key` to pin a key. A process per check costs Node's start-up time.

For many checks, run one verification service instead and call it over HTTP from every system. That is the Fastify adapter behind your internal network: [docs/integration/rest-microservice.md](docs/integration/rest-microservice.md).

### Mobile apps

There is no native SDK. There are two ways in:

- **Native camera, server-side check:** take the photo with the platform camera and upload it to an adapter endpoint as `multipart/form-data`, field `card`. The server verifies it, and nothing on the phone needs to be trusted. For the face check, `<fayda-liveness>` needs a camera stream, which means a WebView.
- **WebView:** host your page with `<fayda-capture>` and `<fayda-liveness>` over HTTPS, and grant the WebView camera access. That is `onPermissionRequest` on Android, and `NSCameraUsageDescription` plus inline media playback on iOS. The components have been tested in Chrome only, not yet in WebViews.

### Offline and air-gapped

Nothing in these packages fetches anything at run time:

- The issuer keys, the QR decoder's WebAssembly, the face models and the face engine's kernels all ship inside the packages, and are loaded from disk.
- Card verification, card capture and the face check all work with the network unplugged. The face check needs only your own server on the local network.

[docs/integration/field-agent-offline.md](docs/integration/field-agent-offline.md) is the recipe for a field agent with a laptop and no connectivity.

### Before production

- **Keys:** pin the issuer key you verified yourself (`publicKeys`), and accept only the versions you need (`acceptVersions`).
- **Personal data:** answer clients with predicates, and log `redact(result)`, never the result.
- **Face check:**
  - set `owner`;
  - act on `liveness.take()` or `onVerdict`, never on the browser's event;
  - limit retries per user;
  - serve over HTTPS.
- **Hardening checklist:** [SECURITY.md](SECURITY.md#hardening-checklist-for-integrators).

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

Verify from the shell or from any language (see [Other languages](#other-languages)): JSON on stdout, meaningful exit codes, and diagnostics on stderr that never contain card data.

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

The face photo is off by default (`--face` turns it on). `--redact` prints only the log-safe summary.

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
- [docs/integration/](docs/integration/): bank KYC, telco SIM registration, field agent offline check, REST microservice, Next.js
- [docs/kyc.md](docs/kyc.md): the whole identity check in one object (`FaydaKyc`, `<fayda-kyc>`): every option, the routes, security
- [docs/liveness.md](docs/liveness.md): the face liveness check, end to end
- [packages/capture](packages/capture): the browser components' options, events and theming

## Licence

Apache-2.0. See [LICENSE](LICENSE). Not affiliated with or endorsed by NIDP; "Fayda" is used only to describe the credentials this software reads.
