/**
 * Global unique Person registry (v4.2) — pure helpers, no DOM/storage.
 *
 * ONE registry: borrow/lend persons ARE the registry. Every module
 * (borrow/lend, groups, transactions, history) refers to persons by the
 * same stable id, deduped by normalised name (trim + casefold + collapse
 * internal whitespace). Renaming a person updates every linked display
 * because displays resolve the name from the registry at render time.
 *
 * Tested by scripts/verify-v42-persons.ts.
 */
import type {
  BorrowLendGroup,
  BorrowLendPerson,
  BorrowLendPersonEntry,
  GroupExpense,
  GroupPayment,
  Transaction,
} from '../types';
import { normalizePersonName, personNet, round2 } from './money';
import { isIncludedInHistory, transactionMatchesPerson } from './history';
import { groupLedgerFor } from './groupLedger';
import { uid } from './id';

export { normalizePersonName };

/** Find a person by normalised name, or null. */
export function findPersonByName(persons: readonly BorrowLendPerson[], name: string): BorrowLendPerson | null {
  const key = normalizePersonName(name);
  if (!key) return null;
  return persons.find((p) => normalizePersonName(p.name) === key) ?? null;
}

/**
 * Merge duplicate persons (same normalised name) into one record per
 * name, keeping ALL linked records: entries are concatenated (date
 * order), ids are re-pointed in groups/transactions, and no record is
 * dropped. Returns the merged person list plus a re-pointing map
 * (dropped id → surviving id) for callers to apply to groups and
 * transactions. The surviving record is the earliest-created one; its
 * display name is the earliest-created spelling.
 */
export function mergeDuplicatePersons(persons: readonly BorrowLendPerson[]): {
  persons: BorrowLendPerson[];
  repoint: Map<string, string>;
  mergedCount: number;
} {
  const byKey = new Map<string, BorrowLendPerson>();
  const repoint = new Map<string, string>();
  let mergedCount = 0;
  const ordered = [...persons].sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
  );
  for (const p of ordered) {
    const key = normalizePersonName(p.name);
    if (!key) continue;
    const survivor = byKey.get(key);
    if (!survivor) {
      byKey.set(key, { ...p, entries: [...p.entries] });
      continue;
    }
    mergedCount++;
    repoint.set(p.id, survivor.id);
    survivor.entries = [...survivor.entries, ...p.entries].sort(
      (a, b) => new Date(a.date).getTime() - new Date(b.date).getTime()
    );
    if (!survivor.phone && p.phone) survivor.phone = p.phone;
    if (p.notes && survivor.notes !== p.notes) {
      survivor.notes = survivor.notes ? `${survivor.notes}\n${p.notes}` : p.notes;
    }
  }
  // Persons with blank names (should not exist) are kept as-is, unmerged.
  const blank = persons.filter((p) => !normalizePersonName(p.name));
  return { persons: [...byKey.values(), ...blank], repoint, mergedCount };
}

/** Re-point person ids in groups + transactions after a registry merge. */
export function repointPersonIds(
  groups: readonly BorrowLendGroup[],
  transactions: readonly Transaction[],
  repoint: Map<string, string>
): { groups: BorrowLendGroup[]; transactions: Transaction[] } {
  if (repoint.size === 0) return { groups: [...groups], transactions: [...transactions] };
  const map = (id: string) => repoint.get(id) ?? id;
  const nextGroups = groups.map((g) => ({
    ...g,
    memberIds: [...new Set(g.memberIds.map(map))],
    removedMemberIds: g.removedMemberIds ? [...new Set(g.removedMemberIds.map(map))] : g.removedMemberIds,
    expenses: g.expenses.map((x) => ({
      ...x,
      payerPersonId: map(x.payerPersonId),
      presentMemberIds: x.presentMemberIds ? [...new Set(x.presentMemberIds.map(map))] : x.presentMemberIds,
      splits: x.splits.map((s) => ({ ...s, personId: map(s.personId) })),
    })),
    settlements: g.settlements?.map((s) => ({ ...s, fromPersonId: map(s.fromPersonId), toPersonId: map(s.toPersonId) })),
    payments: g.payments?.map((p) => ({ ...p, personId: map(p.personId) })),
  }));
  const nextTx = transactions.map((t) => ({
    ...t,
    relatedId: t.relatedId ? map(t.relatedId) : t.relatedId,
    personId: t.personId ? map(t.personId) : t.personId,
  }));
  return { groups: nextGroups, transactions: nextTx };
}

