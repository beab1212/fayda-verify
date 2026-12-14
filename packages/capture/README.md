# @fayda-verify/capture

A drop-in camera component that photographs an Ethiopian **Fayda** ID card by itself, and only once the card's QR code has been read. Everything runs in the browser: the QR decoder (zxing-cpp compiled to WebAssembly) is embedded in the package, and no network request is made. The package also has a [face liveness check](#face-liveness-check-fayda-liveness) in the same look, which your server decides. **Not affiliated with or endorsed by NIDP.**

```js
import { captureFaydaCard } from '@fayda-verify/capture';

const shot = await captureFaydaCard();         // full-screen camera; null if the user closes it
if (shot) {
  const form = new FormData();
  form.append('card', shot.image);              // the very frame the QR code was read in
  await fetch('/kyc/card', { method: 'POST', body: form });
}
```

## The rule it enforces

The photo is taken automatically, and only on a camera frame in which:

1. a QR code was **located and decoded**,
2. its content is a **Fayda credential** (other QR codes are refused, and the user is told so),
3. the code lies **inside the part of the picture the user can see**, and is large enough to read reliably,
4. and it has stayed **readable and still** for a moment (600 ms and at least 3 analysed frames by default).

The frame that passes this check is the frame that becomes the photo: the decoder keeps the exact pixels it analysed, so the image you receive is one in which the QR code was decoded. An uploaded photo, the fallback when there is no camera, passes the same check.

While it waits, the description under the progress bar tells the user what to do, in a sentence: *Hold the back of your ID card inside the frame…*, *Turn the card over…*, *Move the card closer…*, *Keep the whole card inside the frame*, *It's too dark here…*, *Hold still – the photo is being taken*, or *This QR code doesn't belong to a Fayda ID card*. A detected Fayda QR code is tinted blue, and a ring around the shutter fills during the hold. The review step shows the photo with the QR code outlined, and says whether the signature verified.

## Verify again on your server

`shot.result` is the parse and signature check done **on the user's device**. Use it to guide the user, but never trust it: a modified page can return anything. Verify on your server with the same library:

```js
import { verifyFayda, verifyFaydaImage } from 'fayda-verify';

const fromPayload = verifyFayda(payloadBytes);          // shot.payloadBytes, sent alongside the image
const fromImage = await verifyFaydaImage(uploadBuffer); // or decode the uploaded image again
if (!fromImage.signature.signatureValid) reject();
```

A valid signature proves the QR data is genuine and unaltered. It does **not** prove that the person holding the card is its subject, that the card is current, or that the card is physical rather than a printout or a screen. `<fayda-capture>` checks neither the person nor the document's authenticity; for the person, add the [face liveness check](#face-liveness-check-fayda-liveness). See [what a signature does and does not prove](https://github.com/OWNER/fayda-verify#what-this-does-and-does-not-prove).

## Three ways to use it

**The promise** opens a full-screen dialog and resolves with the capture once the user taps Done on the success screen, or with `null` if they leave without capturing. Pass an `AbortSignal` to close it from your code.

```js
const shot = await captureFaydaCard({ lang: 'am', requireValidSignature: true, signal });
```

**The element** embeds the camera in your page.

```js
import '@fayda-verify/capture/define'; // registers <fayda-capture>
```

```html
<fayda-capture lang="am" style="max-width: 420px"></fayda-capture>
<script type="module">
  document.querySelector('fayda-capture').addEventListener('fayda-capture', (e) => upload(e.detail.image));
</script>
```

**Without a bundler**, copy `dist/standalone/fayda-capture.js` from the package to your site. It is a single file that registers the element and exports everything else.

```html
<script type="module" src="/vendor/fayda-capture.js"></script>
<fayda-capture autostart></fayda-capture>
```

## What you get

The `fayda-capture` event's `detail`, and the value `captureFaydaCard` resolves with:

| Field | |
|---|---|
| `image` | JPEG of the camera frame (or the uploaded file, unchanged) |
| `width`, `height` | Size of `image` |
| `source` | `'camera'` or `'upload'` |
| `payloadBytes` | The QR content exactly as stored in the symbol. Prefer it for server verification |
| `payload` | `payloadBytes` as UTF-8 text |
| `result` | `FaydaResult` from the on-device check: advisory only |
| `qr` | The QR code's four corners in `image` pixels |
| `capturedAt` | Milliseconds since the Unix epoch |

All of it is personal data. The component keeps none of it after handing it over, and frames are never sent anywhere.

## Options

Set as properties on the element (or with `el.configure({...})`), or pass to `captureFaydaCard`.

