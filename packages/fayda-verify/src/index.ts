// fayda-verify — everything in one install: the core parser/verifier, image and PDF scanning, a CLI
// (`npx fayda-verify`), framework adapters (fayda-verify/express, /fastify, /next), the server side of
// the face liveness check (LivenessGateway), and the whole identity check behind one mount (FaydaKyc).
// Not affiliated with or endorsed by the National ID Program (NIDP).

export * from '@fayda-verify/core';
// The scanning FaydaVerifier extends the core one with scan(); it deliberately shadows the core export.
export { FaydaVerifier, scanFayda, verifyFaydaImage, faceAsJpeg, photoAsJpeg, DEFAULT_MAX_INPUT_BYTES, MAX_EDGE } from '@fayda-verify/scan';
export type { ScanInput, ScanOptions, FaceJpegOptions, PhotoJpegOptions } from '@fayda-verify/scan';
export { LivenessGateway, LIVENESS_SESSION_HEADER, LIVENESS_STEPS } from './liveness.js';
export type { CardFace, LivenessCall, LivenessEngineLike, LivenessGatewayOptions, LivenessReason, LivenessReply, LivenessStep, LivenessVerdict } from './liveness.js';
export { FaydaKyc, FaydaKycError, KYC_HEADER, MemoryKycStore } from './kyc.js';
export { MemoryKycEvidenceStore } from './kyc-evidence.js';
export type { KycEvidence, KycEvidenceInfo, KycEvidenceKind, KycEvidenceStore, KycFrameView } from './kyc-evidence.js';
export type {
  FaydaKycOptions,
  KycApplicantView,
  KycApplication,
  KycCardAttempt,
  KycCardCode,
  KycCardOptions,
  KycDecision,
  KycDecisionCode,
  KycEvent,
  KycEvidenceOptions,
  KycFaceAttempt,
  KycFaceMatchOptions,
  KycFaceResult,
  KycLivenessOptions,
  KycReply,
  KycRequest,
  KycStatus,
  KycStep,
  KycStore,
} from './kyc.js';
