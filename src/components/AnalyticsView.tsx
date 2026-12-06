import React, { useState, useMemo } from 'react';
import { useFinancials } from '../state/FinancialContext';
import {
  buildStatement,
  buildStatementCsv,
  buildStatementPdfHtml,
  dateKeyOf,
  downloadTextFile,
  last3MonthsRange,
  lastMonthRange,
  openStatementPrintWindow,
  statementFilename,
  thisMonthRange,
  todayKey,
} from '../lib/statement';
import {
  BarChart3,
  TrendingUp,
  TrendingDown,
  PieChart,
  Wallet,
  ArrowUpRight,
  ArrowDownRight,
  Download,
  FileText,
  Calendar,
  Activity,
  HandCoins,
  Landmark,
  ReceiptText,
  Scale
} from 'lucide-react';

export const AnalyticsView: React.FC = () => {
  const {
    transactions,
    userProfile,
    totalIncome,
    totalExpense,
    netWorth,
    accounts,
    totalAccountsBalance,
    totalLent,
    totalBorrowed,
    borrowLendNet,
    fixedObligations,
    totalFixedObligationsAmount,
    paidFixedObligationsAmount,
    monthlyIncome,
    monthlyExpense,
    goals,
    isDark,
  } = useFinancials();

  const cur = userProfile.currencySymbol;
  const money = (n: number) => `${cur}${Math.round(n).toLocaleString()}`;

  const unpaidFixedAmount = totalFixedObligationsAmount - paidFixedObligationsAmount;
  const unpaidFixedCount = fixedObligations.filter((o) => !o.isPaid).length;
  const currentBalance = accounts.length > 0 ? totalAccountsBalance : netWorth;

  /**
   * "If I collected every rupee owed to me, paid off everything I owe, and
   * cleared this month's remaining bills right now — what would I actually
   * have left?" The single number the user asked for.
   */
  // P1-12: netWorth ALREADY includes +lent −borrowed, so when no wallets
  // exist the lent/borrowed terms must not be added a second time. With
  // wallets, account balances are cash-on-hand (lending already left the
  // wallet), so collecting debts / repaying is added there.
  const bottomLine =
    (accounts.length > 0 ? currentBalance + totalLent - totalBorrowed : netWorth) - unpaidFixedAmount;


  // Timeframe filter state
  const [timeframe, setTimeframe] = useState<'daily' | 'weekly' | 'monthly' | 'yearly' | 'all'>('all');

  // Filtered transactions based on timeframe
  const filteredTransactions = useMemo(() => {
    const now = new Date();
    return transactions.filter((t) => {
      const txDate = new Date(t.date);
      if (timeframe === 'daily') {
        return txDate.toDateString() === now.toDateString();
      } else if (timeframe === 'weekly') {
        const diffDays = (now.getTime() - txDate.getTime()) / (1000 * 3600 * 24);
        return diffDays >= 0 && diffDays <= 7;
      } else if (timeframe === 'monthly') {
        return txDate.getMonth() === now.getMonth() && txDate.getFullYear() === now.getFullYear();
      } else if (timeframe === 'yearly') {
        return txDate.getFullYear() === now.getFullYear();
      }
      return true;
    });
  }, [transactions, timeframe]);

  // Derived filtered metrics
  const periodIncome = filteredTransactions
    .filter((t) => !t.isPending && !t.excludeFromTotals && t.type === 'income')
    .reduce((sum, t) => sum + t.amount, 0);

  const periodExpense = filteredTransactions
    .filter((t) => !t.isPending && !t.excludeFromTotals && t.type === 'expense')
    .reduce((sum, t) => sum + t.amount, 0);

  // Category spending breakdown for selected timeframe
  const categorySpending = useMemo(() => {
    const map: Record<string, number> = {};
    filteredTransactions
      .filter((t) => !t.isPending && !t.excludeFromTotals && t.type === 'expense')
      .forEach((t) => {
        map[t.category] = (map[t.category] || 0) + t.amount;
      });

    return Object.entries(map)
      .map(([category, amount]) => ({ category, amount }))
      .sort((a, b) => b.amount - a.amount);
  }, [filteredTransactions]);

  const maxExpenseCategoryAmount = categorySpending[0]?.amount || 1;

  // Payment method breakdown
  const paymentMethodBreakdown = useMemo(() => {
    const map: Record<string, number> = {};
    filteredTransactions.forEach((t) => {
      map[t.paymentMethod] = (map[t.paymentMethod] || 0) + 1;
    });
    return Object.entries(map);
  }, [filteredTransactions]);

  // ---- P2 Statement Export (one export path; see src/lib/statement.ts) ----
  // Default: current month, all wallets. Presets recompute the range;
  // Custom keeps whatever the date inputs say. The old CSV / fake-TSV
  // ".xls" / unescaped-PDF helpers were deleted with this section —
  // there is exactly one statement builder, shared with the Dashboard
  // link, and it escapes everything it exports.
  const [stmtPreset, setStmtPreset] = useState<'thisMonth' | 'lastMonth' | 'last3' | 'all' | 'custom'>('thisMonth');
  const [stmtStart, setStmtStart] = useState<string>(() => thisMonthRange().startKey);
  const [stmtEnd, setStmtEnd] = useState<string>(() => thisMonthRange().endKey);
  const [stmtWallet, setStmtWallet] = useState<string>('all');
  const [stmtMsg, setStmtMsg] = useState('');

  const applyStmtPreset = (preset: 'thisMonth' | 'lastMonth' | 'last3' | 'all') => {
    setStmtPreset(preset);
    if (preset === 'thisMonth') {
      const r = thisMonthRange();
      setStmtStart(r.startKey);
      setStmtEnd(r.endKey);
    } else if (preset === 'lastMonth') {
      const r = lastMonthRange();
      setStmtStart(r.startKey);
      setStmtEnd(r.endKey);
    } else if (preset === 'last3') {
      const r = last3MonthsRange();
      setStmtStart(r.startKey);
      setStmtEnd(r.endKey);
    } else {
      // All time: from the earliest recorded (non-pending) date, so the
      // Start input, the file name and the printed period all show a
      // real date instead of an unbounded placeholder.
      const keys = transactions.filter((t) => !t.isPending).map((t) => dateKeyOf(t.date)).filter(Boolean).sort();
      setStmtStart(keys[0] ?? todayKey());
      setStmtEnd(todayKey());
    }
  };

  const stmtRangeError = !stmtStart || !stmtEnd ? 'Pick a start and end date.' : stmtStart > stmtEnd ? 'Start date must be on or before the end date.' : '';
  const statement = useMemo(
    () =>
      buildStatement({
        transactions,
        accounts,
        goals,
        startKey: stmtStart,
        endKey: stmtEnd,
        walletId: stmtWallet,
      }),
    [transactions, accounts, goals, stmtStart, stmtEnd, stmtWallet]
  );

  const handleStatementCsv = () => {
    const csv = buildStatementCsv(statement);
    const ok = downloadTextFile(statementFilename(statement, 'csv'), csv, 'text/csv;charset=utf-8');
    setStmtMsg(
      ok
        ? `Statement CSV downloaded (${statement.rows.length} row${statement.rows.length === 1 ? '' : 's'}).`
        : 'Could not download the statement on this device.'
    );
  };

  const handleStatementPdf = () => {
    const html = buildStatementPdfHtml(statement, {
      currencySymbol: userProfile.currencySymbol,
      generatedAt: new Date().toLocaleString(),
    });
    const res = openStatementPrintWindow(html, statementFilename(statement, 'html'));
    setStmtMsg(res.message);
  };

  return (
    <div className="flex flex-col gap-6 animate-in fade-in duration-300 pb-16 md:pb-6">
      {/* Header & Filter Controls */}
      <div className={`flex flex-col lg:flex-row lg:items-center justify-between gap-4 p-6 rounded-[2rem] border shadow-xl transition-colors ${
        isDark ? 'bg-[#131316] border-zinc-800' : 'bg-white border-zinc-200'
      }`}>
        <div className="min-w-0">
          <div className="flex items-center gap-2 mb-1">
            <BarChart3 className="h-5 w-5 shrink-0 text-indigo-500" />
            <h2 className={`text-xl font-bold tracking-tight ${isDark ? 'text-white' : 'text-zinc-900'}`}>
              Financial Analytics & Reports
            </h2>
          </div>
          <p className="text-xs text-zinc-500 font-medium">
            Visual breakdown of spending habits, income sources, and report export engine.
          </p>
        </div>

        {/* Timeframe selector & Export buttons */}
        <div className="flex flex-wrap items-center gap-2">
          <div className={`mp-scroll-x flex items-center gap-0.5 rounded-2xl p-1 border ${isDark ? 'bg-zinc-900 border-zinc-800' : 'bg-zinc-100 border-zinc-200'}`}>
            {(['daily', 'weekly', 'monthly', 'yearly', 'all'] as const).map((tf) => (
              <button
                key={tf}
                onClick={() => setTimeframe(tf)}
                className={`shrink-0 whitespace-nowrap px-3 py-1.5 rounded-xl text-xs font-bold transition-all capitalize ${
                  timeframe === tf
                    ? 'bg-indigo-500 text-white shadow-md'
                    : isDark
                    ? 'text-zinc-400 hover:text-zinc-200'
                    : 'text-zinc-600 hover:text-zinc-900'
                }`}
              >
                {tf}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* ===================== STATEMENT EXPORT ===================== */}
      <section
        id="statement-export"
        className={`rounded-[2rem] border p-5 sm:p-7 shadow-xl ${
          isDark ? 'bg-[#131316] border-zinc-800' : 'bg-white border-zinc-200 shadow-xs'
        }`}
      >
        <div className="flex items-center gap-2 mb-1">
          <ReceiptText className="h-5 w-5 text-emerald-500" />
          <h3 className={`text-lg font-bold tracking-tight ${isDark ? 'text-white' : 'text-zinc-900'}`}>
            Statement Export
          </h3>
        </div>
        <p className="text-xs text-zinc-500 font-medium mb-5">
          An account statement for a period you choose — oldest first, with totals for the selected period.
          Amounts are signed: + money in, − money out. Transfers show the amount moved and never enter
          income/expense totals. Rows marked “· Memo” are wallet-linked records shown once for the audit
          trail. Pending items are not included. No opening balance is shown — current balances below are
          a snapshot taken now, separate from the period totals.
        </p>

        <div className="flex flex-wrap items-end gap-3">
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                ['thisMonth', 'This month'],
                ['lastMonth', 'Last month'],
                ['last3', 'Last 3 months'],
                ['all', 'All time'],
                ['custom', 'Custom'],
              ] as const
            ).map(([preset, label]) => (
              <button
                key={preset}
                type="button"
                onClick={() => (preset === 'custom' ? setStmtPreset('custom') : applyStmtPreset(preset))}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all ${
                  stmtPreset === preset
                    ? 'bg-emerald-500 text-white shadow-md'
                    : isDark
                    ? 'bg-zinc-900 text-zinc-400 hover:text-zinc-200 border border-zinc-800'
                    : 'bg-zinc-100 text-zinc-600 hover:text-zinc-900 border border-zinc-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <label className="flex flex-col gap-1 text-[11px] font-bold text-zinc-500">
            Start
            <input
              type="date"
              value={stmtStart}
              onChange={(e) => {
                setStmtPreset('custom');
                setStmtStart(e.target.value);
              }}
              className={`rounded-xl border px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none ${
                isDark ? 'border-zinc-800 bg-zinc-900 text-zinc-100' : 'border-zinc-200 bg-zinc-50 text-zinc-900'
              }`}
            />
          </label>
          <label className="flex flex-col gap-1 text-[11px] font-bold text-zinc-500">
            End
            <input
              type="date"
              value={stmtEnd}
              onChange={(e) => {
                setStmtPreset('custom');
                setStmtEnd(e.target.value);
              }}
              className={`rounded-xl border px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none ${
                isDark ? 'border-zinc-800 bg-zinc-900 text-zinc-100' : 'border-zinc-200 bg-zinc-50 text-zinc-900'
              }`}
            />
          </label>

          <label className="flex flex-col gap-1 text-[11px] font-bold text-zinc-500">
            Wallet
            <select
              value={stmtWallet}
              onChange={(e) => setStmtWallet(e.target.value)}
              className={`rounded-xl border px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none ${
                isDark ? 'border-zinc-800 bg-zinc-900 text-zinc-100' : 'border-zinc-200 bg-zinc-50 text-zinc-900'
              }`}
            >
              <option value="all">All wallets</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </label>
        </div>

        {stmtRangeError ? (
          <p className="mt-4 text-xs font-semibold text-rose-500">{stmtRangeError}</p>
        ) : statement.empty ? (
          <p className="mt-4 text-xs font-semibold text-zinc-500">
            No transactions in this period — the export will contain headers, totals of zero, and that note.
          </p>
        ) : (
          <div className="mt-4 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
            <div className="mp-inset p-3 text-center">
              <span className="block text-[10px] font-semibold uppercase mp-text-3">Rows</span>
              <span className="mp-num text-sm font-bold">{statement.rows.length}</span>
            </div>
            <div className="mp-inset p-3 text-center">
              <span className="block text-[10px] font-semibold uppercase mp-text-3">Income</span>
              <span className="mp-num text-sm font-bold text-emerald-500">{money(statement.totals.income)}</span>
            </div>
            <div className="mp-inset p-3 text-center">
              <span className="block text-[10px] font-semibold uppercase mp-text-3">Expense</span>
              <span className="mp-num text-sm font-bold text-rose-500">{money(statement.totals.expense)}</span>
            </div>
            <div className="mp-inset p-3 text-center">
              <span className="block text-[10px] font-semibold uppercase mp-text-3">Transfers in / out</span>
              <span className="mp-num text-sm font-bold">
                {money(statement.totals.transfersIn)} / {money(statement.totals.transfersOut)}
              </span>
            </div>
            <div className="mp-inset p-3 text-center">
              <span className="block text-[10px] font-semibold uppercase mp-text-3">Other wallet movement</span>
              <span className="mp-num text-sm font-bold">{money(statement.totals.otherWalletMovement)}</span>
            </div>
            <div className="mp-inset p-3 text-center">
              <span className="block text-[10px] font-semibold uppercase mp-text-3">Net movement</span>
              <span className={`mp-num text-sm font-bold ${statement.totals.netMovement < 0 ? 'text-rose-500' : 'text-emerald-500'}`}>
                {money(statement.totals.netMovement)}
              </span>
            </div>
          </div>
        )}

        <div className="mt-5 flex flex-wrap items-center gap-2">
          <button
            onClick={handleStatementCsv}
            disabled={!!stmtRangeError}
            className="px-4 py-2.5 rounded-xl bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-500 border border-emerald-500/30 text-xs font-bold transition-all flex items-center gap-1.5 disabled:opacity-40"
          >
            <Download className="h-3.5 w-3.5" /> Download CSV
          </button>
          <button
            onClick={handleStatementPdf}
            disabled={!!stmtRangeError}
            className="px-4 py-2.5 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 text-rose-500 border border-rose-500/30 text-xs font-bold transition-all flex items-center gap-1.5 disabled:opacity-40"
          >
            <FileText className="h-3.5 w-3.5" /> Print / PDF
          </button>
          {stmtMsg && <span className="text-xs font-semibold text-zinc-500">{stmtMsg}</span>}
        </div>

        <p className="mt-3 text-[11px] text-zinc-500">
          CSV columns: Date, Amount, Category, Sub-category, Description, Wallet, Payment Method, Type,
          Transfer From, Transfer To — followed by the totals for the selected period. The PDF contains
          the same rows plus the current balances snapshot.
        </p>
      </section>

      {/* ===================== YOUR FINANCIAL SITUATION ===================== */}
      <div className={`rounded-[2rem] border p-5 sm:p-7 shadow-xl ${
        isDark ? 'bg-[#131316] border-zinc-800' : 'bg-white border-zinc-200 shadow-xs'
      }`}>
        <div className="flex items-center gap-2 mb-1">
          <Activity className="h-5 w-5 text-violet-500" />
          <h3 className={`text-lg font-bold tracking-tight ${isDark ? 'text-white' : 'text-zinc-900'}`}>
            Your Financial Situation
          </h3>
        </div>
        <p className="text-xs text-zinc-500 font-medium mb-5">
          Everything you own, owe, and are owed — combined into one picture.
        </p>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="mp-inset p-4">
            <span className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wide mp-text-3">
              <Wallet className="h-3.5 w-3.5" /> Current balance
            </span>
            <p className="mp-num mt-1.5 text-xl font-extrabold [overflow-wrap:anywhere]">{money(currentBalance)}</p>
            {accounts.length > 0 && <p className="text-[10px] mp-text-3 mt-0.5">Across {accounts.length} account{accounts.length === 1 ? '' : 's'}</p>}
          </div>

          <div className="mp-inset p-4">
            <span className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wide mp-text-3">
              <HandCoins className="h-3.5 w-3.5" /> You'll receive
            </span>
            <p className="mp-num mt-1.5 text-xl font-extrabold text-emerald-500 [overflow-wrap:anywhere]">{money(totalLent)}</p>
            <p className="text-[10px] mp-text-3 mt-0.5">Money lent out, unpaid</p>
          </div>

          <div className="mp-inset p-4">
            <span className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wide mp-text-3">
              <Landmark className="h-3.5 w-3.5" /> You owe
            </span>
            <p className="mp-num mt-1.5 text-xl font-extrabold text-rose-500 [overflow-wrap:anywhere]">{money(totalBorrowed)}</p>
            <p className="text-[10px] mp-text-3 mt-0.5">Borrowed, still unpaid</p>
          </div>

          <div className="mp-inset p-4">
            <span className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wide mp-text-3">
              <ReceiptText className="h-3.5 w-3.5" /> Fixed bills left
            </span>
            <p className="mp-num mt-1.5 text-xl font-extrabold text-amber-500 [overflow-wrap:anywhere]">{money(unpaidFixedAmount)}</p>
            <p className="text-[10px] mp-text-3 mt-0.5">
              {unpaidFixedCount} of {fixedObligations.length} unpaid this month
            </p>
          </div>
        </div>

        <div className="mt-4 rounded-2xl p-5" style={{ background: 'linear-gradient(135deg, rgba(139,92,246,0.12), rgba(99,102,241,0.06))', border: '1px solid rgba(139,92,246,0.25)' }}>
          <div className="flex items-center gap-2 mb-1">
            <Scale className="h-4 w-4 text-violet-400" />
            <span className="text-xs font-bold uppercase tracking-wide text-violet-400">Bottom line</span>
          </div>
          <p className={`mp-num block text-2xl font-extrabold [overflow-wrap:anywhere] ${bottomLine >= 0 ? (isDark ? 'text-white' : 'text-zinc-900') : 'text-rose-500'}`}>
            {money(bottomLine)}
          </p>
          <p className="text-[11px] mp-text-3 mt-1.5">
            What you'd have left if you collected every rupee owed to you, paid off everything you owe,
            and cleared this month's remaining bills — right now.
          </p>
          <p className="text-[10px] mp-text-3 mt-2">
            {accounts.length > 0
              ? `${money(currentBalance)} balance + ${money(totalLent)} to receive − ${money(totalBorrowed)} to pay − ${money(unpaidFixedAmount)} unpaid bills`
              : `${money(netWorth)} net position − ${money(unpaidFixedAmount)} unpaid bills`}
          </p>
        </div>

        <div className="mt-4 grid grid-cols-3 gap-2.5">
          <div className="mp-inset p-3 text-center">
            <span className="block text-[10px] font-semibold uppercase mp-text-3">This month in</span>
            <span className="mp-num text-sm font-bold text-emerald-500">{money(monthlyIncome)}</span>
          </div>
          <div className="mp-inset p-3 text-center">
            <span className="block text-[10px] font-semibold uppercase mp-text-3">This month out</span>
            <span className="mp-num text-sm font-bold text-rose-500">{money(monthlyExpense)}</span>
          </div>
          <div className="mp-inset p-3 text-center">
            <span className="block text-[10px] font-semibold uppercase mp-text-3">Net debt position</span>
            <span className={`mp-num text-sm font-bold ${borrowLendNet >= 0 ? 'text-emerald-500' : 'text-rose-500'}`}>
              {money(borrowLendNet)}
            </span>
          </div>
        </div>
      </div>

      {/* Metric Cards Row */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
        <div className={`rounded-[2rem] p-5 sm:p-7 border shadow-xl ${
          isDark ? 'bg-[#131316] border-zinc-800' : 'bg-white border-zinc-200 shadow-xs'
        }`}>
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2 text-xs font-bold text-emerald-500 uppercase tracking-wider">
              <ArrowUpRight className="h-4 w-4" /> Earned Income ({timeframe})
            </div>
          </div>
          <span className={`mp-num block text-[1.7rem] font-extrabold tracking-tight [overflow-wrap:anywhere] sm:text-3xl ${isDark ? 'text-white' : 'text-zinc-900'}`}>
            {userProfile.currencySymbol}
            {periodIncome.toLocaleString(undefined, { minimumFractionDigits: 2 })}
          </span>
        </div>

        <div className={`rounded-[2rem] p-5 sm:p-7 border shadow-xl ${
          isDark ? 'bg-[#131316] border-zinc-800' : 'bg-white border-zinc-200 shadow-xs'
        }`}>
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2 text-xs font-bold text-rose-500 uppercase tracking-wider">
              <ArrowDownRight className="h-4 w-4" /> Outflow Expenses ({timeframe})
            </div>
          </div>
          <span className={`mp-num block text-[1.7rem] font-extrabold tracking-tight [overflow-wrap:anywhere] sm:text-3xl ${isDark ? 'text-white' : 'text-zinc-900'}`}>
            {userProfile.currencySymbol}
            {periodExpense.toLocaleString(undefined, { minimumFractionDigits: 2 })}
          </span>
        </div>

        <div className={`rounded-[2rem] p-5 sm:p-7 border shadow-xl ${
          isDark ? 'bg-[#131316] border-zinc-800' : 'bg-white border-zinc-200 shadow-xs'
        }`}>
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2 text-xs font-bold text-indigo-500 uppercase tracking-wider">
              <Wallet className="h-4 w-4" /> Net Surplus ({timeframe})
            </div>
          </div>
          <span className={`mp-num block text-[1.7rem] font-extrabold tracking-tight [overflow-wrap:anywhere] sm:text-3xl ${isDark ? 'text-white' : 'text-zinc-900'}`}>
            {userProfile.currencySymbol}
            {(periodIncome - periodExpense).toLocaleString(undefined, { minimumFractionDigits: 2 })}
          </span>
        </div>
      </div>

      {/* Category Breakdown Bar Chart */}
      <div className={`rounded-[2rem] border p-5 sm:p-7 shadow-xl ${
        isDark ? 'bg-[#131316] border-zinc-800' : 'bg-white border-zinc-200 shadow-xs'
      }`}>
        <div className="flex items-center justify-between mb-6">
          <div>
            <h3 className={`text-base font-bold tracking-tight ${isDark ? 'text-white' : 'text-zinc-900'}`}>
              Expense Distribution ({timeframe})
            </h3>
            <p className="text-xs text-zinc-500">Highest spending categories ranked by total volume</p>
          </div>
          <PieChart className="h-5 w-5 text-indigo-500" />
        </div>

        <div className="flex flex-col gap-4">
          {categorySpending.length === 0 ? (
            <div className="text-center py-8 text-zinc-500 text-xs">
              No expense entries recorded for this timeframe.
            </div>
          ) : (
            categorySpending.map(({ category, amount }) => {
              const percentage = Math.round((amount / maxExpenseCategoryAmount) * 100);
              const totalPercent = periodExpense > 0 ? Math.round((amount / periodExpense) * 100) : 0;

              return (
                <div key={category} className="flex flex-col gap-1.5">
                  <div className="flex justify-between text-xs font-semibold">
                    <span className={isDark ? 'text-zinc-200' : 'text-zinc-700'}>{category}</span>
                    <span className={`font-bold ${isDark ? 'text-white' : 'text-zinc-900'}`}>
                      {userProfile.currencySymbol}
                      {amount.toLocaleString()}{' '}
                      <span className="text-zinc-500 font-mono">({totalPercent}%)</span>
                    </span>
                  </div>

                  <div className={`w-full h-2.5 rounded-full overflow-hidden border ${
                    isDark ? 'bg-zinc-900 border-zinc-800' : 'bg-zinc-100 border-zinc-200'
                  }`}>
                    <div
                      className="h-full bg-emerald-500 rounded-full transition-all duration-500"
                      style={{ width: `${percentage}%` }}
                    ></div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Payment Method Breakdown */}
      <div className={`rounded-[2rem] border p-5 sm:p-7 shadow-xl ${
        isDark ? 'bg-[#131316] border-zinc-800' : 'bg-white border-zinc-200 shadow-xs'
      }`}>
        <h3 className={`text-base font-bold tracking-tight mb-4 ${isDark ? 'text-white' : 'text-zinc-900'}`}>
          Payment Channels Used ({timeframe})
        </h3>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {paymentMethodBreakdown.map(([method, count]) => (
            <div key={method} className={`p-4 rounded-2xl border text-center ${
              isDark ? 'bg-zinc-900 border-zinc-800' : 'bg-zinc-50 border-zinc-200'
            }`}>
              <span className="text-2xl font-mono font-bold text-indigo-500 block">{count}</span>
              <span className={`text-xs font-medium ${isDark ? 'text-zinc-400' : 'text-zinc-600'}`}>{method}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
