/**
 * P2 modal back-stack (v3.2) — who handles Android hardware Back first.
 *
 * Every open overlay (modal, drawer-adjacent sheet, lightbox) registers
 * one handler while it is open and unregisters on close/unmount. The
 * hardware-back handler in App asks the stack from the TOPMOST entry
 * down: the first handler that returns true has handled the press
 * (closed itself, or stepped back inside itself) and nothing else runs.
 * A handler returning false means "not mine" and the next entry is tried.
 *
 * Registration order = opening order: a modal that opens later registers
 * later and is therefore on top. A lightbox opened from inside a modal
 * registers after the modal, so Back closes the lightbox first and the
 * modal stays open on the same tab/step — exactly the behaviour required.
 *
 * Handlers are stored behind a ref in `useModalBack`, so a re-render never
 * creates a duplicate entry; React StrictMode's mount/unmount/remount
 * cycle registers, unregisters, then registers again, leaving one entry.
 * This module holds no user data — only handler functions.
 */

import { useEffect, useRef, useState } from 'react';

export type ModalBackHandler = () => boolean;

interface Entry {
  id: number;
  handler: ModalBackHandler;
}

let nextId = 1;
const stack: Entry[] = [];
const depthListeners = new Set<(depth: number) => void>();

function notifyDepth(): void {
  for (const cb of depthListeners) cb(stack.length);
}

/**
 * Register a handler while `active` is true. Returns an unregister
 * function (also run automatically by the hook's cleanup). The `id`
 * is only used to keep registrations distinct in debug output.
 */
export function registerModalBack(handler: ModalBackHandler): () => void {
  const entry: Entry = { id: nextId++, handler };
  stack.push(entry);
  notifyDepth();
  let removed = false;
  return () => {
    if (removed) return;
    removed = true;
    const i = stack.indexOf(entry);
    if (i !== -1) stack.splice(i, 1);
    notifyDepth();
  };
}

/** Ask the topmost handler first; true when some overlay handled the press. */
export function handleModalBack(): boolean {
  for (let i = stack.length - 1; i >= 0; i--) {
    try {
      if (stack[i].handler()) return true;
    } catch {
      // A broken handler must never swallow Back for everything below it.
      continue;
    }
  }
  return false;
}

/** How many overlays are currently registered (0 = none open). */
export function modalBackDepth(): number {
  return stack.length;
}

/** React state mirror of the stack depth, for the hardware-back hook. */
export function useModalBackDepth(): number {
  const [depth, setDepth] = useState<number>(() => stack.length);
  useEffect(() => {
    const cb = (d: number) => setDepth(d);
    depthListeners.add(cb);
    // A modal may have registered between render and effect.
    setDepth(stack.length);
    return () => {
      depthListeners.delete(cb);
    };
  }, []);
  return depth;
}

/**
 * Register `handler` while `active` is true. `handler` is read through a
 * ref, so callers can pass an inline closure (step state, close fn) and
 * the registration itself never churns on re-render.
 */
export function useModalBack(active: boolean, handler: ModalBackHandler): void {
  const handlerRef = useRef(handler);
  handlerRef.current = handler;
  useEffect(() => {
    if (!active) return undefined;
    return registerModalBack(() => handlerRef.current());
  }, [active]);
}
