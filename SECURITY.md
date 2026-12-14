# Security

## Reporting a vulnerability

Please report vulnerabilities privately using GitHub's **Report a vulnerability** button on this repository's *Security* tab (GitHub private vulnerability reporting). Do not open a public issue for a security problem.

- Do not include real card data, card numbers (FANs) or face images in a report. Use the synthetic vectors in `testdata/` or describe the shape of the input.
- We aim to acknowledge a report within 3 working days, and to publish a fix and an advisory within 30 days for high-severity issues.
- Supported versions: the latest minor release receives security fixes.

## What the library protects, and what it cannot

A valid signature means the payload came from the holder of a trusted key and is unaltered. It says nothing about who is presenting the card, whether the card is current, or whether the card is genuine plastic. See [README: What this does and does not prove](README.md#what-this-does-and-does-not-prove).

## Threat model

| Threat | Outcome with this library | Mitigation |
|---|---|---|
| **Cloned-card replay**: a genuine QR copied onto another card, a screen or paper | **Verifies.** The signature is over the data, not the medium. | Out of scope for a QR verifier. Compare the embedded face with the presenter, using a person or a liveness and face-matching system, and inspect the physical card where it matters. |
| **QR photographed from someone else's card** | **Verifies.** | Same as above. This is the main misuse risk: never treat `signatureValid` as proof of identity of the presenter. |
| **Tampered fields** (name, FAN, date, sex, version) | `INVALID_SIGNATURE` | The signed region is the original bytes before `:SIGN:`, never a re-serialisation. Property tests change every single byte of the signed region of several vectors and assert that verification fails. |
| **Swapped face** | `INVALID_SIGNATURE` | The face is inside the signed region. |
| **Signature stripping** | `NOT_FAYDA` (no `:SIGN:`) or `SIGNATURE_MISSING` (empty JWS) | `signatureValid` is false unless a trusted key verified. |
| **Algorithm confusion** (`alg: none`, `HS256` keyed with the public key, `PS256`) | `UNSUPPORTED_ALGORITHM` | The key's type fixes the algorithm. The token's `alg` is only ever used to reject. |
| **Downgrade to another version** | `INVALID_SIGNATURE` (version edited) or `UNSUPPORTED_VERSION` | Bundled keys are bound to one version each; `acceptVersions` narrows what is accepted. |
| **Key substitution** in the package | Test failure before release | The SPKI SHA-256 of every bundled key is asserted in a unit test and re-checked at runtime. Releases are published with npm provenance. Operators can pin their own out-of-band-verified key, which replaces the bundled set. |
| **Key substitution at runtime** (a hostile dependency) | Not possible through this library | There is no global key or codec registry. Keys and codecs are passed explicitly, and a codec cannot report a signature as valid: it only locates the signed bytes. |
| **Signature malleability** | Rejected | Strict base64 and base64url decoding (no skipped characters, exact padding, zero trailing bits) and strict Base45, so one signature cannot be paired with two different encodings. |
| **Parser differentials and ambiguity** | Field nulled, or `UNSUPPORTED_VERSION` | Duplicate keys are never resolved silently. Data from an unmodelled version is never interpreted. |
| **Decompression bombs** (MOSIP formats) | `INPUT_TOO_LARGE` | Inflate is capped at 64 KiB and a 50:1 ratio; trailing data is rejected. |
| **Oversized input and images** | `INPUT_TOO_LARGE` | Payload length is capped before any work. Image uploads are capped in bytes (default 25 MiB) and pixels (100 Mpx), and the decoder's long edge at 4500 px. Adapters stream uploads with a size limit. |
| **Hostile PDFs** | `PDF_NOT_ALLOWED` by default | PDF parsing is opt-in (`allowPdf: true`). Until then a PDF is recognised by its header and rejected before pdf.js is loaded. When on, pdf.js runs with eval, font loading and every network-capable feature disabled, over at most `maxPdfPages` pages. |
| **ReDoS** | Not possible | Every regular expression is anchored and linear-time, and runs on length-capped input. Fuzzing asserts a per-input time bound. |
| **Crash or hang on hostile input** | `NOT_FAYDA` and friends | A 300,000-input fuzz run asserts that parsing and verification never throw and never exceed 50 ms per input. |
| **Personal data leaking into logs** | Not from this library | No logging anywhere. Error messages are fixed structural strings. `redact()` gives a log-safe view, and predicate mode returns no personal data at all. |
| **Supply chain** | Minimised | The core has zero runtime dependencies. Versions are pinned exactly, and only releases at least two weeks old are used. No install scripts. The zxing WebAssembly binary is loaded from disk and checked against its published SHA-256, and is never fetched from a CDN. Releases are published with npm provenance. |
| **Network exfiltration** | Not possible from the default path | Parsing, verifying and scanning make no network calls. Tests replace `fetch` with a function that fails the suite, and scan images and PDFs under it. `@fayda-verify/liveness` makes none either: models and kernels are read from the package. The only network client is `LivenessGateway` with a remote engine URL, which you must give it explicitly (no redirects followed). |
| **Liveness: a forged or replayed result** | Refused | The verdict stays on the server (`take()`, `onVerdict`); the browser's `fayda-liveness` event is advisory. The card face comes from your server, never the browser. With `owner`, a check can be fed, finished and taken only by the user who started it, and only once. |
| **Liveness: probing which check catches a cheat** | Not answered | The browser hears only reasons an honest user can act on. Scores, failed checks, engine ids and the movements to come stay on the server. |
| **Liveness: deepfake or virtual camera, 3D mask** | **Not stopped** | Out of scope for this check. Keep a human review path; see [docs/liveness.md](docs/liveness.md). |
| **Identity check (`FaydaKyc`): approval without the card holder's face** | Refused | The decision is the server's. The FAN a card is compared with comes from the application. The face a live face is compared with is read once, from the card this application verified, never from the request. Steps are enforced in order. Once a card verified, the application takes no other. A face check counts only for the card scan it was compared with. |
| **Identity check: one card tried repeatedly** (fresh cookies, hoping for a false match) | Contained | A card on another owner's application, or on one in review or rejected, only goes to review. A card on `maxApplicationsPerCard` applications is refused. A mismatch is never shown as anything but review. |
| **Identity check: racing past attempt limits** | Refused | Card photos, face checks and applications are counted under a per-application lock, with one card photo at a time per application and one frame at a time per face check. |
| **Identity check: another user's application, cookie fixation** | Refused | An application belongs to its owner (`owner(req)`, or a 192-bit `HttpOnly`, `SameSite=Strict` cookie of which only the SHA-256 is stored). Nobody else can read it, add to it, or feed or finish its face checks. Each new application gets a new cookie. On HTTPS it is named `__Host-…`, so it cannot be planted from a subdomain or the network, and a cookie sent twice counts as none. |
| **Identity check: CSRF and cross-origin reads** | Refused | Every POST must carry `x-fayda-kyc: 1`, and `Sec-Fetch-Site` (or, without it, `Origin`) must name the site or an origin in `allowedOrigins`. |
| **Identity check: learning why an application went to review** | Not answered | The applicant's view holds no scores, personal data or review reasons, and the face check's last answer says only that it is complete. |
| **Identity check: the evidence kept for reviewers leaking** (`evidence`: card photos, the QR photo, face check frames) | Off by default; contained | Nothing is kept unless you turn it on. The evidence is reachable only through `kyc.evidence()` and `kyc.evidenceItem()`, server functions, never through the applicant's routes. A lookup is bound to its application. Card photos are re-encoded without metadata (no GPS position). Only frames the check accepted from the applicant are kept, within `maxFramesPerCheck`. The memory store is capped. Serving it to reviewers, behind their authentication and uncached, is yours. |
| **Identity check: memory or CPU exhaustion** | Contained | Bodies are read only up to each route's limit. Multipart bodies are streamed with part limits, after the cheap checks. Card uploads must be photos (sniffed), and at most `maxConcurrentScans` are read and decoded at once. The memory store is capped and drops empty applications first. Expired faces and checks are swept. Fresh cookies still mint new owners: put a per-address rate limit in front. |
| **Liveness: hostile frames or card photos** | Refused or contained | Frames must be JPEGs of 120 to 1280 px and at most 600 KiB, decoded by sharp with a pixel limit; the models run on fixed-size buffers in WebAssembly memory, in worker threads. A model file using an operator outside the small supported set is refused when loaded. The face models are hash-pinned in `packages/liveness/models/README.md`. |

## Hardening checklist for integrators

- Pin your own verified key with `publicKeys`, bound to `versions: [4]` (plus any older versions you must accept).
- Set `acceptVersions` to the versions you actually need.
- Behind an HTTP endpoint, use predicate mode (`checkFayda`, or `mode: 'predicate'` in the adapters).
- Log `redact(result)`, never the result.
- Leave `includeFace` and `includeRaw` off unless a person must see the face.
- Leave `allowPdf` off unless you must accept the eFayda PDF.
- Treat a `null` predicate as "not satisfied".
- Pair the check with a face comparison against the presenter wherever identity matters.
- With `FaydaKyc`: serve it over HTTPS (behind a TLS proxy, send `X-Forwarded-Proto` or set `cookie: { secure: true }`), put a per-address rate limit in front of its routes, set `owner` whenever applicants are signed in, keep `review()` and `list()` behind your back office's authentication, and run one process. See [docs/kyc.md](docs/kyc.md#security).
- With `FaydaKyc` `evidence` on: serve it only behind your reviewers' authentication, with `Cache-Control: no-store`. Say in the consent text that it is kept, and delete it when your retention period ends (`forgetEvidence()`, or your store's own expiry).
- With the face liveness check: set `owner`, act only on `take()` or `onVerdict` and never on the browser's event, and limit retries per user. A remote engine belongs on a private network, behind `engineKey`.
