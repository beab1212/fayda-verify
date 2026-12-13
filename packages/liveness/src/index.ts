// @fayda-verify/liveness — the face liveness engine behind fayda-verify's LivenessGateway, in Node.js
// only: no Python, no native face library, no network. It finds faces with YuNet and compares them
// with SFace (both ONNX models, shipped in models/), run by a small ONNX runtime whose arithmetic is
// WebAssembly SIMD, in worker threads. It asks for head movements in an order drawn at random per
// check, decides from the frames whether a live person is there, and compares the live face with the
// photo in a verified card's QR code.
//
// Not affiliated with or endorsed by the National ID Program (NIDP).

export { LivenessEngine, LivenessEngineError } from './engine.js';
export type { EngineView, LivenessEngineOptions } from './engine.js';
export { CHALLENGES, DEFAULT_POOL, DEPTH_CHALLENGES, drawChallenges, RULES } from './rules.js';
export type { Challenge, Check, Hint, Reason, Rng, Verdict, View } from './rules.js';
export { conditionFor, SFACE_THRESHOLDS } from './card.js';
export type { Condition } from './card.js';
