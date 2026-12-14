# Face liveness check

A signature check proves a Fayda card's data is genuine. It does not prove the person presenting it is the card's subject. The face liveness check covers that gap. It asks the person for a few head movements, in an order drawn at random, and decides from the camera frames whether a live person is there. When your server holds the photo of a card it verified, it also decides whether this is that person.

Everything runs in Node.js: there is no Python, no native face library, and no cloud service. It has three parts:

```
<fayda-liveness>             LivenessGateway                 @fayda-verify/liveness
@fayda-verify/capture   ──▶  fayda-verify, your server  ──▶  the engine, same process
camera, instructions         sessions, owners, card face,     finds and compares faces,
                             the verdict                      draws the movements, decides
```

- **`<fayda-liveness>`** (browser) shows the camera and tells the user what to do. It never judges a frame itself, and everything it reports is advisory. It looks like `<fayda-capture>`: the same theme (`--fayda-*`), navigation bar, progress bar, done screen, and English and Amharic texts.
- **`LivenessGateway`** (`fayda-verify`) is the only thing the browser talks to. It gives the browser only what the screen needs, supplies the card face from your side, and keeps the verdict for you.
- **`@fayda-verify/liveness`** is the engine. It finds faces with YuNet and compares them with SFace, two small ONNX models it ships. A built-in ONNX runtime runs them with WebAssembly SIMD kernels in worker threads, so the server's event loop never waits on a model.

```sh
npm install fayda-verify @fayda-verify/liveness   # server
npm install @fayda-verify/capture                 # browser
```

## In the browser

```js
import { checkFaydaLiveness } from '@fayda-verify/capture';

const outcome = await checkFaydaLiveness({ endpoint: '/kyc/liveness', lang: 'am' });
if (outcome?.passed) await fetch('/kyc/continue', { method: 'POST', body: JSON.stringify({ liveness: outcome.session }) });
```

Or embed the element:

```html
<fayda-liveness endpoint="/kyc/liveness" lang="am"></fayda-liveness>
<script type="module">
  import '@fayda-verify/capture/define'; // registers <fayda-capture>, <fayda-liveness> and <fayda-kyc>
  const el = document.querySelector('fayda-liveness');
  el.headers = { 'x-csrf-token': csrfToken };  // added to every call
  el.addEventListener('fayda-liveness', (e) => submit(e.detail.session));
</script>
```

| Option | Default | |
|---|---|---|
| `endpoint` | `/fayda/liveness` | Where the gateway is mounted; `start`, `frame` and `finish` are POSTed below it. Use your own origin. |
| `lang`, `strings`, `theme` | | As for `<fayda-capture>`. |
| `headers` | | Extra request headers, e.g. a CSRF token. |
| `frameSize` | `480` | Long edge of the frames sent (240 to 960). |
| `jpegQuality` | `0.72` | |
| `haptics` | `true` | A short vibration as each movement is done. |
| `showOutcome` | `true` | With `false` (attribute `no-outcome`), the done screen only says the check is complete and offers Continue; your page shows what your server decided. Use it when a person reviews what the checks could not settle, or when the result is not the user's to see. |
| `closable`, `autostart` | | As for `<fayda-capture>`. `checkFaydaLiveness` sets both. |

Events: `fayda-liveness` fires when the check ends; its detail is `{ session, passed, live, match, reason }`. `fayda-done` fires when the user taps Continue after a check that passed. The element also fires `fayda-cancel`, `fayda-error` (camera or server: `SERVER_UNAVAILABLE`, `SESSION_LOST`, or a camera code), `fayda-state` and `fayda-hint`.

Each frame is cut to the part of the camera picture shown in the box, scaled to at most `frameSize` pixels and sent as a JPEG. That is about 30 kB, at up to 9 frames a second, one request at a time. The engine measures exactly what the user sees.

## On your server

```js
import express from 'express';
import { LivenessGateway } from 'fayda-verify';
import { faydaExpress, faydaLivenessExpress } from 'fayda-verify/express';

const liveness = new LivenessGateway({
  owner: (req) => req.session.id, // a check belongs to the user who started it
});
await liveness.warmUp(); // loads the engine and its models now (about a second), not at the first check

// 1. The card: verify it, and keep its face for this user's checks (in memory, 10 minutes).
app.post('/kyc/card', faydaExpress({ includeFace: true }), (req, res) => {
  const ok = req.fayda.signature.signatureValid && liveness.attachCard(req.session.id, req.fayda);
  res.status(ok ? 200 : 422).json({ ok });
});

// 2. The browser's check.
app.use('/kyc/liveness', faydaLivenessExpress(liveness));

// 3. Act on the server's verdict, never on what the page says.
app.post('/kyc/continue', express.json(), (req, res) => {
  const verdict = liveness.take(req.body.liveness, req.session.id); // once; null if unknown or not this user's
  if (!verdict?.passed) return res.status(403).end();
  // verdict.live, verdict.match ({ level, score, reliable }), verdict.challenges, verdict.failedChecks …
  res.json({ next: 'done' });
});
```

