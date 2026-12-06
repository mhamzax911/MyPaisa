import React, { useMemo, useState } from 'react';
import { useFinancials } from '../state/FinancialContext';
import { FinancialAccountType } from '../types';
import { Landmark, Smartphone, Wallet, Plus, Trash2, Pencil, Check, X, WalletCards, ArrowLeftRight, ChevronDown, ChevronUp } from 'lucide-react';
import { normalizePaymentMethods } from '../lib/money';
import { ConfirmDialog } from './ConfirmDialog';
import { useModalBack } from '../lib/modalStack';
import { isTransactionVisibleInHistory } from '../lib/history';

const TYPE_META: Record<FinancialAccountType, { label: string; icon: React.ElementType; tone: string }> = {
  bank: { label: 'Bank accounts', icon: Landmark, tone: '#3B82F6' },
  wallet: { label: 'Digital wallets', icon: Smartphone, tone: '#8B5CF6' },
  cash: { label: 'Cash', icon: Wallet, tone: '#22C55E' },
};

const FIELD =
  'w-full rounded-xl border border-zinc-800 bg-zinc-900 px-3.5 py-2.5 text-sm outline-none focus:border-emerald-500 mp-text';

export const AccountsView: React.FC = () => {
  const { accounts, transactions, borrowLendPersons, borrowLendGroups, userProfile, addAccount, renameAccount, updateAccount, setAccountBalance, deleteAccount, transferFunds } =
    useFinancials();
  const cur = userProfile.currencySymbol;

  const [isAdding, setIsAdding] = useState(false);
  const [newName, setNewName] = useState('');
  const [newType, setNewType] = useState<FinancialAccountType>('bank');
  const [newBalance, setNewBalance] = useState('');

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editBalance, setEditBalance] = useState('');
  const [editMethods, setEditMethods] = useState<string[]>([]);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [reassignId, setReassignId] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [transferNote, setTransferNote] = useState('');
  const [newMethods, setNewMethods] = useState<string[]>(['']);

  const [confirmBalanceChange, setConfirmBalanceChange] = useState<{ id: string; parsed: number; current: number } | null>(null);

  const [isTransferring, setIsTransferring] = useState(false);
  const [fromId, setFromId] = useState('');
  const [toId, setToId] = useState('');
  const [transferAmount, setTransferAmount] = useState('');
  const [transferError, setTransferError] = useState('');
  const [transferOk, setTransferOk] = useState('');

  // P1-11: hardware Back consumes inline forms (add / edit / transfer)
  // before popping the tab.
  const inlineFormOpen = isAdding || editingId !== null || isTransferring;
  useModalBack(inlineFormOpen, () => {
    if (isTransferring) setIsTransferring(false);
    else if (editingId !== null) setEditingId(null);
    else setIsAdding(false);
    return true;
  });

  const total = useMemo(() => accounts.reduce((s, a) => s + a.balance, 0), [accounts]);

  const grouped = useMemo(() => {
    const byType: Record<FinancialAccountType, typeof accounts> = { bank: [], wallet: [], cash: [] };
    for (const a of accounts) byType[a.type].push(a);
    return byType;
  }, [accounts]);

  const money = (n: number) => `${cur}${n.toLocaleString(undefined, { minimumFractionDigits: 2 })}`;

  const startEdit = (id: string, name: string, balance: number, methods: string[]) => {
    setEditingId(id);
    setEditName(name);
    setEditBalance(String(balance));
    setEditMethods(methods.length > 0 ? [...methods] : ['']);
  };

  const saveEdit = (id: string) => {
    renameAccount(id, editName);
    const account = accounts.find((a) => a.id === id);
    const methods = normalizePaymentMethods(editMethods, editName, account?.type ?? 'wallet');
    updateAccount(id, { name: editName, paymentMethods: methods });
    const parsed = parseFloat(editBalance);
    if (!Number.isNaN(parsed)) {
      const current = account?.balance;
      if (current !== undefined && Math.abs(parsed - current) >= 0.005) {
        setConfirmBalanceChange({ id, parsed, current });
      }
    }
    setEditingId(null);
  };

  const methodEditor = (methods: string[], setMethods: (m: string[]) => void, tone: string) => (
    <div className="flex flex-col gap-2">
      <label className="text-[11px] font-bold uppercase tracking-wide mp-text-3">Payment methods (1–5, your own words)</label>
      {methods.map((m, i) => (
        <div key={i} className="flex items-center gap-2">
          <input autoCapitalize="sentences" spellCheck={true} inputMode="text" enterKeyHint="next"
            value={m}
            maxLength={30}
            onChange={(e) => setMethods(methods.map((x, idx) => (idx === i ? e.target.value : x)))}
            placeholder={i === 0 ? 'e.g. Online, Card, Cash' : 'Another method'}
            className={FIELD}
          />
          {methods.length > 1 && (
            <button type="button" onClick={() => setMethods(methods.filter((_, idx) => idx !== i))} className="mp-tap shrink-0 rounded-xl text-rose-400" aria-label="Remove method">
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      ))}
      {methods.length < 5 && (
        <button type="button" onClick={() => setMethods([...methods, ''])} className="flex items-center gap-1 text-[11px] font-bold" style={{ color: tone }}>
          <Plus className="h-3.5 w-3.5" /> Add method
        </button>
      )}
      <p className="text-[11px] mp-text-3">Methods are typed by you at setup — e.g. “online”, then Add → “card”. No fixed global list.</p>
    </div>
  );

  const submitAdd = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    addAccount({ name: newName, type: newType, balance: parseFloat(newBalance) || 0, paymentMethods: newMethods });
    setNewName('');
    setNewBalance('');
    setNewMethods(['']);
    setIsAdding(false);
  };

  const openTransfer = () => {
    setIsTransferring(true);
    setFromId(accounts[0]?.id || '');
    setToId(accounts[1]?.id || '');
    setTransferAmount('');
    setTransferError('');
    setTransferOk('');
  };

  const submitTransfer = (e: React.FormEvent) => {
    e.preventDefault();
    const value = parseFloat(transferAmount);
    const result = transferFunds(fromId, toId, value, transferNote.trim() || undefined);
    if (!result.ok) {
      setTransferError(result.message);
      setTransferOk('');
      return;
    }
    setTransferError('');
    setTransferOk(result.message);
    setTransferAmount('');
    setTransferNote('');
  };

  return (
    <div className="flex flex-col gap-5 animate-in fade-in duration-300 pb-10">
      {/* Header + grand total */}
      <div className="mp-card p-6">
        <div className="mb-1 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <WalletCards className="h-5 w-5 mp-brand-fg" />
            <h2 className="text-lg font-bold">Accounts</h2>
          </div>
          {accounts.length >= 2 && (
            <button
              type="button"
              onClick={openTransfer}
              className="flex shrink-0 items-center gap-1.5 rounded-xl border border-zinc-800 px-3 py-1.5 text-[11px] font-bold mp-text-2 hover:border-zinc-600"
            >
              <ArrowLeftRight className="h-3.5 w-3.5" /> Transfer
            </button>
          )}
        </div>
        <p className="text-xs mp-text-3 mb-4">
          Every bank, wallet and cash balance in one place.
        </p>
        <p className="text-[11px] font-semibold uppercase tracking-wide mp-text-3">Total across all accounts</p>
        <p className="mp-num mt-1 text-3xl font-extrabold mp-brand-fg [overflow-wrap:anywhere]">{money(total)}</p>
      </div>

      {/* Transfer between accounts — e.g. withdraw from a bank into cash */}
      {isTransferring && (
        <form onSubmit={submitTransfer} className="mp-card flex flex-col gap-3 p-5">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold">Transfer between accounts</h3>
            <button
              type="button"
              onClick={() => setIsTransferring(false)}
              className="mp-tap flex items-center justify-center rounded-full mp-text-3"
              aria-label="Close"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <div>
              <label className="text-xs font-medium mp-text-3 block mb-1">From</label>
              <select value={fromId} onChange={(e) => setFromId(e.target.value)} className={FIELD}>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>{a.name} ({money(a.balance)})</option>
                ))}
              </select>
            </div>
            <div>
              <label className="text-xs font-medium mp-text-3 block mb-1">To</label>
              <select value={toId} onChange={(e) => setToId(e.target.value)} className={FIELD}>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>{a.name} ({money(a.balance)})</option>
                ))}
              </select>
            </div>
          </div>

          <input enterKeyHint="done"
            type="number"
            inputMode="decimal"
            value={transferAmount}
            onChange={(e) => setTransferAmount(e.target.value)}
            placeholder={`Amount to move (${cur})`}
            className={FIELD}
            autoFocus
          />
          <input autoCapitalize="sentences" spellCheck={true} inputMode="text" enterKeyHint="next"
            value={transferNote}
            onChange={(e) => setTransferNote(e.target.value)}
            placeholder="Note (optional — saved on the transfer record)"
            className={FIELD}
          />
          <p className="text-[11px] mp-text-3">One transfer record is created, shown in Transactions history, and blocked if the source wallet does not have enough.</p>

          {transferError && <p className="text-xs font-semibold text-rose-400">{transferError}</p>}
          {transferOk && <p className="text-xs font-semibold text-emerald-400">{transferOk}</p>}

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setIsTransferring(false)}
              className="rounded-xl px-4 py-2 text-xs font-semibold mp-text-3 hover:bg-zinc-800/60"
            >
              Done
            </button>
            <button type="submit" className="mp-brand-bg rounded-xl px-5 py-2 text-xs font-bold" style={{ color: 'var(--brand-ink)' }}>
              Move money
            </button>
          </div>
        </form>
      )}

      {/* Grouped breakdown chips */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        {(Object.keys(TYPE_META) as FinancialAccountType[]).map((t) => {
          const meta = TYPE_META[t];
          const Icon = meta.icon;
          const subtotal = grouped[t].reduce((s, a) => s + a.balance, 0);
          return (
            <div key={t} className="mp-card p-4">
              <div className="flex items-center gap-2">
                <span
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full"
                  style={{ background: `${meta.tone}1A` }}
                >
                  <Icon className="h-4 w-4" style={{ color: meta.tone }} />
                </span>
                <span className="mp-clamp-1 text-xs font-semibold mp-text-2">{meta.label}</span>
              </div>
              <p className="mp-num mt-2 text-lg font-extrabold [overflow-wrap:anywhere]">{money(subtotal)}</p>
              <p className="text-[11px] mp-text-3">{grouped[t].length} account{grouped[t].length === 1 ? '' : 's'}</p>
            </div>
          );
        })}
      </div>

      {/* Account list */}
      <div className="flex flex-col gap-2">
        {accounts.length === 0 ? (
          <div className="mp-card p-8 text-center text-xs mp-text-3">
            No accounts yet. Add your first bank, wallet, or cash balance below.
          </div>
        ) : (
          accounts.map((a) => {
            const meta = TYPE_META[a.type];
            const Icon = meta.icon;
            const isEditing = editingId === a.id;
            return (
              <div key={a.id} className="mp-card flex items-center gap-3 p-4">
                <span
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl"
                  style={{ background: `${meta.tone}1A` }}
                >
                  <Icon className="h-5 w-5" style={{ color: meta.tone }} />
                </span>

                {isEditing ? (
                  <div className="flex min-w-0 flex-1 flex-col gap-2">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <input autoCapitalize="sentences" spellCheck={true} inputMode="text" enterKeyHint="next" value={editName} onChange={(e) => setEditName(e.target.value)} className={FIELD} />
                      <input enterKeyHint="done"
                        type="number"
                        inputMode="decimal"
                        value={editBalance}
                        onChange={(e) => setEditBalance(e.target.value)}
                        className={FIELD}
                      />
                    </div>
                    {methodEditor(editMethods, setEditMethods, meta.tone)}
                  </div>
                ) : (
                  <div className="min-w-0 flex-1">
                    <p className="mp-clamp-1 text-sm font-bold">{a.name}</p>
                    <p className="text-[11px] mp-text-3">{meta.label} · {(a.paymentMethods ?? []).join(', ') || 'No methods set'}</p>
                  </div>
                )}

                {isEditing ? (
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => saveEdit(a.id)}
                      className="mp-tap flex items-center justify-center rounded-xl text-emerald-500 hover:bg-emerald-500/10"
                      aria-label="Save"
                    >
                      <Check className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingId(null)}
                      className="mp-tap flex items-center justify-center rounded-xl mp-text-3 hover:bg-zinc-800/60"
                      aria-label="Cancel"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                ) : (
                  <div className="flex shrink-0 items-center gap-1">
                    <span className="mp-num mr-1 min-w-0 text-sm font-bold [overflow-wrap:anywhere]">{money(a.balance)}</span>
                    <button
                      type="button"
                      onClick={() => setExpandedId(expandedId === a.id ? null : a.id)}
                      className="mp-tap flex items-center justify-center rounded-xl mp-text-3 hover:bg-zinc-800/60"
                      aria-label={expandedId === a.id ? 'Hide history' : 'Show history'}
                    >
                      {expandedId === a.id ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => startEdit(a.id, a.name, a.balance, a.paymentMethods ?? [])}
                      className="mp-tap flex items-center justify-center rounded-xl mp-text-3 hover:bg-zinc-800/60"
                      aria-label={`Edit ${a.name}`}
                    >
                      <Pencil className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => { setDeletingId(a.id); setReassignId(''); }}
                      className="mp-tap flex items-center justify-center rounded-xl text-zinc-500 hover:text-rose-400 hover:bg-rose-500/10"
                      aria-label={`Delete ${a.name}`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Delete wallet: warn + reassign linked records, never orphan silently */}
      {deletingId && (() => {
        const target = accounts.find((a) => a.id === deletingId);
        if (!target) return null;
        const linked = transactions.filter((t) => t.accountId === deletingId || t.fromAccountId === deletingId || t.toAccountId === deletingId).length;
        const others = accounts.filter((a) => a.id !== deletingId);
        return (
          <div className="mp-card flex flex-col gap-3 border-rose-500/30 p-5">
            <h3 className="text-sm font-bold">Delete “{target.name}”?</h3>
            <p className="text-xs mp-text-2">
              Its balance of {money(target.balance)} will leave your totals, and {linked} linked record(s) must go somewhere. Reassign them to another wallet, or choose “No wallet” to unlink them (their history and method labels stay).
            </p>
            <select value={reassignId} onChange={(e) => setReassignId(e.target.value)} className={FIELD}>
              <option value="">No wallet (unlink records)</option>
              {others.map((a) => (
                <option key={a.id} value={a.id}>Reassign to {a.name}</option>
              ))}
            </select>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setDeletingId(null)} className="rounded-xl px-4 py-2 text-xs font-semibold mp-text-3">Cancel</button>
              <button
                type="button"
                onClick={() => { deleteAccount(deletingId, reassignId || undefined); setDeletingId(null); }}
                className="rounded-xl bg-rose-500 px-5 py-2 text-xs font-bold text-white"
              >
                Delete wallet
              </button>
            </div>
          </div>
        );
      })()}

      {/* Per-account history: transfers + linked transactions */}
      {expandedId && (() => {
        const target = accounts.find((a) => a.id === expandedId);
        if (!target) return null;
        // v4.1: history-opted-out records are hidden here too (the
        // delete-dialog count above is intentionally unfiltered — a
        // reassignment must cover every linked record, hidden or not).
        const history = transactions
          .filter((t) => (t.accountId === expandedId || t.fromAccountId === expandedId || t.toAccountId === expandedId) && isTransactionVisibleInHistory(t, borrowLendPersons, borrowLendGroups))
          .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
        return (
          <div className="mp-card p-5">
            <h3 className="mb-3 text-sm font-bold">History — {target.name}</h3>
            {history.length === 0 ? (
              <p className="text-xs mp-text-3">No records linked to this wallet yet.</p>
            ) : (
              <div className="flex flex-col gap-2">
                {history.map((t) => (
                  <div key={t.id} className="flex items-center justify-between gap-3 text-xs">
                    <div className="min-w-0">
                      <p className="mp-clamp-1 font-semibold">{t.title}</p>
                      <p className="mp-text-3">{new Date(t.date).toLocaleDateString()} · {t.type === 'transfer' ? 'Transfer' : t.type}{t.paymentMethodDetail ? ` · ${t.paymentMethodDetail}` : ''}</p>
                    </div>
                    <span className={`mp-num shrink-0 font-bold ${t.type === 'transfer' ? 'text-violet-400' : t.type === 'income' ? 'text-emerald-400' : 'text-rose-400'}`}>
                      {t.type === 'transfer' ? (t.fromAccountId === expandedId ? '−' : '+') : t.type === 'income' ? '+' : '−'}{cur}{t.amount.toLocaleString()}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })()}

      {/* Add account */}
      {isAdding ? (
        <form onSubmit={submitAdd} className="mp-card flex flex-col gap-3 p-5">
          <h3 className="text-sm font-bold">Add an account</h3>
          <div className="grid grid-cols-3 gap-2">
            {(Object.keys(TYPE_META) as FinancialAccountType[]).map((t) => {
              const meta = TYPE_META[t];
              const Icon = meta.icon;
              const active = newType === t;
              return (
                <button
                  key={t}
                  type="button"
                  onClick={() => setNewType(t)}
                  className={`flex flex-col items-center justify-center gap-1 rounded-xl border py-2.5 text-[11px] font-bold transition-all ${
                    active ? 'border-emerald-500 bg-emerald-500/10 text-emerald-500' : 'border-zinc-800 mp-text-3'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  {meta.label}
                </button>
              );
            })}
          </div>
          <input autoCapitalize="sentences" spellCheck={true} inputMode="text" enterKeyHint="next"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder={newType === 'bank' ? 'e.g. Meezan Bank' : newType === 'wallet' ? 'e.g. NayaPay' : 'e.g. Cash in hand'}
            className={FIELD}
            required
          />
          <input enterKeyHint="done"
            type="number"
            inputMode="decimal"
            value={newBalance}
            onChange={(e) => setNewBalance(e.target.value)}
            placeholder={`Current balance (${cur})`}
            className={FIELD}
          />
          {methodEditor(newMethods, setNewMethods, '#22C55E')}
          <div className="mt-1 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setIsAdding(false)}
              className="rounded-xl px-4 py-2 text-xs font-semibold mp-text-3 hover:bg-zinc-800/60"
            >
              Cancel
            </button>
            <button type="submit" className="mp-brand-bg rounded-xl px-5 py-2 text-xs font-bold" style={{ color: 'var(--brand-ink)' }}>
              Save account
            </button>
          </div>
        </form>
      ) : (
        <button
          type="button"
          onClick={() => setIsAdding(true)}
          className="flex items-center justify-center gap-2 rounded-2xl border border-dashed border-zinc-700 py-3.5 text-xs font-bold mp-text-2 hover:border-zinc-500"
        >
          <Plus className="h-4 w-4" /> Add account
        </button>
      )}
      <ConfirmDialog
        open={confirmBalanceChange !== null}
        title="Change this balance?"
        message={
          confirmBalanceChange
            ? `Change this balance from ${confirmBalanceChange.current.toLocaleString()} to ${confirmBalanceChange.parsed.toLocaleString()}? A "Balance correction" history record will be created so the change is auditable.`
            : ''
        }
        confirmLabel="Change balance"
        destructive={false}
        onConfirm={() => {
          if (confirmBalanceChange) setAccountBalance(confirmBalanceChange.id, confirmBalanceChange.parsed);
          setConfirmBalanceChange(null);
        }}
        onCancel={() => setConfirmBalanceChange(null)}
      />
    </div>
  );
};
