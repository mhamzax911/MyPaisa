import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronLeft, Pencil, Plus, Share2, Trash2, Users, X } from 'lucide-react';
import { useFinancials } from '../state/FinancialContext';
import { equalSplitFirstRemainder, formatAmountInput, groupMemberBalances, optimalSettlement, parseAmountInput, round2 } from '../lib/money';
import { dailyAggregates, expensePresentIds, isGroupArchived } from '../lib/groups';
import { buildCustomPersonRecord, buildEqualDivideRecord, groupLedgerFor, paymentHistoryFor } from '../lib/groupLedger';
import { groupFullStatementText, groupPersonStatementText, pendingLabel } from '../lib/groupStatements';
import { shareText } from '../lib/share';
import { isIncludedInHistory } from '../lib/history';
import { PersonPicker } from './PersonPicker';
import { ConfirmDialog } from './ConfirmDialog';
import { useModalBack } from '../lib/modalStack';

const fmtDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const todayStr = () => new Date().toISOString().split('T')[0];
const FIELD = 'w-full min-w-0 rounded-xl border border-zinc-800 bg-zinc-900 px-3.5 py-3 outline-none focus:border-amber-500';

/**
 * Groups page (v4.4) — groups have their OWN page, like Borrow & Lend.
 *
 * First screen, in order: group list -> one group -> two big choices
 * (Equal divide / Custom) -> records + per-person totals. Everything
 * else from v4.3 (record payment, Owed / Paid / Pending detail,
 * share statements, start-new-month, member management) lives behind
 * one "More options" section on the same group screen and uses the
 * SAME context actions and ledger builders as v4.3 — only the
 * presentation moved. Stored group data and the data model are
 * unchanged.
 *
 * Hook discipline (v4.3 crash fix): every hook is declared at the top
 * of this component, before any conditional rendering. There are no
 * early returns and no hooks inside conditional blocks.
 */
