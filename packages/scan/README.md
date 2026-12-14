# @fayda-verify/scan

Image and PDF input for [`@fayda-verify/core`](https://www.npmjs.com/package/@fayda-verify/core): finds the Fayda QR code in a photo, scan or eFayda PDF and verifies it. Fully offline: the zxing-cpp WebAssembly decoder is loaded from local disk and checked against its published checksum, never fetched from a CDN. **Not affiliated with or endorsed by NIDP.**

```js
import { verifyFaydaImage } from '@fayda-verify/scan';

const result = await verifyFaydaImage('./card.jpg'); // Buffer, file path or data: URL
console.log(result.signature.signatureValid, result.meta.attempts);
```

- **Preprocessing ladder:** as-is; then greyscale with increased contrast; then 2× and 3× bilinear upscales with two decoder configurations. The long edge is capped at 4500 px, and the ladder stops at the first Fayda-shaped payload.
- **PDF (off by default):** install the optional peer `pdfjs-dist` and pass `allowPdf: true`. Without it, a PDF returns `PDF_NOT_ALLOWED` and pdf.js is never loaded. Embedded images are tried first, then rendered pages.
- **`faceAsJpeg(result.face)`** re-encodes the WebP face in memory, for systems without WebP support.
- **`photoAsJpeg(bytes, { maxEdge })`** re-encodes a photo for keeping: turned upright, at most `maxEdge` pixels (default 1600), without metadata (no EXIF, GPS position or camera details).

Full documentation: the [repository README](https://github.com/OWNER/fayda-verify#readme). Apache-2.0.
