# Recipe: Next.js route handler

```ts
// app/api/fayda/route.ts
import { faydaRouteHandler } from 'fayda-verify/next';

export const runtime = 'nodejs';        // image decoding needs Node APIs, not the Edge runtime
export const dynamic = 'force-dynamic'; // never cache verification responses

export const POST = faydaRouteHandler({
  mode: 'predicate', // the default: the response carries no personal data
  maxFileSize: 8 * 1024 * 1024,
  // Expectations come from your server-side session, never from the client's own claims:
  // expect: async (req) => ({ fan: (await getSession(req)).declaredFan }),
});
```

The handler accepts:

- `multipart/form-data` with the card photo in field `card` (or the PDF, with `allowPdf: true`), or QR text in field `payload`
- `application/json` such as `{ "payload": "<QR text>" }`

It responds with `{ signatureValid, isOver18, genderMatches, fanMatchesExpected, code }`, status 200 when verified, 422 when not, 413 when the upload is too large, and 415 for a PDF unless `allowPdf` is on. Responses carry `cache-control: no-store`.

Client side:

```ts
const body = new FormData();
body.append('card', file);
const res = await fetch('/api/fayda', { method: 'POST', body });
const { signatureValid, code } = await res.json();
```
