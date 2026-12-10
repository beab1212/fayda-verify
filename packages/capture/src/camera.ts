// Camera access: opening the stream, mapping browser errors to stable codes, torch and device switching.

import { FaydaCaptureError } from './errors.js';

export interface CameraRequest {
  facing: 'environment' | 'user';
  /** Use exactly this camera (from `switchCamera`) instead of choosing by `facing`. */
  deviceId?: string | undefined;
  /** Ideal long edge of the stream in pixels. */
  resolution: number;
  /** Whether the view is taller than wide, so the stream is asked for in the same orientation. */
  portrait: boolean;
}

// Constraint names that are not in every TypeScript DOM library version.
type ExtendedCapabilities = MediaTrackCapabilities & { torch?: boolean; focusMode?: string[] };
type ExtendedConstraintSet = MediaTrackConstraintSet & { torch?: boolean; focusMode?: string; resizeMode?: ConstrainDOMString };

export class Camera {
  readonly stream: MediaStream;
  readonly track: MediaStreamTrack;
  readonly #video: HTMLVideoElement;
  #torch = false;

  constructor(stream: MediaStream, track: MediaStreamTrack, video: HTMLVideoElement) {
    this.stream = stream;
    this.track = track;
    this.#video = video;
  }

  get deviceId(): string | undefined {
    return this.track.getSettings().deviceId;
  }

  /** `'user'`, `'environment'`, or undefined when the device does not say (most desktop webcams). */
  get facing(): string | undefined {
    return this.track.getSettings().facingMode;
  }

  get torchAvailable(): boolean {
    const caps = this.track.getCapabilities?.() as ExtendedCapabilities | undefined;
    return caps?.torch === true;
  }

  get torchOn(): boolean {
    return this.#torch;
  }

  async setTorch(on: boolean): Promise<void> {
    await this.track.applyConstraints({ advanced: [{ torch: on } as ExtendedConstraintSet] });
    this.#torch = on;
  }

  stop(): void {
    for (const t of this.stream.getTracks()) t.stop();
    if (this.#video.srcObject === this.stream) this.#video.srcObject = null;
  }
}

function mapError(err: unknown): FaydaCaptureError {
  const name = err instanceof Error ? err.name : '';
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return new FaydaCaptureError('CAMERA_DENIED', 'camera access was not allowed');
    case 'NotFoundError':
    case 'OverconstrainedError':
      return new FaydaCaptureError('CAMERA_NOT_FOUND', 'no suitable camera was found');
    case 'NotReadableError':
    case 'AbortError':
      return new FaydaCaptureError('CAMERA_IN_USE', 'the camera is in use or failed to start');
    default:
      return new FaydaCaptureError('CAMERA_FAILED', 'the camera could not be started');
  }
}

/** Why the camera cannot even be asked for, or null if it can. */
export function cameraBlocker(): FaydaCaptureError | null {
  if (typeof window !== 'undefined' && window.isSecureContext === false) {
    return new FaydaCaptureError('INSECURE_CONTEXT', 'the camera needs a secure context (HTTPS or localhost)');
  }
  if (typeof navigator === 'undefined' || typeof navigator.mediaDevices?.getUserMedia !== 'function') {
    return new FaydaCaptureError('CAMERA_UNSUPPORTED', 'this browser has no camera API');
  }
  return null;
}

/** Opens a camera into `video` and resolves once frames are flowing. Rejects with a FaydaCaptureError. */
export async function openCamera(video: HTMLVideoElement, request: CameraRequest): Promise<Camera> {
  const blocker = cameraBlocker();
  if (blocker !== null) throw blocker;
  const long = request.resolution;
  const short = Math.round((long * 9) / 16);
  const wanted: ExtendedConstraintSet = {
    ...(request.deviceId !== undefined ? { deviceId: { exact: request.deviceId } } : { facingMode: { ideal: request.facing } }),
    width: { ideal: request.portrait ? short : long },
    height: { ideal: request.portrait ? long : short },
    // Prefer a native camera mode over a cropped and rescaled one: cropping a portrait picture to a
    // landscape shape would zoom in and push the card out of view.
    resizeMode: { ideal: 'none' },
  };
  const constraints: MediaStreamConstraints = { audio: false, video: wanted };
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia(constraints);
  } catch (err) {
    throw mapError(err);
  }
  const track = stream.getVideoTracks()[0];
  if (track === undefined) {
    for (const t of stream.getTracks()) t.stop();
    throw new FaydaCaptureError('CAMERA_FAILED', 'the camera returned no video');
  }
  const camera = new Camera(stream, track, video);
  try {
    video.srcObject = stream;
    video.muted = true;
    video.playsInline = true;
    await video.play();
    if (video.videoWidth === 0) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timeout')), 8000);
        video.addEventListener(
          'loadedmetadata',
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true },
        );
      });
    }
  } catch {
    camera.stop();
    throw new FaydaCaptureError('CAMERA_FAILED', 'the camera preview could not be started');
  }
  // A dense QR code needs sharp focus; ask for continuous autofocus where the camera offers it.
  const caps = track.getCapabilities?.() as ExtendedCapabilities | undefined;
  if (caps?.focusMode?.includes('continuous')) {
    void track.applyConstraints({ advanced: [{ focusMode: 'continuous' } as ExtendedConstraintSet] }).catch(() => undefined);
  }
  return camera;
}

/** The ids of all cameras. Labels are not read, and ids are only meaningful after permission. */
export async function cameraIds(): Promise<string[]> {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter((d) => d.kind === 'videoinput' && d.deviceId !== '').map((d) => d.deviceId);
  } catch {
    return [];
  }
}
