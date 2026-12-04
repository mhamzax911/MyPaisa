import React, { useState } from 'react';
import { useFinancials } from '../state/FinancialContext';
import {
  Zap,
  ArrowUpRight,
  ArrowDownRight,
  HeartHandshake,
  Check,
  X,
  BellRing,
  Tag
} from 'lucide-react';
import { MainCategory } from '../types';
import { PersonPicker } from './PersonPicker';
import { parseAmountInput } from '../lib/money';
import { useModalBack } from '../lib/modalStack';

export const QuickLogModal: React.FC = () => {
  const {
    isQuickAddModalOpen,
    setIsQuickAddModalOpen,
    addQuickPendingTransaction,
    setIsPendingReviewOpen,
    accounts,
    userProfile,
    isDark,
  } = useFinancials();

  const [type, setType] = useState<'income' | 'expense'>('expense');
  const [title, setTitle] = useState('');
  const [amount, setAmount] = useState('');
  const [category, setCategory] = useState<MainCategory>('Food & Living');
  const [notes, setNotes] = useState('');
  const [accountId, setAccountId] = useState('');
  const [includeInHistory, setIncludeInHistory] = useState(true);
  const [affectsWallet, setAffectsWallet] = useState(true);
  const [quickPersonId, setQuickPersonId] = useState<string | null>(null);
  const [formError, setFormError] = useState('');
  const [toastMessage, setToastMessage] = useState('');

  // P2 hardware Back closes this modal only, returning to the same tab.
  useModalBack(isQuickAddModalOpen, () => {
    setIsQuickAddModalOpen(false);
    return true;
  });

  if (!isQuickAddModalOpen) return null;


  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');
    const parsedAmount = parseAmountInput(amount);
    if (parsedAmount === null || parsedAmount <= 0) {
      setFormError('Enter an amount greater than zero.');
      return;
    }

    const wallet = accounts.find((a) => a.id === accountId);
    addQuickPendingTransaction(
      title.trim() || (type === 'income' ? 'Quick Income Entry' : 'Quick Expense Entry'),
      parsedAmount,
      type,
      category,
      notes.trim() || undefined,
      {
        accountId: affectsWallet ? accountId || undefined : undefined,
        paymentMethodDetail: wallet?.paymentMethods?.[0],
        includeInHistory,
        affectsWallet,
        personId: quickPersonId ?? undefined,
      }
    );

    setToastMessage('Transaction logged! Added to Pending Verification Queue.');
    setTimeout(() => {
      setToastMessage('');
      setIsQuickAddModalOpen(false);
      setTitle('');
      setAmount('');
      setNotes('');
    }, 1100);
  };

  return (
    /* LAYOUT FIX: the panel used `overflow-hidden` with no max-height and no
       inner scroll area, centred inside a fixed overlay. On a short screen -
       and on every screen once the keyboard opened - the top and bottom of the
       panel were clipped off with no way to scroll to them, which is why the
       close and submit buttons could not be reached. `.mp-modal` (see
       index.css) pins the header and footer and scrolls only the middle. */
    <div className="mp-modal-wrap bg-black/70 backdrop-blur-md animate-in fade-in duration-200">
      <div className={`mp-modal ${isDark ? 'text-zinc-100' : 'text-slate-800'}`}>
        {/* Header */}
        <div className="mp-modal-head p-5 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-2xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center text-amber-500 font-bold">
              <Zap className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-base font-bold tracking-tight">Quick Capture (Pending Verification)</h3>
              <p className="text-xs text-zinc-500">Fast transaction logger with instant notification queue</p>
            </div>
          </div>
          <button
            onClick={() => setIsQuickAddModalOpen(false)}
            className={`p-2 rounded-xl transition-colors ${
              isDark ? 'hover:bg-zinc-800 text-zinc-400' : 'hover:bg-slate-200 text-slate-500'
            }`}
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form id="quick-log-form" onSubmit={handleSubmit} className="mp-modal-body p-6 flex flex-col gap-4">
          {toastMessage && (
            <div className="p-3 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-amber-500 text-xs font-bold flex items-center gap-2 animate-bounce">
              <BellRing className="h-4 w-4 shrink-0" />
              <span>{toastMessage}</span>
            </div>
          )}

          {/* Type Selector Toggle */}
          <div className={`grid grid-cols-2 p-1 rounded-2xl border ${
            isDark ? 'bg-zinc-900 border-zinc-800' : 'bg-slate-200/70 border-slate-300/50'
          }`}>
            <button
              type="button"
              onClick={() => {
                setType('expense');
                if (category === 'Income') setCategory('Food & Living');
              }}
              className={`py-2.5 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-1.5 ${
                type === 'expense'
                  ? 'bg-rose-500 text-white shadow-md'
                  : isDark ? 'text-zinc-400 hover:text-zinc-200' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <ArrowDownRight className="h-4 w-4" /> Expense Outflow
            </button>
            <button
              type="button"
              onClick={() => {
                setType('income');
                setCategory('Income');
              }}
              className={`py-2.5 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-1.5 ${
                type === 'income'
                  ? 'bg-emerald-500 text-white shadow-md'
                  : isDark ? 'text-zinc-400 hover:text-zinc-200' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <ArrowUpRight className="h-4 w-4" /> Earned Income
            </button>
          </div>

          {/* Amount Input */}
          <div>
            <label className="text-xs font-semibold text-zinc-500 mb-1 block">Amount ({userProfile.currencySymbol}) *</label>
            <div className="relative">
              <span className="absolute left-4 top-3 text-lg font-bold text-zinc-400">{userProfile.currencySymbol}</span>
              <input inputMode="decimal" enterKeyHint="done"
                type="text"
                required
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="0.00"
                className={`w-full pl-9 pr-4 py-3 text-xl font-mono font-bold rounded-2xl border outline-none transition-all ${
                  isDark
                    ? 'bg-zinc-900/80 border-zinc-800 text-white focus:border-amber-500'
                    : 'bg-white border-slate-300 text-slate-900 focus:border-amber-500'
                }`}
              />
            </div>
          </div>

          {/* Title / Description */}
          <div>
            <label className="text-xs font-semibold text-zinc-500 mb-1 block">Quick Title / Note</label>
            <input autoCapitalize="sentences" spellCheck={true} inputMode="text" enterKeyHint="next"
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Coffee, Taxi, Grocery, Donation"
              className={`w-full px-4 py-2.5 text-sm rounded-xl border outline-none transition-all ${
                isDark
                  ? 'bg-zinc-900/80 border-zinc-800 text-white focus:border-amber-500'
                  : 'bg-white border-slate-300 text-slate-900 focus:border-amber-500'
              }`}
            />
          </div>

          {/* Category Dropdown (with Donations & Charity option!) */}
          <div>
            <label className="text-xs font-semibold text-zinc-500 mb-1 flex items-center justify-between">
              <span>Category</span>
              <span className="text-[10px] text-amber-500 font-normal">Donations & Charity Included</span>
            </label>
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value as MainCategory)}
              className={`w-full px-4 py-2.5 text-xs font-semibold rounded-xl border outline-none transition-all ${
                isDark
                  ? 'bg-zinc-900 border-zinc-800 text-white focus:border-amber-500'
                  : 'bg-white border-slate-300 text-slate-900 focus:border-amber-500'
              }`}
            >
              {type === 'income' ? (
                <option value="Income">Income (Salary, Freelance, Gift)</option>
              ) : (
                <>
                  <option value="Food & Living">Food & Living (Groceries, Dining)</option>
                  <option value="Housing & Utilities">Housing & Utilities (Rent, Power)</option>
                  <option value="Transportation">Transportation (Fuel, Transit)</option>
                  <option value="Shopping & Personal">Shopping & Personal</option>
                  <option value="Health & Medical">Health & Medical</option>
                  <option value="Entertainment & Travel">Entertainment & Travel</option>
                  <option value="Education & Work">Education & Work</option>
                  <option value="Donations & Charity">❤️ Donations & Charity / Zakat</option>
                  <option value="Loans & Debts">Loans & Debts</option>
                  <option value="OTHERS">OTHERS</option>
                </>
              )}
            </select>
          </div>

          <PersonPicker
            value={quickPersonId}
            label="Person (optional)"
            allowNone
            noneLabel="No person"
            placeholder="No person"
            onChange={(id) => setQuickPersonId(id)}
          />

          {/* Both flags, editable here and again at approval (P1-8). */}
          <div className={`flex flex-col gap-2.5 rounded-xl border p-3 ${isDark ? 'border-zinc-800 bg-zinc-900/60' : 'border-slate-300 bg-slate-100/60'}`}>
            <label className="flex cursor-pointer items-start gap-2 text-xs font-semibold text-zinc-400">
              <input type="checkbox" checked={includeInHistory} onChange={(e) => setIncludeInHistory(e.target.checked)} className="mt-0.5 h-4 w-4 shrink-0 rounded" />
              <span>Add to history<span className="block text-[11px] font-normal text-zinc-500">Off hides it from History/timelines only — totals stay the same.</span></span>
            </label>
            <label className="flex cursor-pointer items-start gap-2 text-xs font-semibold text-zinc-400">
              <input type="checkbox" checked={affectsWallet} onChange={(e) => setAffectsWallet(e.target.checked)} className="mt-0.5 h-4 w-4 shrink-0 rounded" />
              <span>Affects wallet balance<span className="block text-[11px] font-normal text-zinc-500">Off = ledger-only at approval; no balance change.</span></span>
            </label>
          </div>

          {formError && <p className="text-xs font-semibold text-rose-500" role="alert">{formError}</p>}

          {/* Wallet (optional — the wallet's first method is used, never a hardcoded Cash) */}
          {accounts.length > 0 && (
            <div>
              <label className="text-xs font-semibold text-zinc-500 mb-1 block">Wallet (optional)</label>
              <select
                value={accountId}
                onChange={(e) => setAccountId(e.target.value)}
                className={`w-full px-4 py-2.5 text-xs font-semibold rounded-xl border outline-none transition-all ${
                  isDark
                    ? 'bg-zinc-900 border-zinc-800 text-white focus:border-amber-500'
                    : 'bg-white border-slate-300 text-slate-900 focus:border-amber-500'
                }`}
              >
                <option value="">Not linked to a wallet</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>{a.name} ({a.paymentMethods?.[0] ?? 'Cash'})</option>
                ))}
              </select>
              <p className="mt-1 text-[11px] text-zinc-500">When approved, the wallet balance moves and the record uses that wallet&apos;s first payment method.</p>
            </div>
          )}
        </form>

        {/* P2 pinned footer: the footer used to sit INSIDE the scrolling
            body (with a `-mx-5` hack to fake full width), so on a short
            or keyboard-open screen Close/Submit scrolled out of reach.
            It now lives outside the body in `.mp-modal-foot`; the submit
            button targets the form by id. */}
        <div className="mp-modal-foot flex items-center gap-2 p-5">
          <button
            type="button"
            onClick={() => setIsQuickAddModalOpen(false)}
            className="rounded-2xl border border-zinc-800 bg-zinc-900 px-5 py-3.5 text-sm font-bold text-zinc-300"
          >
            Close
          </button>
          <button
            type="submit"
            form="quick-log-form"
            className="flex-1 py-3.5 rounded-2xl bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-600 hover:to-orange-600 text-white font-bold text-sm shadow-lg shadow-amber-500/20 transition-all active:scale-[0.98] flex items-center justify-center gap-2"
          >
            <Zap className="h-4 w-4" />
            Log Pending Transaction
          </button>
        </div>
      </div>
    </div>
  );
};
