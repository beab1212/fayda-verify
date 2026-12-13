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
- With the face liveness check: set `owner`, act only on `take()` or `onVerdict` and never on the browser's event, and limit retries per user. A remote engine belongs on a private network, behind `engineKey`.
