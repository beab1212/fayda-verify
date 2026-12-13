// checkFaydaLiveness(): the face liveness check as one promise, in a full-screen dialog.

import { defineFaydaLiveness } from './index.js';
import type { FaydaLivenessElement } from './liveness.js';
import type { LivenessError, LivenessOptions, LivenessOutcome, LivenessState } from './types.js';

export interface CheckLivenessOptions extends LivenessOptions {
  /** Aborting closes the dialog and resolves with null. */
  signal?: AbortSignal;
  /** Called when the camera or the server fails. The dialog stays open so the user can retry. */
  onError?: (error: LivenessError) => void;
  /** Called on every state change, for analytics. */
  onState?: (state: LivenessState) => void;
}

/**
 * Opens a full-screen face check and resolves with its outcome once the user taps Continue (after a
 * check that passed) or leaves (with the last outcome, or null when no check finished).
 *
 * ```ts
 * const outcome = await checkFaydaLiveness({ endpoint: '/kyc/liveness', lang: 'am' });
 * if (outcome?.passed) await fetch('/kyc/continue', { method: 'POST', body: JSON.stringify({ liveness: outcome.session }) });
 * ```
 *
 * The outcome is advisory: your server looks the verdict up by `outcome.session` (fayda-verify's
 * `gateway.take(session)`) before trusting it.
 */
export function checkFaydaLiveness(options: CheckLivenessOptions = {}): Promise<LivenessOutcome | null> {
  defineFaydaLiveness();
  const { signal, onError, onState, ...settings } = options;
  if (signal?.aborted === true) return Promise.resolve(null);

  return new Promise((resolve) => {
    const dialog = document.createElement('dialog');
    // 100dvh follows mobile browser toolbars; 100vh is the fallback where dvh is unknown.
    dialog.style.cssText = 'position:fixed;inset:0;margin:0;padding:0;border:0;width:100vw;max-width:none;height:100vh;height:100dvh;max-height:none;background:#000;overflow:hidden;';
    const el = document.createElement('fayda-liveness') as FaydaLivenessElement;
    el.style.cssText = 'width:100%;height:100%;aspect-ratio:auto;min-height:0;';
    el.configure(settings);
    el.closable = true;
    el.autostart = true;

    const root = document.documentElement;
    const overflow = root.style.overflow;
    let settled = false;
    let outcome: LivenessOutcome | null = null;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', abort);
      if (dialog.open) dialog.close();
      dialog.remove(); // disconnecting the element stops the camera and the check
      root.style.overflow = overflow;
      resolve(outcome);
    };
    const abort = (): void => {
      outcome = null;
      finish();
    };

    el.addEventListener('fayda-liveness', (e) => {
      outcome = e.detail;
    });
    el.addEventListener('fayda-done', finish);
    el.addEventListener('fayda-cancel', finish);
    el.addEventListener('fayda-error', (e) => onError?.(e.detail));
    el.addEventListener('fayda-state', (e) => {
      const state = e.detail.state;
      // A new check makes the previous outcome void.
      if (state === 'starting') outcome = null;
      onState?.(state);
    });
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
