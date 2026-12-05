import React, { useEffect, useMemo, useRef, useState } from 'react';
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
import {
  equalSplit,
  formatAmountInput,
  groupMemberBalances,
  isSettled,
  normalizePersonName,
  optimalSettlement,
  paidResidualWarning,
  parseAmountInput,
  personNet,
  refreshEqualSplits,
  round2,
  syncExpenseSplits,
} from '../lib/money';
import { dailyAggregates, expensePresentIds, isGroupArchived } from '../lib/groups';
import { buildDailyRecord, groupLedgerFor, paymentHistoryFor, type MealLabel } from '../lib/groupLedger';
import { groupFullStatementText, groupPersonStatementText, pendingLabel } from '../lib/groupStatements';
import { personExportCsv, personExportJson, personStatementText, type PersonAggregate } from '../lib/persons';
import { sanitizeFilename, shareText, downloadTextFile } from '../lib/share';
import { PersonPicker } from './PersonPicker';
import { ConfirmDialog } from './ConfirmDialog';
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
  walletLabel,
}: {
  accounts: { id: string; name: string; balance: number }[];
  affectsWallet: boolean;
  setAffectsWallet: (v: boolean) => void;
  walletId: string;
  setWalletId: (v: string) => void;
  cur: string;
  includeInHistory?: boolean;
  setIncludeInHistory?: (v: boolean) => void;
  /** Group expenses: the label must say plainly that the FULL total is deducted (Decisions). */
  walletLabel?: string;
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
        {walletLabel ?? 'Affect a wallet (move money in/out of a wallet)'}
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

/**
 * "All records" for one person across ALL modules (v4.2 person
 * detail): borrow/lend entries, personal transactions, group
 * records, and settlements — with totals, a module filter, per-person
 * export (text / JSON / CSV, secrets stripped), and the AI "track
 * anyone" summary (real local numbers; live only with a configured
 * provider, otherwise the plain summary — never invented data).
 */
function PersonAllRecords({
  personId,
  personAggregateFor,
  personNameOf,
  cur,
  isDark,
  aiSummary,
  aiSource,
  aiBusy,
  onAiSummary,
}: {
  personId: string;
  personAggregateFor: (id: string) => PersonAggregate | null;
  personNameOf: (id: string) => string;
  cur: string;
  isDark: boolean;
  aiSummary: string | null;
  aiSource: 'live' | 'offline' | null;
  aiBusy: boolean;
  onAiSummary: () => void;
}) {
  const [moduleFilter, setModuleFilter] = useState<'all' | 'entries' | 'transactions' | 'groups' | 'settlements'>('all');
  const [exportMsg, setExportMsg] = useState('');
  const agg = personAggregateFor(personId);
  if (!agg) return null;
  const show = (m: typeof moduleFilter) => moduleFilter === 'all' || moduleFilter === m;

  const doExport = async (kind: 'text' | 'json' | 'csv') => {
    const base = sanitizeFilename(`mypaisa-${agg.person.name}`);
    if (kind === 'text') {
      const res = await shareText(`Statement — ${agg.person.name}`, personStatementText(agg, cur, personNameOf), `${base}.txt`);
      setExportMsg(res.message);
    } else if (kind === 'json') {
      const ok = downloadTextFile(JSON.stringify(personExportJson(agg), null, 2), `${base}.json`);
      setExportMsg(ok ? 'JSON statement downloaded.' : 'Download failed on this device.');
    } else {
      const ok = downloadTextFile(personExportCsv(agg, personNameOf), `${base}.csv`);
      setExportMsg(ok ? 'CSV statement downloaded.' : 'Download failed on this device.');
    }
  };

  return (
    <div className="mp-card p-5">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h3 className="text-sm font-bold">All records — every module</h3>
        <button
          type="button"
          onClick={onAiSummary}
          disabled={aiBusy}
          className="rounded-xl bg-orange-600 px-3 py-2 text-[11px] font-bold text-white disabled:opacity-50"
        >
          {aiBusy ? 'Thinking…' : 'AI: track this person'}
        </button>
      </div>
      {aiSummary && (
        <div className={`mb-3 rounded-xl border p-3 text-xs leading-relaxed ${isDark ? 'border-zinc-800 bg-zinc-900/60' : 'border-zinc-200 bg-zinc-50'}`}>
          <p className="mb-1 font-bold">{aiSource === 'live' ? 'AI summary (live provider)' : 'Record summary (no AI provider configured)'}</p>
          <p className="whitespace-pre-line">{aiSummary}</p>
        </div>
      )}
      <div className="mb-3 flex flex-wrap gap-1.5" role="group" aria-label="Filter records by module">
        {(
          [
            ['all', `All (${agg.totalRecordCount})`],
            ['entries', `Borrow/lend (${agg.entries.length})`],
            ['transactions', `Transactions (${agg.transactions.length})`],
            ['groups', `Groups (${agg.groupRecords.length})`],
            ['settlements', `Settlements (${agg.settlements.length})`],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setModuleFilter(key)}
            className={`rounded-full px-3 py-1.5 text-[11px] font-bold ${moduleFilter === key ? 'mp-brand-bg' : 'border border-zinc-800 mp-text-3'}`}
            style={moduleFilter === key ? { color: 'var(--brand-ink)' } : undefined}
          >
            {label}
          </button>
        ))}
      </div>
      <p className="mb-3 text-xs mp-text-3">
        Net {cur}
        {Math.abs(agg.net).toLocaleString()} · Group share {cur}
        {agg.groupTotals.share.toLocaleString()} / paid {cur}
        {agg.groupTotals.paid.toLocaleString()} · Settlements paid {cur}
        {agg.settlementTotals.paidOut.toLocaleString()} / received {cur}
        {agg.settlementTotals.received.toLocaleString()}
      </p>
      <div className="flex flex-col gap-2 text-xs">
        {show('entries') &&
          agg.entries.map((e) => (
            <p key={e.id} className="mp-text-2">
              {fmtDate(e.date)} · Borrow/lend · {e.kind} {cur}
              {e.amount.toLocaleString()}
              {e.notes ? ` — ${e.notes}` : ''}
            </p>
          ))}
        {show('transactions') &&
          agg.transactions.map((t) => (
            <p key={t.id} className="mp-text-2">
              {fmtDate(t.date)} · {t.type} · {t.title} {cur}
              {t.amount.toLocaleString()}
            </p>
          ))}
        {show('groups') &&
          agg.groupRecords.map((r) => (
            <p key={r.expense.id} className="mp-text-2">
              {fmtDate(r.expense.date)} · Group {r.group.name} · {r.expense.description} — share {cur}
              {r.share.toLocaleString()}, paid {cur}
              {r.paid.toLocaleString()}
              {r.isPayer ? ' (payer)' : ''}
            </p>
          ))}
        {show('settlements') &&
          agg.settlements.map((st, i) => (
            <p key={i} className="mp-text-2">
              {fmtDate(st.date)} · Settlement · {personNameOf(st.fromPersonId)} paid {personNameOf(st.toPersonId)} {cur}
              {st.amount.toLocaleString()} ({st.group.name})
            </p>
          ))}
        {agg.totalRecordCount === 0 && <p className="mp-text-3">No records for this person yet.</p>}
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" onClick={() => void doExport('text')} className="rounded-xl border border-zinc-800 px-3 py-2 text-[11px] font-bold">
          Share statement (text)
        </button>
        <button type="button" onClick={() => void doExport('json')} className="rounded-xl border border-zinc-800 px-3 py-2 text-[11px] font-bold">
          Download JSON
        </button>
        <button type="button" onClick={() => void doExport('csv')} className="rounded-xl border border-zinc-800 px-3 py-2 text-[11px] font-bold">
          Download CSV
        </button>
      </div>
      {exportMsg && <p className="mt-2 text-xs font-semibold text-emerald-400">{exportMsg}</p>}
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
    updateBorrowLendPerson,
    createGroup,
    renameGroup,
    deleteGroup,
    addGroupMember,
    removeGroupMember,
    addGroupExpense,
    updateGroupExpense,
    deleteGroupExpense,
    groupBalancesFor,
    groupSettlementsFor,
    recordGroupSettlement,
    deleteGroupSettlement,
    recordGroupPayment,
    updateGroupPayment,
    deleteGroupPayment,
    closeGroupForNewMonth,
    suggestNewMonthNameFor,
    deleteBorrowLendPerson: deletePersonWithGroups,
    ensurePerson,
    personAggregateFor,
    requestPersonAiSummary,
    requestedPersonId,
    clearRequestedPerson,
    isDark,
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
  const [newPersonId, setNewPersonId] = useState<string | null>(null);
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
  const [personAiSummary, setPersonAiSummary] = useState<string | null>(null);
  const [personAiSource, setPersonAiSource] = useState<'live' | 'offline' | null>(null);
  const [personAiBusy, setPersonAiBusy] = useState(false);
  const [confirmDeletePerson, setConfirmDeletePerson] = useState(false);
  const [confirmDeleteEntryId, setConfirmDeleteEntryId] = useState<string | null>(null);
  const [deletePersonResult, setDeletePersonResult] = useState('');
  const [editingPerson, setEditingPerson] = useState(false);
  const [editPersonName, setEditPersonName] = useState('');
  const [editPersonPhone, setEditPersonPhone] = useState('');
  const [editPersonNotes, setEditPersonNotes] = useState('');

  // Cross-view entry: TransactionsView's person-filter row can open
  // this person's detail directly (context requestedPersonId).
  useEffect(() => {
    if (!requestedPersonId) return;
    setTab('individual');
    setOpenPersonId(requestedPersonId);
    clearRequestedPerson();
  }, [requestedPersonId, clearRequestedPerson]);

  const activePerson = useMemo(
    () => borrowLendPersons.find((p) => p.id === openPersonId) ?? null,
    [borrowLendPersons, openPersonId]
  );

  // Efficiency: compute each person's net ONCE, then sort by the cached
  // values — the previous comparator recomputed the entry reduce on every
  // comparison (O(n log n) reduces).
  const sortedPersons = useMemo(() => {
    const nets = new Map(borrowLendPersons.map((p) => [p.id, personNet(p.entries)]));
    return [...borrowLendPersons].sort((a, b) => {
      const d = Math.abs(nets.get(b.id) ?? 0) - Math.abs(nets.get(a.id) ?? 0);
      return d !== 0 ? d : a.name.localeCompare(b.name);
    });
  }, [borrowLendPersons]);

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
    const amount = parseAmountInput(totalAmount);
    if (!personName.trim() && !newPersonId) {
      setError("Pick a person (or add a new one).");
      return;
    }
    if (amount === null || amount <= 0) {
      setError('Enter an amount greater than zero.');
      return;
    }
    const res = addPersonEntry({
      personId: newPersonId ?? undefined,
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
    setNewPersonId(null);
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
  const [expNotes, setExpNotes] = useState('');
  const [expMsgTone, setExpMsgTone] = useState<'error' | 'success'>('error');
  // Raw-string drafts for the per-person amount fields (P0-0 d): the
  // user types freely ("12.50", ".5", "5.") and the single parser
  // (parseAmountInput) runs on blur/submit — keystrokes never vanish.
  const [expAmountDrafts, setExpAmountDrafts] = useState<Record<string, string>>({});
  const [expPaidDrafts, setExpPaidDrafts] = useState<Record<string, string>>({});
  // Members whose Share was typed by hand: equal-split refreshes skip
  // them and distribute the remainder among the rest (P0-0 c).
  const manuallyEditedRef = useRef<Set<string>>(new Set());
  // Members whose Paid was typed by hand: payer-paid-in-full stops
  // overwriting them once the user has taken control (D1).
  const paidEditedRef = useRef<Set<string>>(new Set());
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

  // v4.2 group summary — memoised over the active group only. Totals,
  // paid/share/balances and settlement use ALL expenses (hidden-record
  // contract, D3): hiding a record hides it from the LIST only, never
  // from a total. The member filter below filters the expense LIST
  // only, never this summary or the settlement.
  const groupSummary = useMemo(() => {
    if (!activeGroup) return null;
    const allExpenses = activeGroup.expenses;
    const visibleExpenses = allExpenses.filter((x) => isIncludedInHistory(x));
    const allSplits = allExpenses.flatMap((x) => x.splits);
    const balances = groupBalancesFor(activeGroup);
    const ledger = groupLedgerFor(activeGroup);
    const perPerson = ledger.perPerson.map((r) => ({
      id: r.personId,
      name: personNameOf(r.personId),
      paid: r.paid,
      share: r.owed,
      balance: r.pending,
      owed: r.owed,
      splitPaid: r.splitPaid,
      payments: r.payments,
      settlementOut: r.settlementOut,
      settlementIn: r.settlementIn,
      pending: r.pending,
    }));
    const groupTotal = ledger.groupTotal;
    // D14: the equal-share reference divides by PARTICIPATING members
    // (members appearing in any split), not the current member count.
    const participating = new Set(allSplits.map((sp) => sp.personId)).size;
    return {
      allExpenses,
      visibleExpenses,
      hiddenCount: allExpenses.length - visibleExpenses.length,
      groupTotal,
      groupPaid: ledger.groupPaid,
      groupPending: ledger.groupPending,
      equalShare: participating > 0 ? round2(groupTotal / participating) : 0,
      perPerson,
      balances,
      settlements: groupSettlementsFor(activeGroup),
      ledger,
      paymentHistory: paymentHistoryFor(activeGroup),
      archived: isGroupArchived(activeGroup),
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

  // Daily records (D17): per-day totals from ALL daily expenses, with
  // per-person share AND paid shown, plus a running total.
  const dailyTotals = useMemo(() => {
    if (!activeGroup) return [];
    return dailyAggregates(activeGroup.expenses);
  }, [activeGroup]);

  // Daily-only settlement, computed on demand (only when the user
  // opens it) from the daily expenses' splits.
  const dailySettlement = useMemo(() => {
    if (!showDailySettlement || !groupSummary) return null;
    const dailySplits = groupSummary.allExpenses.filter((x) => x.mode === 'daily').flatMap((x) => x.splits);
    return optimalSettlement(groupMemberBalances(dailySplits));
  }, [showDailySettlement, groupSummary]);

  // --- P0-0 expense-form machinery: ONE sync point, ONE reset ---
  // (a) syncExpenseSplits is the only place split entries are created
  // or dropped: missing entries are upserted (amount 0 / paid 0),
  // typed values are never overwritten, duplicates collapse keeping
  // the first, and ids that are no longer members are dropped.
  const applySplitSync = (memberIds: string[]) => {
    setExpSplits((prev) => syncExpenseSplits(memberIds, prev));
  };

  /** One reset used by open, add-success, edit-success, Cancel and both Back paths (P0-0 e). */
  const resetExpenseForm = (group?: { memberIds: string[] } | null, membersArg?: string[]) => {
    const memberIds = membersArg ?? group?.memberIds ?? [];
    const today = new Date().toISOString().split('T')[0];
    const payer = memberIds[0] ?? '';
    setExpDesc('');
    setExpTotal('');
    setExpMode('equal');
    setExpDate(today);
    setExpPayer(payer);
    setExpSplits(syncExpenseSplits(memberIds, []));
    setExpIncluded(new Set(memberIds));
    setExpAmountDrafts(Object.fromEntries(memberIds.map((id) => [id, ''])));
    setExpPaidDrafts(Object.fromEntries(memberIds.map((id) => [id, ''])));
    setExpNotes('');
    setExpAffectsWallet(false);
    setExpWalletId(accounts[0]?.id ?? '');
    setExpIncludeInHistory(true);
    setEditingExpenseId(null);
    setExpMsg('');
    setExpMsgTone('error');
    manuallyEditedRef.current = new Set();
    paidEditedRef.current = new Set();
  };

  const openExpenseForm = (groupId: string, membersArg?: string[]) => {
    // P0-0(a): the group/members are passed as an argument so a
    // freshly created group (not yet in state) still opens a working
    // form — the old stale-closure lookup silently no-op'd.
    const g = membersArg ? { memberIds: membersArg } : borrowLendGroups.find((x) => x.id === groupId);
    if (!g) return;
    resetExpenseForm(g, membersArg);
  };

  // v4.3: opening a group defaults the daily form's present set to
  // all members (the common case); the user unticks absentees.
  const activeGroupIdForDaily = activeGroup?.id ?? '';
  useEffect(() => {
    if (!activeGroup) return;
    setDailyPresent(new Set(activeGroup.memberIds));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeGroupIdForDaily]);

  // Value-preserving backstop: if the active group's membership
  // changes while the form is open (add/remove member, group switch),
  // splits re-sync without touching typed values (P0-0 a).
  const activeMemberKey = activeGroup ? activeGroup.memberIds.join(',') : '';
  useEffect(() => {
    if (!activeGroup) return;
    applySplitSync(activeGroup.memberIds);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeGroup?.id, activeMemberKey]);

  /** Upsert one split field from a raw typed string (P0-0 b/d). */
  const splitField = (personId: string, field: 'amount' | 'paid', raw: string) => {
    if (field === 'amount') setExpAmountDrafts((prev) => ({ ...prev, [personId]: raw }));
    else setExpPaidDrafts((prev) => ({ ...prev, [personId]: raw }));
    const parsed = parseAmountInput(raw);
    if (parsed === null) return;
    if (field === 'amount') manuallyEditedRef.current.add(personId);
    else paidEditedRef.current.add(personId);
    setExpSplits((prev) => {
      const synced = syncExpenseSplits([...expIncluded, personId], prev);
      return synced.map((sp) => (sp.personId === personId ? { ...sp, [field]: parsed } : sp));
    });
  };

  /** Blur: reformat the draft from the stored numeric value. */
  const splitBlur = (personId: string, field: 'amount' | 'paid') => {
    const split = expSplits.find((sp) => sp.personId === personId);
    const value = split ? split[field] : 0;
    const formatted = value > 0 ? formatAmountInput(value) : '';
    if (field === 'amount') setExpAmountDrafts((prev) => ({ ...prev, [personId]: formatted }));
    else setExpPaidDrafts((prev) => ({ ...prev, [personId]: formatted }));
  };

  /** Checkbox toggle: upsert the entry BEFORE setting inclusion (P0-0 b). */
  const toggleInclude = (personId: string, include: boolean) => {
    const next = new Set(expIncluded);
    if (include) {
      setExpSplits((prev) => syncExpenseSplits([...prev.map((sp) => sp.personId), personId], prev));
      next.add(personId);
    } else {
      next.delete(personId);
    }
    setExpIncluded(next);
    if (expMode === 'equal') applyEqualRefresh(expTotal, next);
  };

  /** Equal-mode refresh that skips manually edited shares (P0-0 c). */
  const applyEqualRefresh = (totalStr: string, included: Set<string>) => {
    const total = parseAmountInput(totalStr);
    // Invalid/empty total leaves shares untouched (no zeroing branch).
    if (total === null || total <= 0) return;
    setExpSplits((prev) => {
      const synced = syncExpenseSplits([...included], prev);
      const next = refreshEqualSplits(total, [...included], synced, manuallyEditedRef.current);
      return next ?? synced;
    });
  };

  /** Total field edit: clears the manual-edit set, then refreshes. */
  const onTotalChange = (raw: string) => {
    setExpTotal(raw);
    manuallyEditedRef.current = new Set();
    if (expMode === 'equal') applyEqualRefresh(raw, expIncluded);
    // Payer-paid-in-full default (D1): the payer's Paid follows the
    // total until the user types a Paid value by hand.
    const total = parseAmountInput(raw);
    if (total !== null && total > 0 && expMode === 'equal' && expPayer && !paidEditedRef.current.has(expPayer)) {
      setExpSplits((prev) =>
        prev.map((sp) => (sp.personId === expPayer ? { ...sp, paid: total } : paidEditedRef.current.has(sp.personId) ? sp : { ...sp, paid: 0 }))
      );
      setExpPaidDrafts((prev) => ({ ...prev, [expPayer]: formatAmountInput(total) }));
    }
  };

  /** Payer change: the paid-in-full credit moves with the payer (D6). */
  const onPayerChange = (nextPayer: string) => {
    const prevPayer = expPayer;
    const total = expMode === 'equal' ? parseAmountInput(expTotal) : null;
    setExpPayer(nextPayer);
    if (total !== null && total > 0 && expMode === 'equal') {
      setExpSplits((prev) =>
        prev.map((sp) => {
          if (sp.personId === nextPayer && !paidEditedRef.current.has(sp.personId)) return { ...sp, paid: total };
          if (sp.personId === prevPayer && !paidEditedRef.current.has(sp.personId)) return { ...sp, paid: 0 };
          return sp;
        })
      );
      setExpPaidDrafts((prev) => ({ ...prev, [nextPayer]: formatAmountInput(total) }));
    }
  };

  /** Mode switch: preserve amounts, recompute the total, never flip semantics (Decisions). */
  const onModeChange = (mode: 'equal' | 'daily') => {
    setExpMode(mode);
    if (mode === 'daily') {
      const sum = round2(expSplits.filter((sp) => expIncluded.has(sp.personId)).reduce((acc, sp) => acc + sp.amount, 0));
      setExpTotal(sum > 0 ? formatAmountInput(sum) : '');
    }
  };

  const submitExpense = (e: React.FormEvent) => {
    e.preventDefault();
    setExpMsg('');
    setExpMsgTone('error');
    if (!activeGroup) return;
    const splits = syncExpenseSplits([...expIncluded], expSplits).filter((sp) => expIncluded.has(sp.personId));
    const total = expMode === 'daily' ? round2(splits.reduce((acc, x) => acc + x.amount, 0)) : parseAmountInput(expTotal);
    if (total === null || total <= 0) {
      setExpMsg("Enter a total amount greater than zero (daily mode: type each person's amount).");
      return;
    }
    if (editingExpenseId) {
      const res = updateGroupExpense(activeGroup.id, editingExpenseId, {
        description: expDesc,
        totalAmount: total,
        payerPersonId: expPayer,
        mode: expMode,
        splits,
        date: expDate,
        affectsWallet: expAffectsWallet,
        walletId: expAffectsWallet ? expWalletId : undefined,
        includeInHistory: expIncludeInHistory,
        notes: expNotes,
      });
      setExpMsg(res.warning ? `${res.message} ${res.warning}` : res.message);
      setExpMsgTone(res.ok ? 'success' : 'error');
      if (res.ok) resetExpenseForm(activeGroup);
      return;
    }
    const res = addGroupExpense({
      groupId: activeGroup.id,
      description: expDesc,
      totalAmount: total,
      payerPersonId: expPayer,
      mode: expMode,
      splits,
      date: expDate,
      affectsWallet: expAffectsWallet,
      walletId: expAffectsWallet ? expWalletId : undefined,
      includeInHistory: expIncludeInHistory,
      notes: expNotes,
    });
    setExpMsg(res.warning ? `${res.message} ${res.warning}` : res.message);
    setExpMsgTone(res.ok ? 'success' : 'error');
    if (res.ok) resetExpenseForm(activeGroup);
  };

  // Daily/equal helper: the payer actually paid the whole expense, so
  // their "Paid" equals the expense total. Without it every member
  // (including the payer) shows as owing their share.
  const markPayerPaidInFull = () => {
    const total =
      expMode === 'daily'
        ? round2(expSplits.filter((s) => expIncluded.has(s.personId)).reduce((s, x) => s + x.amount, 0))
        : round2(parseAmountInput(expTotal) ?? 0);
    if (total <= 0 || !expPayer) return;
    setExpSplits((prev) => prev.map((s) => (s.personId === expPayer ? { ...s, paid: total } : s)));
    setExpPaidDrafts((prev) => ({ ...prev, [expPayer]: formatAmountInput(total) }));
  };

  const startEditExpense = (expenseId: string) => {
    if (!activeGroup) return;
    const x = activeGroup.expenses.find((e) => e.id === expenseId);
    if (!x) return;
    // Union of current members + expense split ids (P0-0 a): a member
    // removed since the expense was saved can still be ticked + typed.
    const unionIds = [...new Set([...activeGroup.memberIds, ...x.splits.map((sp) => sp.personId)])];
    setEditingExpenseId(expenseId);
    setExpDesc(x.description);
    setExpTotal(formatAmountInput(x.totalAmount));
    setExpPayer(x.payerPersonId);
    setExpMode(x.mode);
    setExpDate(x.date.split('T')[0]);
    setExpIncluded(new Set(x.splits.map((s) => s.personId)));
    setExpSplits(syncExpenseSplits(unionIds, x.splits.map((s) => ({ ...s }))));
    setExpAmountDrafts(Object.fromEntries(x.splits.map((sp) => [sp.personId, sp.amount > 0 ? formatAmountInput(sp.amount) : ''])));
    setExpPaidDrafts(Object.fromEntries(x.splits.map((sp) => [sp.personId, sp.paid > 0 ? formatAmountInput(sp.paid) : ''])));
    setExpNotes(x.notes ?? '');
    setExpAffectsWallet(x.walletAffected ?? false);
    setExpWalletId(x.walletId ?? '');
    setExpIncludeInHistory(x.includeInHistory ?? true);
    setExpMsg('');
    setExpMsgTone('error');
    manuallyEditedRef.current = new Set();
    paidEditedRef.current = new Set();
  };

  // --- settlement recording (D11) ---
  const [settlementFrom, setSettlementFrom] = useState('');
  const [settlementTo, setSettlementTo] = useState('');
  const [settlementAmount, setSettlementAmount] = useState('');
  const [settlementNotes, setSettlementNotes] = useState('');
  const [settlementMsg, setSettlementMsg] = useState('');
  const [confirmDeleteSettlementId, setConfirmDeleteSettlementId] = useState<string | null>(null);
  const [confirmDeleteGroup, setConfirmDeleteGroup] = useState(false);
  const [confirmDeleteExpenseId, setConfirmDeleteExpenseId] = useState<string | null>(null);

  /* ---------------- v4.3 daily-record form (simple, Hamza's flow) ---------------- */
  const [dailyMeal, setDailyMeal] = useState<MealLabel>('Breakfast');
  const [dailyDesc, setDailyDesc] = useState('');
  const [dailyDate, setDailyDate] = useState(new Date().toISOString().split('T')[0]);
  const [dailyPresent, setDailyPresent] = useState<Set<string>>(new Set());
  const [dailyMode, setDailyMode] = useState<'equal' | 'custom'>('equal');
  const [dailyTotal, setDailyTotal] = useState('');
  const [dailyCustomDrafts, setDailyCustomDrafts] = useState<Record<string, string>>({});
  const [dailyIncludeInHistory, setDailyIncludeInHistory] = useState(true);
  const [dailyMsg, setDailyMsg] = useState('');
  const [dailyMsgTone, setDailyMsgTone] = useState<'error' | 'success'>('error');

  /* ---------------- v4.3 payment form (pot payment or to a member) ---------------- */
  const [paymentPaidTo, setPaymentPaidTo] = useState<string>('pot');
  const [paymentDate, setPaymentDate] = useState(new Date().toISOString().split('T')[0]);
  const [paymentMethod, setPaymentMethod] = useState('');
  const [paymentMsgTone, setPaymentMsgTone] = useState<'error' | 'success'>('error');
  const [editingPaymentId, setEditingPaymentId] = useState<string | null>(null);
  const [confirmDeletePaymentId, setConfirmDeletePaymentId] = useState<string | null>(null);

  /* ---------------- v4.3 new-month form ---------------- */
  const [showNewMonth, setShowNewMonth] = useState(false);
  const [newMonthName, setNewMonthName] = useState('');
  const [newMonthMembers, setNewMonthMembers] = useState<Set<string>>(new Set());
  const [newMonthMsg, setNewMonthMsg] = useState('');
  const [confirmCloseGroup, setConfirmCloseGroup] = useState(false);

  const prefillSettlement = (fromId: string, toId: string, amount: number) => {
    setSettlementFrom(fromId);
    setSettlementTo(toId);
    setPaymentPaidTo(toId);
    setSettlementAmount(formatAmountInput(amount));
    setSettlementMsg('');
  };


  /* ---------------- v4.3 daily-record + payment handlers ---------------- */
  const resetDailyForm = (group?: { memberIds: string[] } | null) => {
    const memberIds = group?.memberIds ?? activeGroup?.memberIds ?? [];
    setDailyMeal('Breakfast');
    setDailyDesc('');
    setDailyDate(new Date().toISOString().split('T')[0]);
    setDailyPresent(new Set(memberIds));
    setDailyMode('equal');
    setDailyTotal('');
    setDailyCustomDrafts({});
    setDailyIncludeInHistory(true);
    setDailyMsg('');
    setDailyMsgTone('error');
  };

  const submitDailyRecord = (e: React.FormEvent) => {
    e.preventDefault();
    setDailyMsg('');
    setDailyMsgTone('error');
    if (!activeGroup) return;
    const customAmounts: Record<string, number> = {};
    for (const id of dailyPresent) {
      const parsed = parseAmountInput(dailyCustomDrafts[id] ?? '');
      customAmounts[id] = parsed !== null && parsed >= 0 ? parsed : 0;
    }
    const built = buildDailyRecord({
      presentIds: [...dailyPresent],
      mode: dailyMode,
      total: parseAmountInput(dailyTotal) ?? 0,
      customAmounts,
      date: dailyDate,
      meal: dailyMeal,
      description: dailyDesc,
      includeInHistory: dailyIncludeInHistory,
    });
    if (!built.ok) {
      setDailyMsg(built.message);
      return;
    }
    const res = addGroupExpense({
      groupId: activeGroup.id,
      description: built.expense.description,
      totalAmount: built.expense.totalAmount,
      payerPersonId: built.expense.payerPersonId,
      mode: 'daily',
      splits: built.expense.splits,
      date: built.expense.date,
      affectsWallet: false,
      includeInHistory: dailyIncludeInHistory,
    });
    if (!res.ok) {
      setDailyMsg(res.message);
      return;
    }
    const newTotal = round2((groupSummary?.groupTotal ?? 0) + built.expense.totalAmount);
    resetDailyForm(activeGroup);
    setDailyMsg(`Daily record saved. Group total is now ${cur}${newTotal.toLocaleString()}.`);
    setDailyMsgTone('success');
  };

  const resetPaymentForm = () => {
    setSettlementFrom('');
    setSettlementTo('');
    setPaymentPaidTo('pot');
    setSettlementAmount('');
    setSettlementNotes('');
    setPaymentMethod('');
    setEditingPaymentId(null);
    setSettlementMsg('');
    setPaymentMsgTone('error');
  };

  const submitPayment = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeGroup) return;
    const amount = parseAmountInput(settlementAmount);
    if (amount === null || amount <= 0) {
      setSettlementMsg('Enter an amount greater than zero.');
      setPaymentMsgTone('error');
      return;
    }
    if (!settlementFrom) {
      setSettlementMsg('Pick who paid.');
      setPaymentMsgTone('error');
      return;
    }
    if (editingPaymentId) {
      const res = updateGroupPayment(activeGroup.id, editingPaymentId, {
        personId: settlementFrom,
        amount,
        date: paymentDate,
        method: paymentMethod,
        notes: settlementNotes,
      });
      setSettlementMsg(res.message);
      setPaymentMsgTone(res.ok ? 'success' : 'error');
      if (res.ok) resetPaymentForm();
      return;
    }
    if (paymentPaidTo === 'pot') {
      const res = recordGroupPayment(activeGroup.id, {
        personId: settlementFrom,
        amount,
        date: paymentDate,
        method: paymentMethod,
        notes: settlementNotes,
        includeInHistory: true,
      });
      setSettlementMsg(res.message);
      setPaymentMsgTone(res.ok ? 'success' : 'error');
      if (res.ok) {
        setSettlementAmount('');
        setSettlementNotes('');
        setPaymentMethod('');
      }
      return;
    }
    if (!paymentPaidTo || paymentPaidTo === settlementFrom) {
      setSettlementMsg('Paid to must be a different member, or choose the group pot.');
      setPaymentMsgTone('error');
      return;
    }
    const res = recordGroupSettlement(activeGroup.id, {
      fromPersonId: settlementFrom,
      toPersonId: paymentPaidTo,
      amount,
      date: paymentDate,
      notes: settlementNotes,
      includeInHistory: true,
    });
    setSettlementMsg(res.message);
    setPaymentMsgTone(res.ok ? 'success' : 'error');
    if (res.ok) {
      setSettlementAmount('');
      setSettlementNotes('');
    }
  };

  const startEditPayment = (entry: { id: string; personId: string; amount: number; date: string; method?: string; notes?: string }) => {
    setEditingPaymentId(entry.id);
    setSettlementFrom(entry.personId);
    setPaymentPaidTo('pot');
    setSettlementAmount(formatAmountInput(entry.amount));
    setPaymentDate(entry.date.split('T')[0]);
    setPaymentMethod(entry.method ?? '');
    setSettlementNotes(entry.notes ?? '');
    setSettlementMsg('');
  };

  const shareSelectedExpenses = async () => {
    if (!activeGroup) return;
    if (activeGroup.expenses.length === 0) {
      setExpMsg('No expenses yet — nothing to share.');
      setExpMsgTone('error');
      return;
    }
    const picked = activeGroup.expenses.filter((x) => selectedExpenses.has(x.id));
    if (picked.length === 0) {
      setExpMsg('Tick at least one expense to share.');
      setExpMsgTone('error');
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
  // v4.3: statements come from the ledger builders (lib/groupStatements.ts)
  // so shared numbers always match the numbers on screen, with the
  // reconciliation line included.
  const shareMemberRecord = async (memberId: string) => {
    if (!activeGroup || !groupSummary) return;
    const text = groupPersonStatementText(activeGroup, memberId, cur, personNameOf);
    const res = await shareText(`Group — ${activeGroup.name} — ${personNameOf(memberId)}`, text, `mypaisa-group-${activeGroup.name}-${personNameOf(memberId)}.txt`);
    setGroupShareMsg(res.message);
  };

  const shareFullGroup = async () => {
    if (!activeGroup || !groupSummary) return;
    if (activeGroup.expenses.length === 0) {
      setGroupShareMsg('No expenses yet — nothing to share.');
      return;
    }
    const text = groupFullStatementText(activeGroup, cur, personNameOf);
    const res = await shareText(`Group — ${activeGroup.name}`, text, `mypaisa-group-${activeGroup.name}.txt`);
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
      setShareMsg('');
      setPersonAiSummary(null);
      setPersonAiSource(null);
    } else if (openGroupId !== null) {
      // D19: leaving the group clears every stale group message and
      // resets the expense form, so Back never reopens a dirty form.
      setOpenGroupId(null);
      setGroupMemberFilter(null);
      setGroupError('');
      setGroupInfo('');
      setGroupShareMsg('');
      setSettlementMsg('');
      setDailyMsg('');
      setShowNewMonth(false);
      setNewMonthMsg('');
      resetExpenseForm(activeGroup);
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
      <div className="flex flex-col gap-5">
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
          <div className="mt-5 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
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
                              onClick={() => setConfirmDeleteEntryId(entry.id)}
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

        {deletePersonResult && <p className="text-xs font-semibold text-rose-400" role="alert">{deletePersonResult}</p>}

        {/* All records for this person, across every module (v4.2 person detail). */}
        <PersonAllRecords
          personId={activePerson.id}
          personAggregateFor={personAggregateFor}
          personNameOf={personNameOf}
          cur={cur}
          isDark={isDark}
          aiSummary={personAiSummary}
          aiSource={personAiSource}
          aiBusy={personAiBusy}
          onAiSummary={async () => {
            setPersonAiBusy(true);
            const res = await requestPersonAiSummary(activePerson.id);
            setPersonAiSummary(res.text);
            setPersonAiSource(res.source);
            setPersonAiBusy(false);
          }}
        />

        <button
          type="button"
          onClick={() => setConfirmDeletePerson(true)}
          className="flex items-center justify-center gap-2 rounded-2xl border border-rose-500/30 bg-rose-500/10 py-3 text-xs font-bold uppercase tracking-wide text-rose-400"
        >
          <Trash2 className="h-4 w-4" /> Delete this person
        </button>
        <ConfirmDialog
          open={confirmDeletePerson}
          title={`Delete ${activePerson.name}?`}
          message="Their full borrow/lend history will be deleted and wallet moves reversed. If they still have a group balance, deletion is blocked until it is settled — group history is never left as a 'Removed member' ghost."
          confirmLabel="Delete person"
          onConfirm={() => {
            const res = deletePersonWithGroups(activePerson.id);
            setConfirmDeletePerson(false);
            if (res.ok) setOpenPersonId(null);
            else setDeletePersonResult(res.message);
          }}
          onCancel={() => setConfirmDeletePerson(false)}
        />
        <ConfirmDialog
          open={confirmDeleteEntryId !== null}
          title="Delete this entry?"
          message="Any wallet move it made will be reversed."
          confirmLabel="Delete entry"
          onConfirm={() => {
            if (confirmDeleteEntryId) deletePersonEntry(activePerson.id, confirmDeleteEntryId);
            setConfirmDeleteEntryId(null);
          }}
          onCancel={() => setConfirmDeleteEntryId(null)}
        />
      </div>
    );
  }

  /* ------------------------------- group detail --------------------------- */
  if (activeGroup && tab === 'groups') {
    const summary = groupSummary ?? {
      visibleExpenses: activeGroup.expenses,
      hiddenCount: 0,
      groupTotal: 0,
      groupPaid: 0,
      groupPending: 0,
      equalShare: 0,
      perPerson: [] as { id: string; name: string; paid: number; share: number; balance: number; owed: number; pending: number }[],
      balances: [] as { personId: string; balance: number }[],
      settlements: [] as { fromId: string; toId: string; amount: number }[],
      ledger: groupLedgerFor(activeGroup),
      paymentHistory: paymentHistoryFor(activeGroup),
      archived: isGroupArchived(activeGroup),
    };
    const { groupTotal, settlements } = summary;
    const archived = summary.archived;
    const members = activeGroup.memberIds.map((id) => ({ id, name: personNameOf(id), removed: false }));
    const removed = (activeGroup.removedMemberIds ?? []).map((id) => ({ id, name: personNameOf(id), removed: true }));

    return (
      <div className="flex flex-col gap-5">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setOpenGroupId(null);
              setGroupMemberFilter(null);
              setGroupError('');
              setGroupInfo('');
              setGroupShareMsg('');
              setSettlementMsg('');
              resetExpenseForm(activeGroup);
            }}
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
          {archived && (
            <p className="mt-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs font-semibold text-amber-300">
              Archived group — read-only. Totals are frozen and kept separate from the new month&apos;s group. You can still view and share it.
            </p>
          )}
          <div className="mt-4 grid grid-cols-3 gap-2.5">
            <div className="mp-inset p-3">
              <span className="block text-[11px] font-semibold uppercase mp-text-3">Total owed</span>
              <span className="mp-num text-sm font-bold">{cur}{groupTotal.toLocaleString()}</span>
            </div>
            <div className="mp-inset p-3">
              <span className="block text-[11px] font-semibold uppercase mp-text-3">Total paid</span>
              <span className="mp-num text-sm font-bold">{cur}{summary.groupPaid.toLocaleString()}</span>
            </div>
            <div className="mp-inset p-3">
              <span className="block text-[11px] font-semibold uppercase mp-text-3">Total pending</span>
              <span className="mp-num text-sm font-bold">{cur}{summary.groupPending.toLocaleString()}</span>
            </div>
          </div>
          <p className="mt-2 text-[11px] mp-text-3">
            Group balances are separate from individual borrow/lend records.
            {members.length > 0 && <> Equal share if split evenly: {cur}{summary.equalShare.toLocaleString()} per participating member.</>}
            {summary.hiddenCount > 0 && <> {summary.hiddenCount} expense{summary.hiddenCount === 1 ? '' : 's'} hidden (Add to history off) — totals still include {summary.hiddenCount === 1 ? 'it' : 'them'}.</>}
          </p>
          {groupShareMsg && <p className="mt-2 text-xs font-semibold text-emerald-400">{groupShareMsg}</p>}
          <div className="mt-4 flex flex-col gap-2">
            <p className="text-[11px] font-bold uppercase mp-text-3">Per person — Owed / Paid / Pending (tap a name to see only their records)</p>
            {summary.perPerson.map((r) => (
              <div key={r.id} className="flex items-center justify-between gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => setGroupMemberFilter(groupMemberFilter === r.id ? null : r.id)}
                  className={`min-w-0 flex-1 truncate rounded-lg px-2 py-2 text-left font-semibold ${groupMemberFilter === r.id ? 'bg-violet-500/15 text-violet-300' : ''}`}
                  aria-label={`Show only ${r.name}'s records`}
                >
                  {r.name}
                  <span className="block truncate font-normal mp-text-3">
                    Owed <span className="mp-num font-bold mp-text-2">{cur}{r.share.toLocaleString()}</span>
                    {' · '}Paid <span className="mp-num font-bold mp-text-2">{cur}{r.paid.toLocaleString()}</span>
                    {' · '}
                    <span className={`mp-num font-bold ${r.balance > 0.005 ? 'text-rose-400' : r.balance < -0.005 ? 'text-emerald-400' : 'mp-text-3'}`}>
                      {pendingLabel(r.balance, cur)}
                    </span>
                  </span>
                </button>
                <button type="button" onClick={() => void shareMemberRecord(r.id)} className="flex shrink-0 items-center gap-1 px-2 py-2 text-[11px] font-bold mp-brand-fg" aria-label={`Share ${r.name}'s record`}>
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
                <div key={i} className="flex items-center justify-between gap-2">
                  <p className="text-xs mp-text-2">
                    {personNameOf(s.fromId)} pays {personNameOf(s.toId)} {cur}
                    {s.amount.toLocaleString()}
                  </p>
                  {!archived && (
                    <button
                      type="button"
                      onClick={() => prefillSettlement(s.fromId, s.toId, s.amount)}
                      className="shrink-0 rounded-lg border border-zinc-800 px-2 py-1 text-[11px] font-bold mp-brand-fg"
                    >
                      Record payment
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
          {summary.paymentHistory.length > 0 && (
            <div className="mt-4 border-t border-zinc-800 pt-3">
              <p className="mb-2 text-[11px] font-bold uppercase mp-text-3">Payment history</p>
              {summary.paymentHistory.map((h) => (
                <div key={h.id} className="flex items-center justify-between gap-2 py-0.5">
                  <p className="text-xs mp-text-2">
                    {fmtDate(h.date)} — {h.kind === 'payment'
                      ? <>{personNameOf(h.personId)} paid {cur}{h.amount.toLocaleString()} to the group pot{h.method ? ` (${h.method})` : ''}</>
                      : <>{personNameOf(h.personId)} paid {personNameOf(h.toPersonId)} {cur}{h.amount.toLocaleString()}</>}
                    {h.notes ? ` (${h.notes})` : ''}
                  </p>
                  {!archived && (
                    <span className="flex shrink-0 gap-2">
                      {h.kind === 'payment' && (
                        <button type="button" onClick={() => startEditPayment(h)} className="text-[11px] font-bold mp-text-2" aria-label="Edit payment">
                          Edit
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          if (h.kind === 'payment') setConfirmDeletePaymentId(h.id);
                          else setConfirmDeleteSettlementId(h.id);
                        }}
                        className="text-[11px] font-bold text-rose-400"
                        aria-label="Delete recorded payment"
                      >
                        Delete
                      </button>
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {!archived && (
        <div className="mp-card p-5">
          <h3 className="mb-1 text-sm font-bold">{editingPaymentId ? 'Edit payment' : 'Record payment'}</h3>
          <p className="mb-3 text-[11px] mp-text-3">
            Payment at month-end or every 15 days. It lowers only that person&apos;s pending amount — it is not a daily record, and it never moves a wallet.
          </p>
          <form onSubmit={submitPayment} className="flex flex-col gap-3">
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="mb-1 block text-xs font-semibold mp-text-2">Who paid</label>
                <select value={settlementFrom} onChange={(e) => setSettlementFrom(e.target.value)} className={FIELD}>
                  <option value="">Select…</option>
                  {members.map((m) => (
                    <option key={m.id} value={m.id}>{m.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold mp-text-2">Paid to</label>
                <select value={paymentPaidTo} onChange={(e) => setPaymentPaidTo(e.target.value)} className={FIELD} disabled={editingPaymentId !== null}>
                  <option value="pot">Group pot (no one in particular)</option>
                  {members.map((m) => (
                    <option key={m.id} value={m.id}>{m.name}</option>
                  ))}
                </select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="mb-1 block text-xs font-semibold mp-text-2">Amount ({cur})</label>
                <input type="text" inputMode="decimal" enterKeyHint="done" value={settlementAmount} onChange={(e) => setSettlementAmount(e.target.value)} onBlur={(e) => { const v = parseAmountInput(e.target.value); if (v !== null) setSettlementAmount(formatAmountInput(v)); }} placeholder="0" className={FIELD} />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold mp-text-2">Date</label>
                <input type="date" value={paymentDate} onChange={(e) => setPaymentDate(e.target.value)} className={FIELD} />
              </div>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold mp-text-2">How paid (optional)</label>
              <select value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)} className={FIELD}>
                <option value="">Not set</option>
                <option value="Cash">Cash</option>
                <option value="Online">Online / bank transfer</option>
                <option value="Card">Card</option>
                <option value="Other">Other</option>
              </select>
            </div>
            <input autoCapitalize="sentences" spellCheck={true} inputMode="text" enterKeyHint="next" value={settlementNotes} onChange={(e) => setSettlementNotes(e.target.value)} placeholder="Note (optional)" className={FIELD} />
            {settlementMsg && <p className={`text-xs font-semibold ${paymentMsgTone === 'success' ? 'text-emerald-400' : 'text-rose-400'}`}>{settlementMsg}</p>}
            <div className="flex gap-2">
              <button type="submit" className="mp-brand-bg flex-1 rounded-xl py-3 text-sm font-bold" style={{ color: 'var(--brand-ink)' }}>
                {editingPaymentId ? 'Save payment changes' : 'Record payment'}
              </button>
              {editingPaymentId && (
                <button type="button" onClick={resetPaymentForm} className="rounded-xl border border-zinc-800 px-4 text-xs font-semibold">
                  Cancel
                </button>
              )}
            </div>
          </form>
          <ConfirmDialog
            open={confirmDeleteSettlementId !== null}
            title="Delete this recorded payment?"
            message="The balance will go back to how it was before this payment was recorded."
            confirmLabel="Delete payment"
            onConfirm={() => {
              if (confirmDeleteSettlementId) deleteGroupSettlement(activeGroup.id, confirmDeleteSettlementId);
              setConfirmDeleteSettlementId(null);
            }}
            onCancel={() => setConfirmDeleteSettlementId(null)}
          />
          <ConfirmDialog
            open={confirmDeletePaymentId !== null}
            title="Delete this payment?"
            message="The person's pending amount will go back up by this payment. Totals will be recomputed."
            confirmLabel="Delete payment"
            onConfirm={() => {
              if (confirmDeletePaymentId) deleteGroupPayment(activeGroup.id, confirmDeletePaymentId);
              setConfirmDeletePaymentId(null);
            }}
            onCancel={() => setConfirmDeletePaymentId(null)}
          />
        </div>
        )}

        {dailyTotals.length > 0 && (
          <div className="mp-card p-5">
            <h3 className="mb-1 text-sm font-bold">Daily records</h3>
            <p className="mb-3 text-[11px] mp-text-3">Per-day totals: who was present, each person&apos;s share, and the running total. Nobody pays at record time — payment is recorded separately, above.</p>
            <div className="flex flex-col gap-2">
              {dailyTotals.map((d) => (
                <div key={d.date} className="mp-inset p-3">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-bold">{fmtDate(new Date(`${d.date}T12:00:00`).toISOString())}</span>
                    <span className="mp-num font-bold">{cur}{d.total.toLocaleString()}</span>
                  </div>
                  {d.descriptions.length > 0 && (
                    <p className="mt-1 text-[11px] mp-text-2">{d.descriptions.join(' · ')}</p>
                  )}
                  <p className="mt-1 text-[11px] mp-text-2">
                    Present: {d.presentIds.map((id) => personNameOf(id)).join(', ') || '—'}
                  </p>
                  <p className="mt-1 text-[11px] mp-text-2">
                    {d.perPerson.map((pp) => `${personNameOf(pp.id)}: owes ${cur}${pp.share.toLocaleString()}`).join(' · ')}
                  </p>
                  <p className="mt-1 text-[11px] mp-text-3">
                    Running total: {cur}{d.runningTotal.toLocaleString()} · {d.count} record{d.count === 1 ? '' : 's'}
                  </p>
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
            <button
              type="button"
              onClick={() => {
                setRenameName(activeGroup.name);
                setIsRenaming(!isRenaming);
              }}
              className="flex items-center gap-1 text-[11px] font-bold mp-brand-fg"
            >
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
                {!m.removed && !archived && (
                  <button
                    type="button"
                    onClick={() => {
                      const res = removeGroupMember(activeGroup.id, m.id);
                      if (!res.ok) {
                        setGroupError(res.message);
                      } else {
                        setGroupError('');
                        // D8: prune the open expense form so the removed
                        // member cannot be typed into afterwards.
                        const remaining = activeGroup.memberIds.filter((id) => id !== m.id);
                        setExpIncluded((prev) => {
                          const next = new Set(prev);
                          next.delete(m.id);
                          return next;
                        });
                        setExpSplits((prev) => syncExpenseSplits(remaining, prev));
                      }
                    }}
                    className="text-[11px] font-bold text-rose-400"
                  >
                    Remove
                  </button>
                )}
              </div>
            ))}
          </div>
          {!archived && (
          <div className="mt-3 flex flex-col gap-2">
            <PersonPicker
              value={null}
              label="Add a member"
              placeholder="Pick a person…"
              onChange={(id, person) => {
                if (!id || !person) return;
                const res = addGroupMember(activeGroup.id, person.name, id);
                setGroupError(res.ok ? '' : res.message);
                if (res.ok) {
                  // P0-0(a): the new member is synced into the open
                  // form immediately, editable without reopening.
                  setExpIncluded((prev) => new Set(prev).add(id));
                  setExpSplits((prev) => syncExpenseSplits([...prev.map((sp) => sp.personId), id], prev));
                }
              }}
            />
            <p className="text-[11px] mp-text-3">Pick an existing person, or choose “Add New Person” to create one on the spot.</p>
          </div>
          )}
          <p className="mt-2 text-[11px] mp-text-3">Members are borrow/lend persons too, but group balances never change their individual nets.</p>
        </div>

        <div className="mp-card p-5">
          <h3 className="mb-3 text-sm font-bold">{editingExpenseId ? 'Edit expense' : 'Add a daily record'}</h3>
          {archived && !editingExpenseId && (
            <p className="text-xs mp-text-3">This group is archived — daily records cannot be added or changed here. Start a new month below for new records.</p>
          )}
          {!editingExpenseId && !archived && (
          <form onSubmit={submitDailyRecord} className="flex flex-col gap-3">
            <p className="text-[11px] mp-text-3">One day&apos;s food. Nobody pays now — each present member&apos;s owed amount grows, and payment is recorded later.</p>
            <div>
              <label className="mb-1 block text-xs font-semibold mp-text-2">Meal / item</label>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Meal">
                {(['Breakfast', 'Lunch', 'Dinner', 'Other'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setDailyMeal(m)}
                    className={`mp-tap rounded-full px-4 py-2.5 text-xs font-bold ${dailyMeal === m ? 'mp-brand-bg' : 'border border-zinc-800 mp-text-3'}`}
                    style={dailyMeal === m ? { color: 'var(--brand-ink)' } : undefined}
                  >
                    {m}
                  </button>
                ))}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="mb-1 block text-xs font-semibold mp-text-2">Date</label>
                <input type="date" value={dailyDate} onChange={(e) => setDailyDate(e.target.value)} className={FIELD} />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold mp-text-2">What was it? (optional)</label>
                <input autoCapitalize="sentences" spellCheck={true} inputMode="text" enterKeyHint="next" value={dailyDesc} onChange={(e) => setDailyDesc(e.target.value)} className={FIELD} placeholder="e.g. Daal, roti" />
              </div>
            </div>
            <div>
              <div className="mb-1 flex items-center justify-between">
                <label className="text-xs font-semibold mp-text-2">Who was present today? ({dailyPresent.size} present)</label>
                <button type="button" onClick={() => setDailyPresent(new Set(members.map((m) => m.id)))} className="text-[11px] font-bold mp-brand-fg">Tick all</button>
              </div>
              <div className="flex flex-col gap-1.5">
                {members.map((m) => {
                  const present = dailyPresent.has(m.id);
                  return (
                    <label key={m.id} className="flex min-h-[44px] items-center gap-3 rounded-xl border border-zinc-800 px-3 py-2 text-sm font-semibold">
                      <input
                        type="checkbox"
                        checked={present}
                        onChange={(e) => {
                          const next = new Set(dailyPresent);
                          if (e.target.checked) next.add(m.id);
                          else next.delete(m.id);
                          setDailyPresent(next);
                        }}
                        className="h-5 w-5 shrink-0 rounded"
                        aria-label={`${m.name} was present`}
                      />
                      <span className="min-w-0 truncate">{m.name}</span>
                      <span className="ml-auto shrink-0 text-[11px] font-normal mp-text-3">{present ? 'Present' : 'Absent'}</span>
                    </label>
                  );
                })}
              </div>
              <div className="mt-3 flex flex-col gap-2">
                <PersonPicker
                  value={null}
                  label="Add a person who was present"
                  placeholder="Pick a person…"
                  onChange={(id, person) => {
                    if (!id || !person) return;
                    const res = addGroupMember(activeGroup.id, person.name, id);
                    if (res.ok) setDailyPresent((prev) => new Set(prev).add(id));
                    else setDailyMsg(res.message);
                  }}
                />
                <p className="text-[11px] mp-text-3">Pick an existing person, or choose “Add New Person” to create one on the spot — they join the group and are ticked present at once.</p>
              </div>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold mp-text-2">How to split?</label>
              <div className="grid grid-cols-2 gap-2">
                <button type="button" onClick={() => setDailyMode('equal')} className={`mp-tap rounded-xl py-3 text-xs font-bold ${dailyMode === 'equal' ? 'mp-brand-bg' : 'border border-zinc-800 mp-text-3'}`} style={dailyMode === 'equal' ? { color: 'var(--brand-ink)' } : undefined}>
                  Equal — one total
                </button>
                <button type="button" onClick={() => setDailyMode('custom')} className={`mp-tap rounded-xl py-3 text-xs font-bold ${dailyMode === 'custom' ? 'mp-brand-bg' : 'border border-zinc-800 mp-text-3'}`} style={dailyMode === 'custom' ? { color: 'var(--brand-ink)' } : undefined}>
                  Different amounts
                </button>
              </div>
            </div>
            {dailyMode === 'equal' ? (
              <div>
                <label className="mb-1 block text-xs font-semibold mp-text-2">Bill total ({cur})</label>
                <input
                  enterKeyHint="done"
                  type="text"
                  inputMode="decimal"
                  value={dailyTotal}
                  onChange={(e) => setDailyTotal(e.target.value)}
                  onBlur={(e) => { const v = parseAmountInput(e.target.value); if (v !== null) setDailyTotal(formatAmountInput(v)); }}
                  className={FIELD}
                  placeholder="0"
                />
                {(() => {
                  const total = parseAmountInput(dailyTotal);
                  if (total === null || total <= 0 || dailyPresent.size === 0) return null;
                  return <p className="mt-1 text-[11px] mp-text-3">Each present member owes {cur}{round2(total / dailyPresent.size).toLocaleString()} ({dailyPresent.size} present).</p>;
                })()}
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                <p className="text-[11px] font-bold uppercase mp-text-3">Amount per present member — total adds up by itself</p>
                {members.filter((m) => dailyPresent.has(m.id)).map((m) => (
                  <div key={m.id}>
                    <label className="mb-1 block text-xs font-semibold mp-text-2">{m.name} ({cur})</label>
                    <input
                      enterKeyHint="done"
                      type="text"
                      inputMode="decimal"
                      value={dailyCustomDrafts[m.id] ?? ''}
                      onChange={(e) => setDailyCustomDrafts((prev) => ({ ...prev, [m.id]: e.target.value }))}
                      onBlur={(e) => { const v = parseAmountInput(e.target.value); setDailyCustomDrafts((prev) => ({ ...prev, [m.id]: v !== null && v > 0 ? formatAmountInput(v) : '' })); }}
                      className={FIELD}
                      placeholder="0"
                      aria-label={`${m.name} amount`}
                    />
                  </div>
                ))}
                {dailyPresent.size === 0 && <p className="text-xs mp-text-3">Tick at least one present member above.</p>}
                <p className="text-xs font-semibold mp-text-2" aria-live="polite">
                  Total: {cur}
                  {round2([...dailyPresent].reduce((s, id) => s + (parseAmountInput(dailyCustomDrafts[id] ?? '') ?? 0), 0)).toLocaleString()}
                </p>
              </div>
            )}
            <label className="flex items-center gap-2 text-xs font-semibold mp-text-2">
              <input type="checkbox" checked={dailyIncludeInHistory} onChange={(e) => setDailyIncludeInHistory(e.target.checked)} className="h-4 w-4 rounded" />
              Add to history (off hides this record from timelines — totals stay the same)
            </label>
            {dailyMsg && (
              <p className={`text-xs font-semibold ${dailyMsgTone === 'success' ? 'text-emerald-400' : 'text-rose-400'}`} role={dailyMsgTone === 'success' ? 'status' : 'alert'}>
                {dailyMsg}
              </p>
            )}
            <div className="flex gap-2">
              <button type="submit" className="mp-brand-bg flex-1 rounded-xl py-3 text-sm font-bold" style={{ color: 'var(--brand-ink)' }}>
                Save daily record
              </button>
              <button type="button" onClick={() => resetDailyForm(activeGroup)} className="rounded-xl border border-zinc-800 px-4 text-xs font-semibold">
                Reset
              </button>
            </div>
          </form>
          )}
          {editingExpenseId && (
          <form onSubmit={submitExpense} className="flex flex-col gap-3">
            <input autoCapitalize="sentences" spellCheck={true} inputMode="text" enterKeyHint="next" value={expDesc} onChange={(e) => setExpDesc(e.target.value)} className={FIELD} placeholder="Description (e.g. Mess — 15 days)" />
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="mb-1 block text-xs font-semibold mp-text-2">Split mode</label>
                <select value={expMode} onChange={(e) => onModeChange(e.target.value as 'equal' | 'daily')} className={FIELD}>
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
                {expMode === 'daily' ? (
                  <p className="rounded-xl border border-zinc-800 bg-zinc-900 px-3.5 py-3 text-sm font-bold" aria-live="polite">
                    {cur}
                    {round2(expSplits.filter((sp) => expIncluded.has(sp.personId)).reduce((acc, sp) => acc + sp.amount, 0)).toLocaleString()}
                  </p>
                ) : (
                  <input
                    enterKeyHint="done"
                    type="text"
                    inputMode="decimal"
                    value={expTotal}
                    onChange={(e) => onTotalChange(e.target.value)}
                    onBlur={(e) => {
                      const v = parseAmountInput(e.target.value);
                      if (v !== null) setExpTotal(formatAmountInput(v));
                    }}
                    className={FIELD}
                    placeholder="0"
                  />
                )}
                {expMode === 'daily' && (
                  <p className="mt-1 text-[11px] mp-text-3">Total is calculated automatically — type each person&apos;s amount below.</p>
                )}
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold mp-text-2">Paid by</label>
                <select value={expPayer} onChange={(e) => onPayerChange(e.target.value)} className={FIELD}>
                  {members.map((m) => (
                    <option key={m.id} value={m.id}>{m.name}</option>
                  ))}
                </select>
                {expPayer && userProfile.name.trim() && normalizePersonName(personNameOf(expPayer)) !== normalizePersonName(userProfile.name) && (
                  <p className="mt-1 text-[11px] text-amber-400">Another member paid — the wallet option below usually stays off.</p>
                )}
              </div>
            </div>
            <input autoCapitalize="sentences" spellCheck={true} inputMode="text" enterKeyHint="next" value={expNotes} onChange={(e) => setExpNotes(e.target.value)} className={FIELD} placeholder="Notes (optional)" />
            <div className="flex flex-col gap-2">
              <p className="text-[11px] font-bold uppercase mp-text-3">Per-person amounts {expMode === 'equal' ? '(editable before saving)' : "(each record = one person's amount)"}</p>
              <button type="button" onClick={markPayerPaidInFull} className="self-start text-[11px] font-bold mp-brand-fg">
                Mark payer as paid in full (Paid = total)
              </button>
              {members.map((m) => {
                const split = expSplits.find((sp) => sp.personId === m.id) ?? { personId: m.id, amount: 0, paid: 0 };
                const included = expIncluded.has(m.id);
                return (
                  <div key={m.id} className="flex flex-col gap-1.5 min-[420px]:grid min-[420px]:grid-cols-[auto_minmax(0,1fr)_minmax(0,1fr)] min-[420px]:items-center min-[420px]:gap-2">
                    <div className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={included}
                        onChange={(e) => toggleInclude(m.id, e.target.checked)}
                        className="h-5 w-5 shrink-0 rounded"
                        aria-label={`Include ${m.name}`}
                      />
                      <span className="min-w-0 truncate text-xs font-semibold">{m.name}</span>
                    </div>
                    <input
                      enterKeyHint="done"
                      type="text"
                      inputMode="decimal"
                      value={expAmountDrafts[m.id] ?? (split.amount > 0 ? formatAmountInput(split.amount) : '')}
                      onChange={(e) => splitField(m.id, 'amount', e.target.value)}
                      onBlur={() => splitBlur(m.id, 'amount')}
                      placeholder="Share"
                      aria-label={`${m.name} share amount`}
                      className={FIELD}
                    />
                    <input
                      enterKeyHint="done"
                      type="text"
                      inputMode="decimal"
                      value={expPaidDrafts[m.id] ?? (split.paid > 0 ? formatAmountInput(split.paid) : '')}
                      onChange={(e) => splitField(m.id, 'paid', e.target.value)}
                      onBlur={() => splitBlur(m.id, 'paid')}
                      placeholder="Paid"
                      aria-label={`${m.name} paid amount`}
                      className={FIELD}
                    />
                  </div>
                );
              })}
            </div>
            {(() => {
              const total = expMode === 'daily'
                ? round2(expSplits.filter((sp) => expIncluded.has(sp.personId)).reduce((acc, sp) => acc + sp.amount, 0))
                : parseAmountInput(expTotal);
              const warning = total !== null ? paidResidualWarning(syncExpenseSplits([...expIncluded], expSplits), total) : null;
              return warning ? <p className="text-xs font-semibold text-amber-400" role="alert">{warning}</p> : null;
            })()}
            <WalletPicker
              accounts={accounts}
              affectsWallet={expAffectsWallet}
              setAffectsWallet={setExpAffectsWallet}
              walletId={expWalletId}
              setWalletId={setExpWalletId}
              cur={cur}
              includeInHistory={expIncludeInHistory}
              setIncludeInHistory={setExpIncludeInHistory}
              walletLabel="Deduct the FULL total from the selected wallet"
            />
            {expMsg && (
              <p className={`text-xs font-semibold ${expMsgTone === 'success' ? 'text-emerald-400' : 'text-rose-400'}`} role={expMsgTone === 'success' ? 'status' : 'alert'}>
                {expMsg}
              </p>
            )}
            <div className="flex gap-2">
              <button type="submit" className="mp-brand-bg flex-1 rounded-xl py-3 text-sm font-bold" style={{ color: 'var(--brand-ink)' }}>
                {editingExpenseId ? 'Save changes' : 'Add expense'}
              </button>
              {editingExpenseId ? (
                <button type="button" onClick={() => resetExpenseForm(activeGroup)} className="rounded-xl border border-zinc-800 px-4 text-xs font-semibold">
                  Cancel
                </button>
              ) : (
                <button type="button" onClick={() => resetExpenseForm(activeGroup)} className="rounded-xl border border-zinc-800 px-4 text-xs font-semibold">
                  Reset split
                </button>
              )}
            </div>
          </form>
          )}
        </div>

        <div className="mp-card p-5">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h3 className="text-sm font-bold">Daily records &amp; expenses</h3>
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
            <>
              <p className="mb-2 text-xs mp-text-3">
                Showing {filteredGroupExpenses.length} record{filteredGroupExpenses.length === 1 ? '' : 's'} for {personNameOf(groupMemberFilter)}.
              </p>
              {(() => {
                const row = summary.perPerson.find((r) => r.id === groupMemberFilter);
                if (!row) return null;
                return (
                  <div className="mp-inset mb-3 p-3">
                    <p className="text-sm font-bold">{row.name} — so far</p>
                    <p className="mt-1 text-xs mp-text-2">
                      Owed {cur}{row.share.toLocaleString()} · Paid {cur}{row.paid.toLocaleString()} · {pendingLabel(row.balance, cur)}
                    </p>
                    <button type="button" onClick={() => setGroupMemberFilter(null)} className="mt-1 text-[11px] font-bold mp-brand-fg">Show all members</button>
                  </div>
                );
              })()}
            </>
          )}
          {filteredGroupExpenses.length === 0 ? (
            <p className="py-6 text-center text-xs mp-text-3">{activeGroup.expenses.length === 0 ? 'No daily records yet. Add the first one above.' : 'No records match this member filter.'}</p>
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
                      {fmtDate(x.date)} · {x.mode === 'equal' ? 'Equal split' : x.meal ? `${x.meal} · Daily record` : 'Daily record'}
                      {x.mode !== 'daily' && <> · paid by {personNameOf(x.payerPersonId)}</>}
                      {x.mode === 'daily' && <> · present: {expensePresentIds(x).map((id) => personNameOf(id)).join(', ')}</>}
                    </p>
                    <p className="mt-1 text-[11px] mp-text-2">
                      {x.mode === 'daily' && x.splits.every((sp) => sp.paid === 0)
                        ? x.splits.map((sp) => `${personNameOf(sp.personId)} owes ${cur}${sp.amount.toLocaleString()}`).join(' · ')
                        : x.splits.map((sp) => `${personNameOf(sp.personId)}: ${cur}${sp.amount.toLocaleString()} (paid ${cur}${sp.paid.toLocaleString()})`).join(' · ')}
                    </p>
                    {!archived && (
                    <div className="mt-2 flex gap-3">
                      <button type="button" onClick={() => startEditExpense(x.id)} className="flex items-center gap-1 text-[11px] font-bold mp-text-2">
                        <Pencil className="h-3 w-3" /> Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteExpenseId(x.id)}
                        className="flex items-center gap-1 text-[11px] font-bold text-rose-400"
                      >
                        <Trash2 className="h-3 w-3" /> Delete
                      </button>
                    </div>
                    )}
                  </div>
                  <span className="mp-num shrink-0 text-sm font-bold">{cur}{x.totalAmount.toLocaleString()}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        {!archived && (
        <div className="mp-card p-5">
          <h3 className="mb-1 text-sm font-bold">Start a new month</h3>
          <p className="mb-3 text-[11px] mp-text-3">
            Closes this group (read-only, totals frozen and kept separate) and opens a new group with the same members and a fresh ledger at zero. Archived groups stay viewable and shareable.
          </p>
          {!showNewMonth ? (
            <button
              type="button"
              onClick={() => {
                setNewMonthName(suggestNewMonthNameFor(activeGroup.id));
                setNewMonthMembers(new Set(activeGroup.memberIds));
                setNewMonthMsg('');
                setShowNewMonth(true);
              }}
              className="mp-brand-bg w-full rounded-xl py-3 text-sm font-bold"
              style={{ color: 'var(--brand-ink)' }}
            >
              Start new month / close this group
            </button>
          ) : (
            <div className="flex flex-col gap-3">
              <div>
                <label className="mb-1 block text-xs font-semibold mp-text-2">New group name</label>
                <input autoCapitalize="sentences" spellCheck={true} inputMode="text" enterKeyHint="next" value={newMonthName} onChange={(e) => setNewMonthName(e.target.value)} className={FIELD} placeholder="Group name for the new month" />
              </div>
              <div>
                <p className="mb-1 text-xs font-semibold mp-text-2">Members in the new group ({newMonthMembers.size})</p>
                <div className="flex flex-col gap-1.5">
                  {members.map((m) => (
                    <label key={m.id} className="flex min-h-[44px] items-center gap-3 rounded-xl border border-zinc-800 px-3 py-2 text-sm font-semibold">
                      <input
                        type="checkbox"
                        checked={newMonthMembers.has(m.id)}
                        onChange={(e) => {
                          const next = new Set(newMonthMembers);
                          if (e.target.checked) next.add(m.id);
                          else next.delete(m.id);
                          setNewMonthMembers(next);
                        }}
                        className="h-5 w-5 shrink-0 rounded"
                        aria-label={`Include ${m.name} in the new group`}
                      />
                      <span className="min-w-0 truncate">{m.name}</span>
                    </label>
                  ))}
                </div>
              </div>
              {newMonthMsg && <p className="text-xs font-semibold text-rose-400">{newMonthMsg}</p>}
              <div className="flex gap-2">
                <button type="button" onClick={() => setConfirmCloseGroup(true)} className="mp-brand-bg flex-1 rounded-xl py-3 text-sm font-bold" style={{ color: 'var(--brand-ink)' }}>
                  Close this group &amp; open the new one
                </button>
                <button type="button" onClick={() => setShowNewMonth(false)} className="rounded-xl border border-zinc-800 px-4 text-xs font-semibold">
                  Cancel
                </button>
              </div>
            </div>
          )}
          <ConfirmDialog
            open={confirmCloseGroup}
            title="Start a new month?"
            message={`"${activeGroup.name}" will be archived (read-only, totals frozen) and a new group "${newMonthName || '…'}" will open with a fresh ledger at zero. This cannot be undone — the old group stays viewable.`}
            confirmLabel="Start new month"
            destructive={false}
            onConfirm={() => {
              setConfirmCloseGroup(false);
              const res = closeGroupForNewMonth(activeGroup.id, { name: newMonthName, memberIds: [...newMonthMembers] });
              if (!res.ok) {
                setNewMonthMsg(res.message);
                return;
              }
              setShowNewMonth(false);
              setGroupInfo(res.message);
              setGroupMemberFilter(null);
              resetExpenseForm(activeGroup);
              resetDailyForm();
              if (res.newGroupId) setOpenGroupId(res.newGroupId);
            }}
            onCancel={() => setConfirmCloseGroup(false)}
          />
        </div>
        )}

        <button
          type="button"
          onClick={() => setConfirmDeleteGroup(true)}
          className="flex items-center justify-center gap-2 rounded-2xl border border-rose-500/30 bg-rose-500/10 py-3 text-xs font-bold uppercase tracking-wide text-rose-400"
        >
          <Trash2 className="h-4 w-4" /> Delete this group
        </button>
        <ConfirmDialog
          open={confirmDeleteExpenseId !== null}
          title="Delete this expense?"
          message="Any wallet move it made will be reversed."
          confirmLabel="Delete expense"
          onConfirm={() => {
            if (confirmDeleteExpenseId) deleteGroupExpense(activeGroup.id, confirmDeleteExpenseId);
            setConfirmDeleteExpenseId(null);
          }}
          onCancel={() => setConfirmDeleteExpenseId(null)}
        />
        <ConfirmDialog
          open={confirmDeleteGroup}
          title={`Delete group "${activeGroup.name}"?`}
          message="Its expenses and history will be removed; wallet moves will be reversed."
          confirmLabel="Delete group"
          onConfirm={() => {
            deleteGroup(activeGroup.id);
            setConfirmDeleteGroup(false);
            setOpenGroupId(null);
          }}
          onCancel={() => setConfirmDeleteGroup(false)}
        />
      </div>
    );
  }

  /* --------------------------------- list --------------------------------- */
  return (
    <div className="flex flex-col gap-5">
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
              <PersonPicker
                value={newPersonId}
                label="Person"
                onChange={(id, person) => {
                  setNewPersonId(id);
                  setPersonName(person?.name ?? '');
                }}
              />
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
                // Pre-resolve member ids so the expense form can open
                // with the just-created members even before the new
                // group lands in state (P0-0 a stale-closure fix).
                const memberIds = members.map((m) => ensurePerson(m).personId);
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
                  openExpenseForm(res.groupId, memberIds);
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
                    onClick={() => {
                      setOpenGroupId(g.id);
                      setGroupMemberFilter(null);
                      setShowDailySettlement(false);
                      setGroupError('');
                      setGroupInfo('');
                      setGroupShareMsg('');
                      setSettlementMsg('');
                      openExpenseForm(g.id);
                    }}
                    className="mp-card w-full p-4 text-left transition-transform active:scale-[0.99]"
                  >
                    <div className="flex items-center gap-3">
                      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-violet-500/10 text-sm font-bold text-violet-400">
                        {g.name.charAt(0).toUpperCase()}
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="mp-clamp-1 text-sm font-bold">{g.name}</p>
                        <p className="text-[11px] mp-text-3">
                          {g.memberIds.length} member{g.memberIds.length === 1 ? '' : 's'} · {g.expenses.length} record{g.expenses.length === 1 ? '' : 's'}
                          {g.status === 'archived' ? ' · Archived (read-only)' : ''}
                          {g.periodLabel ? ` · ${g.periodLabel}` : ''}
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
