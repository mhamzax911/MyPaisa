import React, { useMemo, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Ban,
  CalendarClock,
  Check,
  ChevronLeft,
  HandCoins,
  Pencil,
  Plus,
  Share2,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { useFinancials } from '../state/FinancialContext';
import { BorrowLendPerson, BorrowLendPersonEntry } from '../types';
import { equalSplit, greedySettlement, groupMemberBalances, isSettled, personNet, round2 } from '../lib/money';
import { shareText } from '../lib/share';
import { isIncludedInHistory } from '../lib/history';
import { useModalBack } from '../lib/modalStack';

const fmtDate = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

const fmtTime = (iso: string) =>
  new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

const FIELD =
  'w-full rounded-xl border border-zinc-800 bg-zinc-900 px-3.5 py-3 outline-none focus:border-amber-500';

type ActionKind = 'repayment' | 'waived' | 'lent' | 'borrowed';

const KIND_META: Record<BorrowLendPersonEntry['kind'], { label: string; tone: string; ring: string }> = {
  lent: { label: 'Lent out', tone: 'text-amber-400', ring: 'bg-amber-500/10' },
  borrowed: { label: 'Borrowed', tone: 'text-amber-400', ring: 'bg-amber-500/10' },
  repayment: { label: 'Payment', tone: 'text-emerald-400', ring: 'bg-emerald-500/10' },
  waived: { label: 'Waived off', tone: 'text-zinc-400', ring: 'bg-zinc-500/10' },
};

function WalletPicker({
  accounts,
  affectsWallet,
  setAffectsWallet,
  walletId,
  setWalletId,
  cur,
  includeInHistory,
  setIncludeInHistory,
}: {
  accounts: { id: string; name: string; balance: number }[];
  affectsWallet: boolean;
  setAffectsWallet: (v: boolean) => void;
  walletId: string;
  setWalletId: (v: string) => void;
  cur: string;
  includeInHistory?: boolean;
  setIncludeInHistory?: (v: boolean) => void;
}) {
  const wallet = accounts.find((a) => a.id === walletId);
  return (
    <div className="flex flex-col gap-2">
      {setIncludeInHistory && (
        <label className="flex items-center gap-2 text-xs font-semibold mp-text-2">
          <input type="checkbox" checked={includeInHistory ?? true} onChange={(e) => setIncludeInHistory(e.target.checked)} className="h-4 w-4 rounded" />
          Add to history (off hides this record from timelines and History — totals stay the same)
        </label>
      )}
      <label className="flex items-center gap-2 text-xs font-semibold mp-text-2">
        <input type="checkbox" checked={affectsWallet} onChange={(e) => setAffectsWallet(e.target.checked)} className="h-4 w-4 rounded" />
        Affect a wallet (move money in/out of a wallet)
      </label>
      {affectsWallet && (
        <select value={walletId} onChange={(e) => setWalletId(e.target.value)} className={FIELD}>
          <option value="">Pick a wallet…</option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name} ({cur}
              {a.balance.toLocaleString()})
            </option>
          ))}
        </select>
      )}
      {affectsWallet && wallet && (
        <p className="text-[11px] mp-text-3">
          A history record will be created for this wallet move. When this is off, the entry is ledger-only and no balance changes.
        </p>
      )}
    </div>
  );
}

