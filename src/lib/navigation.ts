/**
 * P2 navigation helpers (v3.2) — pure functions, no DOM/storage.
 *
 * The app has no router: `activeTab` is a plain string switched in App.tsx.
 * The history is an in-memory stack of tab ids, oldest first, newest last.
 * Forward navigation pushes; Back pops. The stack is session-only on
 * purpose: it records where THIS session has been, and a fresh launch
 * always starts on the Dashboard (deep links / an initial tab are not a
 * feature of this app, so there is nothing to restore from a URL).
 *
 * Rules (Hamza's bug: Back jumped straight to the Dashboard):
 *  - Pushing the tab that is already on top is a no-op (no duplicate).
 *  - The stack is capped at NAV_STACK_CAP entries; older entries drop off
 *    the bottom, the current tab is never dropped by a push.
 *  - Popping an empty / single-entry stack returns null: the caller must
 *    stay on the current tab (on Android, no back listener is registered
 *    in that state at all, so the OS default applies — see useAndroidBack).
 *  - Scroll positions are kept per tab in a separate store: the position
 *    is recorded when LEAVING a tab and restored only when returning via
 *    Back. Forward navigation scrolls to the top. The store is a plain
 *    Map and never throws when a tab has no saved position.
 */

export const NAV_STACK_CAP = 20;

/** Push `tab` onto `stack`. Returns the stack unchanged when `tab` is already on top. */
export function pushTab(stack: readonly string[], tab: string): string[] {
  if (stack.length > 0 && stack[stack.length - 1] === tab) return [...stack];
  const next = [...stack, tab];
  return next.length > NAV_STACK_CAP ? next.slice(next.length - NAV_STACK_CAP) : next;
}

/**
 * Pop one entry. Returns null when there is nowhere to go back to
 * (0 or 1 entries). Otherwise returns the shortened stack and the tab
 * that is now on top (the previous tab/step).
 */
export function popTab(stack: readonly string[]): { stack: string[]; tab: string } | null {
  if (stack.length <= 1) return null;
  const next = stack.slice(0, -1);
  return { stack: next, tab: next[next.length - 1] };
}

/** Per-tab scroll positions, keyed by tab id. */
export interface TabScrollStore {
  save(tab: string, y: number): void;
  get(tab: string): number | undefined;
}

export function createTabScrollStore(): TabScrollStore {
  const positions = new Map<string, number>();
  return {
    save(tab: string, y: number): void {
      if (!tab) return;
      const safe = Number.isFinite(y) ? Math.max(0, Math.round(y)) : 0;
      positions.set(tab, safe);
    },
    get(tab: string): number | undefined {
      return positions.get(tab);
    },
  };
}

/** window.scrollY guarded for non-browser (test/SSR) environments. */
export function currentScrollY(): number {
  if (typeof window === 'undefined') return 0;
  const y = window.scrollY;
  return Number.isFinite(y) ? y : 0;
}
