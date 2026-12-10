// Issuer public keys for the Fayda text QR format, pinned in source.
//
// PROVENANCE (all three keys):
//   Observed 2026-12-09 in the JavaScript of NIDP's official offline scanner at https://id.et/scanId,
//   chunk /_next/static/chunks/3izpk0ynr6-te.js (file SHA-256
//   787439a4f57b00d32fe497452e2749f0bb84d71427d534c94907983572e6534a). The scanner selects the key by
//   the payload's V field (2, 3 or 4) and verifies RSASSA-PKCS1-v1_5 / SHA-256, which is how each key
//   is bound to its version below. NIDP publishes no JWKS, rotation mechanism or revocation list; the
//   scanner bundle is the only public source. Re-check it before relying on these keys, and prefer
//   pinning your own out-of-band-verified key via `publicKeys`.
//
// Each fingerprint is SHA-256 over the DER SubjectPublicKeyInfo and is asserted by a unit test, so a
// key cannot be swapped without that test failing.

import type { CredentialFormatId } from '../types.js';

export interface BundledKey {
  readonly label: string;
  readonly pem: string;
  readonly spkiSha256: string;
  readonly versions: readonly number[];
  readonly formats: readonly CredentialFormatId[];
}

/**
 * The issuer keys trusted by default, each bound to one Fayda text-format version. Passing
 * `publicKeys` replaces them unless `useBundledKeys: true`. See the provenance note above.
 */
export const BUNDLED_KEYS: readonly BundledKey[] = Object.freeze([
  Object.freeze({
    label: 'nidp-fayda-text-v4',
    spkiSha256: '803dcd26057edc1423a5b9655f03c945b84a146be28caa754bc460a3fea6624a',
    versions: Object.freeze([4]),
    formats: Object.freeze(['fayda-text'] as const),
    pem: `-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAxMWfApFZBq/qIotUjrkY
bdyXQcHOUgZsqZy3QUcXr50t+DfwYKkSfMnTZFHekptAWA4HM5upav6xqFuP+3Pi
KmajY2Imkl60bF4Bt9qcch74jPSObH/1CE0xs75dqLb+CfoTG1+i4n3Fz5cN9Mxp
EGE7pmvIdYtaAUCoKA/cjQ5QY426ttp4EQcnh5vmyr1e7ur9LjqVVsurfefxlsR+
sRfB2RFuaEGrLO/75UeUSY2x1nTHzOvycWYaCve1YfunHkXA8JvUy73+b33ixIgw
QuqUkOuyKhytFr5l6N1gfjTvOOysclCH5o8jy7KyzgyK17kHXPAaKuxYXH9pGtAF
0wIDAQAB
-----END PUBLIC KEY-----
`,
  }),
  Object.freeze({
    label: 'nidp-fayda-text-v3',
    spkiSha256: 'a4d7304c0a620ec302413eedb3dce24a93269945864c53b778a55b4617978a95',
    versions: Object.freeze([3]),
    formats: Object.freeze(['fayda-text'] as const),
    pem: `-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA0L0yxop/NwMRrUl2ThfZ
NjS84euK7BMHLlrZ+MbnTneBeSDy/1dJbrxTaChW6S4W4bA9VvfR0YSk7s0Rq17l
AQ/UkaUuVbTSLXzGJUicGI6eFWpp0WYuDz0y0lEQQL0+LgAb+4AsilVyNBnvKTbn
Ai2jEiCRIZKELbWsbvreNePzDRvCn+CH8Vy0p4QcJ4fM1UHU+QFYrPOCvv997iVy
TnXlVO9hGV0IRFIhYRklBUFi3LvgJNVvCvQUO6tI27Y+HSBG8/XRxylO3it0iGws
fetX5ldF/9TdZ3zw+FZuOrUKt763V+2eyAz4vomH+HvfnEaBstaKI6V5OhFZCc62
uwIDAQAB
-----END PUBLIC KEY-----
`,
  }),
  Object.freeze({
    label: 'nidp-fayda-text-v2',
    spkiSha256: '2248b22d726ac680f3bd7357babf5dcabbcfa0e1d214bb4ed287c7a25941b7c1',
    versions: Object.freeze([2]),
    formats: Object.freeze(['fayda-text'] as const),
    pem: `-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA5QwiCvWp6XRFEqr9hkZ+
+nvXsyZ8IOvXX+peWYFFkwvS0wrAlBjNGH6cxWARoHyjhW0yZijrO2lniBsUeuzL
iaKuaXyQ5xMoYqRqZB909l2KbdmG8J2/NSX8FU4IEkHX9jQHLyf4z2qsNYRu1Cvw
OIMoncW4i+jEFN37SXc23+bzEaKFMKR0zMLWbmZk8giCbDH1lVrXNSJI2KVoLocD
MICD1SLG95iw3CYwXWsPSoVQsTFYQkDqwqyrNBOmo4oQ6iXeGXuejZNLWt8BtdVv
24KjX6bDHtaA31InzvXMNgU5cZpNFWk+Uq5F48gk9z96grJn2e2NcXR0pW+jp0r8
HwIDAQAB
-----END PUBLIC KEY-----
`,
  }),
]);
