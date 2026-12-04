import React, { useState, useMemo } from 'react';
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
import {
  isTransactionVisibleInHistory,
  transactionContextLabel,
  transactionMatchesPerson,
} from '../lib/history';

export const TransactionsView: React.FC = () => {
  const { transactions, borrowLendPersons, borrowLendGroups, userProfile } = useFinancials();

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
    return visibleTransactions.filter((tx) => {
      const matchesSearch =
        tx.title.toLowerCase().includes(search.toLowerCase()) ||
        tx.category.toLowerCase().includes(search.toLowerCase()) ||
        tx.notes?.toLowerCase().includes(search.toLowerCase()) ||
        tx.tags?.some((t) => t.toLowerCase().includes(search.toLowerCase()));

      const matchesType = selectedType === 'all' || tx.type === selectedType;
      const matchesCategory = selectedCategory === 'all' || tx.category === selectedCategory;
      // Exact link rule (see src/lib/history.ts): relatedId /
      // linkedEntryId / linkedTransactionId / group membership. A
      // free-text title match does NOT count as a person link.
      const matchesPerson =
        !person || transactionMatchesPerson(tx, person, borrowLendGroups);

      return matchesSearch && matchesType && matchesCategory && matchesPerson;
    });
  }, [visibleTransactions, search, selectedType, selectedCategory, selectedPersonId, personById, selectedPerson, borrowLendGroups]);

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
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-[#131316] p-7 rounded-[2rem] border border-zinc-800 shadow-xl">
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
            <option value="Food & Dining">Food & Dining</option>
            <option value="Salary">Salary</option>
            <option value="Shopping">Shopping</option>
            <option value="Housing & Rent">Housing & Rent</option>
            <option value="Transportation">Transportation</option>
            <option value="Utilities">Utilities</option>
            <option value="Healthcare">Healthcare</option>
            <option value="Entertainment">Entertainment</option>
            <option value="Freelance">Freelance</option>
            <option value="Investments">Investments</option>
            <option value="Other">Other</option>
          </select>
        </div>

        {/* Person Filter (v4.1) */}
        <div className="flex min-w-0 items-center gap-2">
          <Users className="h-4 w-4 text-zinc-500 shrink-0" />
          <select
            value={selectedPersonId}
            onChange={(e) => setSelectedPersonId(e.target.value)}
            aria-label="Filter by person"
            className="w-full min-w-0 rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2.5 text-xs text-zinc-100 focus:border-emerald-500 focus:outline-none"
          >
            <option value="all">All people</option>
            {personOptions.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
        </div>
      </div>

      {selectedPerson && (
        <p className="text-xs font-semibold text-zinc-400" aria-live="polite">
          Showing {filteredTransactions.length} record{filteredTransactions.length === 1 ? '' : 's'} for {selectedPerson.name}
          {' '}— personal records and group records linked to them.
          <button type="button" onClick={() => setSelectedPersonId('all')} className="ml-2 font-bold text-emerald-400">
            Clear filter
          </button>
        </p>
      )}

      {/* Transactions List */}
      <div className="rounded-[2rem] bg-[#131316] border border-zinc-800 overflow-hidden shadow-xl p-2">
        {filteredTransactions.length === 0 ? (
          <div className="p-12 text-center text-zinc-500 text-xs">
            No transactions found matching your filter criteria.
          </div>
        ) : (
          <div className="divide-y divide-zinc-800/80">
            {filteredTransactions.map((tx) => (
              <button
                type="button"
                key={tx.id}
                onClick={() => setDetailTx(tx)}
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
                    <h4 className="truncate text-sm font-semibold text-white" title={tx.title}>{tx.title}</h4>
                    <p className="mp-clamp-2 mt-0.5 break-words text-[11px] text-zinc-500">
                      {contextById.get(tx.id) ? `${contextById.get(tx.id)} · ` : ''}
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
                  {userProfile.currencySymbol}
                  {tx.amount.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>

      <AddTransactionModal
        isOpen={isAddModalOpen}
        onClose={() => setIsAddModalOpen(false)}
      />

      <TransactionDetailModal
        transaction={detailTx}
        onClose={() => setDetailTx(null)}
        onEdit={(tx) => {
          setDetailTx(null);
          setEditTx(tx);
        }}
      />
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
