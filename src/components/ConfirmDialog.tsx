import React, { useEffect, useRef } from 'react';
import { useFinancials } from '../state/FinancialContext';

/**
 * In-app confirmation dialog (v4.2, P2): replaces every native
 * window.confirm in the app. Renders inside the mp-modal shell,
 * closes on backdrop tap and Escape, focuses the cancel action by
 * default (destructive actions need a deliberate tap), and never
 * blocks the UI thread like a native confirm does.
 */
export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = 'Delete',
  cancelLabel = 'Cancel',
  destructive = true,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { isDark } = useFinancials();
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onCancel]);

  if (!open) return null;

  return (
    <div className="mp-modal-wrap bg-black/75 backdrop-blur-sm" onClick={onCancel} role="presentation">
      <div
        className={`mp-modal ${isDark ? 'text-zinc-100' : 'text-zinc-900'}`}
        role="alertdialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mp-modal-head p-5">
          <h3 className="text-base font-bold">{title}</h3>
        </div>
        <div className="mp-modal-body p-5">
          <p className="text-sm leading-relaxed text-zinc-500">{message}</p>
        </div>
        <div className="mp-modal-foot flex gap-2 p-4">
          <button
            type="button"
            ref={cancelRef}
            className={`flex-1 rounded-xl px-3 py-2.5 text-sm font-semibold ${isDark ? 'bg-zinc-800 text-zinc-200' : 'bg-zinc-100 text-zinc-700'}`}
            onClick={onCancel}
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            className={`flex-1 rounded-xl px-3 py-2.5 text-sm font-bold text-white active:scale-[0.98] ${
              destructive ? 'bg-rose-600' : 'bg-orange-600'
            }`}
            onClick={onConfirm}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