/** Create-or-select: returns the existing person for a duplicate normalised name, otherwise a new person record. Pure (caller persists it). */
export function createOrSelectPerson(
  persons: readonly BorrowLendPerson[],
  name: string,
  phone?: string
): { person: BorrowLendPerson; created: boolean } {
  const existing = findPersonByName(persons, name);
  if (existing) return { person: existing, created: false };
  const person: BorrowLendPerson = {
    id: uid('person'),
    name: name.trim().replace(/\s+/g, ' '),
    phone: phone?.trim() || undefined,
    createdAt: new Date().toISOString(),
    entries: [],
  };
  return { person, created: true };
}

/** Name to show for a person id: the registry name, or the standing
 * "Removed member" label when the registry entry is gone (v4.5 Persons
 * page delete keeps group/transaction records under this label). */
export function resolvePersonName(persons: readonly BorrowLendPerson[], id: string): string {
  return persons.find((p) => p.id === id)?.name ?? 'Removed member';
}

export interface PersonAggregate {
  person: BorrowLendPerson;
  /** Signed person net (lent +, borrowed −, repayments toward zero). */
  net: number;
  entries: BorrowLendPersonEntry[];
  entryCounts: { lent: number; borrowed: number; repayment: number; waived: number };
  entryTotals: { lent: number; borrowed: number; repayment: number; waived: number };
  /** Personal transactions linked by personId / relatedId / linked ids (all, including history-hidden). */
  transactions: Transaction[];
  transactionTotals: { income: number; expense: number; count: number };
  /** Group expenses the person participates in (payer or split), plus their share/paid in each. */
  groupRecords: { group: BorrowLendGroup; expense: GroupExpense; share: number; paid: number; isPayer: boolean }[];
  groupTotals: { share: number; paid: number; balance: number; expenseCount: number; groupCount: number };
  settlements: { group: BorrowLendGroup; fromPersonId: string; toPersonId: string; amount: number; date: string }[];
  settlementTotals: { paidOut: number; received: number };
  /** v4.3 pot payments made by this person (paid into a group pot). */
  groupPayments: { group: BorrowLendGroup; payment: GroupPayment }[];
  paymentTotals: { paidToPot: number; count: number };
  /** One row per group the person belongs to / appears in, from that
   * group's own ledger (the same numbers the Groups page shows). */
  perGroup: {
    groupId: string;
    groupName: string;
    archived: boolean;
    isMember: boolean;
    isRemovedMember: boolean;
    share: number;
    paid: number;
    pending: number;
    /** Paid extra: the magnitude of a negative pending balance. Never a bare negative number on screen. */
    credit: number;
    expenseCount: number;
    paymentTotal: number;
    settlementOut: number;
    settlementIn: number;
  }[];
  /** Group pending still owed (positive balances only) and group credit (paid extra), across all groups. */
  groupPendingTotal: number;
  groupCreditTotal: number;
  /** Every record for this person, newest first: when / where / how / amount, one row per record, counted once per module. */
  timeline: PersonTimelineRecord[];
  /** Sum of every timeline record's amount, counted once per module
   * (group records count their share, not the whole group total). */
  recordTotal: number;
  /** History-visible record count (what the History list would show for this person). */
  visibleHistoryCount: number;
  totalRecordCount: number;
}

/** One unified record for the person detail timeline (newest first). */
export interface PersonTimelineRecord {
  id: string;
  date: string;
  /** Where the record lives: 'Borrow & Lend', 'Personal', or the group name. */
  where: string;
  whereKind: 'entry' | 'transaction' | 'group' | 'settlement' | 'payment';
  /** How it happened, in plain words (equal share, custom amount, payment, settlement, …). */
  how: string;
  amount: number;
  /** True when this record is hidden from History (includeInHistory === false). Totals still include it. */
  hidden: boolean;
  /** The other person in a settlement, if any (resolved to a name by the UI). */
  counterpartyId?: string;
  /** Free-text detail (note / description), if any. */
  detail?: string;
}

