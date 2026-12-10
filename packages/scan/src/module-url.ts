// The URL of this module, used to resolve the bundled zxing WebAssembly file from local disk.
// import.meta is only valid in the ESM build; the CommonJS build replaces this file after compilation
// (scripts/write-dist-pkg.mjs writes a __filename-based equivalent).
// @ts-ignore TS1343 in the CommonJS compilation, which is then replaced.
export const moduleUrl: string = import.meta.url;
