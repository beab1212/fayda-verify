# Recipe: door-to-door or field agent, fully offline

**Goal:** a field agent (census, aid distribution, health outreach) checks a person's Fayda card on a laptop or tablet with no connectivity, and sees the photo to compare with the person in front of them.

Everything in this library runs offline. Nothing needs to be downloaded at run time: the QR decoder's WebAssembly ships inside the package and is loaded from disk.

## Laptop or tablet running Node

```js
import { ERROR_HINTS, FaydaVerifier } from 'fayda-verify';

const verifier = new FaydaVerifier({ includeFace: true }); // bundled NIDP keys, versions 2-4

export async function checkCard(photoBuffer) {
  const r = await verifier.scan(photoBuffer);
  if (r.error) return { ok: false, tell: ERROR_HINTS[r.error.code] };
  if (!r.signature.signatureValid) return { ok: false, tell: 'This card could not be verified.' };
  // Show the photo for comparison with the person. Do not save it.
  return { ok: true, name: r.fields.fullName, photo: r.face?.dataUrl };
}
```

## Browser or PWA, no server

Use the core package's browser build with a camera QR library that gives you the decoded text, then verify with WebCrypto:

```js
import { verifyFaydaAsync } from '@fayda-verify/core'; // the "browser" export condition picks the WebCrypto build

const result = await verifyFaydaAsync(qrText, { includeFace: true });
if (result.signature.signatureValid) showPhoto(result.face.dataUrl);
```

## Command line on a field laptop

```sh
npx fayda-verify ./capture.jpg            # human-readable summary, exit code 0 when verified
```

Do not redirect `--face --json` output to files on a field device: that writes faces to disk.

## Rules for the field

- The photo comparison **is** the identity check. The signature only proves that the data is genuine and unaltered.
- Never store faces on the device. Clear the screen after each person.
- If the device is lost, nothing about past checks remains in this library: it keeps no cache, history or temp files.