/**
 * Every record for one person across ALL modules. Totals use ALL records
 * (hidden contract: history-off never changes totals); only
 * visibleHistoryCount is filtered. Person-entry running nets are
 * computed in date order via personNet over the replayed entries.
 */
export function aggregatePersonRecords(
  person: BorrowLendPerson,
  transactions: readonly Transaction[],
  groups: readonly BorrowLendGroup[],
  nameOf: (id: string) => string = () => 'Removed member'
): PersonAggregate {
  const net = personNet(person.entries);
  const entryCounts = { lent: 0, borrowed: 0, repayment: 0, waived: 0 };
  const entryTotals = { lent: 0, borrowed: 0, repayment: 0, waived: 0 };
  for (const e of person.entries) {
    entryCounts[e.kind]++;
    entryTotals[e.kind] = round2(entryTotals[e.kind] + e.amount);
  }
  const linkedTx = transactions.filter(
    (t) =>
      t.personId === person.id ||
      transactionMatchesPerson(t, person, groups)
  );
  const transactionTotals = { income: 0, expense: 0, count: linkedTx.length };
  for (const t of linkedTx) {
    if (t.type === 'income') transactionTotals.income = round2(transactionTotals.income + t.amount);
    if (t.type === 'expense') transactionTotals.expense = round2(transactionTotals.expense + t.amount);
  }
  const groupRecords: PersonAggregate['groupRecords'] = [];
  const settlements: PersonAggregate['settlements'] = [];
  const groupPayments: PersonAggregate['groupPayments'] = [];
  const groupIds = new Set<string>();
  for (const g of groups) {
    for (const x of g.expenses) {
      const split = x.splits.find((s) => s.personId === person.id);
      const isPayer = x.payerPersonId === person.id;
      if (!split && !isPayer) continue;
      groupIds.add(g.id);
      groupRecords.push({
        group: g,
        expense: x,
        share: split?.amount ?? 0,
        paid: split?.paid ?? 0,
        isPayer,
      });
    }
    for (const s of g.settlements ?? []) {
      if (s.fromPersonId !== person.id && s.toPersonId !== person.id) continue;
      groupIds.add(g.id);
      settlements.push({ group: g, fromPersonId: s.fromPersonId, toPersonId: s.toPersonId, amount: s.amount, date: s.date });
    }
    for (const p of g.payments ?? []) {
      if (p.personId !== person.id) continue;
      groupIds.add(g.id);
      groupPayments.push({ group: g, payment: p });
    }
    // Membership alone (no expense/settlement/payment yet) still
    // counts as belonging to the group for the per-group breakdown.
    if (g.memberIds.includes(person.id) || (g.removedMemberIds ?? []).includes(person.id)) groupIds.add(g.id);
  }
  const groupTotals = {
    share: round2(groupRecords.reduce((s, r) => s + r.share, 0)),
    paid: round2(groupRecords.reduce((s, r) => s + r.paid, 0)),
    balance: 0,
    expenseCount: groupRecords.length,
    groupCount: groupIds.size,
  };
  groupTotals.balance = round2(groupTotals.share - groupTotals.paid);
  const settlementTotals = {
    paidOut: round2(settlements.filter((s) => s.fromPersonId === person.id).reduce((s, x) => s + x.amount, 0)),
    received: round2(settlements.filter((s) => s.toPersonId === person.id).reduce((s, x) => s + x.amount, 0)),
  };
  const paymentTotals = {
    paidToPot: round2(groupPayments.reduce((s, x) => s + x.payment.amount, 0)),
    count: groupPayments.length,
  };
  // Per-group breakdown from each group's own ledger — the same
  // pending/paid numbers the Groups page shows for that group.
  const perGroup: PersonAggregate['perGroup'] = [];
  for (const g of groups) {
    if (!groupIds.has(g.id)) continue;
    const ledger = groupLedgerFor(g);
    const row = ledger.perPerson.find((r) => r.personId === person.id);
    const expenseCount = groupRecords.filter((r) => r.group.id === g.id).length;
    perGroup.push({
      groupId: g.id,
      groupName: g.name,
      archived: g.status === 'archived',
      isMember: g.memberIds.includes(person.id),
      isRemovedMember: (g.removedMemberIds ?? []).includes(person.id),
      share: row?.owed ?? 0,
      paid: row?.paid ?? 0,
      pending: row?.pending ?? 0,
      credit: Math.max(0, -(row?.pending ?? 0)),
      expenseCount,
      paymentTotal: round2(groupPayments.filter((x) => x.group.id === g.id).reduce((s, x) => s + x.payment.amount, 0)),
      settlementOut: round2(settlements.filter((s) => s.group.id === g.id && s.fromPersonId === person.id).reduce((s, x) => s + x.amount, 0)),
      settlementIn: round2(settlements.filter((s) => s.group.id === g.id && s.toPersonId === person.id).reduce((s, x) => s + x.amount, 0)),
    });
  }
  const groupPendingTotal = round2(perGroup.reduce((s, r) => s + Math.max(0, r.pending), 0));
  const groupCreditTotal = round2(perGroup.reduce((s, r) => s + r.credit, 0));
  const visibleHistoryCount = linkedTx.filter((t) => isIncludedInHistory(t)).length;
  // One timeline, newest first: every record once, with when / where /
  // how / amount. Hidden-from-History records are included (totals
  // contract) and flagged, never dropped.
  const entryHow: Record<BorrowLendPersonEntry['kind'], string> = {
    lent: 'Lent out',
    borrowed: 'Borrowed',
    repayment: 'Payment (repayment)',
    waived: 'Waived off',
  };
  const timeline: PersonTimelineRecord[] = [
    ...person.entries.map((e): PersonTimelineRecord => ({
      id: e.id,
      date: e.date,
      where: 'Borrow & Lend',
      whereKind: 'entry',
      how: entryHow[e.kind],
      amount: e.amount,
      hidden: !isIncludedInHistory(e),
      detail: e.notes,
    })),
    ...linkedTx.map((t): PersonTimelineRecord => {
      const group = t.relatedId ? groups.find((g) => g.id === t.relatedId) : undefined;
      return {
        id: t.id,
        date: t.date,
        where: group ? group.name : 'Personal',
        whereKind: 'transaction',
        how: `${t.type} · ${t.category}`,
        amount: t.amount,
        hidden: !isIncludedInHistory(t),
        detail: t.title,
      };
    }),
    ...groupRecords.map((r): PersonTimelineRecord => ({
      id: r.expense.id,
      date: r.expense.date,
      where: r.group.name,
      whereKind: 'group',
      how:
        r.expense.mode === 'daily'
          ? `Group share${r.expense.meal ? ` · ${r.expense.meal}` : ''}${r.isPayer ? ' · paid the bill' : ''}`
          : `Group share (equal split)${r.isPayer ? ' · paid the bill' : ''}`,
      amount: r.share,
      hidden: !isIncludedInHistory(r.expense),
      detail: r.expense.description,
    })),
    ...settlements.map((s, i): PersonTimelineRecord => ({
      id: `${s.group.id}-settlement-${i}`,
      date: s.date,
      where: s.group.name,
      whereKind: 'settlement',
      how:
        s.fromPersonId === person.id
          ? `Settlement paid to ${nameOf(s.toPersonId)}`
          : `Settlement received from ${nameOf(s.fromPersonId)}`,
      amount: s.amount,
      hidden: false,
      counterpartyId: s.fromPersonId === person.id ? s.toPersonId : s.fromPersonId,
    })),
    ...groupPayments.map((x): PersonTimelineRecord => ({
      id: x.payment.id,
      date: x.payment.date,
      where: x.group.name,
      whereKind: 'payment',
      how: `Payment to the group pot${x.payment.method ? ` · ${x.payment.method}` : ''}`,
      amount: x.payment.amount,
      hidden: !isIncludedInHistory(x.payment),
      detail: x.payment.notes,
    })),
  ].sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
  const recordTotal = round2(timeline.reduce((s, r) => s + r.amount, 0));
  return {
    person,
    net,
    entries: person.entries,
    entryCounts,
    entryTotals,
    transactions: linkedTx,
    transactionTotals,
    groupRecords,
    groupTotals,
    settlements,
    settlementTotals,
    groupPayments,
    paymentTotals,
    perGroup,
    groupPendingTotal,
    groupCreditTotal,
    timeline,
    recordTotal,
    visibleHistoryCount,
    totalRecordCount: person.entries.length + linkedTx.length + groupRecords.length + settlements.length + groupPayments.length,
  };
}

