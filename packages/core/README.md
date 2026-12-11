# @fayda-verify/core

Zero-dependency, offline parser and signature verifier for Ethiopian Fayda national ID QR credentials. Runs in Node 22+, Bun, Deno and browsers (via `verifyFaydaAsync`). **Not affiliated with or endorsed by NIDP.**

```js
import { verifyFayda } from '@fayda-verify/core';

const result = verifyFayda(qrText);
console.log(result.signature.signatureValid);              // signed by the issuer's key and unaltered
console.log(result.error?.code ?? result.signature.reason); // otherwise why
```

**A valid signature does not prove that the presenter is the card's subject, or that the card is current, unrevoked or unexpired.** Read [What this does and does not prove](https://github.com/OWNER/fayda-verify#what-this-does-and-does-not-prove) before relying on it.

Need photo, PDF or CLI input? Install [`fayda-verify`](https://www.npmjs.com/package/fayda-verify) instead. Full documentation is in the [repository README](https://github.com/OWNER/fayda-verify#readme), along with [SPEC.md](https://github.com/OWNER/fayda-verify/blob/main/SPEC.md) and [SECURITY.md](https://github.com/OWNER/fayda-verify/blob/main/SECURITY.md).

Apache-2.0.
