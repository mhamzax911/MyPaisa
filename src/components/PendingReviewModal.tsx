import React, { useState } from 'react';
import { useFinancials } from '../state/FinancialContext';
import { useModalBack } from '../lib/modalStack';
import {
  Bell,
  CheckCircle2,
  XCircle,
  Clock,
  ArrowUpRight,
  ArrowDownRight,
  X,
  Sparkles
} from 'lucide-react';
import { ConfirmDialog } from './ConfirmDialog';

export const PendingReviewModal: React.FC = () => {
  const {
    pendingTransactions,
    approvePendingTransaction,
    rejectPendingTransaction,
    isPendingReviewOpen,
    setIsPendingReviewOpen,
    userProfile,
    isDark,
  } = useFinancials();

  // P2 hardware Back closes this modal only, returning to the same tab.
  useModalBack(isPendingReviewOpen, () => {
    setIsPendingReviewOpen(false);
    return true;
  });

  // Per-item flag overrides, editable at approval (P1-8).
  const [flagOverrides, setFlagOverrides] = useState<Record<string, { includeInHistory: boolean; affectsWallet: boolean }>>({});
  const [approveError, setApproveError] = useState('');
  const [rejectTxId, setRejectTxId] = useState<string | null>(null);

  const flagsFor = (tx: { id: string; includeInHistory?: boolean; affectsWallet?: boolean }) =>
    flagOverrides[tx.id] ?? { includeInHistory: tx.includeInHistory ?? true, affectsWallet: tx.affectsWallet ?? true };

  if (!isPendingReviewOpen) return null;


  return (
    <div className="mp-modal-wrap bg-black/70 backdrop-blur-md animate-in fade-in duration-200">
      <div className={`mp-modal ${isDark ? 'text-zinc-100' : 'text-slate-800'}`}>
        {/* Header */}
        <div className="mp-modal-head p-5 flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <div className="h-10 w-10 rounded-2xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center text-amber-500 font-bold relative">
              <Bell className="h-5 w-5" />
              {pendingTransactions.length > 0 && (
                <span className="absolute -top-1 -right-1 h-5 w-5 rounded-full bg-amber-500 text-zinc-950 font-mono text-[10px] font-bold flex items-center justify-center">
                  {pendingTransactions.length}
                </span>
              )}
            </div>
            <div>
              <h3 className="text-base font-bold tracking-tight">Pending Initialization Items</h3>
              <p className="text-xs text-zinc-500">Review quick logs before adding to core financials</p>
            </div>
          </div>
          <button
            onClick={() => setIsPendingReviewOpen(false)}
            className={`p-2 rounded-xl transition-colors ${
              isDark ? 'hover:bg-zinc-800 text-zinc-400' : 'hover:bg-slate-200 text-slate-500'
            }`}
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Content List */}
        <div className="mp-modal-body p-5 flex flex-col gap-4">
          {approveError && (
            <p className="rounded-xl bg-rose-500/10 border border-rose-500/20 p-3 text-xs font-semibold text-rose-500" role="alert">
              {approveError}
            </p>
          )}
          {pendingTransactions.length === 0 ? (
            <div className="py-12 text-center flex flex-col items-center gap-3">
              <div className="h-12 w-12 rounded-full bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-500">
                <Sparkles className="h-6 w-6" />
              </div>
              <p className="text-sm font-bold">All Pending Items Initialized!</p>
              <p className="text-xs text-zinc-500 max-w-xs">
                No unapproved quick capture logs. You can add quick income or expenses anytime with the Quick Log button.
              </p>
            </div>
          ) : (
            pendingTransactions.map((tx) => (
              <div
                key={tx.id}
                className={`p-4 rounded-2xl border transition-all ${
                  isDark
                    ? 'bg-zinc-900/90 border-zinc-800'
                    : 'bg-white border-slate-200 shadow-xs'
                }`}
              >
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div
                    className={`h-10 w-10 rounded-xl flex items-center justify-center shrink-0 ${
                      tx.type === 'income'
                        ? 'bg-emerald-500/10 text-emerald-500 border border-emerald-500/20'
                        : 'bg-rose-500/10 text-rose-500 border border-rose-500/20'
                    }`}
                  >
                    {tx.type === 'income' ? <ArrowUpRight className="h-5 w-5" /> : <ArrowDownRight className="h-5 w-5" />}
                  </div>
                  <div>
                    <span className="font-bold text-sm block tracking-tight">{tx.title}</span>
                    <div className="flex items-center gap-2 text-xs text-zinc-500 font-medium mt-0.5">
                      <span className="bg-zinc-500/10 px-2 py-0.5 rounded-md text-[10px] font-semibold text-amber-500">
                        {tx.mainCategory}
                      </span>
                      <span className="flex items-center gap-1">
                        <Clock className="h-3 w-3" />
                        {new Date(tx.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-3">
                  <span className={`font-mono text-base font-bold ${tx.type === 'income' ? 'text-emerald-500' : 'text-rose-500'}`}>
                    {tx.type === 'income' ? '+' : '-'}{userProfile.currencySymbol}{tx.amount.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                  </span>

                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => {
                        const flags = flagsFor(tx);
                        const ok = approvePendingTransaction(tx.id, {
                          includeInHistory: flags.includeInHistory,
                          affectsWallet: flags.affectsWallet,
                          accountId: flags.affectsWallet ? tx.accountId : undefined,
                        });
                        if (!ok) {
                          setApproveError('Approval blocked — the wallet does not have enough funds. The record stays pending; lower the amount or pick another wallet.');
                        } else {
                          setApproveError('');
                        }
                      }}
                      className="p-2 rounded-xl bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-500 transition-colors"
                      title="Approve & Initialize"
                    >
                      <CheckCircle2 className="h-5 w-5" />
                    </button>
                    <button
                      onClick={() => setRejectTxId(tx.id)}
                      className="p-2 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 text-rose-500 transition-colors"
                      title="Reject & Delete"
                    >
                      <XCircle className="h-5 w-5" />
                    </button>
                  </div>
                </div>
              </div>
              <div className="mt-3 flex flex-wrap gap-4 border-t border-zinc-500/10 pt-3">
                <label className="flex items-center gap-1.5 text-[11px] font-semibold text-zinc-400">
                  <input
                    type="checkbox"
                    checked={flagsFor(tx).includeInHistory}
                    onChange={(e) => setFlagOverrides((prev) => ({ ...prev, [tx.id]: { ...flagsFor(tx), includeInHistory: e.target.checked } }))}
                    className="h-4 w-4 rounded"
                  />
                  Add to history
                </label>
                <label className="flex items-center gap-1.5 text-[11px] font-semibold text-zinc-400">
                  <input
                    type="checkbox"
                    checked={flagsFor(tx).affectsWallet}
                    onChange={(e) => setFlagOverrides((prev) => ({ ...prev, [tx.id]: { ...flagsFor(tx), affectsWallet: e.target.checked } }))}
                    className="h-4 w-4 rounded"
                  />
                  Affects wallet balance
                </label>
              </div>
              </div>
            ))
          )}
        </div>
        <div className="mp-modal-foot flex p-4">
          <button
            type="button"
            onClick={() => setIsPendingReviewOpen(false)}
            className="flex-1 rounded-2xl border border-zinc-800 bg-zinc-900 px-5 py-3 text-sm font-bold text-zinc-300"
          >
            Close
          </button>
        </div>
      </div>
      <ConfirmDialog
        open={rejectTxId !== null}
        title="Reject this pending record?"
        message="The record will be deleted and will not be added to your finances."
        confirmLabel="Reject & delete"
        onConfirm={() => {
          if (rejectTxId) rejectPendingTransaction(rejectTxId);
          setRejectTxId(null);
        }}
        onCancel={() => setRejectTxId(null)}
      />
    </div>
  );
};