/** Shareable plain-text statement for one person (reuses the statement style: totals + records, no secrets). */
export function personStatementText(
  agg: PersonAggregate,
  currencySymbol: string,
  personNameOf: (id: string) => string
): string {
  const cur = currencySymbol;
  const lines: string[] = [
    `My Paisa — ${agg.person.name}`,
    `Exported ${new Date().toLocaleString()}`,
    '',
    agg.net === 0
      ? 'Person balance: Settled.'
      : agg.net > 0
      ? `Person balance: ${agg.person.name} owes you ${cur}${agg.net.toLocaleString()}.`
      : `Person balance: You owe ${agg.person.name} ${cur}${Math.abs(agg.net).toLocaleString()}.`,
    `Borrow/lend entries: ${agg.entries.length} (lent ${cur}${agg.entryTotals.lent.toLocaleString()}, borrowed ${cur}${agg.entryTotals.borrowed.toLocaleString()}, repaid ${cur}${agg.entryTotals.repayment.toLocaleString()}, waived ${cur}${agg.entryTotals.waived.toLocaleString()})`,
    `Personal records: ${agg.transactions.length} (income ${cur}${agg.transactionTotals.income.toLocaleString()}, expense ${cur}${agg.transactionTotals.expense.toLocaleString()})`,
    `Group records: ${agg.groupTotals.expenseCount} in ${agg.groupTotals.groupCount} group(s) (share ${cur}${agg.groupTotals.share.toLocaleString()}, paid ${cur}${agg.groupTotals.paid.toLocaleString()}, balance ${cur}${agg.groupTotals.balance.toLocaleString()})`,
    `Settlements: paid out ${cur}${agg.settlementTotals.paidOut.toLocaleString()}, received ${cur}${agg.settlementTotals.received.toLocaleString()}`,
    `Group payments (to the pot): ${agg.paymentTotals.count} payment(s), ${cur}${agg.paymentTotals.paidToPot.toLocaleString()}`,
    `Group pending still owed: ${cur}${agg.groupPendingTotal.toLocaleString()} · Group credit (paid extra): ${cur}${agg.groupCreditTotal.toLocaleString()}`,
    ...(agg.perGroup.length > 0
      ? [
          'Per group:',
          ...agg.perGroup.map(
            (r) =>
              `${r.groupName}${r.archived ? ' (archived)' : ''}: share ${cur}${r.share.toLocaleString()}, paid ${cur}${r.paid.toLocaleString()}, ${
                Math.abs(r.pending) < 0.005 ? 'settled' : r.pending > 0 ? `pending ${cur}${r.pending.toLocaleString()}` : `credit ${cur}${r.credit.toLocaleString()} (paid extra)`
              }`
          ),
        ]
      : []),
    '',
    'Borrow / lend entries:',
    ...(agg.entries.length > 0
      ? [...agg.entries]
          .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime())
          .map((e) => `${new Date(e.date).toLocaleDateString()} — ${e.kind}: ${cur}${e.amount.toLocaleString()}${e.notes ? ` — ${e.notes}` : ''}`)
      : ['(none)']),
    '',
    'Group records:',
    ...(agg.groupRecords.length > 0
      ? agg.groupRecords.map(
          (r) =>
            `${new Date(r.expense.date).toLocaleDateString()} — ${r.group.name} / ${r.expense.description}: share ${cur}${r.share.toLocaleString()}, paid ${cur}${r.paid.toLocaleString()}${r.isPayer ? ' (payer)' : ''}`
        )
      : ['(none)']),
    '',
    'Settlements:',
    ...(agg.settlements.length > 0
      ? agg.settlements.map(
          (s) => `${new Date(s.date).toLocaleDateString()} — ${personNameOf(s.fromPersonId)} paid ${personNameOf(s.toPersonId)} ${cur}${s.amount.toLocaleString()} (${s.group.name})`
        )
      : ['(none)']),
    '',
    'Group payments (to the pot):',
    ...(agg.groupPayments.length > 0
      ? agg.groupPayments.map(
          (x) => `${new Date(x.payment.date).toLocaleDateString()} — ${x.group.name}: ${cur}${x.payment.amount.toLocaleString()}${x.payment.method ? ` (${x.payment.method})` : ''}`
        )
      : ['(none)']),
  ];
  return lines.join('\n');
}