export const BorrowLendView: React.FC = () => {
  const {
    borrowLendPersons,
    borrowLendGroups,
    accounts,
    totalLent,
    totalBorrowed,
    borrowLendNet,
    addPersonEntry,
    updatePersonEntry,
    deletePersonEntry,
    deleteBorrowLendPerson,
    updateBorrowLendPerson,
    createGroup,
    renameGroup,
    deleteGroup,
    addGroupMember,
    removeGroupMember,
    addGroupExpense,
    updateGroupExpense,
    deleteGroupExpense,
    userProfile,
  } = useFinancials();

  const cur = userProfile.currencySymbol;
  const [tab, setTab] = useState<'individual' | 'groups'>('individual');

  /* ------------------------------ individual ------------------------------ */
  const [openPersonId, setOpenPersonId] = useState<string | null>(null);
  const [isAdding, setIsAdding] = useState(false);
  const [action, setAction] = useState<ActionKind | null>(null);
  const [amountInput, setAmountInput] = useState('');
  const [noteInput, setNoteInput] = useState('');
  const [dateInput, setDateInput] = useState(new Date().toISOString().split('T')[0]);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  // v4.1: both record flags default ON (wallet default was OFF in v3.2).
  const [affectsWallet, setAffectsWallet] = useState(true);
  const [walletId, setWalletId] = useState('');
  const [entryIncludeInHistory, setEntryIncludeInHistory] = useState(true);

  const [personName, setPersonName] = useState('');
  const [newKind, setNewKind] = useState<'lent' | 'borrowed'>('lent');
  const [totalAmount, setTotalAmount] = useState('');
  const [phone, setPhone] = useState('');
  const [notes, setNotes] = useState('');

  const [editingEntryId, setEditingEntryId] = useState<string | null>(null);
  const [editAmount, setEditAmount] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [editDate, setEditDate] = useState('');
  const [editKind, setEditKind] = useState<BorrowLendPersonEntry['kind']>('lent');
  const [editIncludeInHistory, setEditIncludeInHistory] = useState(true);
  const [editAffectsWallet, setEditAffectsWallet] = useState(false);
  const [editWalletId, setEditWalletId] = useState('');
  const [selectedEntries, setSelectedEntries] = useState<Set<string>>(new Set());
  const [shareMsg, setShareMsg] = useState('');
  const [editingPerson, setEditingPerson] = useState(false);
  const [editPersonName, setEditPersonName] = useState('');
  const [editPersonPhone, setEditPersonPhone] = useState('');
  const [editPersonNotes, setEditPersonNotes] = useState('');

  const activePerson = useMemo(
    () => borrowLendPersons.find((p) => p.id === openPersonId) ?? null,
    [borrowLendPersons, openPersonId]
  );

  const sortedPersons = useMemo(
    () =>
      [...borrowLendPersons].sort((a, b) => {
        const d = Math.abs(personNet(b.entries)) - Math.abs(personNet(a.entries));
        return d !== 0 ? d : a.name.localeCompare(b.name);
      }),
    [borrowLendPersons]
  );

  // Person-detail totals are computed over ALL entries (history flag
  // never changes totals); only the rendered timeline is filtered.
  const personSummary = useMemo(() => {
    if (!activePerson) return null;
    const visibleEntries = activePerson.entries.filter((e) => isIncludedInHistory(e));
    return {
      visibleEntries,
      hiddenCount: activePerson.entries.length - visibleEntries.length,
      lentTotal: activePerson.entries.filter((e) => e.kind === 'lent').reduce((s, e) => s + e.amount, 0),
      borrowedTotal: activePerson.entries.filter((e) => e.kind === 'borrowed').reduce((s, e) => s + e.amount, 0),
      paidTotal: activePerson.entries.filter((e) => e.kind === 'repayment').reduce((s, e) => s + e.amount, 0),
      waivedTotal: activePerson.entries.filter((e) => e.kind === 'waived').reduce((s, e) => s + e.amount, 0),
    };
  }, [activePerson]);

  const closeAction = () => {
    setAction(null);
    setAmountInput('');
    setNoteInput('');
    setError('');
    setInfo('');
    setAffectsWallet(true);
    setEntryIncludeInHistory(true);
  };

  const submitAction = (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setInfo('');
    if (!activePerson || !action) return;
    const amt = parseFloat(amountInput);
    if (Number.isNaN(amt) || amt <= 0) {
      setError('Enter an amount greater than zero.');
      return;
    }
    const res = addPersonEntry({
      personId: activePerson.id,
      kind: action,
      amount: amt,
      notes: noteInput.trim(),
      date: dateInput,
      affectsWallet,
      walletId: affectsWallet ? walletId : undefined,
      includeInHistory: entryIncludeInHistory,
    });
    if (!res.ok) {
      setError(res.message);
      return;
    }
    setInfo(res.message);
    closeAction();
    setInfo(res.message);
  };

  const submitNewRecord = (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    const amount = parseFloat(totalAmount);
    if (!personName.trim()) {
      setError("Enter the person's name.");
      return;
    }
    if (Number.isNaN(amount) || amount <= 0) {
      setError('Enter an amount greater than zero.');
      return;
    }
    const res = addPersonEntry({
      personName: personName.trim(),
      kind: newKind,
      amount,
      notes: notes.trim(),
      date: dateInput,
      phone: phone.trim(),
      affectsWallet,
      walletId: affectsWallet ? walletId : undefined,
      includeInHistory: entryIncludeInHistory,
    });
    if (!res.ok) {
      setError(res.message);
      return;
    }
    setPersonName('');
    setTotalAmount('');
    setPhone('');
    setNotes('');
    setAffectsWallet(true);
    setEntryIncludeInHistory(true);
    setIsAdding(false);
    if (res.personId) setOpenPersonId(res.personId);
  };

  const shareSelected = async () => {
    if (!activePerson) return;
    const entries = [...activePerson.entries].sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
    const picked = entries.filter((e) => selectedEntries.has(e.id));
    if (picked.length === 0) {
      setShareMsg('Tick at least one entry to share.');
      return;
    }
    let running = 0;
    const lines: string[] = [
      `Borrow / Lend — ${activePerson.name}`,
      `Shared from My Paisa on ${new Date().toLocaleDateString()}`,
      '',
    ];
    const pickedIds = new Set(picked.map((e) => e.id));
    for (const e of entries) {
      running = round2(running + (e.signedDelta ?? 0));
      if (!pickedIds.has(e.id)) continue;
      const dir = e.kind === 'lent' ? 'Lent out' : e.kind === 'borrowed' ? 'Borrowed' : e.kind === 'repayment' ? 'Repayment' : 'Waived off';
      lines.push(
        `${fmtDate(e.date)} — ${dir}: ${cur}${e.amount.toLocaleString()}${e.notes ? ` — ${e.notes}` : ''} (running net: ${cur}${running.toLocaleString()})`
      );
    }
    const net = personNet(activePerson.entries);
    lines.push('');
    lines.push(
      isSettled(net)
        ? 'Status: Settled.'
        : net > 0
        ? `Status: ${activePerson.name} owes you ${cur}${net.toLocaleString()}.`
        : `Status: You owe ${activePerson.name} ${cur}${Math.abs(net).toLocaleString()}.`
    );
    const res = await shareText(`Borrow / Lend — ${activePerson.name}`, lines.join('\n'), `mypaisa-${activePerson.name}.txt`);
    setShareMsg(res.message);
  };

  /* -------------------------------- groups -------------------------------- */
  const [openGroupId, setOpenGroupId] = useState<string | null>(null);
  const [isCreatingGroup, setIsCreatingGroup] = useState(false);
  const [groupName, setGroupName] = useState('');
  const [groupMembers, setGroupMembers] = useState('');
  const [groupError, setGroupError] = useState('');
  const [groupInfo, setGroupInfo] = useState('');
  const [newMemberName, setNewMemberName] = useState('');
  const [renameName, setRenameName] = useState('');
  const [isRenaming, setIsRenaming] = useState(false);

  const [expDesc, setExpDesc] = useState('');
  const [expTotal, setExpTotal] = useState('');
  const [expPayer, setExpPayer] = useState('');
  const [expMode, setExpMode] = useState<'equal' | 'daily'>('equal');
  const [expDate, setExpDate] = useState(new Date().toISOString().split('T')[0]);
  const [expSplits, setExpSplits] = useState<{ personId: string; amount: number; paid: number }[]>([]);
  const [expIncluded, setExpIncluded] = useState<Set<string>>(new Set());
  const [expAffectsWallet, setExpAffectsWallet] = useState(true);
  const [expWalletId, setExpWalletId] = useState('');
  const [expIncludeInHistory, setExpIncludeInHistory] = useState(true);
  const [editingExpenseId, setEditingExpenseId] = useState<string | null>(null);
  const [selectedExpenses, setSelectedExpenses] = useState<Set<string>>(new Set());
  const [expMsg, setExpMsg] = useState('');
  const [groupMemberFilter, setGroupMemberFilter] = useState<string | null>(null);
  const [showDailySettlement, setShowDailySettlement] = useState(false);
  const [groupShareMsg, setGroupShareMsg] = useState('');

  const activeGroup = useMemo(
    () => borrowLendGroups.find((g) => g.id === openGroupId) ?? null,
    [borrowLendGroups, openGroupId]
  );

  const personNameOf = (id: string) => {
    const p = borrowLendPersons.find((x) => x.id === id);
    return p ? p.name : 'Removed member';
  };

  // v4.1 group summary — memoised over the active group only. Totals,
  // paid/share/balances and settlement are computed over VISIBLE
  // expenses for display, but the underlying group totals never change
  // when a record is hidden: hiding is display-only (see history.ts).
  // The member filter below filters the expense LIST only, never this
  // summary or the settlement.
  const groupSummary = useMemo(() => {
    if (!activeGroup) return null;
    const visibleExpenses = activeGroup.expenses.filter((x) => isIncludedInHistory(x));
    const allSplits = visibleExpenses.flatMap((x) => x.splits);
    const balances = groupMemberBalances(allSplits);
    const memberIds = new Set<string>([...activeGroup.memberIds, ...balances.map((b) => b.personId)]);
    const perPerson = [...memberIds].map((id) => {
      const paid = round2(allSplits.filter((s) => s.personId === id).reduce((s, x) => s + x.paid, 0));
      const share = round2(allSplits.filter((s) => s.personId === id).reduce((s, x) => s + x.amount, 0));
      return { id, name: personNameOf(id), paid, share, balance: round2(share - paid) };
    });
    const groupTotal = round2(visibleExpenses.reduce((s, x) => s + x.totalAmount, 0));
    return {
      visibleExpenses,
      hiddenCount: activeGroup.expenses.length - visibleExpenses.length,
      groupTotal,
      equalShare: activeGroup.memberIds.length > 0 ? round2(groupTotal / activeGroup.memberIds.length) : 0,
      perPerson,
      balances,
      settlements: greedySettlement(balances),
    };
    // personNameOf reads borrowLendPersons; include it via the persons dep.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeGroup, borrowLendPersons]);

  // Member-filtered expense list (group detail). An expense matches a
  // member when they are the payer or hold any split in it.
  const filteredGroupExpenses = useMemo(() => {
    if (!activeGroup || !groupSummary) return [];
    return groupSummary.visibleExpenses.filter((x) => {
      if (!groupMemberFilter) return true;
      return x.payerPersonId === groupMemberFilter || x.splits.some((s) => s.personId === groupMemberFilter);
    });
  }, [activeGroup, groupSummary, groupMemberFilter]);

  // Daily records: per-day totals (date, per-person amounts) in date
  // order, with a running total. Only mode:'daily' expenses count.
  const dailyTotals = useMemo(() => {
    if (!groupSummary) return [];
    const byDay = new Map<string, { date: string; total: number; perPerson: Map<string, number>; count: number }>();
    const sorted = [...groupSummary.visibleExpenses]
      .filter((x) => x.mode === 'daily')
      .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
    for (const x of sorted) {
      const key = new Date(x.date).toISOString().split('T')[0];
      let day = byDay.get(key);
      if (!day) {
        day = { date: key, total: 0, perPerson: new Map(), count: 0 };
        byDay.set(key, day);
      }
      day.total = round2(day.total + x.totalAmount);
      day.count += 1;
      for (const s of x.splits) {
        day.perPerson.set(s.personId, round2((day.perPerson.get(s.personId) ?? 0) + s.amount));
      }
    }
    let running = 0;
    return [...byDay.values()].map((d) => {
      running = round2(running + d.total);
      return { ...d, runningTotal: running, perPerson: [...d.perPerson.entries()].map(([id, amount]) => ({ id, amount })) };
    });
  }, [groupSummary]);

  // Daily-only settlement, computed on demand (only when the user
  // opens it) from the daily expenses' splits.
  const dailySettlement = useMemo(() => {
    if (!showDailySettlement || !groupSummary) return null;
    const dailySplits = groupSummary.visibleExpenses.filter((x) => x.mode === 'daily').flatMap((x) => x.splits);
    return greedySettlement(groupMemberBalances(dailySplits));
  }, [showDailySettlement, groupSummary]);

  const openExpenseForm = (groupId: string) => {
    const g = borrowLendGroups.find((x) => x.id === groupId);
    if (!g) return;
    setExpPayer(g.memberIds[0] ?? '');
    setExpIncluded(new Set(g.memberIds));
    setExpSplits(g.memberIds.map((id) => ({ personId: id, amount: 0, paid: 0 })));
    setExpTotal('');
    setExpDesc('');
    setExpMode('equal');
    setExpAffectsWallet(true);
    setExpIncludeInHistory(true);
    setExpWalletId(accounts[0]?.id ?? '');
    setExpMsg('');
    setEditingExpenseId(null);
  };

  const refreshEqualSplits = (totalStr: string, included: Set<string>) => {
    const total = parseFloat(totalStr);
    const ids = [...included];
    if (!Number.isFinite(total) || total <= 0 || ids.length === 0) {
      setExpSplits((prev) => prev.map((s) => (included.has(s.personId) ? { ...s, amount: 0 } : s)));
      return;
    }
    const splits = equalSplit(total, ids);
    setExpSplits((prev) =>
      prev.map((s) => {
        const found = splits.find((x) => x.personId === s.personId);
        return found ? { ...s, amount: found.amount } : s;
      })
    );
  };

  const submitExpense = (e: React.FormEvent) => {
    e.preventDefault();
    setExpMsg('');
    if (!activeGroup) return;
    const splits = expSplits.filter((s) => expIncluded.has(s.personId));
    if (editingExpenseId) {
      const res = updateGroupExpense(activeGroup.id, editingExpenseId, {
        description: expDesc,
        totalAmount: expMode === 'daily' ? splits.reduce((s, x) => s + x.amount, 0) : parseFloat(expTotal),
        payerPersonId: expPayer,
        mode: expMode,
        splits,
        date: expDate,
        affectsWallet: expAffectsWallet,
        walletId: expAffectsWallet ? expWalletId : undefined,
        includeInHistory: expIncludeInHistory,
      });
      setExpMsg(res.message);
      if (res.ok) {
        setEditingExpenseId(null);
        setExpDesc('');
        setExpTotal('');
      }
      return;
    }
    const res = addGroupExpense({
      groupId: activeGroup.id,
      description: expDesc,
      totalAmount: expMode === 'daily' ? splits.reduce((s, x) => s + x.amount, 0) : parseFloat(expTotal),
      payerPersonId: expPayer,
      mode: expMode,
      splits,
      date: expDate,
      affectsWallet: expAffectsWallet,
      walletId: expAffectsWallet ? expWalletId : undefined,
      includeInHistory: expIncludeInHistory,
    });
    setExpMsg(res.message);
    if (res.ok) {
      setExpDesc('');
      setExpTotal('');
      setExpAffectsWallet(true);
      setExpIncludeInHistory(true);
    }
  };

  // Daily/equal helper: the payer actually paid the whole expense, so
  // their "Paid" equals the expense total. Without it every member
  // (including the payer) shows as owing their share.
  const markPayerPaidInFull = () => {
    const total =
      expMode === 'daily'
        ? round2(expSplits.filter((s) => expIncluded.has(s.personId)).reduce((s, x) => s + x.amount, 0))
        : round2(parseFloat(expTotal) || 0);
    if (total <= 0 || !expPayer) return;
    setExpSplits((prev) => prev.map((s) => (s.personId === expPayer ? { ...s, paid: total } : s)));
  };

  const startEditExpense = (expenseId: string) => {
    if (!activeGroup) return;
    const x = activeGroup.expenses.find((e) => e.id === expenseId);
    if (!x) return;
    setEditingExpenseId(expenseId);
    setExpDesc(x.description);
    setExpTotal(String(x.totalAmount));
    setExpPayer(x.payerPersonId);
    setExpMode(x.mode);
    setExpDate(x.date.split('T')[0]);
    setExpIncluded(new Set(x.splits.map((s) => s.personId)));
    setExpSplits(x.splits.map((s) => ({ ...s })));
    setExpAffectsWallet(x.walletAffected ?? false);
    setExpWalletId(x.walletId ?? '');
    setExpIncludeInHistory(x.includeInHistory ?? true);
    setExpMsg('');
  };

  const shareSelectedExpenses = async () => {
    if (!activeGroup) return;
    const picked = activeGroup.expenses.filter((x) => selectedExpenses.has(x.id));
    if (picked.length === 0) {
      setExpMsg('Tick at least one expense to share.');
      return;
    }
    const lines = [
      `Group expenses — ${activeGroup.name}`,
      `Shared from My Paisa on ${new Date().toLocaleDateString()}`,
      '',
      ...picked.map(
        (x) =>
          `${fmtDate(x.date)} — ${x.description}: ${cur}${x.totalAmount.toLocaleString()} (paid by ${personNameOf(x.payerPersonId)}; ${x.splits
            .map((s) => `${personNameOf(s.personId)} ${cur}${s.amount.toLocaleString()}`)
            .join(', ')})`
      ),
    ];
    const res = await shareText(`Group — ${activeGroup.name}`, lines.join('\n'), `mypaisa-group-${activeGroup.name}.txt`);
    setExpMsg(res.message);
  };

  // v4.1: share ONE member's record, or the FULL group record, as
  // formatted text. shareText already falls back to clipboard copy
  // (and then a .txt download) when Web Share is unavailable.
  const shareMemberRecord = async (memberId: string) => {
    if (!activeGroup || !groupSummary) return;
    const row = groupSummary.perPerson.find((r) => r.id === memberId);
    if (!row) return;
    const memberExpenses = groupSummary.visibleExpenses.filter(
      (x) => x.payerPersonId === memberId || x.splits.some((s) => s.personId === memberId)
    );
    const lines = [
      `Group record — ${row.name} (${activeGroup.name})`,
      `Shared from My Paisa on ${new Date().toLocaleDateString()}`,
      '',
      `Paid: ${cur}${row.paid.toLocaleString()} · Share: ${cur}${row.share.toLocaleString()} · Balance: ${
        row.balance > 0.005
          ? `owes ${cur}${row.balance.toLocaleString()}`
          : row.balance < -0.005
          ? `is owed ${cur}${Math.abs(row.balance).toLocaleString()}`
          : 'settled'
      }`,
      '',
      ...memberExpenses.map((x) => {
        const split = x.splits.find((s) => s.personId === memberId);
        return `${fmtDate(x.date)} — ${x.description}: total ${cur}${x.totalAmount.toLocaleString()} (paid by ${personNameOf(x.payerPersonId)}; ${row.name}: share ${cur}${split?.amount.toLocaleString() ?? 0}, paid ${cur}${split?.paid.toLocaleString() ?? 0})`;
      }),
      '',
      ...groupSummary.settlements
        .filter((s) => s.fromId === memberId || s.toId === memberId)
        .map((s) => `${personNameOf(s.fromId)} pays ${personNameOf(s.toId)} ${cur}${s.amount.toLocaleString()}`),
    ];
    const res = await shareText(`Group — ${activeGroup.name} — ${row.name}`, lines.join('\n'), `mypaisa-group-${activeGroup.name}-${row.name}.txt`);
    setGroupShareMsg(res.message);
  };

  const shareFullGroup = async () => {
    if (!activeGroup || !groupSummary) return;
    const lines = [
      `Group record — ${activeGroup.name}`,
      `Shared from My Paisa on ${new Date().toLocaleDateString()}`,
      '',
      `Total group spending: ${cur}${groupSummary.groupTotal.toLocaleString()}`,
      `Equal share if split evenly: ${cur}${groupSummary.equalShare.toLocaleString()} per member`,
      '',
      'Per person:',
      ...groupSummary.perPerson.map(
        (r) =>
          `${r.name}: paid ${cur}${r.paid.toLocaleString()}, share ${cur}${r.share.toLocaleString()}, ${
            r.balance > 0.005
              ? `owes ${cur}${r.balance.toLocaleString()}`
              : r.balance < -0.005
              ? `is owed ${cur}${Math.abs(r.balance).toLocaleString()}`
              : 'settled'
          }`
      ),
      '',
      'Expenses:',
      ...groupSummary.visibleExpenses.map(
        (x) =>
          `${fmtDate(x.date)} — ${x.description}: ${cur}${x.totalAmount.toLocaleString()} (paid by ${personNameOf(x.payerPersonId)}; ${x.splits
            .map((s) => `${personNameOf(s.personId)} ${cur}${s.amount.toLocaleString()}`)
            .join(', ')})`
      ),
      '',
      'Who pays whom:',
      ...(groupSummary.settlements.length > 0
        ? groupSummary.settlements.map((s) => `${personNameOf(s.fromId)} pays ${personNameOf(s.toId)} ${cur}${s.amount.toLocaleString()}`)
        : ['Everyone is settled.']),
    ];
    const res = await shareText(`Group — ${activeGroup.name}`, lines.join('\n'), `mypaisa-group-${activeGroup.name}.txt`);
    setGroupShareMsg(res.message);
  };

  // v4.1 back-stack gap fix: the person/group detail screens are
  // in-view drill-downs (not modals), so hardware Back previously
  // skipped them and popped the whole tab. Registering them here —
  // the same handler-stack idea as the reference useBackButton, via
  // the base's own modalStack — makes Back close the detail first
  // and only then go back a tab. Never forces the Dashboard.
  const detailOpen = (tab === 'individual' && openPersonId !== null) || (tab === 'groups' && openGroupId !== null);
  useModalBack(detailOpen, () => {
    if (openPersonId !== null) {
      setOpenPersonId(null);
      closeAction();
      setSelectedEntries(new Set());
    } else if (openGroupId !== null) {
      setOpenGroupId(null);
      setEditingExpenseId(null);
      setGroupMemberFilter(null);
    }
    return true;
  });

  /* ------------------------------ person detail --------------------------- */
  if (activePerson && tab === 'individual') {
    const net = personNet(activePerson.entries);
    const settled = isSettled(net);
    // Totals/net above use ALL entries; the timeline shows only
    // history-visible ones (personSummary is memoised above).
    const summary = personSummary ?? { visibleEntries: activePerson.entries, hiddenCount: 0, lentTotal: 0, borrowedTotal: 0, paidTotal: 0, waivedTotal: 0 };
    const entriesDesc = [...summary.visibleEntries].sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
    const { lentTotal, borrowedTotal, paidTotal, waivedTotal, hiddenCount } = summary;

    return (
      <div className="flex flex-col gap-5 pb-28">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => { setOpenPersonId(null); closeAction(); setSelectedEntries(new Set()); }}
            className="mp-tap flex items-center justify-center rounded-full text-zinc-400"
            aria-label="Back to list"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
          <h2 className="mp-clamp-1 text-lg font-bold tracking-tight">{activePerson.name}</h2>
          <span
            className={`ml-auto shrink-0 rounded-full px-3 py-1 text-[11px] font-bold uppercase ${
              settled ? 'bg-emerald-500/10 text-emerald-400' : net > 0 ? 'bg-amber-500/10 text-amber-400' : 'bg-rose-500/10 text-rose-400'
            }`}
          >
            {settled ? 'Settled' : net > 0 ? 'Owes you' : 'You owe'}
          </span>
        </div>

        <div className="mp-card p-6">
          <span className="text-xs font-semibold uppercase tracking-wide mp-text-3">{settled ? 'Balance' : net > 0 ? 'Owes you' : 'You owe'}</span>
          <p className={`mp-num mt-1 text-3xl font-extrabold ${settled ? 'text-emerald-400' : net > 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
            {cur}
            {Math.abs(net).toLocaleString()}
          </p>
          <div className="mt-5 grid grid-cols-4 gap-2.5">
            {[
              { label: 'Lent', value: lentTotal },
              { label: 'Borrowed', value: borrowedTotal },
              { label: 'Paid', value: paidTotal },
              { label: 'Waived', value: waivedTotal },
            ].map((s) => (
              <div key={s.label} className="mp-inset p-3">
                <span className="block text-[11px] font-semibold uppercase mp-text-3">{s.label}</span>
                <span className="mp-num text-sm font-bold">{cur}{s.value.toLocaleString()}</span>
              </div>
            ))}
          </div>
          {activePerson.phone && <p className="mt-4 text-xs mp-text-2">Phone: {activePerson.phone}</p>}
          {activePerson.notes && <p className="mt-2 text-xs mp-text-2">{activePerson.notes}</p>}
          <button
            type="button"
            onClick={() => {
              setEditingPerson(!editingPerson);
              setEditPersonName(activePerson.name);
              setEditPersonPhone(activePerson.phone ?? '');
              setEditPersonNotes(activePerson.notes ?? '');
            }}
            className="mt-4 flex items-center gap-1.5 text-[11px] font-bold mp-brand-fg"
          >
            <Pencil className="h-3.5 w-3.5" /> Edit person
          </button>
          {editingPerson && (
            <form
              className="mt-3 flex flex-col gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                const res = updateBorrowLendPerson(activePerson.id, { name: editPersonName, phone: editPersonPhone, notes: editPersonNotes });
                if (!res.ok) setError(res.message);
                else setEditingPerson(false);
              }}
            >
              <input autoCapitalize="sentences" spellCheck={true} inputMode="text" enterKeyHint="next" value={editPersonName} onChange={(e) => setEditPersonName(e.target.value)} className={FIELD} placeholder="Name" />
              <input inputMode="tel" enterKeyHint="done" value={editPersonPhone} onChange={(e) => setEditPersonPhone(e.target.value)} className={FIELD} placeholder="Phone (optional)" />
              <input autoCapitalize="sentences" spellCheck={true} inputMode="text" enterKeyHint="next" value={editPersonNotes} onChange={(e) => setEditPersonNotes(e.target.value)} className={FIELD} placeholder="Notes (optional)" />
              {error && <p className="text-xs font-semibold text-rose-400">{error}</p>}
              <button type="submit" className="mp-brand-bg rounded-xl py-2.5 text-xs font-bold" style={{ color: 'var(--brand-ink)' }}>
                Save person
              </button>
            </form>
          )}
        </div>

        <div className="grid grid-cols-4 gap-2.5">
          {([
            { key: 'repayment', label: 'Paid', Icon: Check, cls: 'text-emerald-400' },
            { key: 'waived', label: 'Waive off', Icon: Ban, cls: 'text-zinc-400' },
            { key: 'lent', label: 'Lent again', Icon: ArrowUpRight, cls: 'text-amber-400' },
            { key: 'borrowed', label: 'Borrowed again', Icon: ArrowDownLeft, cls: 'text-amber-400' },
          ] as const).map(({ key, label, Icon, cls }) => (
            <button
              key={key}
              type="button"
              onClick={() => { setAction(key); setAmountInput(''); setNoteInput(''); setError(''); setInfo(''); setAffectsWallet(true); setEntryIncludeInHistory(true); setWalletId(accounts[0]?.id ?? ''); }}
              disabled={(key === 'repayment' || key === 'waived') && settled}
              className="mp-card flex flex-col items-center gap-2 px-2 py-4 text-center transition-transform active:scale-95 disabled:opacity-40"
            >
              <Icon className={`h-5 w-5 ${cls}`} />
              <span className="text-[11px] font-bold leading-tight">{label}</span>
            </button>
          ))}
        </div>

        {info && <p className="text-xs font-semibold text-emerald-400">{info}</p>}

        {action && (
          <form onSubmit={submitAction} className="mp-card flex flex-col gap-3 p-5">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold">
                {action === 'repayment' ? 'Record a payment' : action === 'waived' ? 'Waive off an amount' : action === 'lent' ? 'Lent again' : 'Borrowed again'}
              </h3>
              <button type="button" onClick={closeAction} className="mp-tap flex items-center justify-center rounded-full mp-text-3" aria-label="Cancel">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold mp-text-2">Amount</label>
              <input enterKeyHint="done" type="number" inputMode="decimal" autoFocus value={amountInput} onChange={(e) => setAmountInput(e.target.value)} placeholder="0" className={FIELD} />
              {(action === 'repayment' || action === 'waived') && !settled && (
                <button type="button" onClick={() => setAmountInput(String(Math.abs(net)))} className="mt-1.5 text-[11px] font-semibold text-amber-400">
                  Use full outstanding ({cur}
                  {Math.abs(net).toLocaleString()})
                </button>
              )}
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold mp-text-2">Date</label>
              <input type="date" value={dateInput} onChange={(e) => setDateInput(e.target.value)} className={FIELD} />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold mp-text-2">Reason / note</label>
              <input autoCapitalize="sentences" spellCheck={true} inputMode="text" enterKeyHint="next" value={noteInput} onChange={(e) => setNoteInput(e.target.value)} placeholder="e.g. paid by bank transfer" className={FIELD} />
            </div>
            <WalletPicker accounts={accounts} affectsWallet={affectsWallet} setAffectsWallet={setAffectsWallet} walletId={walletId} setWalletId={setWalletId} cur={cur} includeInHistory={entryIncludeInHistory} setIncludeInHistory={setEntryIncludeInHistory} />
            {error && <p className="text-xs font-semibold text-rose-400">{error}</p>}
            <button type="submit" className="mp-brand-bg rounded-xl py-3 text-sm font-bold" style={{ color: 'var(--brand-ink)' }}>
              Save
            </button>
          </form>
        )}

        <div className="mp-card p-5">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h3 className="text-sm font-bold">History</h3>
            <div className="flex gap-2">
              <button type="button" onClick={() => setSelectedEntries(new Set(activePerson.entries.map((e) => e.id)))} className="text-[11px] font-bold mp-brand-fg">
                Select all
              </button>
              <button type="button" onClick={() => setSelectedEntries(new Set())} className="text-[11px] font-bold mp-text-3">
                Clear
              </button>
              <button type="button" onClick={shareSelected} className="flex items-center gap-1 text-[11px] font-bold mp-brand-fg">
                <Share2 className="h-3.5 w-3.5" /> Share selected
              </button>
            </div>
          </div>
          {shareMsg && <p className="mb-2 text-xs font-semibold text-emerald-400">{shareMsg}</p>}
          {hiddenCount > 0 && (
            <p className="mb-2 text-xs mp-text-3">{hiddenCount} record{hiddenCount === 1 ? '' : 's'} hidden (Add to history off) — the balance above still includes {hiddenCount === 1 ? 'it' : 'them'}.</p>
          )}
          {entriesDesc.length === 0 ? (
            <p className="py-6 text-center text-xs mp-text-3">No activity recorded yet.</p>
          ) : (
            <ol className="flex flex-col">
              {entriesDesc.map((entry, i) => {
                const meta = KIND_META[entry.kind];
                const Icon = entry.kind === 'lent' ? ArrowUpRight : entry.kind === 'borrowed' ? ArrowDownLeft : entry.kind === 'repayment' ? Check : Ban;
                const isEditing = editingEntryId === entry.id;
                return (
                  <li key={entry.id} className="flex gap-3 py-3">
                    <input
                      type="checkbox"
                      checked={selectedEntries.has(entry.id)}
                      onChange={(e) => {
                        const next = new Set(selectedEntries);
                        if (e.target.checked) next.add(entry.id);
                        else next.delete(entry.id);
                        setSelectedEntries(next);
                      }}
                      className="mt-3 shrink-0 rounded"
                      aria-label="Select entry to share"
                    />
                    <div className="flex flex-col items-center">
                      <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${meta.ring}`}>
                        <Icon className={`h-4 w-4 ${meta.tone}`} />
                      </span>
                      {i < entriesDesc.length - 1 && <span className="mt-1 w-px flex-1 bg-zinc-800" />}
                    </div>
                    <div className="min-w-0 flex-1">
                      {isEditing ? (
                        <form
                          className="flex flex-col gap-2"
                          onSubmit={(e) => {
                            e.preventDefault();
                            const res = updatePersonEntry(activePerson.id, entry.id, {
                              amount: parseFloat(editAmount),
                              notes: editNotes,
                              date: editDate,
                              kind: editKind,
                              affectsWallet: editAffectsWallet,
                              walletId: editAffectsWallet ? editWalletId : undefined,
                              includeInHistory: editIncludeInHistory,
                            });
                            if (!res.ok) setError(res.message);
                            else setEditingEntryId(null);
                          }}
                        >
                          <select value={editKind} onChange={(e) => setEditKind(e.target.value as BorrowLendPersonEntry['kind'])} className={FIELD}>
                            <option value="lent">Lent out</option>
                            <option value="borrowed">Borrowed</option>
                            <option value="repayment">Payment</option>
                            <option value="waived">Waived off</option>
                          </select>
                          <input enterKeyHint="done" type="number" inputMode="decimal" value={editAmount} onChange={(e) => setEditAmount(e.target.value)} className={FIELD} />
                          <input type="date" value={editDate} onChange={(e) => setEditDate(e.target.value)} className={FIELD} />
                          <input autoCapitalize="sentences" spellCheck={true} inputMode="text" enterKeyHint="next" value={editNotes} onChange={(e) => setEditNotes(e.target.value)} className={FIELD} placeholder="Note" />
                          <label className="flex items-center gap-2 text-xs font-semibold mp-text-2">
                            <input type="checkbox" checked={editIncludeInHistory} onChange={(e) => setEditIncludeInHistory(e.target.checked)} className="h-4 w-4 rounded" />
                            Add to history
                          </label>
                          {editKind !== 'waived' && (
                            <>
                              <label className="flex items-center gap-2 text-xs font-semibold mp-text-2">
                                <input type="checkbox" checked={editAffectsWallet} onChange={(e) => setEditAffectsWallet(e.target.checked)} className="h-4 w-4 rounded" />
                                Affects wallet balance
                              </label>
                              {editAffectsWallet && (
                                <select value={editWalletId} onChange={(e) => setEditWalletId(e.target.value)} className={FIELD}>
                                  <option value="">Pick a wallet…</option>
                                  {accounts.map((a) => (
                                    <option key={a.id} value={a.id}>
                                      {a.name} ({cur}
                                      {a.balance.toLocaleString()})
                                    </option>
                                  ))}
                                </select>
                              )}
                            </>
                          )}
                          {error && <p className="text-xs font-semibold text-rose-400">{error}</p>}
                          <div className="flex gap-2">
                            <button type="submit" className="mp-brand-bg flex-1 rounded-xl py-2 text-xs font-bold" style={{ color: 'var(--brand-ink)' }}>Save</button>
                            <button type="button" onClick={() => setEditingEntryId(null)} className="rounded-xl border border-zinc-800 px-4 py-2 text-xs font-semibold">Cancel</button>
                          </div>
                        </form>
                      ) : (
                        <>
                          <div className="flex items-start justify-between gap-3">
                            <span className="text-sm font-bold">{meta.label}</span>
                            <span className={`mp-num shrink-0 text-sm font-bold ${meta.tone}`}>
                              {(entry.signedDelta ?? 0) >= 0 ? '+' : '−'}
                              {cur}
                              {entry.amount.toLocaleString()}
                            </span>
                          </div>
                          <p className="text-[11px] mp-text-3">
                            {fmtDate(entry.date)} at {fmtTime(entry.date)}
                            {entry.walletAffected ? ' · wallet' : ' · ledger only'}
                          </p>
                          {entry.notes && <p className="mt-1 text-xs mp-text-2">{entry.notes}</p>}
                          <div className="mt-2 flex gap-3">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingEntryId(entry.id);
                                setEditAmount(String(entry.amount));
                                setEditNotes(entry.notes ?? '');
                                setEditDate(entry.date.split('T')[0]);
                                setEditKind(entry.kind);
                                setEditIncludeInHistory(entry.includeInHistory ?? true);
                                setEditAffectsWallet(entry.walletAffected ?? false);
                                setEditWalletId(entry.walletId ?? accounts[0]?.id ?? '');
                                setError('');
                              }}
                              className="flex items-center gap-1 text-[11px] font-bold mp-text-2"
                            >
                              <Pencil className="h-3 w-3" /> Edit
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                if (window.confirm('Delete this entry? Any wallet move it made will be reversed.')) {
                                  deletePersonEntry(activePerson.id, entry.id);
                                }
                              }}
                              className="flex items-center gap-1 text-[11px] font-bold text-rose-400"
                            >
                              <Trash2 className="h-3 w-3" /> Delete
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
        </div>

        <button
          type="button"
          onClick={() => {
            if (window.confirm(`Delete ${activePerson.name} and their full history? Wallet moves from their entries will be reversed.`)) {
              deleteBorrowLendPerson(activePerson.id);
              setOpenPersonId(null);
            }
          }}
          className="flex items-center justify-center gap-2 rounded-2xl border border-rose-500/30 bg-rose-500/10 py-3 text-xs font-bold uppercase tracking-wide text-rose-400"
        >
          <Trash2 className="h-4 w-4" /> Delete this person
        </button>
      </div>
    );
  }

  /* ------------------------------- group detail --------------------------- */
  if (activeGroup && tab === 'groups') {
    const summary = groupSummary ?? {
      visibleExpenses: activeGroup.expenses,
      hiddenCount: 0,
      groupTotal: 0,
      equalShare: 0,
      perPerson: [] as { id: string; name: string; paid: number; share: number; balance: number }[],
      balances: [] as { personId: string; balance: number }[],
      settlements: [] as { fromId: string; toId: string; amount: number }[],
    };
    const { groupTotal, settlements } = summary;
    const members = activeGroup.memberIds.map((id) => ({ id, name: personNameOf(id), removed: false }));
    const removed = (activeGroup.removedMemberIds ?? []).map((id) => ({ id, name: personNameOf(id), removed: true }));

    return (
      <div className="flex flex-col gap-5 pb-28">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => { setOpenGroupId(null); setEditingExpenseId(null); setGroupMemberFilter(null); }}
            className="mp-tap flex items-center justify-center rounded-full text-zinc-400"
            aria-label="Back to groups"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
          <h2 className="mp-clamp-1 text-lg font-bold tracking-tight">{activeGroup.name}</h2>
          <span className="ml-auto shrink-0 rounded-full bg-violet-500/10 px-3 py-1 text-[11px] font-bold uppercase text-violet-400">
            {members.length} members
          </span>
        </div>

        <div className="mp-card p-6">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <span className="text-xs font-semibold uppercase tracking-wide mp-text-3">Total group spending</span>
              <p className="mp-num mt-1 text-3xl font-extrabold">{cur}{groupTotal.toLocaleString()}</p>
            </div>
            <button type="button" onClick={shareFullGroup} className="flex shrink-0 items-center gap-1 rounded-xl border border-zinc-800 px-3 py-2 text-[11px] font-bold mp-brand-fg">
              <Share2 className="h-3.5 w-3.5" /> Share full record
            </button>
          </div>
          <p className="mt-2 text-[11px] mp-text-3">
            Group balances are separate from individual borrow/lend records.
            {members.length > 0 && <> Equal share if split evenly: {cur}{summary.equalShare.toLocaleString()} per member.</>}
            {summary.hiddenCount > 0 && <> {summary.hiddenCount} expense{summary.hiddenCount === 1 ? '' : 's'} hidden (Add to history off) — totals still include {summary.hiddenCount === 1 ? 'it' : 'them'}.</>}
          </p>
          {groupShareMsg && <p className="mt-2 text-xs font-semibold text-emerald-400">{groupShareMsg}</p>}
          <div className="mt-4 flex flex-col gap-2">
            {summary.perPerson.map((r) => (
              <div key={r.id} className="flex items-center justify-between gap-2 text-xs">
                <span className="min-w-0 truncate font-semibold">{r.name}</span>
                <span className="shrink-0 mp-text-3">
                  Paid <span className="mp-num font-bold mp-text-2">{cur}{r.paid.toLocaleString()}</span>
                  {' · '}Share <span className="mp-num font-bold mp-text-2">{cur}{r.share.toLocaleString()}</span>
                  {' · '}
                  <span className={`mp-num font-bold ${r.balance > 0.005 ? 'text-rose-400' : r.balance < -0.005 ? 'text-emerald-400' : 'mp-text-3'}`}>
                    {Math.abs(r.balance) < 0.005 ? 'Settled' : r.balance > 0 ? `Owes ${cur}${r.balance.toLocaleString()}` : `Is owed ${cur}${Math.abs(r.balance).toLocaleString()}`}
                  </span>
                </span>
                <button type="button" onClick={() => void shareMemberRecord(r.id)} className="flex shrink-0 items-center gap-1 text-[11px] font-bold mp-brand-fg" aria-label={`Share ${r.name}'s record`}>
                  <Share2 className="h-3 w-3" /> Share
                </button>
              </div>
            ))}
            {summary.perPerson.length === 0 && <p className="text-xs mp-text-3">No expenses yet.</p>}
          </div>
          {settlements.length > 0 && (
            <div className="mt-4 border-t border-zinc-800 pt-3">
              <p className="mb-2 text-[11px] font-bold uppercase mp-text-3">Who pays whom</p>
              {settlements.map((s, i) => (
                <p key={i} className="text-xs mp-text-2">
                  {personNameOf(s.fromId)} pays {personNameOf(s.toId)} {cur}
                  {s.amount.toLocaleString()}
                </p>
              ))}
            </div>
          )}
        </div>

        {dailyTotals.length > 0 && (
          <div className="mp-card p-5">
            <h3 className="mb-1 text-sm font-bold">Daily records</h3>
            <p className="mb-3 text-[11px] mp-text-3">Per-day totals from daily-mode expenses, with a running total. Settlement for daily records is calculated on demand below.</p>
            <div className="flex flex-col gap-2">
              {dailyTotals.map((d) => (
                <div key={d.date} className="mp-inset p-3">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-bold">{fmtDate(new Date(`${d.date}T12:00:00`).toISOString())}</span>
                    <span className="mp-num font-bold">{cur}{d.total.toLocaleString()}</span>
                  </div>
                  <p className="mt-1 text-[11px] mp-text-2">
                    {d.perPerson.map((pp) => `${personNameOf(pp.id)} ${cur}${pp.amount.toLocaleString()}`).join(' · ')}
                  </p>
                  <p className="mt-1 text-[11px] mp-text-3">Running total: {cur}{d.runningTotal.toLocaleString()} · {d.count} record{d.count === 1 ? '' : 's'}</p>
                </div>
              ))}
            </div>
            <button type="button" onClick={() => setShowDailySettlement((v) => !v)} className="mt-3 text-[11px] font-bold mp-brand-fg">
              {showDailySettlement ? 'Hide daily settlement' : 'Calculate daily settlement'}
            </button>
            {showDailySettlement && dailySettlement && (
              <div className="mt-2">
                {dailySettlement.length === 0 ? (
                  <p className="text-xs mp-text-3">Daily records are settled.</p>
                ) : (
                  dailySettlement.map((s, i) => (
                    <p key={i} className="text-xs mp-text-2">
                      {personNameOf(s.fromId)} pays {personNameOf(s.toId)} {cur}{s.amount.toLocaleString()}
                    </p>
                  ))
                )}
              </div>
            )}
          </div>
        )}

        <div className="mp-card p-5">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-sm font-bold">Members</h3>
            <button type="button" onClick={() => setIsRenaming(!isRenaming)} className="flex items-center gap-1 text-[11px] font-bold mp-brand-fg">
              <Pencil className="h-3 w-3" /> Rename group
            </button>
          </div>
          {isRenaming && (
            <form
              className="mb-3 flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                const res = renameGroup(activeGroup.id, renameName);
                setGroupError(res.ok ? '' : res.message);
                if (res.ok) setIsRenaming(false);
              }}
            >
              <input autoCapitalize="sentences" spellCheck={true} inputMode="text" enterKeyHint="next" value={renameName} onChange={(e) => setRenameName(e.target.value)} className={FIELD} placeholder="Group name" />
              <button type="submit" className="mp-brand-bg shrink-0 rounded-xl px-4 text-xs font-bold" style={{ color: 'var(--brand-ink)' }}>Save</button>
            </form>
          )}
          {groupError && <p className="mb-2 text-xs font-semibold text-rose-400">{groupError}</p>}
          <div className="flex flex-col gap-2">
            {[...members, ...removed].map((m) => (
              <div key={m.id} className="flex items-center justify-between gap-2 text-sm">
                <span className={m.removed ? 'mp-text-3 line-through' : 'font-semibold'}>
                  {m.name}
                  {m.removed ? ' (removed)' : ''}
                </span>
                {!m.removed && (
                  <button
                    type="button"
                    onClick={() => {
                      const res = removeGroupMember(activeGroup.id, m.id);
                      if (!res.ok) setGroupError(res.message);
                      else setGroupError('');
                    }}
                    className="text-[11px] font-bold text-rose-400"
                  >
                    Remove
                  </button>
                )}
              </div>
            ))}
          </div>
          <form
            className="mt-3 flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const res = addGroupMember(activeGroup.id, newMemberName);
              setGroupError(res.ok ? '' : res.message);
              if (res.ok) {
                setNewMemberName('');
                const id = res.personId;
                if (id) {
                  setExpIncluded((prev) => new Set(prev).add(id));
                  setExpSplits((prev) => [...prev, { personId: id, amount: 0, paid: 0 }]);
                }
              }
            }}
          >
            <input autoCapitalize="sentences" spellCheck={true} inputMode="text" enterKeyHint="next" value={newMemberName} onChange={(e) => setNewMemberName(e.target.value)} className={FIELD} placeholder="Add a member by name" />
            <button type="submit" className="mp-brand-bg shrink-0 rounded-xl px-4 text-xs font-bold" style={{ color: 'var(--brand-ink)' }}>Add</button>
          </form>
          <p className="mt-2 text-[11px] mp-text-3">Members are borrow/lend persons too, but group balances never change their individual nets.</p>
        </div>

        <div className="mp-card p-5">
          <h3 className="mb-3 text-sm font-bold">{editingExpenseId ? 'Edit expense' : 'Add an expense'}</h3>
          <form onSubmit={submitExpense} className="flex flex-col gap-3">
            <input autoCapitalize="sentences" spellCheck={true} inputMode="text" enterKeyHint="next" value={expDesc} onChange={(e) => setExpDesc(e.target.value)} className={FIELD} placeholder="Description (e.g. Mess — 15 days)" />
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="mb-1 block text-xs font-semibold mp-text-2">Split mode</label>
                <select value={expMode} onChange={(e) => setExpMode(e.target.value as 'equal' | 'daily')} className={FIELD}>
                  <option value="equal">Equal split (total → per head)</option>
                  <option value="daily">Daily records (per-person amounts)</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold mp-text-2">Date</label>
                <input type="date" value={expDate} onChange={(e) => setExpDate(e.target.value)} className={FIELD} />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="mb-1 block text-xs font-semibold mp-text-2">Total ({cur})</label>
                <input enterKeyHint="done"
                  type="number"
                  inputMode="decimal"
                  value={expMode === 'daily' ? String(expSplits.filter((s) => expIncluded.has(s.personId)).reduce((s, x) => s + x.amount, 0) || '') : expTotal}
                  onChange={(e) => {
                    setExpTotal(e.target.value);
                    refreshEqualSplits(e.target.value, expIncluded);
                  }}
                  disabled={expMode === 'daily'}
                  className={FIELD}
                  placeholder="0"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold mp-text-2">Paid by</label>
                <select value={expPayer} onChange={(e) => setExpPayer(e.target.value)} className={FIELD}>
                  {members.map((m) => (
                    <option key={m.id} value={m.id}>{m.name}</option>
                  ))}
                </select>
              </div>
            </div>
            <div className="flex flex-col gap-2">
              <p className="text-[11px] font-bold uppercase mp-text-3">Per-person amounts {expMode === 'equal' ? '(editable before saving)' : '(each record = one person\'s amount)'}</p>
              <button type="button" onClick={markPayerPaidInFull} className="self-start text-[11px] font-bold mp-brand-fg">
                Mark payer as paid in full (Paid = total)
              </button>
              {members.map((m) => {
                const split = expSplits.find((s) => s.personId === m.id) ?? { personId: m.id, amount: 0, paid: 0 };
                const included = expIncluded.has(m.id);
                return (
                  <div key={m.id} className="grid grid-cols-[auto_1fr_1fr] items-center gap-2">
                    <input
                      type="checkbox"
                      checked={included}
                      onChange={(e) => {
                        const next = new Set(expIncluded);
                        if (e.target.checked) next.add(m.id);
                        else next.delete(m.id);
                        setExpIncluded(next);
                        if (expMode === 'equal') refreshEqualSplits(expTotal, next);
                      }}
                      className="rounded"
                      aria-label={`Include ${m.name}`}
                    />
                    <span className="min-w-0 truncate text-xs font-semibold">{m.name}</span>
                    <div className="grid grid-cols-2 gap-2">
                      <input enterKeyHint="done"
                        type="number"
                        inputMode="decimal"
                        value={split.amount || ''}
                        disabled={!included}
                        onChange={(e) => {
                          const v = parseFloat(e.target.value) || 0;
                          setExpSplits((prev) => prev.map((s) => (s.personId === m.id ? { ...s, amount: v } : s)));
                        }}
                        placeholder="Share"
                        className={FIELD}
                      />
                      <input enterKeyHint="done"
                        type="number"
                        inputMode="decimal"
                        value={split.paid || ''}
                        disabled={!included}
                        onChange={(e) => {
                          const v = parseFloat(e.target.value) || 0;
                          setExpSplits((prev) => prev.map((s) => (s.personId === m.id ? { ...s, paid: v } : s)));
                        }}
                        placeholder="Paid"
                        className={FIELD}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
            <WalletPicker accounts={accounts} affectsWallet={expAffectsWallet} setAffectsWallet={setExpAffectsWallet} walletId={expWalletId} setWalletId={setExpWalletId} cur={cur} includeInHistory={expIncludeInHistory} setIncludeInHistory={setExpIncludeInHistory} />
            {expMsg && <p className="text-xs font-semibold text-rose-400">{expMsg}</p>}
            <div className="flex gap-2">
              <button type="submit" className="mp-brand-bg flex-1 rounded-xl py-3 text-sm font-bold" style={{ color: 'var(--brand-ink)' }}>
                {editingExpenseId ? 'Save changes' : 'Add expense'}
              </button>
              {editingExpenseId && (
                <button type="button" onClick={() => setEditingExpenseId(null)} className="rounded-xl border border-zinc-800 px-4 text-xs font-semibold">
                  Cancel
                </button>
              )}
              {!editingExpenseId && (
                <button type="button" onClick={() => openExpenseForm(activeGroup.id)} className="rounded-xl border border-zinc-800 px-4 text-xs font-semibold">
                  Reset split
                </button>
              )}
            </div>
          </form>
        </div>

        <div className="mp-card p-5">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h3 className="text-sm font-bold">Expenses</h3>
            <div className="flex gap-2">
              <button type="button" onClick={() => setSelectedExpenses(new Set(filteredGroupExpenses.map((x) => x.id)))} className="text-[11px] font-bold mp-brand-fg">Select all</button>
              <button type="button" onClick={() => setSelectedExpenses(new Set())} className="text-[11px] font-bold mp-text-3">Clear</button>
              <button type="button" onClick={shareSelectedExpenses} className="flex items-center gap-1 text-[11px] font-bold mp-brand-fg">
                <Share2 className="h-3.5 w-3.5" /> Share selected
              </button>
            </div>
          </div>
          {/* v4.1 member filter: filters this expense list only — the
              settlement summary above always uses the whole group. */}
          <div className="mb-3 flex flex-wrap gap-1.5" role="group" aria-label="Filter expenses by member">
            <button
              type="button"
              onClick={() => setGroupMemberFilter(null)}
              className={`rounded-full px-3 py-1.5 text-[11px] font-bold ${groupMemberFilter === null ? 'mp-brand-bg' : 'border border-zinc-800 mp-text-3'}`}
              style={groupMemberFilter === null ? { color: 'var(--brand-ink)' } : undefined}
            >
              All members
            </button>
            {[...members, ...removed].map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setGroupMemberFilter(groupMemberFilter === m.id ? null : m.id)}
                className={`max-w-[160px] truncate rounded-full px-3 py-1.5 text-[11px] font-bold ${groupMemberFilter === m.id ? 'mp-brand-bg' : 'border border-zinc-800 mp-text-3'}`}
                style={groupMemberFilter === m.id ? { color: 'var(--brand-ink)' } : undefined}
              >
                {m.name}
              </button>
            ))}
          </div>
          {groupMemberFilter && (
            <p className="mb-3 text-xs mp-text-3">
              Showing {filteredGroupExpenses.length} expense{filteredGroupExpenses.length === 1 ? '' : 's'} for {personNameOf(groupMemberFilter)}.
            </p>
          )}
          {filteredGroupExpenses.length === 0 ? (
            <p className="py-6 text-center text-xs mp-text-3">{activeGroup.expenses.length === 0 ? 'No expenses yet.' : 'No expenses match this member filter.'}</p>
          ) : (
            <div className="flex flex-col gap-3">
              {[...filteredGroupExpenses].sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()).map((x) => (
                <div key={x.id} className="mp-inset flex gap-3 p-3.5">
                  <input
                    type="checkbox"
                    checked={selectedExpenses.has(x.id)}
                    onChange={(e) => {
                      const next = new Set(selectedExpenses);
                      if (e.target.checked) next.add(x.id);
                      else next.delete(x.id);
                      setSelectedExpenses(next);
                    }}
                    className="mt-1 shrink-0 rounded"
                    aria-label="Select expense to share"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-bold">{x.description}</p>
                    <p className="text-[11px] mp-text-3">
                      {fmtDate(x.date)} · {x.mode === 'equal' ? 'Equal split' : 'Daily'} · paid by {personNameOf(x.payerPersonId)}
                    </p>
                    <p className="mt-1 text-[11px] mp-text-2">
                      {x.splits.map((s) => `${personNameOf(s.personId)}: ${cur}${s.amount.toLocaleString()} (paid ${cur}${s.paid.toLocaleString()})`).join(' · ')}
                    </p>
                    <div className="mt-2 flex gap-3">
                      <button type="button" onClick={() => startEditExpense(x.id)} className="flex items-center gap-1 text-[11px] font-bold mp-text-2">
                        <Pencil className="h-3 w-3" /> Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (window.confirm(`Delete "${x.description}"? Any wallet move it made will be reversed.`)) {
                            deleteGroupExpense(activeGroup.id, x.id);
                          }
                        }}
                        className="flex items-center gap-1 text-[11px] font-bold text-rose-400"
                      >
                        <Trash2 className="h-3 w-3" /> Delete
                      </button>
                    </div>
                  </div>
                  <span className="mp-num shrink-0 text-sm font-bold">{cur}{x.totalAmount.toLocaleString()}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={() => {
            if (window.confirm(`Delete group "${activeGroup.name}"? Its expenses and history will be removed; wallet moves will be reversed.`)) {
              deleteGroup(activeGroup.id);
              setOpenGroupId(null);
            }
          }}
          className="flex items-center justify-center gap-2 rounded-2xl border border-rose-500/30 bg-rose-500/10 py-3 text-xs font-bold uppercase tracking-wide text-rose-400"
        >
          <Trash2 className="h-4 w-4" /> Delete this group
        </button>
      </div>
    );
  }

  /* --------------------------------- list --------------------------------- */
  return (
    <div className="flex flex-col gap-5 pb-28">
      <div className="mp-card p-6">
        <h2 className="text-lg font-bold tracking-tight">Borrow &amp; Lend</h2>
        <p className="mt-0.5 text-xs mp-text-3">One person, one timeline — settled history stays, and the next loan reopens the same person. Groups keep a separate ledger.</p>
        <div className="mt-5 grid grid-cols-3 gap-2.5">
          <div className="mp-inset p-3">
            <span className="block text-[11px] font-semibold uppercase mp-text-3">To receive</span>
            <span className="mp-num text-sm font-bold text-emerald-400">{cur}{totalLent.toLocaleString()}</span>
          </div>
          <div className="mp-inset p-3">
            <span className="block text-[11px] font-semibold uppercase mp-text-3">To pay</span>
            <span className="mp-num text-sm font-bold text-rose-400">{cur}{totalBorrowed.toLocaleString()}</span>
          </div>
          <div className="mp-inset p-3">
            <span className="block text-[11px] font-semibold uppercase mp-text-3">Net</span>
            <span className={`mp-num text-sm font-bold ${borrowLendNet >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
              {cur}{Math.abs(borrowLendNet).toLocaleString()}
            </span>
          </div>
        </div>
        <div className="mt-5 grid grid-cols-2 gap-2 rounded-xl border border-zinc-800 bg-zinc-900/60 p-1">
          {(['individual', 'groups'] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTab(t)}
              className={`flex items-center justify-center gap-1.5 rounded-lg py-2.5 text-xs font-bold ${tab === t ? 'bg-amber-500 text-black' : 'mp-text-3'}`}
            >
              {t === 'individual' ? <HandCoins className="h-4 w-4" /> : <Users className="h-4 w-4" />}
              {t === 'individual' ? 'Individual' : 'Groups'}
            </button>
          ))}
        </div>
      </div>

      {tab === 'individual' && (
        <>
          <button
            type="button"
            onClick={() => { setIsAdding(true); setError(''); setAffectsWallet(true); setEntryIncludeInHistory(true); setWalletId(accounts[0]?.id ?? ''); }}
            className="mp-brand-bg flex w-full items-center justify-center gap-2 rounded-xl py-3 text-sm font-bold"
            style={{ color: 'var(--brand-ink)' }}
          >
            <Plus className="h-4 w-4" /> New record
          </button>

          {isAdding && (
            <form onSubmit={submitNewRecord} className="mp-card flex flex-col gap-3 p-5">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold">New borrow / lend record</h3>
                <button type="button" onClick={() => setIsAdding(false)} className="mp-tap flex items-center justify-center rounded-full mp-text-3" aria-label="Cancel">
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setNewKind('lent')}
                  className={`rounded-xl py-3 text-xs font-bold ${newKind === 'lent' ? 'bg-emerald-500 text-black' : 'border border-zinc-800 bg-zinc-900 text-zinc-300'}`}
                >
                  I lent money
                </button>
                <button
                  type="button"
                  onClick={() => setNewKind('borrowed')}
                  className={`rounded-xl py-3 text-xs font-bold ${newKind === 'borrowed' ? 'bg-rose-500 text-white' : 'border border-zinc-800 bg-zinc-900 text-zinc-300'}`}
                >
                  I borrowed
                </button>
              </div>
              <input autoCapitalize="sentences" spellCheck={true} inputMode="text" enterKeyHint="next" value={personName} onChange={(e) => setPersonName(e.target.value)} placeholder="Person's name" className={FIELD} list="bl-persons" />
              <datalist id="bl-persons">
                {borrowLendPersons.map((p) => (
                  <option key={p.id} value={p.name} />
                ))}
              </datalist>
              <input enterKeyHint="done" type="number" inputMode="decimal" value={totalAmount} onChange={(e) => setTotalAmount(e.target.value)} placeholder="Amount" className={FIELD} />
              <div className="grid grid-cols-2 gap-2">
                <input type="date" value={dateInput} onChange={(e) => setDateInput(e.target.value)} className={FIELD} />
                <input inputMode="tel" enterKeyHint="done" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="Phone (optional)" className={FIELD} />
              </div>
              <input autoCapitalize="sentences" spellCheck={true} inputMode="text" enterKeyHint="next" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Reason (optional)" className={FIELD} />
              <WalletPicker accounts={accounts} affectsWallet={affectsWallet} setAffectsWallet={setAffectsWallet} walletId={walletId} setWalletId={setWalletId} cur={cur} includeInHistory={entryIncludeInHistory} setIncludeInHistory={setEntryIncludeInHistory} />
              {error && <p className="text-xs font-semibold text-rose-400">{error}</p>}
              <button type="submit" className="mp-brand-bg rounded-xl py-3 text-sm font-bold" style={{ color: 'var(--brand-ink)' }}>
                Save record
              </button>
            </form>
          )}

          {sortedPersons.length === 0 ? (
            <div className="mp-card px-6 py-12 text-center">
              <HandCoins className="mx-auto mb-3 h-9 w-9 text-amber-400" />
              <p className="text-sm font-bold">Nothing recorded yet</p>
              <p className="mt-1 text-xs mp-text-3">Add anyone who owes you, or anyone you owe.</p>
            </div>
          ) : (
            <div className="flex flex-col gap-2.5">
              {sortedPersons.map((person) => {
                const net = personNet(person.entries);
                const settled = isSettled(net);
                const count = person.entries.length;
                return (
                  <button
                    key={person.id}
                    type="button"
                    onClick={() => setOpenPersonId(person.id)}
                    className="mp-card w-full p-4 text-left transition-transform active:scale-[0.99]"
                  >
                    <div className="flex items-center gap-3">
                      <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-sm font-bold ${net > 0 ? 'bg-emerald-500/10 text-emerald-400' : net < 0 ? 'bg-rose-500/10 text-rose-400' : 'bg-zinc-500/10 text-zinc-400'}`}>
                        {person.name.charAt(0).toUpperCase()}
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="mp-clamp-1 text-sm font-bold">{person.name}</p>
                        <p className="text-[11px] mp-text-3">
                          {settled ? 'Settled' : net > 0 ? 'Owes you' : 'You owe'}
                          {' · '}
                          {count} {count === 1 ? 'entry' : 'entries'}
                        </p>
                      </div>
                      <div className="shrink-0 text-right">
                        <p className={`mp-num text-sm font-bold ${net > 0 ? 'text-emerald-400' : net < 0 ? 'text-rose-400' : 'mp-text-3'}`}>
                          {cur}
                          {Math.abs(net).toLocaleString()}
                        </p>
                        <p className="text-[11px] mp-text-3">{settled ? 'settled' : 'outstanding'}</p>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </>
      )}

      {tab === 'groups' && (
        <>
          <button
            type="button"
            onClick={() => { setIsCreatingGroup(true); setGroupError(''); }}
            className="mp-brand-bg flex w-full items-center justify-center gap-2 rounded-xl py-3 text-sm font-bold"
            style={{ color: 'var(--brand-ink)' }}
          >
            <Plus className="h-4 w-4" /> New group
          </button>

          {isCreatingGroup && (
            <form
              className="mp-card flex flex-col gap-3 p-5"
              onSubmit={(e) => {
                e.preventDefault();
                const members = groupMembers.split(/[,\n]/).map((m) => m.trim()).filter(Boolean);
                const res = createGroup(groupName, members);
                if (!res.ok) {
                  setGroupError(res.message);
                  return;
                }
                setGroupName('');
                setGroupMembers('');
                setIsCreatingGroup(false);
                setGroupInfo(res.message);
                if (res.groupId) {
                  setOpenGroupId(res.groupId);
                  setGroupMemberFilter(null);
                  setShowDailySettlement(false);
                  openExpenseForm(res.groupId);
                }
              }}
            >
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold">New group</h3>
                <button type="button" onClick={() => setIsCreatingGroup(false)} className="mp-tap flex items-center justify-center rounded-full mp-text-3" aria-label="Cancel">
                  <X className="h-4 w-4" />
                </button>
              </div>
              <input autoCapitalize="sentences" spellCheck={true} inputMode="text" enterKeyHint="next" value={groupName} onChange={(e) => setGroupName(e.target.value)} placeholder="Group name (must be unique, e.g. Hostel Mess)" className={FIELD} />
              <input autoCapitalize="sentences" spellCheck={true} inputMode="text" enterKeyHint="next" value={groupMembers} onChange={(e) => setGroupMembers(e.target.value)} placeholder="Members, comma separated (e.g. Ali, Ahmed, Bilal)" className={FIELD} />
              <p className="flex items-center gap-1.5 text-[11px] mp-text-3">
                <CalendarClock className="h-3.5 w-3.5" /> Members can also be added later, inside the group.
              </p>
              {groupError && <p className="text-xs font-semibold text-rose-400">{groupError}</p>}
              <button type="submit" className="mp-brand-bg rounded-xl py-3 text-sm font-bold" style={{ color: 'var(--brand-ink)' }}>
                Create group
              </button>
            </form>
          )}
          {groupInfo && <p className="text-xs font-semibold text-emerald-400">{groupInfo}</p>}

          {borrowLendGroups.length === 0 ? (
            <div className="mp-card px-6 py-12 text-center">
              <Users className="mx-auto mb-3 h-9 w-9 text-violet-400" />
              <p className="text-sm font-bold">No groups yet</p>
              <p className="mt-1 text-xs mp-text-3">Create a group for shared spending — e.g. a 15-day hostel mess — and see who paid and who owes.</p>
            </div>
          ) : (
            <div className="flex flex-col gap-2.5">
              {borrowLendGroups.map((g) => {
                const total = g.expenses.reduce((s, x) => s + x.totalAmount, 0);
                return (
                  <button
                    key={g.id}
                    type="button"
                    onClick={() => { setOpenGroupId(g.id); setGroupMemberFilter(null); setShowDailySettlement(false); openExpenseForm(g.id); }}
                    className="mp-card w-full p-4 text-left transition-transform active:scale-[0.99]"
                  >
                    <div className="flex items-center gap-3">
                      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-violet-500/10 text-sm font-bold text-violet-400">
                        {g.name.charAt(0).toUpperCase()}
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="mp-clamp-1 text-sm font-bold">{g.name}</p>
                        <p className="text-[11px] mp-text-3">
                          {g.memberIds.length} member{g.memberIds.length === 1 ? '' : 's'} · {g.expenses.length} expense{g.expenses.length === 1 ? '' : 's'}
                        </p>
                      </div>
                      <span className="mp-num shrink-0 text-sm font-bold">{cur}{total.toLocaleString()}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </>
      )}
    </div>
  );
};
