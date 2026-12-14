// Side-effect entry: `import '@fayda-verify/capture/define'` registers <fayda-capture>, <fayda-liveness> and <fayda-kyc>.

import { defineFaydaCapture, defineFaydaKyc, defineFaydaLiveness } from './index.js';

defineFaydaCapture();
defineFaydaLiveness();
defineFaydaKyc();

export * from './index.js';
