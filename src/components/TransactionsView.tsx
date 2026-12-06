import React, { useState, useMemo, memo } from 'react';
import { useFinancials } from '../state/FinancialContext';
import { Transaction } from '../types';
import {
  Search,
  Plus,
  Filter,
  ArrowUpRight,
  ArrowDownRight,
  ArrowLeftRight,
  Users,
  Receipt,
} from 'lucide-react';
import { AddTransactionModal } from './AddTransactionModal';
import { TransactionDetailModal } from './TransactionDetailModal';
import { ErrorBoundary } from './ErrorBoundary';
import { PersonPicker } from './PersonPicker';
import { mainNames, subNames } from '../lib/categories';
import {
  isTransactionVisibleInHistory,
  transactionContextLabel,
  transactionMatchesPerson,
} from '../lib/history';

/** Memoised row (efficiency): list re-renders do not re-render every row. */
const TransactionRow = memo(function TransactionRow({
  tx,
  contextLabel,
  currencySymbol,
  onOpen,
}: {
  tx: Transaction;
  contextLabel?: string;
  currencySymbol: string;
  onOpen: (tx: Transaction) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onOpen(tx)}
      className="flex w-full items-center justify-between gap-3 p-4 hover:bg-zinc-900/60 rounded-2xl transition-all text-left"
    >
      <div className="flex min-w-0 flex-1 items-center gap-3.5">
        <div
          className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl text-xs font-bold ${
            tx.type === 'income'
              ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
              : tx.type === 'expense'
              ? 'bg-rose-500/10 text-rose-400 border border-rose-500/20'
              : tx.type === 'transfer'
              ? 'bg-violet-500/10 text-violet-400 border border-violet-500/20'
              : 'bg-indigo-500/10 text-indigo-400 border border-indigo-500/20'
          }`}
        >
          {tx.type === 'income' ? (
            <ArrowUpRight className="h-5 w-5" />
          ) : tx.type === 'expense' ? (
            <ArrowDownRight className="h-5 w-5" />
          ) : tx.type === 'transfer' ? (
            <ArrowLeftRight className="h-5 w-5" />
          ) : (
            <Users className="h-5 w-5" />
          )}
        </div>

        <div className="min-w-0 flex-1">
          <h4 className="truncate text-sm font-semibold text-white" title={tx.title}>
            {tx.title}
            {tx.isPending && (
              <span className="ml-2 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-bold uppercase text-amber-400">Pending</span>
            )}
          </h4>
          <p className="mp-clamp-2 mt-0.5 break-words text-[11px] text-zinc-500">
            {contextLabel ? `${contextLabel} · ` : ''}
            {tx.paymentMethodDetail ?? tx.paymentMethod}{tx.type === 'transfer' ? ' · Transfer (not income/expense)' : ''}{tx.excludeFromTotals && tx.type !== 'transfer' ? ' · Excluded from totals' : ''}
          </p>
        </div>
      </div>

      <span
        className={`mp-num shrink-0 text-base font-semibold ${
          tx.type === 'income'
            ? 'text-emerald-400'
            : tx.type === 'expense'
            ? 'text-rose-400'
            : tx.type === 'transfer'
            ? 'text-violet-400'
            : 'text-indigo-400'
        }`}
      >
        {tx.type === 'transfer' ? '⇄' : tx.type === 'income' ? '+' : '-'}
        {currencySymbol}
        {tx.amount.toLocaleString(undefined, { minimumFractionDigits: 2 })}
      </span>
    </button>
  );
});

export const TransactionsView: React.FC = () => {
  const { transactions, borrowLendPersons, borrowLendGroups, userProfile, categories, groupBalancesFor, openPersonDetail } = useFinancials();

  const [search, setSearch] = useState('');
  const [selectedType, setSelectedType] = useState<string>('all');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [selectedPersonId, setSelectedPersonId] = useState<string>('all');
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [detailTx, setDetailTx] = useState<Transaction | null>(null);
  const [editTx, setEditTx] = useState<Transaction | null>(null);

  // v4.1: records opted out of history (includeInHistory === false, or
  // linked to a hidden person entry / group expense) never reach this
  // list. Totals are unaffected — this is a display filter only.
  const visibleTransactions = useMemo(
    () => transactions.filter((tx) => isTransactionVisibleInHistory(tx, borrowLendPersons, borrowLendGroups)),
    [transactions, borrowLendPersons, borrowLendGroups]
  );
  const hiddenCount = transactions.length - visibleTransactions.length;

  // Person filter options: every borrow/lend person, plus group members
  // whose person record is gone (labelled "Removed member"). Group
  // members are BorrowLendPerson ids, so the two sources dedupe by id.
  const personOptions = useMemo(() => {
    const byId = new Map<string, string>();
    for (const p of borrowLendPersons) byId.set(p.id, p.name);
    for (const g of borrowLendGroups) {
      for (const id of [...g.memberIds, ...(g.removedMemberIds ?? [])]) {
        if (!byId.has(id)) byId.set(id, 'Removed member');
      }
    }
    return [...byId.entries()]
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [borrowLendPersons, borrowLendGroups]);

  // P1-7: category options come from the real category store, in
  // "Main • Sub" form — never a hardcoded legacy list.
  const categoryOptions = useMemo(() => {
    const opts: { value: string; label: string }[] = [];
    for (const main of mainNames(categories)) {
      const subs = subNames(categories, main);
      if (subs.length === 0) opts.push({ value: main, label: main });
      for (const sub of subs) opts.push({ value: `${main} • ${sub}`, label: `${main} • ${sub}` });
    }
    return opts;
  }, [categories]);

  const categoryMatches = (tx: Transaction, selected: string): boolean => {
    if (selected === 'all') return true;
    const [main, sub] = selected.split(' • ');
    if (tx.category === selected) return true;
    if (tx.mainCategory !== main) return false;
    if (!sub) return true;
    return tx.subCategory === sub || tx.customCategoryTitle === sub || tx.category === sub;
  };

  const selectedPerson = useMemo(
    () => personOptions.find((p) => p.id === selectedPersonId) ?? null,
    [personOptions, selectedPersonId]
  );

  const personById = useMemo(
    () => new Map(borrowLendPersons.map((p) => [p.id, p])),
    [borrowLendPersons]
  );

  const filteredTransactions = useMemo(() => {
    // A group member whose person record is gone still matches via
    // group membership, so a synthetic (entry-less) person is used
    // rather than falling back to "no filter" (which would show all).
    const person =
      selectedPersonId === 'all'
        ? null
        : personById.get(selectedPersonId) ?? {
            id: selectedPersonId,
            name: selectedPerson?.name ?? 'Removed member',
            createdAt: '',
            entries: [],
          };
    const q = search.toLowerCase();
    return visibleTransactions.filter((tx) => {
      // Search also covers the person/group label (P1-7).
      const label = transactionContextLabel(tx, borrowLendPersons, borrowLendGroups) ?? '';
      const matchesSearch =
        !q ||
        tx.title.toLowerCase().includes(q) ||
        tx.category.toLowerCase().includes(q) ||
        tx.notes?.toLowerCase().includes(q) ||
        label.toLowerCase().includes(q) ||
        tx.tags?.some((t) => t.toLowerCase().includes(q));

      const matchesType = selectedType === 'all' || tx.type === selectedType;
      const matchesCategory = categoryMatches(tx, selectedCategory);
      // Exact link rule (see src/lib/history.ts): relatedId /
      // linkedEntryId / linkedTransactionId / group membership. A
      // free-text title match does NOT count as a person link.
      const matchesPerson =
        !person || transactionMatchesPerson(tx, person, borrowLendGroups);

      return matchesSearch && matchesType && matchesCategory && matchesPerson;
    });
  }, [visibleTransactions, search, selectedType, selectedCategory, selectedPersonId, personById, selectedPerson, borrowLendGroups]);

  // D24: when a person is selected, show their per-group share
  // context (share/paid/balance per group) — never the full group
  // total as if it were theirs.
  const personGroupContext = useMemo(() => {
    if (selectedPersonId === 'all') return [];
    const rows: { groupName: string; share: number; paid: number; balance: number }[] = [];
    for (const g of borrowLendGroups) {
      if (!g.memberIds.includes(selectedPersonId)) continue;
      const balances = groupBalancesFor(g);
      const balance = balances.find((b) => b.personId === selectedPersonId)?.balance ?? 0;
      let share = 0;
      let paid = 0;
      for (const x of g.expenses) {
        for (const sp of x.splits) {
          if (sp.personId === selectedPersonId) {
            share += sp.amount;
            paid += sp.paid;
          }
        }
      }
      rows.push({ groupName: g.name, share: Math.round(share * 100) / 100, paid: Math.round(paid * 100) / 100, balance: Math.round(balance * 100) / 100 });
    }
    return rows;
  }, [selectedPersonId, borrowLendGroups, groupBalancesFor]);

  const contextById = useMemo(() => {
    const map = new Map<string, string>();
    for (const tx of filteredTransactions) {
      const label = transactionContextLabel(tx, borrowLendPersons, borrowLendGroups);
      if (label) map.set(tx.id, label);
    }
    return map;
  }, [filteredTransactions, borrowLendPersons, borrowLendGroups]);

  return (
    <div className="flex flex-col gap-6 animate-in fade-in duration-300">
      {/* Header Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-[#131316] p-5 sm:p-7 rounded-[2rem] border border-zinc-800 shadow-xl">
        <div className="min-w-0">
          <div className="flex items-center gap-2 mb-1">
            <Receipt className="h-5 w-5 shrink-0 text-emerald-400" />
            <h2 className="text-xl font-bold text-white tracking-tight">Transaction Records</h2>
          </div>
          <p className="text-xs text-zinc-500 font-medium">
            Total {visibleTransactions.length} records shown
            {hiddenCount > 0 ? ` · ${hiddenCount} hidden (Add to history off)` : ''} · saved securely in local storage.
          </p>
        </div>

        <button
          onClick={() => setIsAddModalOpen(true)}
          className="flex shrink-0 items-center justify-center gap-2 rounded-2xl bg-emerald-500 px-5 py-3 text-xs font-bold text-black shadow-lg shadow-emerald-500/20 hover:bg-emerald-400 transition-all uppercase tracking-wider"
        >
          <Plus className="h-4 w-4" />
          Add Record
        </button>
      </div>

      {/* Filter & Search Toolbar */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3 bg-[#131316] p-4 rounded-2xl border border-zinc-800">
        {/* Search Bar */}
        <div className="relative min-w-0">
          <Search className="absolute left-3.5 top-3 h-4 w-4 text-zinc-500" />
          <input autoCapitalize="sentences" spellCheck={true} inputMode="search" enterKeyHint="search"
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search transactions, notes, tags..."
            className="w-full rounded-xl border border-zinc-800 bg-zinc-900 pl-10 pr-4 py-2.5 text-xs text-zinc-100 placeholder-zinc-500 focus:border-emerald-500 focus:outline-none"
          />
        </div>

        {/* Type Filter */}
        <div className="flex min-w-0 items-center gap-2">
          <Filter className="h-4 w-4 text-zinc-500 shrink-0" />
          <select
            value={selectedType}
            onChange={(e) => setSelectedType(e.target.value)}
            className="w-full min-w-0 rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2.5 text-xs text-zinc-100 focus:border-emerald-500 focus:outline-none"
          >
            <option value="all">All Types (Income, Expense, Debt)</option>
            <option value="income">Income Only</option>
            <option value="expense">Expense Only</option>
            <option value="lend">Lent Money</option>
            <option value="borrow">Borrowed Money</option>
            <option value="transfer">Transfers</option>
          </select>
        </div>

        {/* Category Filter */}
        <div className="min-w-0">
          <select
            value={selectedCategory}
            onChange={(e) => setSelectedCategory(e.target.value)}
            className="w-full rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2.5 text-xs text-zinc-100 focus:border-emerald-500 focus:outline-none"
          >
            <option value="all">All Categories</option>
            {categoryOptions.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </select>
        </div>

        {/* Person Filter: PersonPicker — includes "Add New Person" like every other picker. */}
        <div className="min-w-0">
          <PersonPicker
            value={selectedPersonId === 'all' ? null : selectedPersonId}
            label=""
            allowNone
            noneLabel="All people"
            onChange={(id) => setSelectedPersonId(id ?? 'all')}
          />
        </div>
      </div>

      {selectedPerson && (
        <div className="text-xs font-semibold text-zinc-400" aria-live="polite">
          <p>
            Showing {filteredTransactions.length} record{filteredTransactions.length === 1 ? '' : 's'} for {selectedPerson.name}
            {' '}— personal records and group records linked to them.
            <button type="button" onClick={() => setSelectedPersonId('all')} className="ml-2 font-bold text-emerald-400">
              Clear filter
            </button>
            {personById.has(selectedPersonId) && (
              <button type="button" onClick={() => openPersonDetail(selectedPersonId)} className="ml-2 font-bold text-emerald-400">
                View person detail
              </button>
            )}
          </p>
          {personGroupContext.map((r) => (
            <p key={r.groupName} className="mt-1">
              In {r.groupName}: share {userProfile.currencySymbol}{r.share.toLocaleString()} · paid {userProfile.currencySymbol}{r.paid.toLocaleString()} ·{' '}
              {Math.abs(r.balance) < 0.005 ? 'settled' : r.balance > 0 ? `owes ${userProfile.currencySymbol}${r.balance.toLocaleString()}` : `is owed ${userProfile.currencySymbol}${Math.abs(r.balance).toLocaleString()}`}
            </p>
          ))}
        </div>
      )}

      {/* Transactions List */}
      <div className="rounded-[2rem] bg-[#131316] border border-zinc-800 overflow-hidden shadow-xl p-2">
        {filteredTransactions.length === 0 ? (
          <div className="p-12 text-center">
            <p className="text-xs text-zinc-500">
              {search || selectedType !== 'all' || selectedCategory !== 'all' || selectedPersonId !== 'all'
                ? 'No records match these filters. Try widening the search, or clear the filters to see everything.'
                : 'No transactions yet. Add your first record to start tracking.'}
            </p>
            <div className="mt-4 flex justify-center gap-2">
              {(search || selectedType !== 'all' || selectedCategory !== 'all' || selectedPersonId !== 'all') && (
                <button
                  type="button"
                  onClick={() => {
                    setSearch('');
                    setSelectedType('all');
                    setSelectedCategory('all');
                    setSelectedPersonId('all');
                  }}
                  className="rounded-xl bg-zinc-800 px-4 py-2.5 text-xs font-bold text-white"
                >
                  Clear filters
                </button>
              )}
              <button
                type="button"
                onClick={() => setIsAddModalOpen(true)}
                className="rounded-xl bg-emerald-500 px-4 py-2.5 text-xs font-bold text-black"
              >
                Add Record
              </button>
            </div>
          </div>
        ) : (
          <div className="divide-y divide-zinc-800/80">
            {filteredTransactions.map((tx) => (
              <TransactionRow
                key={tx.id}
                tx={tx}
                contextLabel={contextById.get(tx.id)}
                currencySymbol={userProfile.currencySymbol}
                onOpen={setDetailTx}
              />
            ))}
          </div>
        )}
      </div>

      <AddTransactionModal
        isOpen={isAddModalOpen}
        onClose={() => setIsAddModalOpen(false)}
      />

      {/* v4.3: the detail modal is wrapped in an error boundary that
          clears the selected record on Go back, so a modal render error
          can never blank the whole app or force a reopen. */}
      <ErrorBoundary
        onReset={() => {
          setDetailTx(null);
          setEditTx(null);
        }}
      >
        <TransactionDetailModal
          transaction={detailTx}
          onClose={() => setDetailTx(null)}
          onEdit={(tx) => {
            setDetailTx(null);
            setEditTx(tx);
          }}
        />
      </ErrorBoundary>
      {editTx && (
        <AddTransactionModal
          key={editTx.id}
          isOpen
          initialTx={editTx}
          onClose={() => setEditTx(null)}
        />
      )}
    </div>
  );
};
