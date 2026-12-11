# Recipe: a REST verification microservice

**Goal:** one internal service that every other system calls, from any language, to verify Fayda credentials. It holds the trust configuration in one place and returns no personal data unless a caller is explicitly allowed it.

## Service (Fastify)

```js
import Fastify from 'fastify';
import { readFileSync } from 'node:fs';
import { FaydaVerifier, redact, toPredicates } from 'fayda-verify';
import { faydaFastify } from 'fayda-verify/fastify';

const verifier = new FaydaVerifier({
  publicKeys: [{ key: readFileSync(process.env.FAYDA_KEY_PATH, 'utf8'), versions: [4], label: process.env.FAYDA_KEY_LABEL }],
  acceptVersions: [4],
});
console.log('trusted keys', verifier.trustedKeys()); // fingerprints only: safe to log

const app = Fastify({ logger: true, bodyLimit: 12 * 1024 * 1024 });

// POST /v1/check: predicates only, safe for any caller.
await app.register(async (scope) => {
  await scope.register(faydaFastify, {
    verifier,
    mode: 'predicate',
    expect: (req) => ({ fan: req.headers['x-expected-fan'], gender: req.headers['x-expected-gender'] }),
  });
  scope.post('/v1/check', async (req, reply) => reply.code(req.fayda.signatureValid ? 200 : 422).send(req.fayda));
});

// POST /v1/verify: full result, for allow-listed callers only (e.g. the KYC back office).
await app.register(async (scope) => {
  scope.addHook('onRequest', requireCallerRole('kyc-backoffice')); // your service-to-service authentication
  await scope.register(faydaFastify, { verifier, mode: 'result' });
  scope.post('/v1/verify', async (req, reply) => {
    req.log.info({ fayda: redact(req.fayda) }); // never log req.fayda itself
    return reply.code(req.fayda.signature.signatureValid ? 200 : 422).send(req.fayda);
  });
});

await app.listen({ port: 8080, host: '0.0.0.0' });
```

## Calling it

```sh
curl -sS -F card=@card.jpg -H 'x-expected-fan: 1234567890123456' http://fayda-verify.internal:8080/v1/check
# {"signatureValid":true,"isOver18":true,"genderMatches":null,"fanMatchesExpected":true,"code":null}
```

Already-decoded QR text can be sent as a `payload` form field instead of `card`.

## Operating it

- **One trust configuration.** Rotate the pinned key by changing `FAYDA_KEY_PATH` and `FAYDA_KEY_LABEL`. Responses report `keyLabel`, so you can watch callers move to the new key.
- **Status codes:** 200 verified, 422 not verified (the body says why), 413 upload too large, 415 a PDF while `allowPdf` is off.
- **Logging:** Fastify's request logger does not log bodies by default. Keep it that way. Log `redact()` output only.
- **Scaling:** verification of QR text is CPU-light (one RSA verify). Image scanning is heavier, often hundreds of milliseconds on large photos, so size the service for your photo volume.
- **No outbound network access** is needed. You can run the service with egress blocked.
