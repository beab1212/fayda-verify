// Side-effect entry: `import '@fayda-verify/capture/define'` registers <fayda-capture> and <fayda-liveness>.

import { defineFaydaCapture, defineFaydaLiveness } from './index.js';

defineFaydaCapture();
defineFaydaLiveness();

export * from './index.js';