/** Per-person JSON/CSV export payload (secrets stripped by construction: only record fields, no profile/keys). */
export function personExportJson(agg: PersonAggregate): Record<string, unknown> {
  return {
    appName: 'My Paisa',
    exportedAt: new Date().toISOString(),
    person: { id: agg.person.id, name: agg.person.name, phone: agg.person.phone ?? null },
    net: agg.net,
    entries: agg.entries,
    transactions: agg.transactions.map((t) => ({
      id: t.id,
      title: t.title,
      amount: t.amount,
      type: t.type,
      category: t.category,
      date: t.date,
      notes: t.notes ?? null,
    })),
    groupRecords: agg.groupRecords.map((r) => ({
      group: r.group.name,
      description: r.expense.description,
      date: r.expense.date,
      share: r.share,
      paid: r.paid,
      isPayer: r.isPayer,
    })),
    settlements: agg.settlements.map((s) => ({
      group: s.group.name,
      fromPersonId: s.fromPersonId,
      toPersonId: s.toPersonId,
      amount: s.amount,
      date: s.date,
    })),
    groupPayments: agg.groupPayments.map((x) => ({
      group: x.group.name,
      amount: x.payment.amount,
      date: x.payment.date,
      method: x.payment.method ?? null,
      notes: x.payment.notes ?? null,
    })),
    perGroup: agg.perGroup,
    groupPendingTotal: agg.groupPendingTotal,
    groupCreditTotal: agg.groupCreditTotal,
  };
}

