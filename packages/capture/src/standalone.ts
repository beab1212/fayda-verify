// Entry of the single-file build (dist/standalone/fayda-capture.js), for pages without a bundler:
//
//   <script type="module" src="/vendor/fayda-capture.js"></script>
//   <fayda-capture></fayda-capture>
//
// Loading the file registers <fayda-capture>, <fayda-liveness> and <fayda-kyc>. It also exports everything the package does.

export * from './define.js';
