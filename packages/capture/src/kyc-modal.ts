// startFaydaKyc(): the whole identity check as one promise, in a full-screen dialog.

import { defineFaydaCapture, defineFaydaKyc, defineFaydaLiveness } from './index.js';
import type { FaydaKycElement, KycError, KycOptions } from './kyc.js';
import type { KycResult } from './kyc-view.js';

export interface StartKycOptions extends KycOptions {
  /** Aborting closes the dialog and resolves with the result so far. */
  signal?: AbortSignal;
  /** Called when the server cannot be reached or fails. The dialog stays open so the user can retry. */
  onError?: (error: KycError) => void;
  /** Called on every screen change, for analytics. */
  onStep?: (screen: string) => void;
}

/**
 * Opens the identity check full screen: consent, the card, the face check, the decision. Resolves
 * once the user taps Done on the decision, or leaves: with the server's decision, the application
 * still under way (`status: 'in-progress'`, to pick up later), or null when none was started.
 *
 * ```ts
 * const result = await startFaydaKyc({ endpoint: '/kyc', lang: 'am' });
 * if (result?.status === 'approved') location.assign('/welcome');
 * ```
 *
 * The result is advisory: your server acts on its own record (FaydaKyc's `onDecision`).
 */
export function startFaydaKyc(options: StartKycOptions = {}): Promise<KycResult | null> {
  defineFaydaCapture();
  defineFaydaLiveness();
  defineFaydaKyc();
  const { signal, onError, onStep, ...settings } = options;
  if (signal?.aborted === true) return Promise.resolve(null);

  return new Promise((resolve) => {
    const dialog = document.createElement('dialog');
    // 100dvh follows mobile browser toolbars; 100vh is the fallback where dvh is unknown.
    dialog.style.cssText = 'position:fixed;inset:0;margin:0;padding:0;border:0;width:100vw;max-width:none;height:100vh;height:100dvh;max-height:none;background:#000;overflow:hidden;';
    const el = document.createElement('fayda-kyc') as FaydaKycElement;
    el.style.cssText = 'width:100%;height:100%;aspect-ratio:auto;min-height:0;border-radius:0;';
    el.configure(settings);
    el.closable = true;

    const root = document.documentElement;
    const overflow = root.style.overflow;
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', finish);
      const app = el.application;
      if (dialog.open) dialog.close();
      dialog.remove(); // disconnecting the element stops any camera
      root.style.overflow = overflow;
      resolve(app === null ? null : { status: app.status, application: app });
    };

    el.addEventListener('fayda-done', finish);
    el.addEventListener('fayda-cancel', finish);
    el.addEventListener('fayda-error', (e) => onError?.(e.detail));
    el.addEventListener('fayda-step', (e) => onStep?.(e.detail.screen));
    // Escape on a modal dialog fires `cancel`; route it through the element so a camera stops first.
    dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      el.cancel();
    });
    signal?.addEventListener('abort', finish, { once: true });

    dialog.append(el);
    document.body.append(dialog);
    root.style.overflow = 'hidden';
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
  });
}
