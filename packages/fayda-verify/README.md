# fayda-verify

Offline verifier for Ethiopian Fayda national ID QR credentials: library, CLI, and Express, Fastify and Next.js adapters. **Not affiliated with or endorsed by NIDP.**

```js
import { verifyFaydaImage } from 'fayda-verify';

const result = await verifyFaydaImage('./card.jpg');
console.log(result.signature.signatureValid);              // signed by the issuer's key and unaltered
console.log(result.error?.code ?? result.signature.reason); // otherwise why, e.g. NO_QR_FOUND
```

```sh
npx fayda-verify ./card.jpg --json --no-face   # exit 0 verified, 1 invalid, 2 not Fayda, 3 usage, 4 unreadable
```

The whole identity check runs behind one mount point with `FaydaKyc`: consent, the card, the face check compared with the card's photo, every attempt recorded, and a decision (approved, review or rejected). Each step and outcome can be configured, and it is secure by default. Mount it with `faydaKycExpress`, `faydaKycFastify`, `faydaKycRoute` or `kyc.fetch`; the page side is `<fayda-kyc>` from `@fayda-verify/capture` ([docs/kyc.md](https://github.com/OWNER/fayda-verify/blob/main/docs/kyc.md)).

```js
const kyc = new FaydaKyc({ card: { minAge: 18 }, onDecision: (application) => db.save(application) });
app.use('/kyc', faydaKycExpress(kyc));
```

The face liveness check's server side is here too: `LivenessGateway`, mounted with `faydaLivenessExpress`, `faydaLivenessFastify` or `faydaLivenessRoute`. It runs the engine, `@fayda-verify/liveness` (install it alongside), in the same Node.js process ([docs/liveness.md](https://github.com/OWNER/fayda-verify/blob/main/docs/liveness.md)).

**A valid signature does not prove that the presenter is the card's subject, or that the card is current, unrevoked or unexpired.** See [What this does and does not prove](https://github.com/OWNER/fayda-verify#what-this-does-and-does-not-prove).

Full documentation: the [repository README](https://github.com/OWNER/fayda-verify#readme). Apache-2.0.
