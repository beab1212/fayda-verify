# Recipe: telco SIM registration

**Goal:** at the point of sale, confirm that the subscriber's Fayda credential verifies and record the card number against the SIM, without collecting more personal data than registration requires.

## Approach: predicate mode first

The agent's app captures the card. The backend needs three answers: is the credential genuine, does the FAN match what was entered, and is the subscriber an adult. Predicate mode returns exactly those and no personal data.

```js
import { FaydaVerifier, toPredicates } from 'fayda-verify';

const verifier = new FaydaVerifier({ publicKeys: [pinnedNidpV4], acceptVersions: [4] });

export async function checkSubscriber(cardPhoto, enteredFan) {
  // Reduce the scan to predicates straight away; the full result never leaves this function.
  const p = toPredicates(await verifier.scan(cardPhoto), { fan: enteredFan });
  // p = { signatureValid, isOver18, genderMatches, fanMatchesExpected, code }
  return p.signatureValid && p.fanMatchesExpected === true && p.isOver18 === true;
}
```

If the agent's app decodes the QR itself and sends the text, `verifier.check(qrText, { fan: enteredFan })` gives the same predicates without an image.

As an HTTP endpoint, with the adapter in predicate mode:

```js
import express from 'express';
import { faydaExpress } from 'fayda-verify/express';

const app = express();
app.post(
  '/sim/register',
  faydaExpress({
    publicKeys: [pinnedNidpV4],
    acceptVersions: [4],
    mode: 'predicate',
    expect: (req) => ({ fan: req.headers['x-entered-fan'] }),
  }),
  (req, res) => {
    const { signatureValid, isOver18, fanMatchesExpected, code } = req.fayda;
    if (!signatureValid) return res.status(422).json({ code });           // show the ERROR_HINTS text to the agent
    if (fanMatchesExpected !== true) return res.status(409).json({ code: 'FAN_MISMATCH' });
    if (isOver18 !== true) return res.status(403).json({ code: 'NOT_ADULT_OR_UNKNOWN' });
    // Register the SIM against the FAN the agent entered, which the credential has just confirmed.
    return res.json({ registered: true });
  },
);
```

## Notes

- `isOver18` depends on the `D` field being the Gregorian date of birth (observed, not confirmed by NIDP; see [SPEC.md](../../SPEC.md#d-field)). Treat `null` as "cannot confirm".
- The agent should still compare the card photo with the subscriber. Registering a SIM against a borrowed card is the fraud this check cannot catch on its own.
- Retain the FAN-to-MSISDN link as your licence requires. Do not retain the face.
- `meta.attempts` in the full result (use `mode: 'redacted'` for logs) tells you which shops have capture problems.
