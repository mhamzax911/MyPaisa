import React, { useState } from 'react';
import { useFinancials } from '../state/FinancialContext';
import { useModalBack } from '../lib/modalStack';
import { ConfirmDialog } from './ConfirmDialog';
import { Target, Plus, Shield, Laptop, Plane, Trophy, Trash2, ArrowUpRight, ArrowDownLeft, HandCoins, Pencil, X } from 'lucide-react';

export const GoalsView: React.FC = () => {
  const { goals, addGoal, updateGoal, contributeToGoal, withdrawFromGoal, deleteGoal, deleteGoalContribution, accounts, userProfile, isDark } = useFinancials();


  const [isAdding, setIsAdding] = useState(false);
  const [title, setTitle] = useState('');
  const [targetAmount, setTargetAmount] = useState('');
  const [currentAmount, setCurrentAmount] = useState('0');
  const [deadline, setDeadline] = useState(
    new Date(Date.now() + 180 * 86400000).toISOString().split('T')[0]
  );
  const [category, setCategory] = useState('Emergency');
  const [notes, setNotes] = useState('');

  // Contribution / Withdrawal Modal State
  const [selectedGoalId, setSelectedGoalId] = useState<string | null>(null);
  const [actionType, setActionType] = useState<'deposit' | 'withdraw'>('deposit');
  const [fundAmount, setFundAmount] = useState('');
  const [fundAffectsWallet, setFundAffectsWallet] = useState(false);
  const [fundWalletId, setFundWalletId] = useState('');
  const [fundMsg, setFundMsg] = useState('');
  const [confirmDeleteGoalId, setConfirmDeleteGoalId] = useState<string | null>(null);
  const [confirmDeleteContribution, setConfirmDeleteContribution] = useState<{ goalId: string; contributionId: string } | null>(null);
  const [goalMsg, setGoalMsg] = useState('');
  const [returnWalletId, setReturnWalletId] = useState('');
  const [createAffectsWallet, setCreateAffectsWallet] = useState(false);
  const [createWalletId, setCreateWalletId] = useState('');
  const [createMsg, setCreateMsg] = useState('');
  const [expandedGoalId, setExpandedGoalId] = useState<string | null>(null);
  const [editingGoal, setEditingGoal] = useState<string | null>(null);

  // P2 hardware Back closes the fund modal only, returning to the Goals tab.
  useModalBack(selectedGoalId !== null, () => {
    setSelectedGoalId(null);
    return true;
  });
  const [editTitle, setEditTitle] = useState('');
  const [editTarget, setEditTarget] = useState('');
  const [editDeadline, setEditDeadline] = useState('');
  const [editNotes, setEditNotes] = useState('');

  const handleCreateGoal = (e: React.FormEvent) => {
    e.preventDefault();
    const target = parseFloat(targetAmount);
    const curr = parseFloat(currentAmount) || 0;
    if (title.trim() && !isNaN(target) && target > 0) {
      const res = addGoal(
        {
          title,
          targetAmount: target,
          currentAmount: curr,
          deadline,
          category,
          icon: 'Target',
          color: '#10B981',
          notes,
        },
        { affectsWallet: createAffectsWallet, accountId: createAffectsWallet ? createWalletId : undefined }
      );
      if (!res.ok) {
        setCreateMsg(res.message);
        return;
      }
      setTitle('');
      setTargetAmount('');
      setCurrentAmount('0');
      setNotes('');
      setCreateAffectsWallet(false);
      setCreateMsg('');
      setIsAdding(false);
    }
  };

  const handleFundSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const amt = parseFloat(fundAmount);
    if (selectedGoalId && !isNaN(amt) && amt > 0) {
      const res =
        actionType === 'deposit'
          ? contributeToGoal(selectedGoalId, amt, { affectsWallet: fundAffectsWallet, accountId: fundAffectsWallet ? fundWalletId : undefined })
          : withdrawFromGoal(selectedGoalId, amt, { affectsWallet: fundAffectsWallet, accountId: fundAffectsWallet ? fundWalletId : undefined });
      if (!res.ok) {
        setFundMsg(res.message);
        return;
      }
      setFundAmount('');
      setFundMsg('');
      setFundAffectsWallet(false);
      setSelectedGoalId(null);
    }
  };

  return (
    <div className="flex flex-col gap-6 animate-in fade-in duration-300 pb-16 md:pb-6">
      {/* Header */}
      <div className={`flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-5 sm:p-7 rounded-[2rem] border shadow-xl transition-colors ${
        isDark ? 'bg-[#131316] border-zinc-800' : 'bg-white border-zinc-200'
      }`}>
        <div>
          <div className="flex items-center gap-2 mb-1">
            <Target className="h-5 w-5 text-indigo-500" />
            <h2 className={`text-xl font-bold tracking-tight ${isDark ? 'text-white' : 'text-zinc-900'}`}>
              Savings & Financial Goals
            </h2>
          </div>
          <p className="text-xs text-zinc-500 font-medium">
            Set clear targets for emergency funds, major purchases, or future vacations with deposit and withdrawal tracking.
          </p>
        </div>

        <button
          onClick={() => setIsAdding(!isAdding)}
          className="flex items-center justify-center gap-2 rounded-2xl bg-indigo-600 px-5 py-3 text-xs font-bold text-white shadow-lg shadow-indigo-500/20 hover:bg-indigo-500 transition-all uppercase tracking-wider"
        >
          <Plus className="h-4 w-4" />
          {isAdding ? 'Close Form' : 'Create New Goal'}
        </button>
      </div>

      {/* Add Goal Form */}
      {isAdding && (
        <form
          onSubmit={handleCreateGoal}
          className={`rounded-[2rem] border p-5 sm:p-7 shadow-xl flex flex-col gap-4 animate-in slide-in-from-top-2 ${
            isDark ? 'bg-[#131316] border-zinc-800' : 'bg-white border-zinc-200'
          }`}
        >
          <h3 className={`text-sm font-bold border-b pb-2 ${isDark ? 'text-white border-zinc-800' : 'text-zinc-900 border-zinc-200'}`}>
            Define Goal Target
          </h3>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="text-xs font-medium text-zinc-500 block mb-1">Goal Title *</label>
              <input autoCapitalize="sentences" spellCheck={true} inputMode="text" enterKeyHint="next"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. House Down Payment"
                className={`w-full rounded-xl border px-3.5 py-2.5 text-xs focus:border-indigo-500 focus:outline-none ${
                  isDark ? 'border-zinc-800 bg-zinc-900 text-zinc-100 placeholder-zinc-600' : 'border-zinc-200 bg-zinc-50 text-zinc-900'
                }`}
                required
              />
            </div>

            <div>
              <label className="text-xs font-medium text-zinc-500 block mb-1">
                Target Amount ({userProfile.currencySymbol}) *
              </label>
              <input inputMode="decimal" enterKeyHint="done"
                type="number"
                step="0.01"
                value={targetAmount}
                onChange={(e) => setTargetAmount(e.target.value)}
                placeholder="e.g. 10000"
                className={`w-full rounded-xl border px-3.5 py-2.5 text-xs font-bold focus:border-indigo-500 focus:outline-none ${
                  isDark ? 'border-zinc-800 bg-zinc-900 text-zinc-100' : 'border-zinc-200 bg-zinc-50 text-zinc-900'
                }`}
                required
              />
            </div>

            <div>
              <label className="text-xs font-medium text-zinc-500 block mb-1">Initial Savings Deposit</label>
              <input inputMode="decimal" enterKeyHint="done"
                type="number"
                step="0.01"
                value={currentAmount}
                onChange={(e) => setCurrentAmount(e.target.value)}
                placeholder="0"
                className={`w-full rounded-xl border px-3.5 py-2.5 text-xs focus:border-indigo-500 focus:outline-none ${
                  isDark ? 'border-zinc-800 bg-zinc-900 text-zinc-100' : 'border-zinc-200 bg-zinc-50 text-zinc-900'
                }`}
              />
            </div>

            <div>
              <label className="text-xs font-medium text-zinc-500 block mb-1">Target Deadline</label>
              <input
                type="date"
                value={deadline}
                onChange={(e) => setDeadline(e.target.value)}
                className={`w-full rounded-xl border px-3.5 py-2.5 text-xs focus:border-indigo-500 focus:outline-none ${
                  isDark ? 'border-zinc-800 bg-zinc-900 text-zinc-100' : 'border-zinc-200 bg-zinc-50 text-zinc-900'
                }`}
              />
            </div>
          </div>

          <div>
            <label className="text-xs font-medium text-zinc-500 block mb-1">Notes / Plan</label>
            <input autoCapitalize="sentences" spellCheck={true} inputMode="text" enterKeyHint="next"
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g. Save $500 every paycheck into high-yield savings."
              className={`w-full rounded-xl border px-3.5 py-2.5 text-xs focus:border-indigo-500 focus:outline-none ${
                isDark ? 'border-zinc-800 bg-zinc-900 text-zinc-100 placeholder-zinc-600' : 'border-zinc-200 bg-zinc-50 text-zinc-900'
              }`}
            />
          </div>

          <div>
            <label className="flex items-center gap-2 text-xs font-semibold text-zinc-400">
              <input type="checkbox" checked={createAffectsWallet} onChange={(e) => setCreateAffectsWallet(e.target.checked)} className="rounded" />
              Affect a wallet with the initial deposit (off = ledger-only)
            </label>
            {createAffectsWallet && accounts.length > 0 && (
              <select value={createWalletId} onChange={(e) => setCreateWalletId(e.target.value)} className={`mt-2 w-full rounded-xl border px-3.5 py-2.5 text-xs focus:border-indigo-500 focus:outline-none ${isDark ? 'border-zinc-800 bg-zinc-900 text-zinc-100' : 'border-zinc-200 bg-zinc-50 text-zinc-900'}`}>
                <option value="">Pick a wallet…</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>{a.name} ({userProfile.currencySymbol}{a.balance.toLocaleString()})</option>
                ))}
              </select>
            )}
            {createMsg && <p className="mt-2 text-xs font-semibold text-rose-400">{createMsg}</p>}
          </div>

          <div className="flex justify-end gap-3 mt-2">
            <button
              type="button"
              onClick={() => setIsAdding(false)}
              className="rounded-xl px-4 py-2 text-xs font-semibold text-zinc-500 hover:bg-zinc-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-xl bg-indigo-600 px-5 py-2 text-xs font-bold text-white hover:bg-indigo-500 uppercase tracking-wider"
            >
              Save Goal
            </button>
          </div>
        </form>
      )}

      {/* Goals Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
        {goals.length === 0 && !isAdding && (
          <div className={`rounded-[2rem] border p-10 text-center shadow-xl ${isDark ? 'bg-[#131316] border-zinc-800' : 'bg-white border-zinc-200'}`}>
            <Target className="mx-auto mb-3 h-9 w-9 text-indigo-500" />
            <p className="text-sm font-bold">No savings goals yet</p>
            <p className="mt-1 text-xs text-zinc-500">Create your first goal — an emergency fund, a purchase, or a trip — and track deposits toward it.</p>
          </div>
        )}
        {goals.map((g) => {
          const percent = Math.min(100, Math.round((g.currentAmount / g.targetAmount) * 100));
          const remaining = Math.max(0, g.targetAmount - g.currentAmount);

          return (
            <div
              key={g.id}
              className={`rounded-[2rem] border p-6 shadow-xl flex flex-col justify-between transition-colors ${
                isDark ? 'bg-[#131316] border-zinc-800' : 'bg-white border-zinc-200'
              }`}
            >
              <div>
                <div className="flex items-center justify-between mb-4">
                  <div className="flex min-w-0 items-center gap-3">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-indigo-500/20 text-indigo-500 border border-indigo-500/30">
                      <Trophy className="h-5 w-5" />
                    </div>
                    <div className="min-w-0">
                      <h3 className={`text-sm font-bold ${isDark ? 'text-white' : 'text-zinc-900'}`}>{g.title}</h3>
                      <span className="text-[11px] text-zinc-500 font-mono">Target Date: {g.deadline}</span>
                    </div>
                  </div>

                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => {
                        setEditingGoal(g.id);
                        setEditTitle(g.title);
                        setEditTarget(String(g.targetAmount));
                        setEditDeadline(g.deadline);
                        setEditNotes(g.notes ?? '');
                      }}
                      className="mp-tap flex items-center justify-center rounded-lg text-zinc-500 hover:text-indigo-400 hover:bg-zinc-800"
                      aria-label={`Edit ${g.title}`}
                    >
                      <Pencil className="h-4 w-4" />
                    </button>
                    <button
                      onClick={() => {
                        setConfirmDeleteGoalId(g.id);
                      }}
                      className="mp-tap flex items-center justify-center rounded-lg text-zinc-500 hover:text-rose-500 hover:bg-zinc-800"
                      aria-label={`Delete ${g.title}`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                <div className="my-4">
                  <div className="flex items-baseline justify-between gap-2 mb-1.5">
                    <span className={`mp-num min-w-0 text-3xl font-medium tracking-tight [overflow-wrap:anywhere] ${isDark ? 'text-white' : 'text-zinc-900'}`}>
                      {userProfile.currencySymbol}
                      {g.currentAmount.toLocaleString()}
                    </span>
                    <span className="mp-num shrink-0 text-xs font-bold text-indigo-500">{percent}%</span>
                  </div>

                  <div className={`w-full h-2.5 rounded-full overflow-hidden border ${
                    isDark ? 'bg-zinc-900 border-zinc-800' : 'bg-zinc-100 border-zinc-200'
                  }`}>
                    <div
                      className="h-full bg-indigo-600 rounded-full transition-all duration-500"
                      style={{ width: `${percent}%` }}
                    ></div>
                  </div>

                  <div className="flex justify-between gap-2 text-[11px] text-zinc-500 font-mono mt-3">
                    <span className="mp-num min-w-0 [overflow-wrap:anywhere]">
                      Target: {userProfile.currencySymbol}
                      {g.targetAmount.toLocaleString()}
                    </span>
                    <span className="mp-num min-w-0 shrink-0 text-right [overflow-wrap:anywhere]">
                      Rem: {userProfile.currencySymbol}
                      {remaining.toLocaleString()}
                    </span>
                  </div>
                </div>

                {g.notes && <p className="text-xs text-zinc-500 italic mb-4">"{g.notes}"</p>}

                {editingGoal === g.id && (
                  <form
                    className="mb-4 flex flex-col gap-2 rounded-2xl border border-zinc-800 p-3"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const t = parseFloat(editTarget);
                      if (!editTitle.trim() || Number.isNaN(t) || t <= 0) return;
                      const upd = updateGoal({ ...g, title: editTitle.trim(), targetAmount: t, deadline: editDeadline, notes: editNotes });
                      setGoalMsg(upd.warning ?? '');
                      setEditingGoal(null);
                    }}
                  >
                    <input autoCapitalize="sentences" spellCheck={true} inputMode="text" enterKeyHint="next" value={editTitle} onChange={(e) => setEditTitle(e.target.value)} className={`w-full rounded-xl border px-3 py-2 text-xs ${isDark ? 'border-zinc-800 bg-zinc-900 text-white' : 'border-zinc-200 bg-zinc-50 text-zinc-900'}`} placeholder="Goal title" />
                    <div className="grid grid-cols-2 gap-2">
                      <input inputMode="decimal" enterKeyHint="done" type="number" step="0.01" value={editTarget} onChange={(e) => setEditTarget(e.target.value)} className={`w-full rounded-xl border px-3 py-2 text-xs ${isDark ? 'border-zinc-800 bg-zinc-900 text-white' : 'border-zinc-200 bg-zinc-50 text-zinc-900'}`} placeholder="Target" />
                      <input type="date" value={editDeadline} onChange={(e) => setEditDeadline(e.target.value)} className={`w-full rounded-xl border px-3 py-2 text-xs ${isDark ? 'border-zinc-800 bg-zinc-900 text-white' : 'border-zinc-200 bg-zinc-50 text-zinc-900'}`} />
                    </div>
                    <input autoCapitalize="sentences" spellCheck={true} inputMode="text" enterKeyHint="next" value={editNotes} onChange={(e) => setEditNotes(e.target.value)} className={`w-full rounded-xl border px-3 py-2 text-xs ${isDark ? 'border-zinc-800 bg-zinc-900 text-white' : 'border-zinc-200 bg-zinc-50 text-zinc-900'}`} placeholder="Notes" />
                    <div className="flex justify-end gap-2">
                      <button type="button" onClick={() => setEditingGoal(null)} className="rounded-xl px-3 py-1.5 text-xs font-semibold text-zinc-500">Cancel</button>
                      <button type="submit" className="rounded-xl bg-indigo-600 px-4 py-1.5 text-xs font-bold text-white">Save</button>
                    </div>
                  </form>
                )}

                <button
                  type="button"
                  onClick={() => setExpandedGoalId(expandedGoalId === g.id ? null : g.id)}
                  className="mb-2 text-[11px] font-bold text-indigo-400"
                >
                  {expandedGoalId === g.id ? 'Hide history' : `History (${(g.contributions ?? []).length} record${(g.contributions ?? []).length === 1 ? '' : 's'})`}
                </button>
                {expandedGoalId === g.id && (
                  <div className="mb-3 flex flex-col gap-1.5">
                    {(g.contributions ?? []).length === 0 ? (
                      <p className="text-[11px] text-zinc-500">No deposits or withdrawals recorded yet. Older goals created before v3.2 show only the saved total.</p>
                    ) : (
                      [...(g.contributions ?? [])].reverse().map((c) => (
                        <div key={c.id} className="flex items-center justify-between gap-2 text-[11px]">
                          <span className="min-w-0 break-words">
                            {c.direction === 'in' ? 'Deposited' : 'Withdrew'} {userProfile.currencySymbol}{c.amount.toLocaleString()} · {new Date(c.date).toLocaleDateString()}
                            {c.walletDeltaApplied ? ' · wallet' : ' · ledger only'}
                            {c.notes ? ` — ${c.notes}` : ''}
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmDeleteContribution({ goalId: g.id, contributionId: c.id });
                            }}
                            className="shrink-0 text-rose-400"
                            aria-label="Delete contribution"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>

              {/* Deposit and Withdrawal Actions */}
              <div className="grid grid-cols-2 gap-2 mt-2 pt-3 border-t border-zinc-800/60">
                <button
                  onClick={() => {
                    setSelectedGoalId(g.id);
                    setActionType('deposit');
                  }}
                  className="rounded-xl bg-emerald-500 hover:bg-emerald-400 text-black py-2.5 text-xs font-bold flex items-center justify-center gap-1.5 transition-colors uppercase tracking-wider"
                >
                  <ArrowUpRight className="h-4 w-4" />
                  Deposit
                </button>
                <button
                  onClick={() => {
                    setSelectedGoalId(g.id);
                    setActionType('withdraw');
                  }}
                  className={`rounded-xl border py-2.5 text-xs font-bold flex items-center justify-center gap-1.5 transition-colors uppercase tracking-wider ${
                    isDark ? 'bg-zinc-900 border-zinc-800 text-rose-400 hover:bg-zinc-800' : 'bg-zinc-100 border-zinc-200 text-rose-600 hover:bg-zinc-200'
                  }`}
                >
                  <ArrowDownLeft className="h-4 w-4" />
                  Withdraw
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Fund Action Modal (Deposit or Withdrawal) */}
      {selectedGoalId && (
        <div className="mp-modal-wrap bg-black/80 backdrop-blur-sm" onClick={() => setSelectedGoalId(null)} role="presentation">
          <div
            className={`mp-modal ${isDark ? 'text-white' : 'text-zinc-900'}`}
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label={actionType === 'deposit' ? 'Deposit funds to savings goal' : 'Withdraw funds from savings goal'}
          >
            <div className="mp-modal-head flex items-center justify-between gap-2 p-5">
              <div>
                <h3 className="text-sm font-bold">
                  {actionType === 'deposit' ? 'Deposit Funds to Savings Goal' : 'Withdraw Funds from Savings Goal'}
                </h3>
                <p className="text-xs text-zinc-500">
                  {actionType === 'deposit' ? 'Add funds towards reaching your goal.' : 'Deduct funds from this goal target.'}
                </p>
              </div>
              <button type="button" onClick={() => setSelectedGoalId(null)} className="rounded-lg p-1 text-zinc-500 hover:bg-zinc-800/50" aria-label="Close">
                ✕
              </button>
            </div>

            <form onSubmit={handleFundSubmit} className="mp-modal-body flex flex-col gap-4 p-5">
              <div>
                <label className="text-xs font-medium text-zinc-500 block mb-1">
                  Amount ({userProfile.currencySymbol}) *
                </label>
                <input inputMode="decimal" enterKeyHint="done"
                  type="number"
                  step="0.01"
                  value={fundAmount}
                  onChange={(e) => setFundAmount(e.target.value)}
                  placeholder="e.g. 250"
                  className={`w-full rounded-xl border px-3.5 py-2.5 text-sm font-bold focus:border-indigo-500 focus:outline-none ${
                    isDark ? 'border-zinc-800 bg-zinc-900 text-white' : 'border-zinc-200 bg-zinc-50 text-black'
                  }`}
                  required
                />
              </div>

              <div>
                <label className="flex items-center gap-2 text-xs font-semibold text-zinc-400">
                  <input type="checkbox" checked={fundAffectsWallet} onChange={(e) => setFundAffectsWallet(e.target.checked)} className="rounded" />
                  Affect a wallet (off = ledger-only, no balance change)
                </label>
                {fundAffectsWallet && accounts.length > 0 && (
                  <select value={fundWalletId} onChange={(e) => setFundWalletId(e.target.value)} className={`mt-2 w-full rounded-xl border px-3.5 py-2.5 text-sm focus:border-indigo-500 focus:outline-none ${isDark ? 'border-zinc-800 bg-zinc-900 text-white' : 'border-zinc-200 bg-zinc-50 text-black'}`}>
                    <option value="">Pick a wallet…</option>
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>{a.name} ({userProfile.currencySymbol}{a.balance.toLocaleString()})</option>
                    ))}
                  </select>
                )}
                {fundMsg && <p className="mt-2 text-xs font-semibold text-rose-400">{fundMsg}</p>}
                <p className="mt-2 text-[11px] text-zinc-500">A history record is created for every wallet move.</p>
              </div>

              <div className="mp-modal-foot flex justify-end gap-2 p-4">
                <button
                  type="button"
                  onClick={() => setSelectedGoalId(null)}
                  className="rounded-xl px-4 py-2 text-xs font-semibold text-zinc-500 hover:bg-zinc-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className={`rounded-xl px-5 py-2 text-xs font-bold text-white ${
                    actionType === 'deposit' ? 'bg-emerald-500 text-black hover:bg-emerald-400' : 'bg-rose-600 text-white hover:bg-rose-500'
                  }`}
                >
                  Confirm {actionType === 'deposit' ? 'Deposit' : 'Withdrawal'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {goalMsg && <p className="text-xs font-semibold text-amber-400" role="alert">{goalMsg}</p>}
      {confirmDeleteGoalId !== null && accounts.length > 0 && (
        <label className="block text-xs font-semibold text-zinc-400">
          Return all saved money to one wallet instead (optional — otherwise each contribution returns to its own wallet)
          <select
            value={returnWalletId}
            onChange={(e) => setReturnWalletId(e.target.value)}
            className={`mt-1 w-full rounded-xl border px-3 py-2.5 text-sm ${isDark ? 'border-zinc-800 bg-zinc-900 text-white' : 'border-zinc-200 bg-zinc-50 text-black'}`}
          >
            <option value="">Each contribution to its own wallet</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>{a.name}</option>
            ))}
          </select>
        </label>
      )}
      <ConfirmDialog
        open={confirmDeleteGoalId !== null}
        title="Delete this goal?"
        message="Saved money is returned to the wallet(s) it came from, and a compensating history record is written — deleting a goal never silently loses wallet money. Pick a wallet below to return everything to one wallet instead."
        confirmLabel="Delete goal & return money"
        onConfirm={() => {
          if (confirmDeleteGoalId) {
            const res = deleteGoal(confirmDeleteGoalId, returnWalletId ? { returnToAccountId: returnWalletId } : undefined);
            setGoalMsg(res.message);
          }
          setConfirmDeleteGoalId(null);
          setReturnWalletId('');
        }}
        onCancel={() => {
          setConfirmDeleteGoalId(null);
          setReturnWalletId('');
        }}
      />
      <ConfirmDialog
        open={confirmDeleteContribution !== null}
        title="Delete this contribution?"
        message="Any wallet move it made will be reversed."
        confirmLabel="Delete contribution"
        onConfirm={() => {
          if (confirmDeleteContribution) deleteGoalContribution(confirmDeleteContribution.goalId, confirmDeleteContribution.contributionId);
          setConfirmDeleteContribution(null);
        }}
        onCancel={() => setConfirmDeleteContribution(null)}
      />
    </div>
  );
};

