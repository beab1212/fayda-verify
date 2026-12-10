// captureFaydaCard(): the whole flow as one promise, in a full-screen dialog.

import { FaydaCaptureElement } from './element.js';
import { defineFaydaCapture } from './index.js';
import type { CaptureError, CaptureOptions, CaptureState, FaydaCapture } from './types.js';

export interface CaptureCardOptions extends CaptureOptions {
  /** Aborting closes the dialog and resolves with null. */
  signal?: AbortSignal;
  /** Called when the camera or decoder fails. The dialog stays open so the user can retry or upload. */
  onError?: (error: CaptureError) => void;
  /** Called on every state change, for analytics. */
  onState?: (state: CaptureState) => void;
}

/**
 * Opens a full-screen camera, waits for the user to capture their Fayda card, and resolves with the
 * capture once they tap Done on the success screen, or with null if they leave without capturing.
 *
 * ```ts
 * const shot = await captureFaydaCard({ lang: 'am' });
 * if (shot) await fetch('/kyc/card', { method: 'POST', body: shot.image });
 * ```
 *
 * The photo is taken automatically, and only on a frame in which the card's QR code was decoded as a
 * Fayda credential. `shot.result` is computed in the browser: verify `shot.image` or
 * `shot.payloadBytes` again on your server before trusting it.
 */
export function captureFaydaCard(options: CaptureCardOptions = {}): Promise<FaydaCapture | null> {
  defineFaydaCapture();
  const { signal, onError, onState, ...settings } = options;
  if (signal?.aborted === true) return Promise.resolve(null);

  return new Promise((resolve) => {
    const dialog = document.createElement('dialog');
    // 100dvh follows mobile browser toolbars; 100vh is the fallback where dvh is unknown.
    dialog.style.cssText = 'position:fixed;inset:0;margin:0;padding:0;border:0;width:100vw;max-width:none;height:100vh;height:100dvh;max-height:none;background:#000;overflow:hidden;';
    const el = document.createElement('fayda-capture') as FaydaCaptureElement;
    el.style.cssText = 'width:100%;height:100%;aspect-ratio:auto;min-height:0;';
    el.configure(settings);
    el.closable = true;
    el.autostart = true;

    const root = document.documentElement;
    const overflow = root.style.overflow;
    let settled = false;
    const finish = (value: FaydaCapture | null): void => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', abort);
      if (dialog.open) dialog.close();
      dialog.remove(); // disconnecting the element stops the camera and the decoder
      root.style.overflow = overflow;
      resolve(value);
    };
    const abort = (): void => finish(null);

    // The capture arrives on "Use Photo"; the dialog stays for the success screen until "Done".
    let captured: FaydaCapture | null = null;
    el.addEventListener('fayda-capture', (e) => {
      captured = e.detail;
    });
    el.addEventListener('fayda-done', () => finish(captured));
    el.addEventListener('fayda-cancel', () => finish(captured));
    el.addEventListener('fayda-error', (e) => onError?.(e.detail));
    el.addEventListener('fayda-state', (e) => onState?.(e.detail.state));
    // Escape on a modal dialog fires `cancel`; route it through the element so its camera stops first.
    dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      el.cancel();
    });
    signal?.addEventListener('abort', abort, { once: true });

    dialog.append(el);
    document.body.append(dialog);
    root.style.overflow = 'hidden';
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
  });
}
