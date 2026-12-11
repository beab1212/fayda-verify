# Error codes and verification reasons

These string enums are a stable contract. Members may be added in a minor release; none is ever renamed or removed. They are exported as `ERROR_CODES`, `VERIFY_REASONS` and `ERROR_HINTS`, and are listed in `schema/result.schema.json`.

## `error.code`: no usable credential

Show the "Tell the person" text to the person holding the card. The hints are also exported as `ERROR_HINTS`.

| Code | When | Tell the person | Notes for operators |
|---|---|---|---|
| `NO_QR_FOUND` | No QR symbol was located in the image or PDF, the file is not a decodable image, or nothing was uploaded | "No QR code was found. Retake the photo with the whole QR code in frame." | `meta.attempts` shows how many preprocessing variants were tried. A rate that stays high means your capture UX needs guidance or framing. |
| `QR_UNREADABLE` | A QR symbol was located but could not be decoded | "Move closer, hold the camera steady, improve lighting and avoid glare." | The Fayda QR is dense (version 23) with the lowest error correction (L). Glare and blur are the usual causes. |
| `NOT_FAYDA` | The input decoded but is not a Fayda credential: another QR, the wrong card side, text without the Fayda structure, or an empty name | "This is not a Fayda credential. It is likely the wrong side of the card or a different document." | Also returned for a payload whose `:SIGN:` part was stripped. |
| `UNSUPPORTED_VERSION` | The payload declares a version that is not accepted, or no valid version | "This card's format is not supported by this software. Please use another verification channel." | Fields are deliberately not interpreted; `raw.map` holds the raw pairs. Check `acceptVersions`, and update the library. |
| `INPUT_TOO_LARGE` | Over the payload cap (4296 characters), the upload or image cap, or a compressed payload that expands too far | "Send only a photo of the card, the eFayda PDF or the QR text." | Never a genuine credential. |
| `PDF_NOT_ALLOWED` | A PDF was given to the scanner, and `allowPdf` is off (the default) | "PDF files are not accepted here. Send a photo of the side of the card with the QR code." | Nothing was parsed. Set `allowPdf: true` (CLI: `--pdf`) and install `pdfjs-dist` to accept the eFayda PDF. Adapters answer 415. |

## `signature.reason`: why `signatureValid` is false

| Reason | When | What to do |
|---|---|---|
| `SIGNATURE_MISSING` | The credential carries no signature | Treat as unverified. |
| `MALFORMED_JWS` | The Fayda signature segment is not a well-formed detached RS256 JWS: bad base64url, a padded or non-canonical encoding, a non-empty payload segment, a header with `crit` or `b64`, or a wrong signature length | Treat as unverified; likely tampering or corruption. |
| `MALFORMED_SIGNATURE` | The COSE signature structure (MOSIP Claim 169) is malformed, or its algorithm is not in the protected header | Treat as unverified. |
| `UNSUPPORTED_ALGORITHM` | The declared algorithm is not on the allow-list (`none`, `HS256`, `PS256`, …), or the format's proof cannot be verified offline (PixelPass) | Treat as unverified. |
| `UNSUPPORTED_VERSION` | The payload version is not accepted, so no key is bound to it | See `error.code` above. |
| `NO_TRUSTED_KEY` | No configured key applies to this format, version and algorithm | Check your `publicKeys` and `useBundledKeys` configuration. |
| `INVALID_SIGNATURE` | No trusted key verifies the signature | Treat as forged or altered. Do not show the fields as trustworthy. |

## `validity.reason` (MOSIP formats only)

| Reason | When |
|---|---|
| `EXPIRED` | `now` is at or after the credential's `exp` |
| `NOT_YET_VALID` | `now` is before the credential's `nbf` |

Expiry never changes `signatureValid`. Predicate mode returns `null` predicates with `code: 'EXPIRED'` or `code: 'NOT_YET_VALID'`.

## `issues[]`: per-field problems

`{ field, code }`, where `field` is one of `fullName`, `gender`, `fan`, `dateOfBirth`, `payloadVersion`, `face`, or `fields` for the key/value section as a whole. `code` is `MISSING`, `MALFORMED`, `DUPLICATE` or `UNSUPPORTED_FORMAT`. An issue never contains a field value.

## Thrown errors

Only `FaydaUsageError` (a `TypeError` with `code: 'FAYDA_USAGE'`) is thrown. It signals a programmer error: an invalid option, a public key that cannot be parsed or is too weak, private key material passed as a public key, a scan input of the wrong type, or a missing file path. Its message never contains credential data or key material.
