# Fayda text QR format, as implemented

**NIDP has not published this format.** This document describes what `fayda-verify` implements and how confident we are in each part. Every claim carries one of three labels:

- ***verified***: read directly from the JavaScript of NIDP's official offline scanner (`https://id.et/scanId`, chunk `/_next/static/chunks/3izpk0ynr6-te.js`, file SHA-256 `787439a4f57b00d32fe497452e2749f0bb84d71427d534c94907983572e6534a`), observed on 2026-12-09.
- ***observed***: reported from community reverse engineering of real cards, and consistent with the scanner code, but not confirmed by NIDP.
- ***assumed***: our decision where the sources are silent. It is always the fail-safe choice (deny or degrade rather than accept), and it may change if NIDP publishes a specification.

When NIDP's scanner and this library differ, the table in [Differences from NIDP's scanner](#differences-from-nidps-scanner) lists every difference.

## 1. Layout

```
<face>:DLT:<full name>:V:<version>:G:<M|F>:A:<FAN>:D:<yyyy/mm/dd>:SIGN:<detached JWS>
```

| Claim | Status |
|---|---|
| `:DLT:` separates the face from the identity fields; `:SIGN:` separates the signed text from the signature | *verified* |
| The face comes first, base64url-encoded (the scanner translates `-_` to `+/` before decoding) | *verified* |
| The name runs from `:DLT:` up to the first `:V:`; then `V`, `G`, `A` and `D` follow | *verified* (the scanner parses them in exactly that order) |
| The face is a WebP image of about 96×96 px | *observed* |
| `V` is `4` on current cards. Versions `2` and `3` also exist: the scanner holds a key for each, and parses them with the same layout | *verified* for the keys and parsing; *observed* for v4 on cards |
| `G` is `M` or `F` | *observed* |
| `A` is the card number (FAN), typically 16 digits | *observed* |
| <a id="d-field"></a>`D` is the date of birth, Gregorian, `yyyy/mm/dd` | ***observed only***. NIDP's scanner never labels or displays `D`. If `D` were an Ethiopian-calendar date, `dateOfBirth` and `isOver18` would be wrong by about 7–8 years. Confirm this on a real card before relying on age checks. |
| The QR symbol is version 23, error correction L, with about 1084 characters | *observed* |
| Field order is not guaranteed across issuance batches | *assumed* (from the brief; the scanner itself relies on the order) |

## 2. Parsing algorithm

1. **Size cap.** Reject input over `maxPayloadLength` (default 4296, the largest payload a QR symbol can hold), measured in characters and again in UTF-8 bytes, before any other work. → `INPUT_TOO_LARGE`. *assumed*
2. **Text hygiene.** A string with unpaired UTF-16 surrogates cannot be encoded faithfully. → `NOT_FAYDA`. *assumed*
3. **Trim** ASCII whitespace and NUL from both ends. Scanners commonly append CR/LF. The signed region starts at the first byte after trimming. *assumed*
4. **Delimiters** are located on the bytes, not on decoded text:
   - Both `:DLT:` and `:SIGN:` must be present, otherwise → `NOT_FAYDA`. A payload whose `:SIGN:` was stripped is therefore `NOT_FAYDA`. *assumed (from the brief)*
   - The first `:SIGN:` must come after the first `:DLT:`, otherwise → `NOT_FAYDA`. *assumed*
   - The face segment must not contain `:`, which base64url cannot produce, otherwise → `NOT_FAYDA`. Any other non-base64url character only makes the face unusable (`issues: face MALFORMED`). *assumed*
5. **Signed region** (`external`): every byte before the first `:SIGN:`, exactly as received. It is never rebuilt from parsed fields. *verified* (the scanner uses `payload.split(":SIGN:")[0]`)
6. **Field section**: the bytes between `:DLT:` and `:SIGN:`, which must be valid UTF-8, otherwise → `NOT_FAYDA`. *assumed*
7. **Name** (positional): everything up to the earliest of `:V:`, `:G:`, `:A:`, `:D:`. *assumed* (the scanner stops at `:V:` only)
   - A name may contain `:` unless it contains one of those four markers.
   - An empty name → `NOT_FAYDA`. *assumed (from the brief)*
   - A name with control characters, or longer than 512 characters, becomes `fullName: null` with issue `MALFORMED`. *assumed*
8. **Key/value pairs** after the name are read by key, never by position. *assumed (from the brief)*
   - Keys must match `^[A-Za-z][A-Za-z0-9_]{0,15}$`. Other tokens, or an odd number of tokens, add issue `fields MALFORMED`.
   - A **duplicated key** is ambiguous: the field becomes `null` with issue `DUPLICATE`, and `raw.map` keeps the first value.
   - Unknown keys are kept in `raw.map` for forward compatibility.
9. **Version gate.** `V` must be a canonical decimal integer (`^(0|[1-9][0-9]{0,3})$`); it is *missing*, *malformed* or *duplicated* otherwise. In any of those cases, or if the version is not in `acceptVersions` (default `[2, 3, 4]`): → `UNSUPPORTED_VERSION`, `parsed: false`, and **no field or face is interpreted**. Only `raw.map` is returned. *assumed*
10. **Fields**, each validated independently. A malformed field is `null` plus an issue, never a fatal error. *assumed (from the brief)*
    - `G`: exactly `M` or `F`.
    - `A`: `^[0-9]{10,20}$`.
    - `D`: `^yyyy/mm/dd$` and a real Gregorian date (leap years honoured; year 1000–9999). Normalised to ISO `yyyy-mm-dd`.
11. **Face**: strict base64url decoding (padding optional; non-alphabet characters, wrong padding and non-zero trailing bits are rejected), then the bytes must start with `RIFF....WEBP`. The intrinsic size is read from the VP8, VP8L or VP8X header. A missing, malformed or non-WebP face is an issue, not a fatal error, and the signature still covers the original segment. *assumed*

All regular expressions are anchored, linear-time, and run on length-capped input.

## 3. Signature

| Claim | Status |
|---|---|
| Compact JWS, detached: `header..signature` | *verified* (the scanner ignores the middle segment) |
| Algorithm: RSASSA-PKCS1-v1_5 with SHA-256 (RS256) | *verified* |
| Signing input = `<header segment as received>` + `.` + base64url(`external`) | *verified* |
| The protected header is `{"alg":"RS256"}`, with no `kid` and no `x5c` | *observed*; the scanner never reads the header |
| The key is selected by `V` (2, 3 or 4) | *verified* |

What this library adds or decides:

- **The header is read only to reject.** It must be strict base64url decoding to a JSON object with a string `alg`. Any `alg` other than `RS256` → `UNSUPPORTED_ALGORITHM`, which covers `none`, `HS256` and `PS256`. The algorithm actually used is fixed by the key's type, so a token can never choose it. *assumed*
- A header containing `crit` or `b64` → `MALFORMED_JWS`: we refuse extensions we do not implement. Other members (for example `typ`) are allowed, and the header segment is signed verbatim. *assumed*
- A non-empty middle segment → `MALFORMED_JWS`. *assumed*
- The signature segment must be strict, unpadded base64url, and its length must equal the RSA modulus length (256 bytes for RSA-2048). *assumed*
- **Encoding of `external`.** It is base64url-encoded from its UTF-8 bytes; with byte input, those are the bytes exactly as given. NIDP's scanner uses `btoa(external)`, which throws on characters above U+00FF and so cannot verify a non-ASCII payload at all. For ASCII payloads, which all observed ones are, the two are identical. *assumed for non-ASCII*
- **Keys are bound to versions.** The bundled v4 key verifies only `V:4`, and so on. Caller keys may be bound with `versions` and `formats`. *assumed (the scanner's selection by `V` implies it)*

## 4. Bundled keys

RSA-2048, e = 65537, SPKI SHA-256:

| `V` | Fingerprint | Status |
|---|---|---|
| 4 | `803dcd26057edc1423a5b9655f03c945b84a146be28caa754bc460a3fea6624a` | *verified* (present in the scanner; matches the fingerprint published by the community) |
| 3 | `a4d7304c0a620ec302413eedb3dce24a93269945864c53b778a55b4617978a95` | *verified* (present in the scanner) |
| 2 | `2248b22d726ac680f3bd7357babf5dcabbcfa0e1d214bb4ed287c7a25941b7c1` | *verified* (present in the scanner) |

"Verified" here means the key is what NIDP's public scanner uses. It does not mean NIDP has attested to the key through any other channel; none exists.

## 5. Differences from NIDP's scanner

| Behaviour | NIDP scanner | fayda-verify |
|---|---|---|
| `alg` header | not read | must be `RS256` |
| Name terminator | first `:V:` | first of `:V:` `:G:` `:A:` `:D:` |
| Field order | fixed V, G, A, D | any order, read by key |
| Duplicate keys | first or last, depending on the split | field nulled, `DUPLICATE` reported |
| Face | shown as PNG, no checks | strict base64url, must be WebP |
| Payloads without `V` | fall through to an empty key; verification fails | `UNSUPPORTED_VERSION` |
| Non-ASCII `external` | `btoa` throws | UTF-8 bytes |

## 6. Experimental MOSIP codecs

These are opt-in, built from MOSIP's published specifications, and **not validated against credentials issued by NIDP**.

**Claim 169.** Base45 (RFC 9285, strict) → zlib → CBOR. The CBOR is either `61(18([protected, unprotected, payload, signature]))` or `18([...])`; untagged structures are rejected. The CWT claims are read from the payload: `1` iss, `2` sub, `4` exp, `5` nbf, `6` iat, and `169` the identity attributes.

- **Algorithm:** only from the *protected* header: −8 EdDSA, −7 ES256, −35 ES384, −36 ES512. The signing input is the COSE `Sig_structure` `["Signature1", protected, h'', payload]`, built from the original byte strings.
- **Attribute mapping:** 4, or 5/6/7 joined, → `fullName`; 8 (`YYYYMMDD`) → `dateOfBirth`; 9 (1/2/3) → `gender` M/F/O. The face comes from biometric 62 (`{0: data, …}`, singly or in an array), or from attribute 16. Its format is identified by magic bytes. Attribute 1 ("unique ID") is **not** reported as `fan`, because its relation to the card number is not established; it is in `raw.map['1']`.
- **Validity:** `exp` and `nbf` are evaluated at `now` and reported in `validity`, never folded into `signatureValid`. Predicates are `null` outside the window.

**PixelPass.** Base45 → zlib → CBOR (or JSON text, in older versions) → a JSON-LD Verifiable Credential. **Decode-only**: verifying the Linked Data proof needs JSON-LD canonicalisation and a context loader, which is impossible offline with zero dependencies. A proof is reported as `UNSUPPORTED_ALGORITHM`, and its absence as `SIGNATURE_MISSING`.

**Resource limits** for both:

- zlib inflate stops at 64 KiB of output, or 50× the compressed size, whichever is smaller (→ `INPUT_TOO_LARGE`).
- Trailing bytes after the zlib stream are rejected.
- CBOR is decoded with a nesting depth of 16 and at most 20,000 items. Duplicate map keys, and map keys that are neither integers nor text, are rejected.
