import React, { useMemo, useState } from 'react';
import { useFinancials } from '../state/FinancialContext';
import { ConfirmDialog } from './ConfirmDialog';
import { useModalBack } from '../lib/modalStack';
import { mainNames, subNames } from '../lib/categories';
import type { Budget } from '../types';
import { PieChart, Plus, AlertTriangle, CheckCircle, Trash2, ShieldAlert, Pencil } from 'lucide-react';

export const BudgetsView: React.FC = () => {
  const { budgets, setBudget, deleteBudget, userProfile, categories, isDark } = useFinancials();

  // P1-6: categories come from the real category store ("Main • Sub"),
  // never a hardcoded legacy list.
  const categoryOptions = useMemo(() => {
    const opts: string[] = [];
    for (const main of mainNames(categories)) {
      const subs = subNames(categories, main);
      if (subs.length === 0) opts.push(main);
      for (const sub of subs) opts.push(`${main} • ${sub}`);
    }
    return opts;
  }, [categories]);

  const [category, setCategory] = useState<string>('Food & Living');
  const [limitAmount, setLimitAmount] = useState('');
  const [alertThreshold, setAlertThreshold] = useState('80');
  const [period, setPeriod] = useState<Budget['period']>('monthly');
  const [isAdding, setIsAdding] = useState(false);
  // P1-12: track the category being edited — moving a cap to another
  // category deletes the OLD cap instead of orphaning it.
  const [editingBudgetId, setEditingBudgetId] = useState<string | null>(null);
  const [editingCategory, setEditingCategory] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [formError, setFormError] = useState('');

  useModalBack(isAdding, () => {
    setIsAdding(false);
    return true;
  });

  const openFormFor = (b?: Budget) => {
    if (b) {
      setEditingBudgetId(b.id);
      setEditingCategory(b.category);
      setCategory(b.category);
      setLimitAmount(String(b.limitAmount));
      setAlertThreshold(String(b.alertThresholdPercent));
      setPeriod(b.period);
    } else {
      setEditingBudgetId(null);
      setEditingCategory(null);
      setCategory(categoryOptions[0] ?? 'Food & Living');
      setLimitAmount('');
      setAlertThreshold('80');
      setPeriod('monthly');
    }
    setFormError('');
    setIsAdding(true);
  };

  const handleSaveBudget = (e: React.FormEvent) => {
    e.preventDefault();
    const limit = parseFloat(limitAmount);
    const threshold = parseInt(alertThreshold, 10);
    if (isNaN(limit) || limit <= 0) {
      setFormError('Enter a cap amount greater than zero.');
      return;
    }
    if (!category.trim()) {
      setFormError('Pick a category.');
      return;
    }
    // Moving the cap to a different category: delete the old budget
    // so no orphan cap is left behind (P1-12).
    if (editingBudgetId && editingCategory && editingCategory !== category) {
      deleteBudget(editingBudgetId);
    }
    setBudget(category, limit, threshold || 80, period);
    setLimitAmount('');
    setIsAdding(false);
    setEditingBudgetId(null);
    setEditingCategory(null);
  };

  return (
    <div className="flex flex-col gap-6 animate-in fade-in duration-300">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-[#131316] p-5 sm:p-7 rounded-[2rem] border border-zinc-800 shadow-xl">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <PieChart className="h-5 w-5 text-emerald-400" />
            <h2 className="text-xl font-bold text-white tracking-tight">Monthly Category Budgets</h2>
          </div>
          <p className="text-xs text-zinc-500 font-medium">
            Enforce spending discipline and receive real-time warnings before overspending.
          </p>
        </div>

        <button
          onClick={() => (isAdding ? setIsAdding(false) : openFormFor())}
          className="flex items-center justify-center gap-2 rounded-2xl bg-emerald-500 px-5 py-3 text-xs font-bold text-black shadow-lg shadow-emerald-500/20 hover:bg-emerald-400 transition-all uppercase tracking-wider"
        >
          <Plus className="h-4 w-4" />
          {isAdding ? 'Close Form' : 'Set Category Budget'}
        </button>
      </div>

      {/* Add/Edit Budget Form Panel */}
      {isAdding && (
        <form
          onSubmit={handleSaveBudget}
          className="rounded-[2rem] bg-[#131316] border border-zinc-800 p-5 sm:p-7 shadow-xl flex flex-col gap-4 animate-in slide-in-from-top-2"
        >
          <h3 className="text-sm font-bold text-white border-b border-zinc-800 pb-2">
            Configure Budget Cap
          </h3>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="text-xs font-medium text-zinc-400 block mb-1">Category (from your category store)</label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="w-full rounded-xl border border-zinc-800 bg-zinc-900 px-3.5 py-2.5 text-xs text-zinc-100 focus:border-emerald-500 focus:outline-none"
              >
                {categoryOptions.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-xs font-medium text-zinc-400 block mb-1">Period</label>
              <select
                value={period}
                onChange={(e) => setPeriod(e.target.value as Budget['period'])}
                className="w-full rounded-xl border border-zinc-800 bg-zinc-900 px-3.5 py-2.5 text-xs text-zinc-100 focus:border-emerald-500 focus:outline-none"
              >
                <option value="weekly">Weekly</option>
                <option value="monthly">Monthly</option>
                <option value="yearly">Yearly</option>
              </select>
            </div>

            <div>
              <label className="text-xs font-medium text-zinc-400 block mb-1">
                Monthly Cap ({userProfile.currencySymbol})
              </label>
              <input inputMode="decimal" enterKeyHint="done"
                type="number"
                step="0.01"
                value={limitAmount}
                onChange={(e) => setLimitAmount(e.target.value)}
                placeholder="e.g. 500"
                className="w-full rounded-xl border border-zinc-800 bg-zinc-900 px-3.5 py-2.5 text-xs text-zinc-100 placeholder-zinc-600 focus:border-emerald-500 focus:outline-none font-bold"
                required
              />
            </div>

            <div>
              <label className="text-xs font-medium text-zinc-400 block mb-1">
                Warning Threshold (%)
              </label>
              <input inputMode="decimal" enterKeyHint="done"
                type="number"
                value={alertThreshold}
                onChange={(e) => setAlertThreshold(e.target.value)}
                placeholder="80"
                className="w-full rounded-xl border border-zinc-800 bg-zinc-900 px-3.5 py-2.5 text-xs text-zinc-100 focus:border-emerald-500 focus:outline-none"
              />
            </div>
          </div>

          {formError && <p className="text-xs font-semibold text-rose-400" role="alert">{formError}</p>}
          <div className="flex justify-end gap-3 mt-2">
            <button
              type="button"
              onClick={() => setIsAdding(false)}
              className="rounded-xl px-4 py-2 text-xs font-semibold text-zinc-400 hover:bg-zinc-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-xl bg-emerald-500 px-5 py-2 text-xs font-bold text-black hover:bg-emerald-400 uppercase tracking-wider"
            >
              Save Budget
            </button>
          </div>
        </form>
      )}

      {/* Budgets Grid Cards */}
      {budgets.length === 0 && !isAdding && (
        <div className="rounded-[2rem] border border-zinc-800 bg-[#131316] p-10 text-center shadow-xl">
          <PieChart className="mx-auto mb-3 h-9 w-9 text-emerald-400" />
          <p className="text-sm font-bold text-white">No budgets yet</p>
          <p className="mt-1 text-xs text-zinc-500">Set a cap for a category to get warnings before you overspend.</p>
        </div>
      )}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
        {budgets.map((b) => {
          const percent = Math.min(100, Math.round((b.spentAmount / b.limitAmount) * 100));
          const isOver = b.spentAmount > b.limitAmount;
          const isWarning = percent >= b.alertThresholdPercent;
          const remaining = b.limitAmount - b.spentAmount;

          return (
            <div
              key={b.id}
              className={`rounded-[2rem] p-5 sm:p-7 border shadow-xl flex flex-col justify-between transition-all bg-[#131316] ${
                isOver
                  ? 'border-rose-500/40'
                  : isWarning
                  ? 'border-amber-500/40'
                  : 'border-zinc-800'
              }`}
            >
              <div>
                <div className="flex items-center justify-between mb-4">
                  <span className="min-w-0 truncate text-sm font-semibold text-white">{b.category}</span>
                  <div className="flex shrink-0 items-center gap-2">
                    {isOver ? (
                      <span className="flex items-center gap-1 rounded-full bg-rose-500/20 px-2.5 py-0.5 text-[10px] font-mono font-bold text-rose-400 border border-rose-500/30">
                        <AlertTriangle className="h-3 w-3" /> Exceeded
                      </span>
                    ) : isWarning ? (
                      <span className="flex items-center gap-1 rounded-full bg-amber-500/20 px-2.5 py-0.5 text-[10px] font-mono font-bold text-amber-400 border border-amber-500/30">
                        <ShieldAlert className="h-3 w-3" /> Warning
                      </span>
                    ) : (
                      <span className="flex items-center gap-1 rounded-full bg-emerald-500/20 px-2.5 py-0.5 text-[10px] font-mono font-bold text-emerald-400 border border-emerald-500/30">
                        <CheckCircle className="h-3 w-3" /> Healthy
                      </span>
                    )}

                    <button
                      onClick={() => openFormFor(b)}
                      className="mp-tap flex items-center justify-center rounded-lg text-zinc-500 hover:text-indigo-400 hover:bg-zinc-800"
                      aria-label={`Edit budget for ${b.category}`}
                    >
                      <Pencil className="h-4 w-4" />
                    </button>
                    <button
                      onClick={() => setConfirmDeleteId(b.id)}
                      className="mp-tap flex items-center justify-center rounded-lg text-zinc-500 hover:text-rose-400 hover:bg-zinc-800"
                      aria-label={`Delete budget for ${b.category}`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                <div className="flex items-baseline justify-between mb-2">
                  <span className="text-[11px] font-bold uppercase text-zinc-500">{b.period}</span>
                </div>
                <div className="flex items-baseline justify-between gap-2 mb-2">
                  <span className="min-w-0 text-3xl font-medium tracking-tight text-white [overflow-wrap:anywhere]">
                    {userProfile.currencySymbol}
                    {b.spentAmount.toLocaleString()}
                  </span>
                  <span className="shrink-0 text-right text-xs text-zinc-500 font-mono [overflow-wrap:anywhere]">
                    Cap: {userProfile.currencySymbol}
                    {b.limitAmount.toLocaleString()}
                  </span>
                </div>

                {/* Progress Bar */}
                <div className="w-full bg-zinc-900 h-2.5 rounded-full overflow-hidden my-4 border border-zinc-800">
                  <div
                    className={`h-full rounded-full transition-all duration-500 ${
                      isOver ? 'bg-rose-500' : isWarning ? 'bg-amber-400' : 'bg-emerald-500'
                    }`}
                    style={{ width: `${percent}%` }}
                  ></div>
                </div>
              </div>

              <div className="flex items-center justify-between pt-4 border-t border-zinc-800 text-xs">
                <span className="text-zinc-500 uppercase tracking-wider text-[10px] font-bold">Remaining Cap:</span>
                <span
                  className={`font-semibold ${
                    remaining < 0 ? 'text-rose-400' : 'text-emerald-400'
                  }`}
                >
                  {userProfile.currencySymbol}
                  {remaining.toLocaleString()}
                </span>
              </div>
            </div>
          );
        })}
      </div>
      <ConfirmDialog
        open={confirmDeleteId !== null}
        title="Delete this budget?"
        message="The spending cap will be removed. Your transactions are not affected."
        confirmLabel="Delete budget"
        onConfirm={() => {
          if (confirmDeleteId) deleteBudget(confirmDeleteId);
          setConfirmDeleteId(null);
        }}
        onCancel={() => setConfirmDeleteId(null)}
      />
    </div>
  );
};