export function personExportCsv(agg: PersonAggregate, personNameOf: (id: string) => string): string {
  const esc = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
  const rows: string[][] = [['date', 'module', 'description', 'amount', 'detail']];
  for (const e of agg.entries) rows.push([new Date(e.date).toISOString().split('T')[0], 'borrow/lend', e.kind, String(e.amount), e.notes ?? '']);
  for (const t of agg.transactions) rows.push([new Date(t.date).toISOString().split('T')[0], 'transaction', t.title, String(t.amount), t.type]);
  for (const r of agg.groupRecords)
    rows.push([new Date(r.expense.date).toISOString().split('T')[0], 'group', `${r.group.name} / ${r.expense.description}`, String(r.share), `paid ${r.paid}`]);
  for (const s of agg.settlements)
    rows.push([new Date(s.date).toISOString().split('T')[0], 'settlement', `${personNameOf(s.fromPersonId)} → ${personNameOf(s.toPersonId)} (${s.group.name})`, String(s.amount), '']);
  for (const x of agg.groupPayments)
    rows.push([new Date(x.payment.date).toISOString().split('T')[0], 'group payment', `${x.group.name} / payment to the group pot`, String(x.payment.amount), x.payment.method ?? '']);
  return rows.map((r) => r.map(esc).join(',')).join('\n');
}

/* ------------------------------------------------------------------ */
/*  v4.5 Persons page — merge, presence, and preserving delete       */
/* ------------------------------------------------------------------ */