| Option | Attribute | Default | |
|---|---|---|---|
| `lang` | `lang` | nearest `lang`, else English | `'en'` or `'am'` (Amharic) |
| `requireValidSignature` | `require-valid-signature` | `false` | Refuse a card whose signature does not verify on the device. Otherwise it is captured and the review step says it could not be verified |
| `review` | `no-review` turns it off | `true` | Show "Retake / Use photo" before delivering |
| `allowUpload` | `no-upload` turns it off | `true` | Offer uploading a photo as a fallback |
| `facing` | `facing` | `'environment'` | Preferred camera; the user can switch when there are several |
| `crop` | `crop` | `'frame'` | `'visible'` delivers only the part that was on screen |
| `verifyOptions` | | bundled NIDP keys | Passed to `verifyFaydaAsync`, for example `{ publicKeys }` |
| `holdMs` | | `600` | How long the QR code must stay readable and still |
| `jpegQuality` | | `0.92` | JPEG quality of the captured frame |
| `resolution` | | `1920` | Ideal long edge of the camera stream |
| `haptics` | | `true` | Short vibration on capture, where supported |
| `theme` | `theme` (mode only) | follows the system | Colours, radii and font: see [Theming](#theming) |
| `strings` | | | Replace any UI text: `{ introTitle: '…', hints: { 'move-closer': ['Move closer', '…'] } }` |
| `wasmUrl`, `workerUrl` | | embedded | Serve the decoder and its worker from your own URLs (see below) |
| | `autostart` | off | Open the camera immediately instead of showing the start screen |
| | `closable` | off | Show a close button; Escape cancels |

Methods: `start()`, `stop()`, `cancel()`, `retake()`, `confirm()`, `captureFromFile(blob)`, `setTorch(on)`, `switchCamera()`, `refreshTheme()`. Read-only: `state`, `hint`, `error`, `torchAvailable`, `decoderMode`.

Events, all bubbling and composed:

| Event | `detail` |
|---|---|
| `fayda-capture` | the capture, as above (fired on "Use Photo") |
| `fayda-done` | none. The user tapped Done on the success screen; the element returns to its start |
| `fayda-cancel` | |
| `fayda-error` | `{ code, message }`, for example `CAMERA_DENIED`, `INSECURE_CONTEXT`, `NO_QR_IN_PHOTO`, `ENGINE_FAILED` |
| `fayda-state` | `{ state }`: `idle`, `starting`, `scanning`, `processing`, `review`, `done`, `error` |
| `fayda-hint` | `{ hint }`: the guidance on screen, for analytics |

## Theming

The layout is one white screen, top to bottom:
- a navigation bar with a back button (when `closable`) and a centred title;
- a thin step progress bar that advances as the user starts the camera, holds still and confirms;
- a left-aligned description that carries the live guidance;
- the camera in a rounded box with blue corner brackets (a sample card before the camera starts);
- a row of round controls: upload a photo, the shutter and the light.

The shutter starts the camera. While scanning it captures by itself, and a ring around it fills as the user holds still; on review it becomes "retake". A detected Fayda QR code is tinted blue. After a capture, a short "verifying" haze precedes the review, and "Use Photo" leads to a success screen with a shield and a full-width "Done" button. On wide containers the same column is centred. Dark mode is built in and follows the user's setting unless you choose one.

One colour is enough for a branded look. The shutter is derived from it, and text on it is chosen automatically, black or white, whichever contrasts more:

```js
el.theme = { accent: '#0a7c55' };                       // the element
await captureFaydaCard({ theme: { accent: '#0a7c55' } }); // the full-screen flow
```

The full set, all optional (light / dark defaults):

| `theme` member | CSS custom property | Default | Used for |
|---|---|---|---|
| `mode` | `theme="light"` attribute | `'auto'` | `'light'`, `'dark'` or `'auto'` (follows the system) |
| `accent` | `--fayda-accent` | `#4c0082` / `#9b6dff` | The full-width button, the loading spinner, the hold-still ring |
| `onAccent` | `--fayda-on-accent` | black or white by contrast | Text on `accent` |
| `shutter` | `--fayda-shutter` | near-black tinted with `accent` / `#f2f2f7` | The big round shutter |
| `onShutter` | `--fayda-on-shutter` | black or white by contrast | The symbol on the shutter |
| `background` | `--fayda-background` | `#ffffff` / `#000000` | The component |
| `surface` | `--fayda-surface` | `#e7e7e7` / `#1c1c1e` | The camera box before the camera starts, the small round buttons |
| `text` | `--fayda-text` | `#000000` / `#ffffff` | Titles and icons |
| `progress` | `--fayda-progress` | `text` | The filled part of the progress bar |
| `mutedText` | `--fayda-muted` | `#221f25` / light grey | The description |
| `border` | `--fayda-border` | `#cecece` / `#3a3a3c` | The empty part of the progress bar and of the hold-still ring |
| `success` | `--fayda-success` | `#18d266` | The success shield |
| `warning` | `--fayda-warning` | `#f5a524` | The shield when the signature could not be verified |
| `danger` | `--fayda-danger` | `#e5484d` | A refused QR code: description, brackets, outline |
| `highlight` | `--fayda-highlight` | `#3f7de8` | The blue tint on a detected Fayda QR code |
| `frame` | `--fayda-frame` | `#3f7de8` | The corner brackets |
| `card` | `--fayda-card` | blue-to-teal gradient | The sample card before the camera starts: a colour or a gradient (no images) |
| `dim` | `--fayda-dim` | `0.18` | Darkening of the camera picture outside the brackets, 0 to 1 |
| `dark` | `--fayda-dark-*` | | Any of the colours above (and `card`, `dim`), used instead in dark mode |
| `radius` | `--fayda-radius` | `16` | Corners of the component |
| `buttonRadius` | `--fayda-button-radius` | `10` | Corners of the full-width button; `999` for a capsule |
| `font` | `--fayda-font` | the system font | Font family, for example `"'Inter', 'Noto Sans Ethiopic', sans-serif"` |

Colours accept any CSS colour (`#0a7c55`, `rgb()`, `oklch()`, `color-mix()`, named, or `var(--your-brand)`). Everything else is derived, so it always matches: hover and pressed shades, the grey small print, the loading haze and the blue tint on the sample card. Text on the accent and the symbol on the shutter are black or white, whichever contrasts more, unless you set `onAccent` / `onShutter`.

**Different colours for dark mode.** Give them under `dark`; anything left out falls back to the shared value, then to the default:

```js
el.theme = { accent: '#4c0082', dark: { accent: '#c4a7ff', background: '#0b0613' } };
```

**Changing colours at any time.** Assigning `theme` again replaces the previous theme completely. A theme without `mode` follows the system again. Changes apply at once, including while the camera is running: the brackets, the hold-still ring and the tint drawn over a detected QR code switch on the next frame. The `theme` property validates every value before changing anything and throws a `ThemeError` that names the member, for example `theme.dark.accent is not a CSS colour`, so a bad value leaves the current theme in place.

**From your stylesheet.** The custom properties work on the element or any ancestor, so a site-wide theme switch needs no JavaScript. When `style`, `class`, `theme`, `data-theme`, `data-mode` or `data-color-scheme` changes on the element, on `<html>` or on `<body>`, the element recomputes the automatic text colours by itself. After a change it cannot see, for example a stylesheet swapped on an unrelated ancestor, call `el.refreshTheme()`.

```css
fayda-capture {
  --fayda-accent: #2563eb;
  --fayda-dark-accent: #8ab4ff;
  --fayda-radius: 20px;
  --fayda-button-radius: 999px;
}
html.brand-b fayda-capture { --fayda-accent: #0a7c55; } /* switching the class recolours it */
```

**Playground:** `npm run demo:capture` at the repository root opens a page with colour pickers, presets, every colour above, separate dark-mode colours, light/dark/auto, radius and font controls, phone and wide previews, and the matching JavaScript or CSS to copy.

Beyond colours: `slot="footer"` adds content at the bottom. Parts that can be styled with `::part()`: `nav`, `back-button`, `icon-button`, `progress`, `description`, `stage` (the camera box), `guide` (the brackets), `controls`, `round-button`, `shutter`, `button` and `primary-button`.

The element fills its width with a 3:4 box on phones and 4:3 on desktops; give it any other size with CSS. It respects `prefers-reduced-motion` and forced-colours mode, announces guidance to screen readers, and is keyboard operable.

The Amharic texts have not yet been reviewed by a native speaker. Have them checked before shipping to end users, and correct any through `strings`.

## Face liveness check: `<fayda-liveness>`

A face check that looks like the card capture: the same theme (`--fayda-*`, `theme`), navigation and progress bars, done screen, and English and Amharic texts. The user follows a few head movements in an order your server draws at random. An oval guide, arrows and a small head show what to do, and a ring fills as each movement goes. Frames go to your server, where fayda-verify's `LivenessGateway` has them judged by `@fayda-verify/liveness` (Node.js only) and keeps the verdict. With a card your server verified, it also compares the live face with the card's photo.

```js
import { checkFaydaLiveness } from '@fayda-verify/capture';

const outcome = await checkFaydaLiveness({ endpoint: '/kyc/liveness' }); // full screen; null if the user leaves
if (outcome?.passed) await fetch('/kyc/continue', { method: 'POST', body: JSON.stringify({ liveness: outcome.session }) });
```

Or `<fayda-liveness endpoint="/kyc/liveness">` (registered by `@fayda-verify/capture/define`), with the events `fayda-liveness`, `fayda-done`, `fayda-cancel`, `fayda-error`, `fayda-state` and `fayda-hint`. The outcome is advisory: your server acts on `gateway.take(outcome.session)`. Unlike `<fayda-capture>`, this element sends camera frames to your server (`endpoint`) while it checks. Setup, the server side and what it does and does not stop: [docs/liveness.md](../../docs/liveness.md).

## The whole identity check: `<fayda-kyc>`

Consent, the card scan, the face check and the decision, in one element in front of fayda-verify's `FaydaKyc`. It uses `<fayda-capture>` and `<fayda-liveness>` inside, in the same look. The server decides everything: which steps run, how many tries, and what each outcome leads to. The element reads that from the server and shows it, picking up an application where it was left after a reload.

```js
import { startFaydaKyc } from '@fayda-verify/capture';

const result = await startFaydaKyc({ endpoint: '/kyc', privacyUrl: '/privacy' }); // full screen
if (result?.status === 'approved') location.assign('/welcome'); // or 'review', 'rejected'; 'in-progress' if they left
```

Or `<fayda-kyc endpoint="/kyc">`, with the events `fayda-kyc` (the decision), `fayda-done`, `fayda-cancel`, `fayda-error` and `fayda-step`. Options: `lang`, `theme`, `strings` (English and Amharic built in), `headers`, `privacyUrl`, and `capture` and `liveness` for the steps inside. The result is advisory: your server acts on its own record. Server side and every option: [docs/kyc.md](../../docs/kyc.md).

## Requirements and deployment

- **HTTPS** (or `localhost`): browsers only offer the camera to secure pages. Elsewhere the component explains this and offers uploading.
- **A modern browser**: custom elements, `getUserMedia` and WebAssembly. Decoding runs in a Web Worker with `OffscreenCanvas`, and falls back to the main thread where that is missing.
- **Content-Security-Policy**: the decoder needs `script-src 'wasm-unsafe-eval'`, and the review preview needs `img-src blob:`. The worker is created from a `blob:` URL. If your policy forbids `worker-src blob:`, the component decodes on the main thread instead. To keep a worker, host `dist/standalone/fayda-capture.worker.js` and set `workerUrl`.
- **Size**: the WebAssembly decoder (924 kB, about 400 kB compressed) is embedded and loaded only when the camera starts, never at page load. The single-file build is 1.4 MB, or about 580 kB gzipped. To serve the decoder as a separately cached file, host `zxing-wasm/dist/reader/zxing_reader.wasm` and set `wasmUrl`.
- **Integrity**: before use, the decoder's SHA-256 is checked against the value zxing-wasm publishes for the bundled version. A decoder from `wasmUrl` that does not match is refused.

## Privacy

`<fayda-capture>` analyses frames in memory on the device. It sends nothing anywhere, writes nothing to storage, and logs nothing. (`<fayda-liveness>` sends frames to your server while it checks, and keeps none.) The camera is released as soon as a photo is taken, when the page is hidden, and when the element is removed. The captured image and the card data exist only in the `fayda-capture` event you receive.

## Tests

Unit tests cover the capture rule, the geometry and the strings (`npm test`). An end-to-end suite (`npm run test:e2e` at the repository root) drives headless Chrome with a fake camera playing synthetic footage. It checks that a photo is taken only once a Fayda QR code is decoded, and that every captured image decodes again in the Node scanner. It also checks that other QR codes, the card's front, empty pictures, codes outside the visible area and tampered cards are never captured. It covers the worker fallback, a strict CSP, the decoder integrity check, a refused camera and the upload path, and it asserts that no request leaves the page's origin. A second suite drives `<fayda-liveness>` against a scripted server. It checks the frames it sends, what it shows for each answer, the done screens, server and camera failures, retry and `checkFaydaLiveness()`. A third suite drives `<fayda-kyc>` and `startFaydaKyc()` against a real `FaydaKyc`, under a strict Content-Security-Policy. It covers the decisions, a card or face check to do again, resuming after a reload, leaving and a busy server. The suites have run only in Chrome so far, not in Safari or Firefox and not on real phones.

Apache-2.0. Includes zxing-cpp (Apache-2.0) through zxing-wasm (MIT).
