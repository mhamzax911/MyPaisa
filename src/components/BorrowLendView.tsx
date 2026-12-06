import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Ban,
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
import { isSettled, parseAmountInput, personNet, round2 } from '../lib/money';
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
export function PersonAllRecords({
  personId,
  personAggregateFor,
  personNameOf,
  cur,
  isDark,
  aiSummary,
  aiSource,
  aiBusy,
  onAiSummary,
  onOpenGroup,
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
  /** v4.4: group totals land on the Groups page (group detail moved out of this view). */
  onOpenGroup?: (groupId: string) => void;
}) {
  const [moduleFilter, setModuleFilter] = useState<'all' | 'entries' | 'transactions' | 'groups' | 'settlements' | 'payments'>('all');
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
            ['payments', `Group payments (${agg.groupPayments.length})`],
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
      <div className="mb-3 grid grid-cols-2 gap-2 text-xs">
        <div className="mp-inset p-3">
          <span className="block text-[11px] font-semibold uppercase mp-text-3">Records</span>
          <span className="font-bold">{agg.totalRecordCount} records</span>
          <span className="block mp-text-3">Total amount {cur}{agg.recordTotal.toLocaleString()}</span>
        </div>
        <div className="mp-inset p-3">
          <span className="block text-[11px] font-semibold uppercase mp-text-3">Borrow &amp; lend balance</span>
          <span className="font-bold">
            {Math.abs(agg.net) < 0.005 ? 'Settled' : agg.net > 0 ? `${agg.person.name} owes you ${cur}${agg.net.toLocaleString()}` : `You owe ${agg.person.name} ${cur}${Math.abs(agg.net).toLocaleString()}`}
          </span>
          <span className="block mp-text-3">Lent {cur}{agg.entryTotals.lent.toLocaleString()} · Borrowed {cur}{agg.entryTotals.borrowed.toLocaleString()} · Repaid {cur}{agg.entryTotals.repayment.toLocaleString()} · Waived {cur}{agg.entryTotals.waived.toLocaleString()}</span>
        </div>
        <div className="mp-inset p-3">
          <span className="block text-[11px] font-semibold uppercase mp-text-3">Groups — paid / pending / credit</span>
          <span className="font-bold">Paid {cur}{agg.groupTotals.paid.toLocaleString()}</span>
          <span className="block mp-text-3">
            Share {cur}{agg.groupTotals.share.toLocaleString()} · Pending {cur}{agg.groupPendingTotal.toLocaleString()}
            {agg.groupCreditTotal > 0.005 ? ` · Credit ${cur}${agg.groupCreditTotal.toLocaleString()} (paid extra)` : ''}
          </span>
        </div>
        <div className="mp-inset p-3">
          <span className="block text-[11px] font-semibold uppercase mp-text-3">Group pot payments</span>
          <span className="font-bold">{agg.paymentTotals.count} payment{agg.paymentTotals.count === 1 ? '' : 's'} · {cur}{agg.paymentTotals.paidToPot.toLocaleString()}</span>
          <span className="block mp-text-3">Settlements paid out {cur}{agg.settlementTotals.paidOut.toLocaleString()} · received {cur}{agg.settlementTotals.received.toLocaleString()}</span>
        </div>
      </div>
      {agg.perGroup.length > 0 && (
        <div className="mb-3">
          <p className="mb-1.5 text-[11px] font-bold uppercase mp-text-3">Per group</p>
          <div className="flex flex-col gap-1.5">
            {agg.perGroup.map((r) => (
              <div key={r.groupId} className="mp-inset p-3 text-xs">
                <p className="font-bold">
                  {r.groupName}
                  {r.archived ? ' (archived)' : ''}
                  {r.isRemovedMember ? ' · removed member' : ''}
                </p>
                <p className="mt-0.5 mp-text-2">
                  Share {cur}{r.share.toLocaleString()} · Paid {cur}{r.paid.toLocaleString()} ·{' '}
                  {Math.abs(r.pending) < 0.005 ? 'Settled' : r.pending > 0 ? `Pending ${cur}${r.pending.toLocaleString()}` : `Credit ${cur}${r.credit.toLocaleString()} (paid extra)`}
                  {' · '}{r.expenseCount} record{r.expenseCount === 1 ? '' : 's'}
                  {r.paymentTotal > 0 ? ` · Pot payments ${cur}${r.paymentTotal.toLocaleString()}` : ''}
                </p>
              </div>
            ))}
          </div>
        </div>
      )}
      <p className="mb-2 text-[11px] font-bold uppercase mp-text-3">All records — newest first (when · where · how · amount)</p>
      <div className="flex flex-col gap-2 text-xs">
        {agg.timeline
          .filter((r) => {
            if (moduleFilter === 'all') return true;
            if (moduleFilter === 'entries') return r.whereKind === 'entry';
            if (moduleFilter === 'transactions') return r.whereKind === 'transaction';
            if (moduleFilter === 'groups') return r.whereKind === 'group';
            if (moduleFilter === 'settlements') return r.whereKind === 'settlement';
            return r.whereKind === 'payment';
          })
          .map((r) => (
            <div key={`${r.whereKind}-${r.id}`} className="flex items-start justify-between gap-3">
              <p className="min-w-0 break-words mp-text-2">
                {fmtDate(r.date)} · {r.where} · {r.how}
                {r.detail ? ` — ${r.detail}` : ''}
                {r.hidden ? ' · Hidden from History' : ''}
              </p>
              <span className="mp-num shrink-0 text-right font-bold [overflow-wrap:anywhere]">
                {cur}
                {r.amount.toLocaleString()}
              </span>
            </div>
          ))}
        {agg.totalRecordCount === 0 && <p className="mp-text-3">No records for this person yet.</p>}
        {show('entries') && agg.entries.length > 0 && (
          <p className="mp-text-3">
            {agg.entries.filter((e) => !isIncludedInHistory(e)).length > 0
              ? `${agg.entries.filter((e) => !isIncludedInHistory(e)).length} borrow/lend record(s) are hidden from History (Add to history off) — the balance above still includes them.`
              : ''}
          </p>
        )}
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" onClick={() => void doExport('text')} className="rounded-xl border border-zinc-800 px-3 py-2 text-[11px] font-bold">
          Share statement (text)
        </button>
        {onOpenGroup && agg.groupRecords.length > 0 && (
          <button
            type="button"
            onClick={() => onOpenGroup(agg.groupRecords[0].group.id)}
            className="rounded-xl border border-violet-500/40 bg-violet-500/10 px-3 py-2 text-[11px] font-bold text-violet-300"
          >
            Open in Groups ({agg.groupTotals.groupCount} group{agg.groupTotals.groupCount === 1 ? '' : 's'})
          </button>
        )}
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
    accounts,
    totalLent,
    totalBorrowed,
    borrowLendNet,
    addPersonEntry,
    updatePersonEntry,
    deletePersonEntry,
    updateBorrowLendPerson,
    deleteBorrowLendPerson: deletePersonWithGroups,
    setActiveTab,
    openGroupDetail,
    personAggregateFor,
    requestPersonAiSummary,
    requestedPersonId,
    clearRequestedPerson,
    isDark,
    userProfile,
  } = useFinancials();

  const cur = userProfile.currencySymbol;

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
    setOpenPersonId(requestedPersonId);
    clearRequestedPerson();
  }, [requestedPersonId, clearRequestedPerson]);

  const activePerson = useMemo(
    () => borrowLendPersons.find((p) => p.id === openPersonId) ?? null,
    [borrowLendPersons, openPersonId]
  );

  const personNameOf = (id: string) => {
    const p = borrowLendPersons.find((x) => x.id === id);
    return p ? p.name : 'Removed member';
  };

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

  // v4.1 back-stack gap fix: the person/group detail screens are
  // in-view drill-downs (not modals), so hardware Back previously
  // skipped them and popped the whole tab. Registering them here —
  // the same handler-stack idea as the reference useBackButton, via
  // the base's own modalStack — makes Back close the detail first
  // and only then go back a tab. Never forces the Dashboard.
  const detailOpen = openPersonId !== null;
  useModalBack(detailOpen, () => {
    if (openPersonId !== null) {
      setOpenPersonId(null);
      closeAction();
      setSelectedEntries(new Set());
      setShareMsg('');
      setPersonAiSummary(null);
      setPersonAiSource(null);
    }
    return true;
  });

  /* ------------------------------ person detail --------------------------- */
  if (activePerson) {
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
          onOpenGroup={(groupId) => openGroupDetail(groupId)}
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
        <button
          type="button"
          onClick={() => setActiveTab('groups')}
          className="mt-5 flex w-full items-center justify-center gap-2 rounded-xl border border-violet-500/40 bg-violet-500/10 py-3 text-sm font-bold text-violet-300"
        >
          <Users className="h-4 w-4" /> Groups — shared spending, split simply
        </button>
      </div>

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

    </div>
  );
};