/**
 * Merge one person INTO another (rename-onto-existing guard): the
 * source person's entries join the target's timeline (date order),
 * every group/transaction reference is re-pointed to the target, and
 * the source registry entry is removed. No record is dropped. When
 * both people appear in one expense, their splits are combined
 * (amounts + paid summed); a settlement that becomes self-to-self
 * after re-pointing is dropped (it can no longer mean anything).
 * Pure — the caller persists the returned collections.
 */
export function mergePersonInto(
  sourceId: string,
  targetId: string,
  persons: readonly BorrowLendPerson[],
  groups: readonly BorrowLendGroup[],
  transactions: readonly Transaction[]
): { persons: BorrowLendPerson[]; groups: BorrowLendGroup[]; transactions: Transaction[]; merged: boolean } {
  if (sourceId === targetId) return { persons: [...persons], groups: [...groups], transactions: [...transactions], merged: false };
  const source = persons.find((p) => p.id === sourceId);
  const target = persons.find((p) => p.id === targetId);
  if (!source || !target) return { persons: [...persons], groups: [...groups], transactions: [...transactions], merged: false };
  const mergedTarget: BorrowLendPerson = {
    ...target,
    entries: [...target.entries, ...source.entries].sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime()),
    phone: target.phone ?? source.phone,
    notes:
      target.notes && source.notes && target.notes !== source.notes
        ? `${target.notes}\n${source.notes}`
        : target.notes ?? source.notes,
  };
  const nextPersons = persons.filter((p) => p.id !== sourceId).map((p) => (p.id === targetId ? mergedTarget : p));
  const repoint = new Map([[sourceId, targetId]]);
  const repointed = repointPersonIds(groups, transactions, repoint);
  const nextGroups = repointed.groups.map((g) => ({
    ...g,
    expenses: g.expenses.map((x) => {
      const byPerson = new Map<string, GroupExpense['splits'][number]>();
      for (const s of x.splits) {
        const cur = byPerson.get(s.personId);
        byPerson.set(s.personId, cur ? { ...cur, amount: round2(cur.amount + s.amount), paid: round2(cur.paid + s.paid) } : { ...s });
      }
      const present = x.presentMemberIds ? [...new Set(x.presentMemberIds)] : x.presentMemberIds;
      return { ...x, splits: [...byPerson.values()], presentMemberIds: present };
    }),
    settlements: (g.settlements ?? []).filter((s) => s.fromPersonId !== s.toPersonId),
  }));
  return { persons: nextPersons, groups: nextGroups, transactions: repointed.transactions, merged: true };
}

/** What records exist for one person, across every module. */
export interface PersonRecordPresence {
  hasRecords: boolean;
  recordCount: number;
  entryCount: number;
  transactionCount: number;
  groupRecordCount: number;
  settlementCount: number;
  paymentCount: number;
  groupIds: string[];
}

export function personRecordPresence(
  personId: string,
  persons: readonly BorrowLendPerson[],
  transactions: readonly Transaction[],
  groups: readonly BorrowLendGroup[]
): PersonRecordPresence {
  const person = persons.find((p) => p.id === personId);
  const entryCount = person?.entries.length ?? 0;
  const synthetic: BorrowLendPerson = person ?? { id: personId, name: 'Removed member', createdAt: '', entries: [] };
  const linkedTx = transactions.filter((t) => transactionMatchesPerson(t, synthetic, groups));
  let groupRecordCount = 0;
  let settlementCount = 0;
  let paymentCount = 0;
  const groupIds: string[] = [];
  for (const g of groups) {
    let involved = g.memberIds.includes(personId) || (g.removedMemberIds ?? []).includes(personId);
    for (const x of g.expenses) {
      if (x.payerPersonId === personId || x.splits.some((s) => s.personId === personId)) {
        groupRecordCount++;
        involved = true;
      }
    }
    for (const s of g.settlements ?? []) {
      if (s.fromPersonId === personId || s.toPersonId === personId) {
        settlementCount++;
        involved = true;
      }
    }
    for (const p of g.payments ?? []) {
      if (p.personId === personId) {
        paymentCount++;
        involved = true;
      }
    }
    if (involved) groupIds.push(g.id);
  }
  const recordCount = entryCount + linkedTx.length + groupRecordCount + settlementCount + paymentCount;
  return {
    hasRecords: recordCount > 0 || groupIds.length > 0,
    recordCount,
    entryCount,
    transactionCount: linkedTx.length,
    groupRecordCount,
    settlementCount,
    paymentCount,
    groupIds,
  };
}

