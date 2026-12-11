# Recipe: bank onboarding (KYC)

**Goal:** during account opening, confirm that the Fayda credential a customer presents was issued by NIDP and is unaltered, then use its data as one input to your KYC decision.

**What this check gives you:** the credential's data, with proof that it was not edited. **What it does not give you:** proof that the customer is the card's subject, or that the card is still valid. KYC therefore still needs a face comparison and, for regulated onboarding, an online check.

## Flow

1. The customer uploads a photo of the card (or the eFayda PDF) in your app, or the teller scans it in the branch.
2. Your backend verifies it with predicate mode first, so personal data is handled only if the credential verifies.
3. If `signatureValid` is true, extract the fields and the face for the onboarding record. Store them only under your KYC legal basis.
4. A teller, or your face-matching system, compares the embedded face with the customer.
5. Where policy requires current status, complete an online check through NIDP's eKYC / VeriFayda service. That is a separate integration; this library is offline-only.

## Code

```js
import { readFileSync } from 'node:fs';
import { FaydaVerifier, redact } from 'fayda-verify';

// At boot: pin the issuer key your security team verified out of band. A bad key fails here.
const pinned = { key: readFileSync('/etc/kyc/nidp-fayda-v4.pem', 'utf8'), versions: [4], label: 'nidp-v4-2026-12' };
// The face is requested because a reviewer compares it with the customer in step 4.
// allowPdf accepts the eFayda PDF as well as photos (needs `npm install pdfjs-dist`).
const verifier = new FaydaVerifier({ publicKeys: [pinned], acceptVersions: [4], includeFace: true, allowPdf: true });

export async function onboard(upload, application) {
  const result = await verifier.scan(upload);                 // photo, scan or eFayda PDF
  audit.info({ event: 'fayda-check', fayda: redact(result) }); // log-safe: no PII

  if (!result.signature.signatureValid) {
    return { status: 'rejected', reason: result.error?.code ?? result.signature.reason };
  }
  if (result.fields.fan !== application.declaredFan) {
    return { status: 'review', reason: 'FAN_MISMATCH' };
  }
  return {
    status: 'face-check-required',
    kycData: { name: result.fields.fullName, dob: result.fields.dateOfBirth, fan: result.fields.fan },
    faceForReviewer: result.face?.dataUrl, // show it, do not store it unless your KYC basis requires it
  };
}
```

If your app decodes the QR on the device and sends the text, use `verifier.verify(qrText)` instead of `scan`. The result is the same.

## Checklist

- [ ] Pin your own key; do not rely on the bundled key alone for a regulated process.
- [ ] Log `redact(result)` only.
- [ ] Store the face only if your KYC basis requires it, and only for the retention period it allows.
- [ ] Compare the face with the customer. A valid signature on a borrowed card is still valid.
- [ ] Map `error.code` to the customer messages in [docs/errors.md](../errors.md).
