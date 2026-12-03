/**
 * P2 Android hardware Back (v3.2) — Capacitor 8 `App.addListener('backButton')`.
 *
 * DELIBERATE DESIGN — the listener is only registered while there is
 * something in-app for Back to do (a drawer/modal open, or tab history
 * to go back through). When `enabled` is false NO listener exists, so
 * Android's own default applies untouched: the app is minimised/exited
 * by the OS exactly as it would be with no handler at all. This hook
 * never calls `App.exitApp()` and never forces the Dashboard — forcing
 * either from code was the bug being fixed.
 *
 * Safety guards (web build must never crash):
 *  - `Capacitor.isNativePlatform()` gates registration; on the web the
 *    hook is a no-op and the browser's own Back behaviour is untouched.
 *  - Both Capacitor imports are dynamic, inside try/catch, so a missing
 *    or stubbed plugin can never break rendering.
 *  - Registration is async (`addListener` returns a promise); a
 *    `cancelled` flag + the effect cleanup remove the listener if the
 *    component unmounts or `enabled` flips before registration resolves,
 *    so StrictMode double-mounting can never leave a duplicate listener.
 *  - The callback is read through a ref: re-renders never re-register.
 *
 * `BackButtonListenerEvent.canGoBack` is the *browser* history flag. This
 * app has no browser routing, so it is intentionally ignored here — the
 * in-app tab stack (FinancialContext) is the source of truth, and the
 * caller decides `enabled` from it.
 */

import { useEffect, useRef } from 'react';

export function useAndroidBackButton(enabled: boolean, onBack: () => void): void {
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;

  useEffect(() => {
    if (!enabled) return undefined;
    if (typeof window === 'undefined') return undefined;

    let cancelled = false;
    let remove: (() => void) | undefined;

    void (async () => {
      try {
        const { Capacitor } = await import('@capacitor/core');
        if (cancelled) return;
        if (!Capacitor.isNativePlatform()) return;
        const { App } = await import('@capacitor/app');
        if (cancelled) return;
        const handle = await App.addListener('backButton', () => {
          onBackRef.current();
        });
        if (cancelled) {
          await handle.remove().catch(() => undefined);
          return;
        }
        remove = () => {
          void handle.remove().catch(() => undefined);
        };
      } catch {
        // No Capacitor runtime (plain web/PWA build): nothing to do.
        remove = undefined;
      }
    })();

    return () => {
      cancelled = true;
      remove?.();
    };
  }, [enabled]);
}