Fastify and Next.js:

```js
await app.register(faydaLivenessFastify, { gateway: liveness, prefix: '/kyc/liveness' }); // fayda-verify/fastify

// app/kyc/liveness/[step]/route.ts                                                    // fayda-verify/next
export const runtime = 'nodejs';
export const POST = faydaLivenessRoute(liveness);
```

In Next.js, also list the server packages in `serverExternalPackages` in `next.config`: `['fayda-verify', '@fayda-verify/core', '@fayda-verify/scan', '@fayda-verify/liveness']`. The engine reads its models from disk and runs worker threads, so it must not be bundled. Keep the gateway on `globalThis`, as [docs/kyc.md](kyc.md#other-frameworks) shows for `FaydaKyc`.

`onVerdict(verdict, req)` is called once per finished check, before the browser hears the result. Use it instead of `take()` to write the verdict into your own session. `onStart({ session, owner, cardSupplied }, req)` is called when a check starts, before the browser hears its session id, so every attempt can be on your record from its first moment, including the ones never finished. `liveness.close()` stops the engine's worker threads.

### Recording every attempt, and reviewing a mismatch

In a regulated flow you usually want two things:

- every attempt on the record, each with its own session;
- an applicant whose face did not match never told so: the case goes to a person instead.

Use the two hooks and a hidden outcome:

```js
const liveness = new LivenessGateway({
  owner: (req) => req.session.applicationId,
  onStart: ({ session }, req) => db.faceAttempts.insert({ application: req.session.applicationId, session, startedAt: new Date() }),
  onVerdict: async (v, req) => {
    await db.faceAttempts.update({ session: v.session }, { passed: v.passed, live: v.live, match: v.match, reason: v.reason, finishedAt: new Date() });
    if (v.live && v.match?.level === 'none') await db.applications.update(req.session.applicationId, { status: 'review', code: 'FACE_MISMATCH' });
    else if (v.passed) await db.applications.update(req.session.applicationId, { status: 'approved' });
  },
});
```

```js
await checkFaydaLiveness({ endpoint: '/kyc/liveness', showOutcome: false }); // ends on "Face check complete"
const status = await (await fetch('/kyc/status')).json();                  // what your server decided
```

Both hooks run before the browser is answered, so the record exists before the person sees anything. `showOutcome: false` only changes what the page shows. To keep the result from the browser altogether, give the gateway `revealOutcome: false`: `finish` then answers with `passed`, `live`, `match` and `reason` all null, and the element ends on the neutral screen by itself.

To have all of this (the card, the face check, the records, the decision) done for you behind one mount point, use `FaydaKyc`: [docs/kyc.md](kyc.md).

### The verdict

- **`passed`**: the person is live, and when a card face was given, the faces match at the strict threshold (0.1% false matches on the LFW experiment). Act on this.
- **`live`**: every liveness check passed.
- **`match`**: `{ level: 'strong' | 'weak' | 'none', score, reliable }`, or null when no comparison was made. `weak` meets only the 1% threshold and does not pass. `reliable: false` means the card's QR photo is too degraded to decide.
- **`reason`**: `CHALLENGE_TIMEOUT`, `NO_RETURN`, `WRONG_MOVE`, `NO_BASELINE`, `SESSION_TIMEOUT`, `NO_FACE_IN_CARD` or `NOT_CONFIRMED`.
- **`failedChecks`**: the engine's checks that failed (`completed`, `order`, `reaction`, `continuity`, `depth`, `frames`, `same_person`). This is for you, not the user.

### Options

- **Gateway:**
  - `cardFace(req)` supplies the face per request instead of `attachCard`.
  - `requireCard: true` refuses to start a check without a card face (409).
  - `revealOutcome: false` keeps the result on the server (see above).
  - Limits: `maxFrameBytes` (600 KiB), `maxFrames` (3000), `maxSessions` (1000), `sessionTtlMs` (2 min idle), `resultTtlMs` (10 min). One frame per check at a time: a frame sent while another is with the engine gets 429 `FRAME_IN_PROGRESS` (`<fayda-liveness>` sends one at a time).
- **Engine,** through `engineOptions`:
  - `challenges`: movements per check, 1 to 8 (default 3). Four makes a lucky replay rarer.
  - `pool`: the movements to draw from (default turn left, turn right, closer).
  - `threads`: worker threads (default half the cores, 1 to 4, about 60 MB each).
  - `detectSize`: frames above this long edge are scaled down first (default 480).

## What the browser is told, and what it is not

The gateway rebuilds every answer from a fixed list of fields. These are the state, the step and total, a hint code, the current movement, its progress and its time left. At the end the browser gets `passed`, `live`, the match level and a reason. It never learns:

- the engine's session ids,
- the movements still to come,
- the face boxes, poses or timings,
- the match score,
- which check caught a cheat. Reasons are limited to the ones an honest user can act on (too slow, wrong movement, not looking at the camera); anything else is `NOT_CONFIRMED`.

The card face comes from your server, never from the browser, so a user cannot choose whose face they are compared with. With `owner`, a check started by one user cannot be fed frames, finished or taken by another. That stops someone passing on their own account and replaying the session id into yours.

## What it stops, and what it does not

It stops:

- a photo or a screen held up to the camera,
- a recording played back: the order is drawn per check from a cryptographic source and revealed one step at a time,
- a printed photo bent or turned like a page: it moves like a flat thing, not a head,
- someone else taking over after the first movement: the same face must be seen throughout,
- answers faster than a person can react.

The rules were checked with 4,000 simulated people, each with jittery landmarks, uneven frame times, slow reading, timid or mixed-up movements and a face lost on big turns:

- An honest person was confirmed live 99.7% of the time.
- A recording that loops through every movement got through 0.7% of the time. It succeeds only when the random order happens to follow the loop's own order. Limit retries, or set `challenges: 4`.

It does **not** stop a real-time deepfake injected as a virtual camera, a good 3D mask, or a real person coerced into it. It has been tested in headless Chrome with synthetic footage and real-face photos (LFW), not yet with real phones and webcams at scale. Measure your own false rejections before relying on it, and keep a human review path.

## The engine

`@fayda-verify/liveness` exports `LivenessEngine`, which the gateway creates for you. To use it directly, or share one engine between several gateways, pass it as `engine`:

```js
import { LivenessEngine } from '@fayda-verify/liveness';
const engine = new LivenessEngine({ challenges: 4, threads: 2 });
const liveness = new LivenessGateway({ engine, owner: (req) => req.session.id });
```

How it works:

- **The models.** YuNet finds faces and five landmarks. SFace turns an aligned face into a 128-number embedding. Both are from the [OpenCV Zoo](https://github.com/opencv/opencv_zoo) and are unmodified: YuNet is MIT-licensed and SFace is Apache-2.0, so commercial use is fine. Files, hashes and credits are in `packages/liveness/models/README.md`.
- **The runtime.** It reads the ONNX files directly. The arithmetic is in `csrc/kernels.c`, built to a 14 kB WebAssembly module (`wasm/kernels.wasm`, committed). Rebuilding it needs clang with the wasm32 target (`npm run build:wasm`); installing never does. The outputs match ONNX Runtime to 1 part in 10,000 or better, which a test checks.
- **The cost,** on a modest 8-core laptop:

  | | Time |
  |---|---|
  | Each frame (decode and detection) | about 50–80 ms |
  | Each embedding (about 6 per check) | about 160 ms |
  | A check | 5–10 s |

  Each worker thread handles several checks at once.
- **The thresholds.** Card matching uses SFace thresholds measured on LFW. They are set per QR photo condition, read from the photo's WebP compression.

The engine's answers follow a small protocol. Any engine object with these methods can replace it (`engine: yourEngine`), or a remote service can speak the protocol over HTTP (`engine: 'http://…'`, with `engineKey`).

| Method / route | Takes | Gives |
|---|---|---|
| `card(face)` / `POST /api/live/card` | the card's face, image bytes | `{ card: id \| null }` (null: no face found) |
| `start(card)` / `POST /api/live/start` | `{ card?: id }` | `{ session, state, step, total, hint, … }` |
| `frame(session, jpeg)` / `POST /api/live/frame` (header `x-live-session`) | a JPEG | `{ state, step, total, hint, challenge: { id }, progress, remaining_ms, reason }` |
| `finish(session)` / `POST /api/live/finish` | `{ session }` | `{ live, checks: [{ id, ok, detail }], challenges, duration_ms, card_match?: { level, score, reliable } }` |

Engine errors carry a `code`: `NO_SESSION`, `NO_CARD`, `BAD_FRAME` or `BAD_IMAGE`.

## Privacy

Camera frames and the card's face are biometric data.

- Frames are decoded in memory, measured, and dropped. A session keeps only numbers (head poses, timings) and face embeddings, for 3 minutes at most.
- An attached card face is held as image bytes for at most `cardTtlMs`. The engine keeps only its embedding, for 10 minutes at most.
- Nothing is written to disk, logged or sent anywhere.

Ask for consent before the check. Do not store frames, and do not keep the verdict longer than your process needs it.

## Deployment

- State is in memory. Run one long-lived process, or route each user to the same one. This does not suit serverless functions.
- Memory: about 60 MB per engine worker thread.
- The camera needs HTTPS (or `localhost`).
- The element needs nothing beyond `connect-src 'self'` (for `endpoint`) and the camera permission. It does not load the QR decoder.
- Node.js 22.12 or newer: `@fayda-verify/liveness` is an ES module, and the CommonJS build of `fayda-verify` loads it with `require`.
