# The identity check in one object: `FaydaKyc` and `<fayda-kyc>`

One object on your server and one element in your page give you a complete identity check:

1. The applicant consents, and gives their FAN if you ask for it.
2. They scan their Fayda card. Your server verifies its signature, and checks the FAN, the sex and the age you require.
3. A face liveness check compares their live face with the photo in the card's QR code.
4. Your server records every attempt and decides: approved, review (a person decides) or rejected.

```
browser  <fayda-kyc> ──▶ consent ──▶ <fayda-capture> ──▶ <fayda-liveness> ──▶ decision
                              │              │                   │
server   FaydaKyc ────── application ── card verified ──── face compared ──── onDecision
```

Each step can be turned off. What happens on each outcome is an option: for example, whether a face that does not match goes to review, is rejected, or gets another try. Every decision is made on the server. The page only shows what the server says.

- [Quick start](#quick-start)
- [Configuration](#configuration)
- [Decisions](#decisions)
- [Acting on the result](#acting-on-the-result)
- [Evidence for reviewers](#evidence-for-reviewers)
- [The page](#the-page)
- [Your own user interface, or a mobile app](#your-own-user-interface-or-a-mobile-app)
- [Security](#security)
- [Privacy](#privacy)

## Quick start

```sh
npm install fayda-verify @fayda-verify/liveness @fayda-verify/capture
```

**Server** (Express):

```js
import { FaydaKyc } from 'fayda-verify';
import { faydaKycExpress } from 'fayda-verify/express';

const kyc = new FaydaKyc({
  card: { minAge: 18 },
  onDecision: (application) => db.applications.save(application), // approved, review or rejected
});
await kyc.warmUp(); // load the face models now, not at the first check

app.use('/kyc', faydaKycExpress(kyc));
```

**Page:**

```js
import { startFaydaKyc } from '@fayda-verify/capture';

const result = await startFaydaKyc({ endpoint: '/kyc' }); // full screen; resolves when the user is done
if (result?.status === 'approved') location.assign('/welcome');
```

That is the whole integration. The application follows the applicant's browser through an `HttpOnly` cookie. A reload, or coming back later, picks it up where it was left.

### Other frameworks

```js
// Fastify
import { faydaKycFastify } from 'fayda-verify/fastify';
await app.register(faydaKycFastify, { kyc, prefix: '/kyc' });

// Next.js App Router: app/kyc/[...fayda]/route.ts
import { faydaKycRoute } from 'fayda-verify/next';
import { kyc } from '@/lib/kyc'; // one FaydaKyc for the process (see below)
export const runtime = 'nodejs';
export const { GET, POST } = faydaKycRoute(kyc);

// Any server built on web-standard Request and Response, on Node.js (Hono, for example)
app.all('/kyc/*', (c) => kyc.fetch(c.req.raw));
```

In Next.js, have Node.js load the server packages instead of bundling them. The face engine reads its models from disk and runs worker threads. Bundled, `next build` fails with `Can't resolve '../../models/'`:

```js
// next.config.ts
const nextConfig = {
  serverExternalPackages: ['fayda-verify', '@fayda-verify/core', '@fayda-verify/scan', '@fayda-verify/liveness'],
};
```

`FaydaKyc` keeps the open face checks in memory, so create **one per process** and run a long-lived process. In Next.js, keep it on `globalThis` so that hot reloads don't create a second one:

```js
// lib/kyc.ts
import { FaydaKyc } from 'fayda-verify';
export const kyc = (globalThis.__kyc ??= new FaydaKyc({ /* … */ }));
```

The routes are found by the end of the URL path (`…/application`, `…/liveness/frame`), so any mount point works, as long as it is the page's `endpoint`.

## Configuration

Every option has a safe default. An unknown option is an error, so a typo such as `onMissmatch` fails at startup instead of quietly falling back to a default.

### Steps

| You want | Options |
|---|---|
| Card and face, the face compared with the card (default) | `{}` |
| Card only | `{ liveness: false }` |
| Face only, without a card: for example, to re-confirm a returning user | `{ card: false }` |
| Card and face, without comparing them | `{ faceMatch: false }` |
| No consent screen (you collect consent yourself) | `{ consent: false }` |

### The card: `card: { … }`

| Option | Default | |
|---|---|---|
| `askFan` | `false` | Ask for the FAN before the scan, and accept only a card with that FAN |
| `expect(req)` | none | What you already know, e.g. `(req) => ({ fan: req.user.fan, gender: 'F' })`. The card must agree. A FAN given here wins over a typed one. |
| `minAge` | none | Minimum age, from the card's date of birth. Under it: rejected. |
| `onUnknownAge` | `'review'` | With `minAge`, when the date of birth is unreadable: `'review'`, `'reject'` or `'accept'` |
| `maxAttempts` | `5` | Card photos per application |
| `onAttemptsExhausted` | `'reject'` | When every photo failed: `'reject'` or `'review'` |
| `maxFileSize` | 10 MiB | Largest photo |
| `allowPdf` | `false` | Also accept the eFayda PDF (install `pdfjs-dist`) |
| `allowPayload` | `false` | Accept the QR code's text instead of a photo |
| `verify` | bundled keys | Trusted keys and accepted versions, as for `FaydaVerifier` |
| `verifier` | none | A `FaydaVerifier` of your own. With face match on, give it `includeFace: true`. |

### The face check: `liveness: { … }`

| Option | Default | |
|---|---|---|
| `maxAttempts` | `3` | Face checks per application |
| `onAttemptsExhausted` | `'review'` | When every check failed: `'review'` or `'reject'` |
| `engine` | `@fayda-verify/liveness`, in this process | Or the URL of a remote engine, or an engine object (see [docs/liveness.md](liveness.md)) |
| `engineOptions`, `engineKey` | | As for `LivenessGateway` |
| `limits` | | `maxFrameBytes`, `maxFrames`, `maxSessions`, `sessionTtlMs`, `timeoutMs` |

### The comparison with the card: `faceMatch: { … }`

| Option | Default | When |
|---|---|---|
| `onMismatch` | `'review'` | Live, but not the face on the card: `'review'`, `'reject'` or `'retry'` |
| `onWeakMatch` | `'review'` | Live, and only a weak match: `'review'`, `'accept'`, `'retry'` or `'reject'` |
| `onUnusablePhoto` | `'review'` | The card's photo is missing, too small or too degraded to compare: `'review'`, `'accept'` or `'reject'` |

With `'retry'`, the attempt counts, and the applicant is told only that the check did not complete, never that the face did not match. Once the attempts are used up, `liveness.onAttemptsExhausted` applies. The decision then reads `LIVENESS_ATTEMPTS`, as for any check that failed. The mismatch is in `flags` and in each attempt's result, for the reviewer. The default, `'review'`, gives away the least: `'retry'` still lets an applicant see whether a check counted as live.

### Who the applicant is, and the rest

| Option | Default | |
|---|---|---|
| `owner(req)` | built-in cookie | Your user, e.g. `(req) => req.user?.id`. Without a user, requests get 401. Use it whenever applicants are signed in. |
| `cookie` | `{ path: '/', secure: 'auto' }` | The built-in cookie. `secure: 'auto'` sets `Secure` on HTTPS requests, including those a proxy forwards with `X-Forwarded-Proto: https`. If your proxy doesn't send that header, use `secure: true`. The name is `__Host-fayda_kyc` when the cookie is `Secure` with path `/`, else `fayda_kyc`, unless you set `name`. |
| `store` | in memory | Where applications are kept (see [below](#keeping-applications-in-your-database)) |
| `ttlMs` | 24 hours | How long the memory store keeps an application, and the cookie lives |
| `maxApplicationsPerOwner` | `3` | Applications one owner may start within `ttlMs`. With the built-in cookie, every application gets a new cookie, so this matters with `owner()`. The next row and a rate limit cover cookie mode. |
| `maxApplicationsPerCard` | `3` | Applications one card (FAN) may be verified on within `ttlMs`. Beyond it: rejected (`CARD_LIMIT`). A card already on another owner's application, or on one in review or rejected, can only go to review (`CARD_REUSED`): trying one card again and again never ends in an automatic approval. |
| `revealReasons` | `false` | Tell the applicant why their application went to review or was rejected, e.g. `FACE_MISMATCH` |
| `csrf` | `true` | Refuse requests from other sites (see [Security](#security)) |
| `allowedOrigins` | none | Pages on other origins that may call, e.g. `['https://app.example.com']`. You also set up CORS for them. |
| `maxConcurrentScans` | `4` | Card photos decoded at once. Beyond that: 503, and the page retries by itself. |
| `faceTtlMs` | 30 minutes | How long the card's face is held for the face check. After that, the card is asked for again. |
| `onDecision(application, req)` | | Each decision, by the checks (with the request) or by a reviewer (`req` is null) |
| `onEvent(event, application)` | | Every event of every application, for an audit log |
| `evidence` | `false` | Keep the card photos, the card's QR photo and each face check as a video, for reviewers. `true`, or `{ cardPhotos, cardFace, faceVideo, maxFramesPerCheck, store }` (see [Evidence for reviewers](#evidence-for-reviewers)). |

A few setups:

```js
// Signed-in users, a strict policy: no second chances on the face.
new FaydaKyc({ owner: (req) => req.user?.id, card: { minAge: 18, expect: (req) => ({ fan: req.user.fan }) }, faceMatch: { onMismatch: 'reject', onWeakMatch: 'reject' } });

// Onboarding before there is an account; reviewers settle what the checks cannot (the defaults).
new FaydaKyc({ card: { askFan: true, minAge: 18 }, onDecision: notifyReviewers });

// A returning user confirms it is still them: face only, liveness without a card.
new FaydaKyc({ owner: (req) => req.user?.id, card: false, liveness: { maxAttempts: 2, onAttemptsExhausted: 'reject' } });
```

## Decisions

| Outcome | When (with the defaults) |
|---|---|
| **Approved** | Card verified, its FAN, sex and age as required, live, and a strong match with the card's photo |
| **Review** | The face did not match, or matched only weakly; the card's photo was unusable, or too degraded for the comparison to be trusted; the date of birth was unreadable (with `minAge`); the card is on another application (`CARD_REUSED`); 3 face checks did not pass liveness, or were left unfinished |
| **Rejected** | The card shows the applicant is under `minAge`; 5 card photos failed; or the card was verified on too many applications (`CARD_LIMIT`) |

A card photo that was not accepted gets guidance the applicant can act on (`CARD_UNREADABLE`, `NOT_FAYDA`, `CARD_NOT_GENUINE`, `CARD_EXPIRED`, `FAN_MISMATCH`, `GENDER_MISMATCH`) and another try. Once a card has verified, an application accepts only that card again (`FAN_MISMATCH` for any other). A face check that was not live gets guidance too (movements missed, not straight on…). A face that does not match is never announced: the applicant reads only that their application is being reviewed.

## Acting on the result

Act on the server's record, never on what the page reports.

```js
const kyc = new FaydaKyc({
  onDecision: async (application, req) => {
    await db.applications.save(application);
    if (application.status === 'approved') await openAccount(application.person); // name, sex, date of birth, FAN, from the card
    if (application.status === 'review') await notifyReviewers(application.id);
  },
});

// Gate your own routes on it.
app.post('/account/open', async (req, res) => {
  const application = await kyc.applicationFor(req); // the requester's latest, or null
  if (application?.status !== 'approved') return res.status(403).end();
  // …
});

// A reviewer's decision (from your back office, behind your own authentication).
await kyc.review(id, { status: 'approved', note: 'Checked against the branch photo.', reviewer: 'abebe' });
await kyc.list({ status: 'review' }); // the queue
```

### The application

Plain JSON, ready for your database:

```js
{
  id: 'kyc_…',                // random; also known to the applicant's page
  owner: 'u:42',              // 'u:' + your owner(), or 'c:' + a hash of the cookie
  createdAt, updatedAt,
  status: 'review',           // in-progress | approved | review | rejected
  step: 'done',               // card | liveness | done
  steps: ['card', 'liveness'],
  consentAt: '2026-12-14T09:30:00.000Z',
  expected: { fan: '…', gender: null },
  person: { fullName, gender, dateOfBirth, fan },   // from the verified card
  card: { attempts: [{ n, at, ok, code, keyLabel }], lastError, verifiedAt, photoUsable },
  liveness: { attempts: [{ n, session, cardAttempt, startedAt, finishedAt, result, live, match: { level, score, reliable }, reason, failedChecks, challenges, durationMs }], lastError },
  flags: [],                  // things a reviewer should look at, although the checks passed
  decision: { status, code: 'FACE_MISMATCH', at, by: 'system', reviewer: null, note: null },
  events: [{ at, type: 'liveness.started', attempt: 1, session: '…' }, …],
}
```

Every face check has its own `session`, recorded when it starts, so a check that is never finished is on the record too. `cardAttempt` is the card scan it was compared with: a check counts only for that card. One check is open at a time. Starting another abandons the last (`result: 'abandoned'`, and it counts). A check left open is closed after 15 minutes. An application whose checks are all used up is then decided (`liveness.onAttemptsExhausted`), never left waiting.

### Keeping applications in your database

The default store keeps applications in memory for `ttlMs`. Give a store of your own to keep them:

```js
const store = {
  get: (id) => db.kyc.findOne({ id }),
  save: (application) => db.kyc.upsert({ id: application.id }, application),
  byOwner: (owner) => db.kyc.find({ owner }).sort({ createdAt: -1 }),
  list: () => db.kyc.find().sort({ createdAt: -1 }), // optional: for kyc.list()
};
new FaydaKyc({ store });
```

Return copies, not live objects. Requests on one application are serialised within the process, but not across processes: run one.

## Evidence for reviewers

A reviewer deciding a face that did not match needs to see the face. With `evidence` on, `FaydaKyc` keeps what the checks looked at:

| Kept | Id | What it is |
|---|---|---|
| Each card photo | `card-<n>-photo` | The photo as sent, re-encoded as JPEG: upright, at most 1600 px, without metadata (no EXIF, no GPS position). Not for a PDF or QR text. |
| The card's QR photo | `card-<n>-face` | The photo in the verified card's QR code, as JPEG: what the live face was compared with |
| Each face check, as a video | `face-<n>-<frame>` | Every frame the server judged (JPEG), with `offsetMs` since the check started and `view`: what the check was asking for then (`state`, `challenge` such as `turn_left`, `step`, `hint`) |

```js
const kyc = new FaydaKyc({ evidence: true }); // or { cardPhotos, cardFace, faceVideo, maxFramesPerCheck: 600, store }

await kyc.evidence(applicationId);              // [{ id, kind, attempt, session, index, offsetMs, view, at, size }]: no bytes
await kyc.evidenceItem(applicationId, 'face-1-0012'); // { …, contentType: 'image/jpeg', bytes }, or null
await kyc.forgetEvidence(applicationId);        // when your retention period is over
```

A face check's frames are its video: show them in order, each for the gap to the next `offsetMs`. The application's `liveness.attempts[n].session` matches each frame's `session`, and `cardAttempt` names the `card-<n>-face` that check was compared with.

These are functions, not routes. Nothing of the evidence ever reaches the applicant's routes. Serve it to your reviewers yourself, behind their authentication:

```js
// Express, behind your back office's login
app.get('/desk/evidence/:id/:item', requireReviewer, async (req, res) => {
  const e = await kyc.evidenceItem(req.params.id, req.params.item);
  if (!e) return res.sendStatus(404);
  res.set({ 'content-type': e.contentType, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' }).send(Buffer.from(e.bytes));
});
```

- **Where it is kept:** the default store keeps evidence in memory for `ttlMs`, at most 512 MiB in all. When full, it drops the evidence of the application recorded longest ago, never that of the application being recorded. To keep it in object storage or a database, give `evidence.store` with `put(item)`, `list(applicationId)` (without bytes), `get(applicationId, id)` and `delete(applicationId)`.
- **It never slows the check:** frames are written without making the face check wait, and a store that fails loses those frames, not the check. A card photo that cannot be kept leaves an `evidence.not_kept` event on the application.
- **What is not kept:** a frame the check refused (another user's, sent in parallel, not a JPEG, too large) is not kept, and neither is one sent after the check ended. Neither is a frame beyond `maxFramesPerCheck`.

It is personal and biometric data. Turn it on only with a lawful basis, and say so in the consent text (`strings.consent`) and your privacy notice. Keep it no longer than you need, and serve it only to reviewers, never cached.

## The page

### `startFaydaKyc()`

Full screen, as one promise:

```js
const result = await startFaydaKyc({
  endpoint: '/kyc',
  lang: 'am',                                     // or the page's lang
  theme: { accent: '#0b6e4f', dark: { accent: '#3fbf8f' } },
  privacyUrl: '/privacy',                         // linked next to the consent box
  strings: { consent: 'I agree to Demo Bank checking my Fayda ID card and my face.' },
  headers: { 'x-csrf-token': token },             // your own CSRF token, if you use one
  capture: { workerUrl: '/vendor/fayda-capture.worker.js' }, // card scan options
});
// null: closed before starting. Otherwise { status, application }:
// status 'in-progress' when they left half-way (it resumes next time).
```

### `<fayda-kyc>`

The same flow, inline, wherever you put it:

```html
<script type="module" src="/vendor/fayda-capture.js"></script>
<fayda-kyc endpoint="/kyc" privacy-url="/privacy"></fayda-kyc>
```

```js
const el = document.querySelector('fayda-kyc');
el.addEventListener('fayda-kyc', (e) => console.log(e.detail.status)); // approved | review | rejected
el.addEventListener('fayda-done', () => location.assign('/next'));    // the user tapped Done
```

Events: `fayda-kyc` (the decision), `fayda-done`, `fayda-cancel`, `fayda-error` (`{ code: 'OFFLINE' | 'BUSY' | 'LIMIT' | 'FAILED' }`), and `fayda-step` (`{ screen }`, for analytics). The card scan and face check inside keep their own events to themselves. Texts are in English and Amharic, and any of them can be replaced through `strings`. The card scan and the face check take their own texts through `capture.strings` and `liveness.strings`. The theme applies to every screen.

Under a strict Content-Security-Policy, serve the components from your own origin. They need `script-src 'self' 'wasm-unsafe-eval'`, `img-src 'self' blob:`, `connect-src 'self'` and `worker-src 'self'`, with the decoder's worker served as a file (`capture.workerUrl`).

## Your own user interface, or a mobile app

The routes are plain JSON. Every POST must carry the header `x-fayda-kyc: 1`.

| Route | Body | Answer |
|---|---|---|
| `GET config` | | `{ steps, consent, askFan, faceMatch, card, liveness }` |
| `GET application` | | `{ application }`: the applicant's view, or null |
| `POST application` | JSON `{ consent: true, fan? }` | 201 `{ application }`; 409 `IN_PROGRESS` with the one under way; 422 `{ errors: { consent?, fan? } }` |
| `POST card` | multipart, field `card`: a photo (JPEG, PNG, WebP or AVIF) | 200 `{ application }` moved on; 422 `{ application }` with `card.error` |
| `POST liveness/start`, `frame`, `finish` | as [`<fayda-liveness>`](liveness.md) sends them | the face check's steps; `finish` says only that it is complete |

The applicant's view never holds personal data or scores:

```js
{ id, status, step, steps, card: { attemptsLeft, error }, liveness: { attemptsLeft, error }, decision: { status, reason } }
```

`decision.reason` is set only for a rejection the applicant can act on (`UNDER_AGE`, `AGE_UNKNOWN`, `CARD_ATTEMPTS`, `CARD_LIMIT`, `LIVENESS_ATTEMPTS`), or with `revealReasons`. It is never set for review: which reason it showed would tell what the checks found.

Errors are `{ error: CODE }`:

| Status | Codes |
|---|---|
| 400 | `BAD_JSON`, `NO_CARD` |
| 401 | `UNAUTHENTICATED` (your `owner()` gave no user) |
| 403 | `CROSS_SITE` |
| 404 | `NOT_FOUND` |
| 409 | `NO_APPLICATION`, `WRONG_STEP`, `IN_PROGRESS`, `CARD_IN_PROGRESS`, `CARD_AGAIN` (the card's face expired: scan again) |
| 410 | `NO_SESSION` |
| 413 | `TOO_LARGE` |
| 415 | `UNSUPPORTED_TYPE`, `NOT_JPEG` |
| 429 | `TOO_MANY_APPLICATIONS`, `NO_ATTEMPTS_LEFT`, `TOO_MANY_FRAMES`, `FRAME_IN_PROGRESS` |
| 502, 503 | `ENGINE_ERROR`, `ENGINE_UNAVAILABLE`, `BUSY` (with `Retry-After`) |

## Security

Secure by default. Every item below is covered by a test that plays the attack (`packages/fayda-verify/test/kyc-security.test.ts`), and the page by a browser test (`packages/capture/test/e2e/kyc.mjs`). The code was also reviewed independently, by attacking it. Every flaw found has its own test in that file (*attacks found by an independent review*).

- **Every decision is the server's.** The page sends input (a photo, frames) and shows what it is told. The FAN a card is compared with comes from the application. The face a live face is compared with comes from the card this application verified, never from the request.
- **Steps in order.** No face check before the card verified, and nothing after the decision.
- **A card stays the card.** Once a card has verified, the application takes no other: a card asked for again (when its face has expired) must be the same FAN. A face check counts only for the card scan it was compared with, and checks still open when the card is scanned again are dropped. The face compared is read once, by the server, from that card.
- **No retrying one card until something sticks.** A card on another owner's application, or on one in review or rejected, only ever goes to review. A card on `maxApplicationsPerCard` applications is refused. A face that does not match never shows as anything but review.
- **Limits that hold under concurrency.** Card photos, face checks and applications are counted under a per-application lock. Two requests at once cannot both take the last attempt, start a second application, or decide twice. One card photo at a time per application, and one frame at a time per face check.
- **An application belongs to its owner.** Nobody else can read it, add to it, send frames into its face check, or finish one. The built-in cookie is random (192 bits), `HttpOnly`, `SameSite=Strict`, and `Secure` on HTTPS. Only its SHA-256 is stored, so a leaked store holds no session. Each new application gets a new cookie, whatever the browser sent, so a cookie planted beforehand owns nothing. On HTTPS the cookie is named `__Host-…`, which no subdomain and no network attacker can set. A cookie sent twice counts as none.
- **Other sites are refused (CSRF).** Every POST must carry `x-fayda-kyc: 1`, which a page on another site cannot send without a CORS preflight that the routes never grant. `Sec-Fetch-Site`, or `Origin` where a browser sends no `Sec-Fetch-Site`, must say the request comes from this site or from an origin in `allowedOrigins`. The applicant's application cannot be read cross-site either.
- **Nothing leaks.** The applicant's view holds no personal data, scores, failed checks, engine ids or review reasons. The face check's last answer says only that it is complete. Responses are `no-store`, `nosniff` and `Cross-Origin-Resource-Policy: same-origin`.
- **Uploads are what they claim to be.** A card is a photo, identified by its first bytes (a PDF only with `allowPdf`), within `maxFileSize`, sent in a multipart field `card`. Anything else is refused before it is decoded. The multipart body is streamed with tight limits (one file, two parts), and only after the cheap checks. A body of a hundred thousand tiny parts costs milliseconds. Bodies are read only up to each route's limit. JSON is limited to 8 KiB and must be an object.
- **Bounded memory and CPU.** At most `maxConcurrentScans` card photos are read and decoded at once. The memory store holds at most 10,000 applications. When full, it drops the oldest that never got past the card step, and otherwise answers 503 rather than growing without end. Card faces and open checks are swept as they expire. The face check has its own session, frame and size limits. Errors are answered as codes, never with an internal message.

What is left to you:

- **HTTPS.** On plain HTTP, a network attacker could plant a cookie, and the camera works only on secure pages anyway. Behind a proxy that terminates TLS, have it send `X-Forwarded-Proto: https`, or set `cookie: { secure: true }`.
- **A rate limit per client address** in front of the routes (for example `express-rate-limit`). Without `owner`, anyone can start applications with a fresh cookie. The caps keep that bounded, not free.
- **Authentication for reviewers.** `review()` and `list()` are functions, not routes: call them from your back office, behind your own login.
- **One process.** Locks and open face checks live in memory.
- **A human review path.** The face check stops photos, screens and replayed video. It does not stop a real-time deepfake or a good mask. See [docs/liveness.md](liveness.md).

## Privacy

An application holds what the check needs: the card's name, sex, date of birth and FAN, the outcome of each attempt, and a timeline of codes. It never holds the card photo, the face or a frame. By default, none of them is kept anywhere: the card's face is held in memory, for the face check only, for `faceTtlMs` at most, and dropped at the decision. With [`evidence`](#evidence-for-reviewers) on, the card photos (without their metadata), the card's QR photo and the face check frames are kept for reviewers until `ttlMs` or `forgetEvidence()`. Nothing is logged. The memory store forgets applications after `ttlMs`. With your own store, your retention rules apply. Consent is recorded with its time (`consentAt`): give it your own words through `strings.consent`, and link your privacy notice with `privacyUrl`.