/**
 * v4.5 Persons-page delete (preserving delete). THE RULE:
 *  - No records anywhere → the person is removed fully, with no
 *    "Removed member" ghost left in any group.
 *  - Records exist → the registry entry is removed, but NO financial
 *    record is deleted: transactions keep their person link, group
 *    expenses / settlements / payments keep their person ids (they
 *    render as "Removed member"), group totals are unchanged, and
 *    wallet balances are untouched (the caller must NOT reverse any
 *    wallet move — unlike the Borrow & Lend delete, which deletes
 *    the borrow/lend history and reverses wallet moves).
 *    Membership moves to removedMemberIds so the group still knows
 *    this person took part. Borrow/lend entries live inside the
 *    person record itself, so that entry timeline leaves with the
 *    registry entry — its wallet-linked History records stay, so
 *    the money movement remains visible in History.
 * Pure — the caller persists the returned collections. Never blocks
 * on a group balance: a balance is preserved, not stranded, because
 * the ledger rows stay in place under "Removed member".
 */
export function removePersonPreservingRecords(
  personId: string,
  persons: readonly BorrowLendPerson[],
  groups: readonly BorrowLendGroup[],
  transactions: readonly Transaction[]
): {
  persons: BorrowLendPerson[];
  groups: BorrowLendGroup[];
  transactions: Transaction[];
  removed: 'full' | 'preserved' | 'not-found';
  recordCount: number;
} {
  if (!persons.some((p) => p.id === personId)) {
    return { persons: [...persons], groups: [...groups], transactions: [...transactions], removed: 'not-found', recordCount: 0 };
  }
  const presence = personRecordPresence(personId, persons, transactions, groups);
  const nextPersons = persons.filter((p) => p.id !== personId);
  const nextGroups = groups.map((g) => {
    const involved =
      g.memberIds.includes(personId) ||
      (g.removedMemberIds ?? []).includes(personId) ||
      g.expenses.some((x) => x.payerPersonId === personId || x.splits.some((s) => s.personId === personId)) ||
      (g.settlements ?? []).some((s) => s.fromPersonId === personId || s.toPersonId === personId) ||
      (g.payments ?? []).some((p) => p.personId === personId);
    if (!involved) return g;
    if (!presence.hasRecords) {
      return {
        ...g,
        memberIds: g.memberIds.filter((id) => id !== personId),
        removedMemberIds: (g.removedMemberIds ?? []).filter((id) => id !== personId),
      };
    }
    return {
      ...g,
      memberIds: g.memberIds.filter((id) => id !== personId),
      removedMemberIds: [...new Set([...(g.removedMemberIds ?? []), personId])],
    };
  });
  return {
    persons: nextPersons,
    groups: nextGroups,
    transactions: [...transactions],
    removed: presence.hasRecords ? 'preserved' : 'full',
    recordCount: presence.recordCount,
  };
}

/** List-row summary for one registry person (Persons page rows). */
export function personListSummary(
  person: BorrowLendPerson,
  transactions: readonly Transaction[],
  groups: readonly BorrowLendGroup[]
): {
  recordCount: number;
  groupCount: number;
  net: number;
  groupPending: number;
  groupCredit: number;
  groupShare: number;
  groupPaid: number;
} {
  const agg = aggregatePersonRecords(person, transactions, groups);
  return {
    recordCount: agg.totalRecordCount,
    groupCount: agg.perGroup.length,
    net: agg.net,
    groupPending: agg.groupPendingTotal,
    groupCredit: agg.groupCreditTotal,
    groupShare: agg.groupTotals.share,
    groupPaid: agg.groupTotals.paid,
  };
}