export const GroupsView: React.FC = () => {
  const {
    borrowLendGroups,
    borrowLendPersons,
    userProfile,
    createGroup,
    renameGroup,
    deleteGroup,
    addGroupMember,
    removeGroupMember,
    addGroupExpense,
    deleteGroupExpense,
    groupSettlementsFor,
    recordGroupSettlement,
    deleteGroupSettlement,
    recordGroupPayment,
    updateGroupPayment,
    deleteGroupPayment,
    closeGroupForNewMonth,
    suggestNewMonthNameFor,
    requestedGroupId,
    clearRequestedGroup,
  } = useFinancials();
  const cur = userProfile.currencySymbol;

  // --- ALL state (declared before any conditional rendering) ---
  const [openGroupId, setOpenGroupId] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [createName, setCreateName] = useState('');
  const [createSelected, setCreateSelected] = useState<Set<string>>(new Set());
  const [createError, setCreateError] = useState('');
  const [groupInfo, setGroupInfo] = useState('');
  const [personFilter, setPersonFilter] = useState<string | null>(null);
  const [mode, setMode] = useState<'none' | 'equal' | 'custom'>('none');
  const [equalAmount, setEqualAmount] = useState('');
  const [equalNote, setEqualNote] = useState('');
  const [equalDate, setEqualDate] = useState(todayStr());
  const [equalSelected, setEqualSelected] = useState<Set<string>>(new Set());
  const [equalInclude, setEqualInclude] = useState(true);
  const [equalMsg, setEqualMsg] = useState('');
  const [equalTone, setEqualTone] = useState<'error' | 'success'>('error');
  const [customPersonId, setCustomPersonId] = useState<string | null>(null);
  const [customAmount, setCustomAmount] = useState('');
  const [customNote, setCustomNote] = useState('');
  const [customDate, setCustomDate] = useState(todayStr());
  const [customInclude, setCustomInclude] = useState(true);
  const [customMsg, setCustomMsg] = useState('');
  const [customTone, setCustomTone] = useState<'error' | 'success'>('error');
  const [customSavedCount, setCustomSavedCount] = useState(0);
  const [showMore, setShowMore] = useState(false);
  const [showDailySettlement, setShowDailySettlement] = useState(false);
  const [payFrom, setPayFrom] = useState('');
  const [payTo, setPayTo] = useState<string>('pot');
  const [payAmount, setPayAmount] = useState('');
  const [payDate, setPayDate] = useState(todayStr());
  const [payMethod, setPayMethod] = useState('');
  const [payNotes, setPayNotes] = useState('');
  const [payMsg, setPayMsg] = useState('');
  const [payTone, setPayTone] = useState<'error' | 'success'>('error');
  const [editingPaymentId, setEditingPaymentId] = useState<string | null>(null);
  const [confirmDeletePaymentId, setConfirmDeletePaymentId] = useState<string | null>(null);
  const [confirmDeleteSettlementId, setConfirmDeleteSettlementId] = useState<string | null>(null);
  const [confirmDeleteExpenseId, setConfirmDeleteExpenseId] = useState<string | null>(null);
  const [confirmDeleteGroup, setConfirmDeleteGroup] = useState(false);
  const [renameName, setRenameName] = useState('');
  const [isRenaming, setIsRenaming] = useState(false);
  const [groupError, setGroupError] = useState('');
  const [shareMsg, setShareMsg] = useState('');
  const [showNewMonth, setShowNewMonth] = useState(false);
  const [newMonthName, setNewMonthName] = useState('');
  const [newMonthMembers, setNewMonthMembers] = useState<Set<string>>(new Set());
  const [newMonthMsg, setNewMonthMsg] = useState('');
  const [confirmCloseGroup, setConfirmCloseGroup] = useState(false);

  // --- ALL derived values (null-guarded, no early returns) ---
  const activeGroup = useMemo(() => borrowLendGroups.find((g) => g.id === openGroupId) ?? null, [borrowLendGroups, openGroupId]);
  const personNameOf = useCallback(
    (id: string) => borrowLendPersons.find((x) => x.id === id)?.name ?? 'Removed member',
    [borrowLendPersons]
  );
  const sortedPersons = useMemo(() => [...borrowLendPersons].sort((a, b) => a.name.localeCompare(b.name)), [borrowLendPersons]);
  const members = useMemo(
    () => (activeGroup ? activeGroup.memberIds.map((id) => ({ id, name: personNameOf(id), removed: false })) : []),
    [activeGroup, personNameOf]
  );
  const removedMembers = useMemo(
    () => (activeGroup ? (activeGroup.removedMemberIds ?? []).map((id) => ({ id, name: personNameOf(id), removed: true })) : []),
    [activeGroup, personNameOf]
  );
  const summary = useMemo(() => {
    if (!activeGroup) return null;
    const ledger = groupLedgerFor(activeGroup);
    const allExpenses = activeGroup.expenses;
    const visibleExpenses = allExpenses.filter((x) => isIncludedInHistory(x));
    const perPerson = ledger.perPerson.map((r) => ({
      id: r.personId,
      name: personNameOf(r.personId),
      owed: r.owed,
      paid: r.paid,
      pending: r.pending,
      splitPaid: r.splitPaid,
      payments: r.payments,
      settlementOut: r.settlementOut,
      settlementIn: r.settlementIn,
    }));
    const participating = new Set(allExpenses.flatMap((x) => x.splits.map((s) => s.personId))).size;
    return {
      allExpenses,
      visibleExpenses,
      hiddenCount: allExpenses.length - visibleExpenses.length,
      groupTotal: ledger.groupTotal,
      groupPaid: ledger.groupPaid,
      groupPending: ledger.groupPending,
      equalShare: participating > 0 ? round2(ledger.groupTotal / participating) : 0,
      perPerson,
      settlements: groupSettlementsFor(activeGroup),
      paymentHistory: paymentHistoryFor(activeGroup),
      archived: isGroupArchived(activeGroup),
    };
    // groupSettlementsFor is a fresh context closure each render; the
    // values it reads are activeGroup + persons, both listed here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeGroup, borrowLendPersons]);
  const filteredExpenses = useMemo(() => {
    if (!summary) return [];
    if (!personFilter) return summary.visibleExpenses;
    return summary.visibleExpenses.filter((x) => x.payerPersonId === personFilter || x.splits.some((s) => s.personId === personFilter));
  }, [summary, personFilter]);
  const dailyTotals = useMemo(() => (activeGroup ? dailyAggregates(activeGroup.expenses) : []), [activeGroup]);
  const dailySettlement = useMemo(() => {
    if (!showDailySettlement || !summary) return null;
    const dailySplits = summary.allExpenses.filter((x) => x.mode === 'daily').flatMap((x) => x.splits);
    return optimalSettlement(groupMemberBalances(dailySplits));
  }, [showDailySettlement, summary]);
  const equalPreview = useMemo(() => {
    const total = parseAmountInput(equalAmount);
    const ids = members.filter((m) => equalSelected.has(m.id)).map((m) => m.id);
    if (total === null || total <= 0 || ids.length === 0) return null;
    const splits = equalSplitFirstRemainder(total, ids);
    return { total: round2(total), splits: splits.map((s) => ({ id: s.personId, name: personNameOf(s.personId), amount: s.amount })) };
  }, [equalAmount, equalSelected, members, personNameOf]);

  // --- ALL effects ---
  useEffect(() => {
    if (!requestedGroupId) return;
    if (borrowLendGroups.some((g) => g.id === requestedGroupId)) {
      setOpenGroupId(requestedGroupId);
      setPersonFilter(null);
      setMode('none');
      setShowMore(false);
    }
    clearRequestedGroup();
  }, [requestedGroupId, borrowLendGroups, clearRequestedGroup]);
  useEffect(() => {
    // Opening a group starts clean: everyone ticked in Equal divide,
    // no person filter, no open form, no stale messages.
    if (!activeGroup) return;
    setEqualSelected(new Set(activeGroup.memberIds));
    setPersonFilter(null);
    setMode('none');
    setShowMore(false);
    setShareMsg('');
    setGroupError('');
    setEqualMsg('');
    setCustomMsg('');
    setPayMsg('');
  }, [openGroupId]); // eslint-disable-line react-hooks/exhaustive-deps
  const memberKey = activeGroup ? activeGroup.memberIds.join(',') : '';
  useEffect(() => {
    // Membership changed while the form is open: new members join the
    // Equal tick list, removed members leave it. A member the user
    // deliberately unticked stays unticked (this only runs when the
    // member list itself changes, never on tick changes).
    if (!activeGroup) return;
    setEqualSelected((prev) => {
      const next = new Set(prev);
      let changed = false;
      for (const id of activeGroup.memberIds) {
        if (!next.has(id)) {
          next.add(id);
          changed = true;
        }
      }
      for (const id of [...next]) {
        if (!activeGroup.memberIds.includes(id)) {
          next.delete(id);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [memberKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const closeGroup = useCallback(() => {
    setOpenGroupId(null);
    setPersonFilter(null);
    setMode('none');
    setShowMore(false);
    setGroupError('');
    setGroupInfo('');
    setShareMsg('');
    setEqualMsg('');
    setCustomMsg('');
    setPayMsg('');
  }, []);
  useModalBack(openGroupId !== null, () => {
    closeGroup();
    return true;
  });

  // --- Handlers (plain functions, no hooks) ---
  const resetEqualForm = () => {
    setEqualAmount('');
    setEqualNote('');
    setEqualDate(todayStr());
    setEqualSelected(new Set(activeGroup?.memberIds ?? []));
    setEqualInclude(true);
    setEqualMsg('');
    setEqualTone('error');
  };
  const resetCustomForm = () => {
    setCustomPersonId(null);
    setCustomAmount('');
    setCustomNote('');
    setCustomDate(todayStr());
    setCustomInclude(true);
    setCustomMsg('');
    setCustomTone('error');
    setCustomSavedCount(0);
  };
  const resetPaymentForm = () => {
    setPayFrom('');
    setPayTo('pot');
    setPayAmount('');
    setPayNotes('');
    setPayMethod('');
    setEditingPaymentId(null);
    setPayMsg('');
    setPayTone('error');
  };

  const submitCreateGroup = (e: React.FormEvent) => {
    e.preventDefault();
    const memberNames = [...createSelected].map((id) => personNameOf(id));
    const res = createGroup(createName, memberNames);
    if (!res.ok) {
      setCreateError(res.message);
      return;
    }
    setCreateName('');
    setCreateSelected(new Set());
    setShowCreate(false);
    setCreateError('');
    setGroupInfo(res.message);
    if (res.groupId) setOpenGroupId(res.groupId);
  };

  const submitEqual = (e: React.FormEvent) => {
    e.preventDefault();
    setEqualMsg('');
    setEqualTone('error');
    if (!activeGroup) return;
    const built = buildEqualDivideRecord({
      memberIds: [...equalSelected],
      total: parseAmountInput(equalAmount) ?? 0,
      date: equalDate,
      note: equalNote,
      includeInHistory: equalInclude,
    });
    if (!built.ok) {
      setEqualMsg(built.message);
      return;
    }
    const res = addGroupExpense({
      groupId: activeGroup.id,
      description: built.expense.description,
      totalAmount: built.expense.totalAmount,
      payerPersonId: built.expense.payerPersonId,
      mode: 'daily',
      splits: built.expense.splits,
      date: equalDate,
      includeInHistory: equalInclude,
    });
    if (!res.ok) {
      setEqualMsg(res.message);
      return;
    }
    const newTotal = round2((summary?.groupTotal ?? 0) + built.expense.totalAmount);
    const each = built.expense.splits[0]?.amount ?? 0;
    resetEqualForm();
    setMode('none');
    setGroupInfo(`Saved. Each person pays ${cur}${each.toLocaleString()}. Group total is now ${cur}${newTotal.toLocaleString()}.`);
  };

  const submitCustom = (e: React.FormEvent, andAnother: boolean) => {
    e.preventDefault();
    setCustomMsg('');
    setCustomTone('error');
    if (!activeGroup) return;
    const built = buildCustomPersonRecord({
      personId: customPersonId ?? '',
      amount: parseAmountInput(customAmount) ?? 0,
      date: customDate,
      note: customNote,
      includeInHistory: customInclude,
    });
    if (!built.ok) {
      setCustomMsg(built.message);
      return;
    }
    const res = addGroupExpense({
      groupId: activeGroup.id,
      description: built.expense.description,
      totalAmount: built.expense.totalAmount,
      payerPersonId: built.expense.payerPersonId,
      mode: 'daily',
      splits: built.expense.splits,
      date: customDate,
      includeInHistory: customInclude,
    });
    if (!res.ok) {
      setCustomMsg(res.message);
      return;
    }
    const name = personNameOf(built.expense.payerPersonId);
    if (andAnother) {
      const count = customSavedCount + 1;
      setCustomSavedCount(count);
      setCustomPersonId(null);
      setCustomAmount('');
      setCustomNote('');
      setCustomMsg(`Saved ${name}'s amount (${cur}${built.expense.totalAmount.toLocaleString()}). ${count} saved so far — add another person.`);
      setCustomTone('success');
      return;
    }
    const newTotal = round2((summary?.groupTotal ?? 0) + built.expense.totalAmount);
    resetCustomForm();
    setMode('none');
    setGroupInfo(`Saved ${name}'s amount (${cur}${built.expense.totalAmount.toLocaleString()}). Group total is now ${cur}${newTotal.toLocaleString()}.`);
  };

  const submitPayment = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeGroup) return;
    const amount = parseAmountInput(payAmount);
    if (amount === null || amount <= 0) {
      setPayMsg('Enter an amount greater than zero.');
      setPayTone('error');
      return;
    }
    if (!payFrom) {
      setPayMsg('Pick who paid.');
      setPayTone('error');
      return;
    }
    if (editingPaymentId) {
      const res = updateGroupPayment(activeGroup.id, editingPaymentId, {
        personId: payFrom,
        amount,
        date: payDate,
        method: payMethod,
        notes: payNotes,
      });
      setPayMsg(res.message);
      setPayTone(res.ok ? 'success' : 'error');
      if (res.ok) resetPaymentForm();
      return;
    }
    if (payTo === 'pot') {
      const res = recordGroupPayment(activeGroup.id, {
        personId: payFrom,
        amount,
        date: payDate,
        method: payMethod,
        notes: payNotes,
        includeInHistory: true,
      });
      setPayMsg(res.message + (res.ok ? ' Payment saved.' : ''));
      setPayTone(res.ok ? 'success' : 'error');
      if (res.ok) {
        setPayAmount('');
        setPayNotes('');
        setPayMethod('');
      }
      return;
    }
    if (!payTo || payTo === payFrom) {
      setPayMsg('Paid to must be a different member, or choose the group pot.');
      setPayTone('error');
      return;
    }
    const res = recordGroupSettlement(activeGroup.id, {
      fromPersonId: payFrom,
      toPersonId: payTo,
      amount,
      date: payDate,
      notes: payNotes,
      includeInHistory: true,
    });
    setPayMsg(res.message);
    setPayTone(res.ok ? 'success' : 'error');
    if (res.ok) {
      setPayAmount('');
      setPayNotes('');
    }
  };

  const prefillSettlement = (fromId: string, toId: string, amount: number) => {
    setPayFrom(fromId);
    setPayTo(toId);
    setPayAmount(formatAmountInput(amount));
    setPayMsg('');
    setShowMore(true);
  };
  const startEditPayment = (entry: { id: string; personId: string; amount: number; date: string; method?: string; notes?: string }) => {
    setEditingPaymentId(entry.id);
    setPayFrom(entry.personId);
    setPayTo('pot');
    setPayAmount(formatAmountInput(entry.amount));
    setPayDate(entry.date.split('T')[0]);
    setPayMethod(entry.method ?? '');
    setPayNotes(entry.notes ?? '');
    setPayMsg('');
    setShowMore(true);
  };
  const shareMemberRecord = async (memberId: string) => {
    if (!activeGroup || !summary) return;
    const text = groupPersonStatementText(activeGroup, memberId, cur, personNameOf);
    const res = await shareText(`Group — ${activeGroup.name} — ${personNameOf(memberId)}`, text, `mypaisa-group-${activeGroup.name}-${personNameOf(memberId)}.txt`);
    setShareMsg(res.message);
  };
  const shareFullGroup = async () => {
    if (!activeGroup || !summary) return;
    if (activeGroup.expenses.length === 0) {
      setShareMsg('No records yet — nothing to share.');
      return;
    }
    const text = groupFullStatementText(activeGroup, cur, personNameOf);
    const res = await shareText(`Group — ${activeGroup.name}`, text, `mypaisa-group-${activeGroup.name}.txt`);
    setShareMsg(res.message);
  };

  const archived = summary?.archived ?? false;
  const sortedExpenses = [...filteredExpenses].sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
  const filteredPersonRow = personFilter && summary ? summary.perPerson.find((r) => r.id === personFilter) ?? null : null;

  // --- Group home: plain list + one big New Group button ---
  if (!activeGroup) {
    return (
      <div className="flex flex-col gap-5">
        <div className="mp-card p-5">
          <h2 className="text-lg font-bold tracking-tight">Groups</h2>
          <p className="mt-0.5 text-xs mp-text-3">Shared spending, split simply. Tap a group to open it. Group balances are separate from individual borrow/lend records.</p>
        </div>

        <button
          type="button"
          onClick={() => {
            setShowCreate(true);
            setCreateError('');
          }}
          className="mp-brand-bg flex w-full items-center justify-center gap-2 rounded-xl py-3.5 text-sm font-bold"
          style={{ color: 'var(--brand-ink)' }}
        >
          <Plus className="h-4 w-4" /> New Group
        </button>

        {showCreate && (
          <form className="mp-card flex flex-col gap-3 p-5" onSubmit={submitCreateGroup}>
            <div className="flex items-center justify-between gap-2">
              <h3 className="min-w-0 text-sm font-bold">New group</h3>
              <button type="button" onClick={() => setShowCreate(false)} className="mp-tap flex items-center justify-center rounded-full mp-text-3" aria-label="Cancel">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold mp-text-2">Group name</label>
              <input autoCapitalize="sentences" spellCheck={true} inputMode="text" enterKeyHint="next" value={createName} onChange={(e) => setCreateName(e.target.value)} placeholder="Group name (e.g. Hostel Mess)" className={FIELD} />
            </div>
            <div>
              <p className="mb-1 text-xs font-semibold mp-text-2">Members ({createSelected.size} picked — a group needs at least 2)</p>
              <div className="flex flex-col gap-1.5">
                {sortedPersons.map((p) => {
                  const picked = createSelected.has(p.id);
                  return (
                    <label key={p.id} className="flex min-h-[48px] items-center gap-3 rounded-xl border border-zinc-800 px-3 py-2 text-sm font-semibold">
                      <input
                        type="checkbox"
                        checked={picked}
                        onChange={(e) => {
                          const next = new Set(createSelected);
                          if (e.target.checked) next.add(p.id);
                          else next.delete(p.id);
                          setCreateSelected(next);
                        }}
                        className="h-5 w-5 shrink-0 rounded"
                        aria-label={`Add ${p.name} as a member`}
                      />
                      <span className="min-w-0 truncate">{p.name}</span>
                    </label>
                  );
                })}
                {sortedPersons.length === 0 && <p className="text-xs mp-text-3">No people yet — add a new person below.</p>}
              </div>
              <div className="mt-3">
                <PersonPicker
                  value={null}
                  label="Add New Person"
                  placeholder="Pick a person…"
                  onChange={(id) => {
                    if (!id) return;
                    setCreateSelected((prev) => new Set(prev).add(id));
                  }}
                />
                <p className="mt-1 text-[11px] text-zinc-500">Pick an existing person, or choose “Add New Person” to create one on the spot — they are ticked as a member at once.</p>
              </div>
            </div>
            {createError && (
              <p className="text-xs font-semibold text-rose-400" role="alert">
                {createError}
              </p>
            )}
            <button type="submit" className="mp-brand-bg rounded-xl py-3.5 text-sm font-bold" style={{ color: 'var(--brand-ink)' }}>
              Create group
            </button>
          </form>
        )}
        {groupInfo && <p className="text-xs font-semibold text-emerald-400">{groupInfo}</p>}

        {borrowLendGroups.length === 0 ? (
          <div className="mp-card px-6 py-12 text-center">
            <Users className="mx-auto mb-3 h-9 w-9 text-violet-400" />
            <p className="text-sm font-bold">No groups yet</p>
            <p className="mt-1 text-xs mp-text-3">Tap “New Group” above to create one — e.g. a 15-day hostel mess — and see who owes what.</p>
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
                    setGroupInfo('');
                    setOpenGroupId(g.id);
                  }}
                  className="mp-card w-full p-4 text-left transition-transform active:scale-[0.99]"
                >
                  <div className="flex items-center gap-3">
                    <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-violet-500/10 text-sm font-bold text-violet-400">{g.name.charAt(0).toUpperCase()}</span>
                    <div className="min-w-0 flex-1">
                      <p className="mp-clamp-1 text-sm font-bold">{g.name}</p>
                      <p className="text-[11px] mp-text-3">
                        {g.memberIds.length} member{g.memberIds.length === 1 ? '' : 's'} · {g.expenses.length} record{g.expenses.length === 1 ? '' : 's'}
                        {g.status === 'archived' ? ' · Archived (read-only)' : ''}
                        {g.periodLabel ? ` · ${g.periodLabel}` : ''}
                      </p>
                    </div>
                    <span className="mp-num shrink-0 text-right text-sm font-bold [overflow-wrap:anywhere]">
                      {cur}
                      {total.toLocaleString()}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  // --- Inside a group ---
  const group = activeGroup;
  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-center gap-2">
        <button type="button" onClick={closeGroup} className="mp-tap flex items-center justify-center rounded-full text-zinc-400" aria-label="Back to groups">
          <ChevronLeft className="h-5 w-5" />
        </button>
        <h2 className="mp-clamp-1 text-lg font-bold tracking-tight">{group.name}</h2>
        <span className="ml-auto shrink-0 rounded-full bg-violet-500/10 px-3 py-1 text-[11px] font-bold uppercase text-violet-400">{members.length} members</span>
      </div>
      {archived && (
        <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs font-semibold text-amber-300">
          Archived group — read-only. Totals are frozen and kept separate from the new month&apos;s group. You can still view and share it.
        </p>
      )}
      {group.periodLabel && <p className="text-xs mp-text-3">Period: {group.periodLabel}</p>}
      {groupInfo && (
        <p className="text-xs font-semibold text-emerald-400" role="status">
          {groupInfo}
        </p>
      )}

      {/* Two big choices — the only thing competing for attention first. */}
      {!archived && (
        <div className="grid grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={() => {
              setMode(mode === 'equal' ? 'none' : 'equal');
              setEqualMsg('');
              setCustomMsg('');
            }}
            className={`mp-tap flex min-h-[96px] flex-col items-center justify-center rounded-2xl px-3 py-5 text-center text-sm font-extrabold ${mode === 'equal' ? 'mp-brand-bg' : 'mp-card'}`}
            style={mode === 'equal' ? { color: 'var(--brand-ink)' } : undefined}
            aria-pressed={mode === 'equal'}
          >
            Equal divide
            <span className="mt-1 block text-[11px] font-medium opacity-70">One amount, split equally</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setMode(mode === 'custom' ? 'none' : 'custom');
              setEqualMsg('');
              setCustomMsg('');
            }}
            className={`mp-tap flex min-h-[96px] flex-col items-center justify-center rounded-2xl px-3 py-5 text-center text-sm font-extrabold ${mode === 'custom' ? 'mp-brand-bg' : 'mp-card'}`}
            style={mode === 'custom' ? { color: 'var(--brand-ink)' } : undefined}
            aria-pressed={mode === 'custom'}
          >
            Custom
            <span className="mt-1 block text-[11px] font-medium opacity-70">One person, their amount</span>
          </button>
        </div>
      )}

      {mode === 'equal' && !archived && (
        <form className="mp-card flex flex-col gap-3 p-5" onSubmit={submitEqual}>
          <h3 className="text-sm font-bold">Equal divide</h3>
          <p className="text-[11px] mp-text-3">Enter one amount. It is divided equally among the ticked members. Nobody pays now — each member&apos;s owed amount grows, and payment is recorded later under “More options”.</p>
          <div>
            <label className="mb-1 block text-xs font-semibold mp-text-2">Amount ({cur})</label>
            <input
              enterKeyHint="done"
              type="text"
              inputMode="decimal"
              value={equalAmount}
              onChange={(e) => setEqualAmount(e.target.value)}
              onBlur={(e) => {
                const v = parseAmountInput(e.target.value);
                if (v !== null) setEqualAmount(formatAmountInput(v));
              }}
              className={FIELD}
              placeholder="0"
              aria-label="Total amount to divide equally"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold mp-text-2">Note (optional)</label>
            <input autoCapitalize="sentences" spellCheck={true} inputMode="text" enterKeyHint="next" value={equalNote} onChange={(e) => setEqualNote(e.target.value)} className={FIELD} placeholder="e.g. Lunch, 15 days" />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold mp-text-2">Date</label>
            <input type="date" value={equalDate} onChange={(e) => setEqualDate(e.target.value)} className={FIELD} />
          </div>
          <div>
            <div className="mb-1 flex items-center justify-between gap-2">
              <label className="min-w-0 text-xs font-semibold mp-text-2">Members ({equalSelected.size} sharing)</label>
              <button type="button" onClick={() => setEqualSelected(new Set(members.map((m) => m.id)))} className="text-[11px] font-bold mp-brand-fg">
                Tick all
              </button>
            </div>
            <div className="flex flex-col gap-1.5">
              {members.map((m) => {
                const ticked = equalSelected.has(m.id);
                return (
                  <label key={m.id} className="flex min-h-[48px] items-center gap-3 rounded-xl border border-zinc-800 px-3 py-2 text-sm font-semibold">
                    <input
                      type="checkbox"
                      checked={ticked}
                      onChange={(e) => {
                        const next = new Set(equalSelected);
                        if (e.target.checked) next.add(m.id);
                        else next.delete(m.id);
                        setEqualSelected(next);
                      }}
                      className="h-5 w-5 shrink-0 rounded"
                      aria-label={`${m.name} shares this amount`}
                    />
                    <span className="min-w-0 flex-1 truncate">{m.name}</span>
                    <span className="mp-num shrink-0 text-xs mp-text-3">
                      {equalPreview ? `${cur}${(equalPreview.splits.find((s) => s.id === m.id)?.amount ?? 0).toLocaleString()}` : '—'}
                    </span>
                  </label>
                );
              })}
            </div>
            <div className="mt-3">
              <PersonPicker
                value={null}
                label="Add a member"
                placeholder="Pick a person…"
                onChange={(id, person) => {
                  if (!id || !person) return;
                  const res = addGroupMember(group.id, person.name, id);
                  if (res.ok) setEqualSelected((prev) => new Set(prev).add(id));
                  else setEqualMsg(res.message);
                }}
              />
              <p className="mt-1 text-[11px] text-zinc-500">Pick an existing person, or choose “Add New Person” — they join the group and share this amount at once.</p>
            </div>
          </div>
          {equalPreview && (
            <p className="rounded-xl border border-zinc-800 px-3 py-2 text-xs font-semibold mp-text-2" aria-live="polite">
              Each person pays {cur}
              {equalPreview.splits[0]?.amount.toLocaleString()} · Total {cur}
              {equalPreview.total.toLocaleString()} · {equalPreview.splits.length} sharing
              {equalPreview.splits.length > 0 && equalPreview.splits[0].amount !== equalPreview.splits[equalPreview.splits.length - 1].amount
                ? ' · The first member pays 1 cent more, so the shares add up exactly.'
                : ''}
            </p>
          )}
          <label className="flex items-center gap-2 text-xs font-semibold mp-text-2">
            <input type="checkbox" checked={equalInclude} onChange={(e) => setEqualInclude(e.target.checked)} className="h-4 w-4 rounded" />
            Add to history (off hides this record from timelines — totals stay the same)
          </label>
          {equalMsg && (
            <p className={`text-xs font-semibold ${equalTone === 'success' ? 'text-emerald-400' : 'text-rose-400'}`} role={equalTone === 'success' ? 'status' : 'alert'}>
              {equalMsg}
            </p>
          )}
          <div className="flex gap-2">
            <button type="submit" className="mp-brand-bg flex-1 rounded-xl py-3.5 text-sm font-bold" style={{ color: 'var(--brand-ink)' }}>
              Save record
            </button>
            <button type="button" onClick={() => { resetEqualForm(); setMode('none'); }} className="rounded-xl border border-zinc-800 px-4 text-xs font-semibold">
              Cancel
            </button>
          </div>
        </form>
      )}

      {mode === 'custom' && !archived && (
        <form
          className="mp-card flex flex-col gap-3 p-5"
          onSubmit={(e) => submitCustom(e, false)}
        >
          <h3 className="text-sm font-bold">Custom</h3>
          <p className="text-[11px] mp-text-3">One person&apos;s amount — just like a single borrow/lend entry. Save several people in a row with “Save &amp; add another”.</p>
          <PersonPicker
            value={customPersonId}
            label="Person"
            placeholder="Select a person…"
            onChange={(id, person) => {
              if (!id || !person) return;
              if (!group.memberIds.includes(id)) {
                const res = addGroupMember(group.id, person.name, id);
                if (!res.ok) {
                  setCustomMsg(res.message);
                  setCustomTone('error');
                  return;
                }
              }
              setCustomPersonId(id);
            }}
          />
          <p className="text-[11px] mp-text-3">Pick a member, or choose “Add New Person” — they join the group on the spot and can be used at once. Only group members can be picked here.</p>
          <div>
            <label className="mb-1 block text-xs font-semibold mp-text-2">That person&apos;s amount ({cur})</label>
            <input
              enterKeyHint="done"
              type="text"
              inputMode="decimal"
              value={customAmount}
              onChange={(e) => setCustomAmount(e.target.value)}
              onBlur={(e) => {
                const v = parseAmountInput(e.target.value);
                if (v !== null) setCustomAmount(formatAmountInput(v));
              }}
              className={FIELD}
              placeholder="0"
              aria-label="This person's amount"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold mp-text-2">Note (optional)</label>
            <input autoCapitalize="sentences" spellCheck={true} inputMode="text" enterKeyHint="next" value={customNote} onChange={(e) => setCustomNote(e.target.value)} className={FIELD} placeholder="e.g. Extra item" />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold mp-text-2">Date</label>
            <input type="date" value={customDate} onChange={(e) => setCustomDate(e.target.value)} className={FIELD} />
          </div>
          <label className="flex items-center gap-2 text-xs font-semibold mp-text-2">
            <input type="checkbox" checked={customInclude} onChange={(e) => setCustomInclude(e.target.checked)} className="h-4 w-4 rounded" />
            Add to history (off hides this record from timelines — totals stay the same)
          </label>
          {customMsg && (
            <p className={`text-xs font-semibold ${customTone === 'success' ? 'text-emerald-400' : 'text-rose-400'}`} role={customTone === 'success' ? 'status' : 'alert'}>
              {customMsg}
            </p>
          )}
          <div className="flex flex-col gap-2">
            <button type="submit" className="mp-brand-bg rounded-xl py-3.5 text-sm font-bold" style={{ color: 'var(--brand-ink)' }}>
              Save record
            </button>
            <button type="button" onClick={(e) => submitCustom(e as unknown as React.FormEvent, true)} className="rounded-xl border border-zinc-800 py-3.5 text-sm font-bold">
              Save &amp; add another person
            </button>
            <button type="button" onClick={() => { resetCustomForm(); setMode('none'); }} className="rounded-xl border border-zinc-800 py-3 text-xs font-semibold">
              Cancel
            </button>
          </div>
        </form>
      )}

      {/* Totals + per-person totals (below the two choices). */}
      {summary && (
        <div className="mp-card p-5">
          <span className="text-xs font-semibold uppercase tracking-wide mp-text-3">Total group spending</span>
          <p className="mp-num mt-1 text-[1.7rem] font-extrabold leading-tight [overflow-wrap:anywhere] sm:text-3xl">
            {cur}
            {summary.groupTotal.toLocaleString()}
          </p>
          <div className="mt-4 grid grid-cols-3 gap-2.5">
            <div className="mp-inset min-w-0 p-3">
              <span className="block text-[11px] font-semibold uppercase mp-text-3">Total owed</span>
              <span className="mp-num block text-sm font-bold [overflow-wrap:anywhere]">
                {cur}
                {summary.groupTotal.toLocaleString()}
              </span>
            </div>
            <div className="mp-inset min-w-0 p-3">
              <span className="block text-[11px] font-semibold uppercase mp-text-3">Total paid</span>
              <span className="mp-num block text-sm font-bold [overflow-wrap:anywhere]">
                {cur}
                {summary.groupPaid.toLocaleString()}
              </span>
            </div>
            <div className="mp-inset min-w-0 p-3">
              <span className="block text-[11px] font-semibold uppercase mp-text-3">Total pending</span>
              <span className="mp-num block text-sm font-bold [overflow-wrap:anywhere]">
                {cur}
                {summary.groupPending.toLocaleString()}
              </span>
            </div>
          </div>
          <p className="mt-2 text-[11px] mp-text-3">
            Equal share if split evenly: {cur}
            {summary.equalShare.toLocaleString()} per member who took part.
            {summary.hiddenCount > 0 && (
              <>
                {' '}
                {summary.hiddenCount} record{summary.hiddenCount === 1 ? '' : 's'} hidden (Add to history off) — totals still include {summary.hiddenCount === 1 ? 'it' : 'them'}.
              </>
            )}
          </p>
          <div className="mt-4 flex flex-col gap-2">
            <p className="text-[11px] font-bold uppercase mp-text-3">Each person — Owed / Paid / Pending (tap a name to see only their records)</p>
            {summary.perPerson.map((r) => (
              <div key={r.id} className="flex items-center justify-between gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => setPersonFilter(personFilter === r.id ? null : r.id)}
                  className={`min-w-0 flex-1 truncate rounded-lg px-2 py-2 text-left font-semibold ${personFilter === r.id ? 'bg-violet-500/15 text-violet-300' : ''}`}
                  aria-label={`Show only ${r.name}'s records`}
                >
                  {r.name}
                  <span className="block truncate font-normal mp-text-3">
                    Owed <span className="mp-num font-bold mp-text-2">{cur}{r.owed.toLocaleString()}</span>
                    {' · '}Paid <span className="mp-num font-bold mp-text-2">{cur}{r.paid.toLocaleString()}</span>
                    {' · '}
                    <span className={`mp-num font-bold ${r.pending > 0.005 ? 'text-rose-400' : r.pending < -0.005 ? 'text-emerald-400' : 'mp-text-3'}`}>{pendingLabel(r.pending, cur)}</span>
                  </span>
                </button>
                <button type="button" onClick={() => void shareMemberRecord(r.id)} className="flex min-h-[44px] shrink-0 items-center gap-1 px-2 py-2 text-[11px] font-bold mp-brand-fg" aria-label={`Share ${r.name}'s record`}>
                  <Share2 className="h-3 w-3" /> Share
                </button>
              </div>
            ))}
            {summary.perPerson.length === 0 && <p className="text-xs mp-text-3">No records yet — totals will appear here after the first save.</p>}
          </div>
        </div>
      )}

      {/* Records list. */}
      <div className="mp-card p-5">
        <h3 className="mb-3 text-sm font-bold">Records</h3>
        <div className="mb-3 flex flex-wrap gap-1.5" role="group" aria-label="Filter records by member">
          <button
            type="button"
            onClick={() => setPersonFilter(null)}
            className={`rounded-full px-3 py-1.5 text-[11px] font-bold ${personFilter === null ? 'mp-brand-bg' : 'border border-zinc-800 mp-text-3'}`}
            style={personFilter === null ? { color: 'var(--brand-ink)' } : undefined}
          >
            All members
          </button>
          {[...members, ...removedMembers].map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => setPersonFilter(personFilter === m.id ? null : m.id)}
              className={`max-w-[160px] truncate rounded-full px-3 py-1.5 text-[11px] font-bold ${personFilter === m.id ? 'mp-brand-bg' : 'border border-zinc-800 mp-text-3'}`}
              style={personFilter === m.id ? { color: 'var(--brand-ink)' } : undefined}
            >
              {m.name}
            </button>
          ))}
        </div>
        {filteredPersonRow && (
          <div className="mp-inset mb-3 p-3">
            <p className="text-sm font-bold">{filteredPersonRow.name} — so far</p>
            <p className="mt-1 text-xs mp-text-2">
              Owed {cur}
              {filteredPersonRow.owed.toLocaleString()} · Paid {cur}
              {filteredPersonRow.paid.toLocaleString()} · {pendingLabel(filteredPersonRow.pending, cur)}
            </p>
            <p className="mt-1 text-xs mp-text-2">
              Showing {sortedExpenses.length} record{sortedExpenses.length === 1 ? '' : 's'} for {filteredPersonRow.name}.
            </p>
            <button type="button" onClick={() => setPersonFilter(null)} className="mt-1 text-[11px] font-bold mp-brand-fg">
              Show all members
            </button>
          </div>
        )}
        {sortedExpenses.length === 0 ? (
          <p className="py-6 text-center text-xs mp-text-3">
            {group.expenses.length === 0
              ? 'No records yet. Tap “Equal divide” or “Custom” above to add the first one.'
              : 'No records match this member filter.'}
          </p>
        ) : (
          <div className="flex flex-col gap-3">
            {sortedExpenses.map((x) => (
              <div key={x.id} className="mp-inset flex gap-3 p-3.5">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-bold">{x.description}</p>
                  <p className="text-[11px] mp-text-3">
                    {fmtDate(x.date)} · {x.mode === 'equal' ? 'Equal split' : x.meal ? `${x.meal} · Daily record` : 'Daily record'}
                    {x.mode !== 'daily' && <> · paid by {personNameOf(x.payerPersonId)}</>}
                    {x.mode === 'daily' && <> · split among: {expensePresentIds(x).map((id) => personNameOf(id)).join(', ')}</>}
                  </p>
                  <p className="mt-1 text-[11px] mp-text-2">
                    {x.mode === 'daily' && x.splits.every((sp) => sp.paid === 0)
                      ? x.splits.map((sp) => `${personNameOf(sp.personId)} owes ${cur}${sp.amount.toLocaleString()}`).join(' · ')
                      : x.splits.map((sp) => `${personNameOf(sp.personId)}: ${cur}${sp.amount.toLocaleString()} (paid ${cur}${sp.paid.toLocaleString()})`).join(' · ')}
                  </p>
                  {!archived && (
                    <div className="mt-2 flex gap-3">
                      <button type="button" onClick={() => setConfirmDeleteExpenseId(x.id)} className="flex items-center gap-1 text-[11px] font-bold text-rose-400">
                        <Trash2 className="h-3 w-3" /> Delete
                      </button>
                    </div>
                  )}
                </div>
                <span className="mp-num shrink-0 text-right text-sm font-bold [overflow-wrap:anywhere]">
                  {cur}
                  {x.totalAmount.toLocaleString()}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {dailyTotals.length > 0 && (
        <div className="mp-card p-5">
          <h3 className="mb-1 text-sm font-bold">Records by day</h3>
          <p className="mb-3 text-[11px] mp-text-3">Per-day totals: who was present, each person&apos;s share, and the running total. Nobody pays at record time — payment is recorded separately, under “More options”.</p>
          <div className="flex flex-col gap-2">
            {dailyTotals.map((d) => (
              <div key={d.date} className="mp-inset p-3">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="min-w-0 font-bold">{fmtDate(new Date(`${d.date}T12:00:00`).toISOString())}</span>
                  <span className="mp-num shrink-0 text-right font-bold [overflow-wrap:anywhere]">
                    {cur}
                    {d.total.toLocaleString()}
                  </span>
                </div>
                {d.descriptions.length > 0 && <p className="mt-1 text-[11px] mp-text-2">{d.descriptions.join(' · ')}</p>}
                <p className="mt-1 text-[11px] mp-text-2">Present: {d.presentIds.map((id) => personNameOf(id)).join(', ') || '—'}</p>
                <p className="mt-1 text-[11px] mp-text-2">{d.perPerson.map((pp) => `${personNameOf(pp.id)}: owes ${cur}${pp.share.toLocaleString()}`).join(' · ')}</p>
                <p className="mt-1 text-[11px] mp-text-3">
                  Running total: {cur}
                  {d.runningTotal.toLocaleString()} · {d.count} record{d.count === 1 ? '' : 's'}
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
                    {personNameOf(s.fromId)} pays {personNameOf(s.toId)} {cur}
                    {s.amount.toLocaleString()}
                  </p>
                ))
              )}
            </div>
          )}
        </div>
      )}

      {/* Secondary machinery — behind one plain section, off the first screen. */}
      <div className="mp-card p-5">
        <button type="button" onClick={() => setShowMore((v) => !v)} className="flex min-h-[44px] w-full items-center justify-between gap-2 text-left" aria-expanded={showMore}>
          <span>
            <span className="block text-sm font-bold">More options</span>
            <span className="block text-[11px] mp-text-3">Record payment · Who pays whom · Share · Members · Start a new month</span>
          </span>
          <span className="shrink-0 text-lg font-bold mp-text-3">{showMore ? '−' : '+'}</span>
        </button>
        {showMore && summary && (
          <div className="mt-4 flex flex-col gap-5">
            {summary.settlements.length > 0 && (
              <div>
                <p className="mb-2 text-[11px] font-bold uppercase mp-text-3">Who pays whom</p>
                {summary.settlements.map((s, i) => (
                  <div key={i} className="flex items-center justify-between gap-2">
                    <p className="text-xs mp-text-2">
                      {personNameOf(s.fromId)} pays {personNameOf(s.toId)} {cur}
                      {s.amount.toLocaleString()}
                    </p>
                    {!archived && (
                      <button type="button" onClick={() => prefillSettlement(s.fromId, s.toId, s.amount)} className="shrink-0 rounded-lg border border-zinc-800 px-2 py-2 text-[11px] font-bold mp-brand-fg">
                        Record payment
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
            {!archived && (
              <form onSubmit={submitPayment} className="flex flex-col gap-3">
                <h3 className="text-sm font-bold">{editingPaymentId ? 'Edit payment' : 'Record payment'}</h3>
                <p className="text-[11px] mp-text-3">Payment at month-end or every 15 days. It lowers only that person&apos;s pending amount — it is not a daily record, and it never moves a wallet.</p>
                <div>
                  <label className="mb-1 block text-xs font-semibold mp-text-2">Who paid</label>
                  <select value={payFrom} onChange={(e) => setPayFrom(e.target.value)} className={FIELD}>
                    <option value="">Select…</option>
                    {members.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold mp-text-2">Paid to</label>
                  <select value={payTo} onChange={(e) => setPayTo(e.target.value)} className={FIELD} disabled={editingPaymentId !== null}>
                    <option value="pot">Group pot (no one in particular)</option>
                    {members.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold mp-text-2">Amount ({cur})</label>
                  <input
                    type="text"
                    inputMode="decimal"
                    enterKeyHint="done"
                    value={payAmount}
                    onChange={(e) => setPayAmount(e.target.value)}
                    onBlur={(e) => {
                      const v = parseAmountInput(e.target.value);
                      if (v !== null) setPayAmount(formatAmountInput(v));
                    }}
                    placeholder="0"
                    className={FIELD}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold mp-text-2">Date</label>
                  <input type="date" value={payDate} onChange={(e) => setPayDate(e.target.value)} className={FIELD} />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold mp-text-2">How paid (optional)</label>
                  <select value={payMethod} onChange={(e) => setPayMethod(e.target.value)} className={FIELD}>
                    <option value="">Not set</option>
                    <option value="Cash">Cash</option>
                    <option value="Online">Online / bank transfer</option>
                    <option value="Card">Card</option>
                    <option value="Other">Other</option>
                  </select>
                </div>
                <input autoCapitalize="sentences" spellCheck={true} inputMode="text" enterKeyHint="next" value={payNotes} onChange={(e) => setPayNotes(e.target.value)} placeholder="Note (optional)" className={FIELD} />
                {payMsg && (
                  <p className={`text-xs font-semibold ${payTone === 'success' ? 'text-emerald-400' : 'text-rose-400'}`} role={payTone === 'success' ? 'status' : 'alert'}>
                    {payMsg}
                  </p>
                )}
                <div className="flex gap-2">
                  <button type="submit" className="mp-brand-bg flex-1 rounded-xl py-3.5 text-sm font-bold" style={{ color: 'var(--brand-ink)' }}>
                    {editingPaymentId ? 'Save payment changes' : 'Record payment'}
                  </button>
                  {editingPaymentId && (
                    <button type="button" onClick={resetPaymentForm} className="rounded-xl border border-zinc-800 px-4 text-xs font-semibold">
                      Cancel
                    </button>
                  )}
                </div>
              </form>
            )}
            {summary.paymentHistory.length > 0 && (
              <div>
                <p className="mb-2 text-[11px] font-bold uppercase mp-text-3">Payment history</p>
                {summary.paymentHistory.map((h) => (
                  <div key={h.id} className="flex items-center justify-between gap-2 py-0.5">
                    <p className="min-w-0 break-words text-xs mp-text-2">
                      {fmtDate(h.date)} —{' '}
                      {h.kind === 'payment' ? (
                        <>
                          {personNameOf(h.personId)} paid {cur}
                          {h.amount.toLocaleString()} to the group pot{h.method ? ` (${h.method})` : ''}
                        </>
                      ) : (
                        <>
                          {personNameOf(h.personId)} paid {personNameOf(h.toPersonId)} {cur}
                          {h.amount.toLocaleString()}
                        </>
                      )}
                      {h.notes ? ` (${h.notes})` : ''}
                    </p>
                    {!archived && (
                      <span className="flex shrink-0 gap-2">
                        {h.kind === 'payment' && (
                          <button type="button" onClick={() => startEditPayment(h)} className="px-1 py-2 text-[11px] font-bold mp-text-2" aria-label="Edit payment">
                            Edit
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            if (h.kind === 'payment') setConfirmDeletePaymentId(h.id);
                            else setConfirmDeleteSettlementId(h.id);
                          }}
                          className="px-1 py-2 text-[11px] font-bold text-rose-400"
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
            <div className="flex flex-col gap-2">
              <button type="button" onClick={() => void shareFullGroup()} className="flex items-center justify-center gap-1 rounded-xl border border-zinc-800 py-3 text-xs font-bold">
                <Share2 className="h-3.5 w-3.5" /> Share full group record
              </button>
              {shareMsg && <p className="text-xs font-semibold text-emerald-400">{shareMsg}</p>}
            </div>
            <div>
              <div className="mb-3 flex items-center justify-between gap-2">
                <h3 className="min-w-0 text-sm font-bold">Members</h3>
                {!archived && (
                  <button
                    type="button"
                    onClick={() => {
                      setRenameName(group.name);
                      setIsRenaming(!isRenaming);
                    }}
                    className="flex items-center gap-1 text-[11px] font-bold mp-brand-fg"
                  >
                    <Pencil className="h-3 w-3" /> Rename group
                  </button>
                )}
              </div>
              {isRenaming && (
                <form
                  className="mb-3 flex gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const res = renameGroup(group.id, renameName);
                    setGroupError(res.ok ? '' : res.message);
                    if (res.ok) setIsRenaming(false);
                  }}
                >
                  <input autoCapitalize="sentences" spellCheck={true} inputMode="text" enterKeyHint="next" value={renameName} onChange={(e) => setRenameName(e.target.value)} className={FIELD} placeholder="Group name" />
                  <button type="submit" className="mp-brand-bg shrink-0 rounded-xl px-4 text-xs font-bold" style={{ color: 'var(--brand-ink)' }}>
                    Save
                  </button>
                </form>
              )}
              {groupError && (
                <p className="mb-2 text-xs font-semibold text-rose-400" role="alert">
                  {groupError}
                </p>
              )}
              <div className="flex flex-col gap-2">
                {[...members, ...removedMembers].map((m) => (
                  <div key={m.id} className="flex items-center justify-between gap-2 text-sm">
                    <span className={`min-w-0 truncate ${m.removed ? 'mp-text-3 line-through' : 'font-semibold'}`}>
                      {m.name}
                      {m.removed ? ' (removed)' : ''}
                    </span>
                    {!m.removed && !archived && (
                      <button
                        type="button"
                        onClick={() => {
                          const res = removeGroupMember(group.id, m.id);
                          setGroupError(res.ok ? '' : res.message);
                          if (res.ok) setEqualSelected((prev) => { const next = new Set(prev); next.delete(m.id); return next; });
                        }}
                        className="shrink-0 px-1 py-2 text-[11px] font-bold text-rose-400"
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
                      const res = addGroupMember(group.id, person.name, id);
                      setGroupError(res.ok ? '' : res.message);
                      if (res.ok) setEqualSelected((prev) => new Set(prev).add(id));
                    }}
                  />
                  <p className="text-[11px] mp-text-3">Pick an existing person, or choose “Add New Person” to create one on the spot.</p>
                </div>
              )}
              <p className="mt-2 text-[11px] mp-text-3">Members are borrow/lend persons too, but group balances never change their individual nets.</p>
            </div>
            {!archived && (
              <div>
                <h3 className="mb-1 text-sm font-bold">Start a new month</h3>
                <p className="mb-3 text-[11px] mp-text-3">Closes this group (read-only, totals frozen and kept separate) and opens a new group with the same members and a fresh ledger at zero. Archived groups stay viewable and shareable.</p>
                {!showNewMonth ? (
                  <button
                    type="button"
                    onClick={() => {
                      setNewMonthName(suggestNewMonthNameFor(group.id));
                      setNewMonthMembers(new Set(group.memberIds));
                      setNewMonthMsg('');
                      setShowNewMonth(true);
                    }}
                    className="mp-brand-bg w-full rounded-xl py-3.5 text-sm font-bold"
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
                          <label key={m.id} className="flex min-h-[48px] items-center gap-3 rounded-xl border border-zinc-800 px-3 py-2 text-sm font-semibold">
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
                    {newMonthMsg && (
                      <p className="text-xs font-semibold text-rose-400" role="alert">
                        {newMonthMsg}
                      </p>
                    )}
                    <div className="flex gap-2">
                      <button type="button" onClick={() => setConfirmCloseGroup(true)} className="mp-brand-bg flex-1 rounded-xl py-3.5 text-sm font-bold" style={{ color: 'var(--brand-ink)' }}>
                        Close this group &amp; open the new one
                      </button>
                      <button type="button" onClick={() => setShowNewMonth(false)} className="rounded-xl border border-zinc-800 px-4 text-xs font-semibold">
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      <button
        type="button"
        onClick={() => setConfirmDeleteGroup(true)}
        className="flex items-center justify-center gap-2 rounded-2xl border border-rose-500/30 bg-rose-500/10 py-3 text-xs font-bold uppercase tracking-wide text-rose-400"
      >
        <Trash2 className="h-4 w-4" /> Delete this group
      </button>
      <ConfirmDialog
        open={confirmDeleteExpenseId !== null}
        title="Delete this record?"
        message="Any wallet move it made will be reversed."
        confirmLabel="Delete record"
        onConfirm={() => {
          if (confirmDeleteExpenseId) deleteGroupExpense(group.id, confirmDeleteExpenseId);
          setConfirmDeleteExpenseId(null);
        }}
        onCancel={() => setConfirmDeleteExpenseId(null)}
      />
      <ConfirmDialog
        open={confirmDeleteSettlementId !== null}
        title="Delete this recorded payment?"
        message="The balance will go back to how it was before this payment was recorded."
        confirmLabel="Delete payment"
        onConfirm={() => {
          if (confirmDeleteSettlementId) deleteGroupSettlement(group.id, confirmDeleteSettlementId);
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
          if (confirmDeletePaymentId) deleteGroupPayment(group.id, confirmDeletePaymentId);
          setConfirmDeletePaymentId(null);
        }}
        onCancel={() => setConfirmDeletePaymentId(null)}
      />
      <ConfirmDialog
        open={confirmCloseGroup}
        title="Start a new month?"
        message={`"${group.name}" will be archived (read-only, totals frozen) and a new group "${newMonthName || '…'}" will open with a fresh ledger at zero. This cannot be undone — the old group stays viewable.`}
        confirmLabel="Start new month"
        destructive={false}
        onConfirm={() => {
          setConfirmCloseGroup(false);
          const res = closeGroupForNewMonth(group.id, { name: newMonthName, memberIds: [...newMonthMembers] });
          if (!res.ok) {
            setNewMonthMsg(res.message);
            return;
          }
          setShowNewMonth(false);
          setGroupInfo(res.message);
          setPersonFilter(null);
          resetEqualForm();
          resetCustomForm();
          if (res.newGroupId) setOpenGroupId(res.newGroupId);
        }}
        onCancel={() => setConfirmCloseGroup(false)}
      />
      <ConfirmDialog
        open={confirmDeleteGroup}
        title={`Delete group "${group.name}"?`}
        message="Its records and history will be removed; wallet moves will be reversed."
        confirmLabel="Delete group"
        onConfirm={() => {
          deleteGroup(group.id);
          setConfirmDeleteGroup(false);
          setOpenGroupId(null);
        }}
        onCancel={() => setConfirmDeleteGroup(false)}
      />
    </div>
  );
};
