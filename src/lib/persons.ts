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
  Transaction,
} from '../types';
import { normalizePersonName, personNet, round2 } from './money';
import { isIncludedInHistory, transactionMatchesPerson } from './history';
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
  /** History-visible record count (what the History list would show for this person). */
  visibleHistoryCount: number;
  totalRecordCount: number;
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
  groups: readonly BorrowLendGroup[]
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
  const visibleHistoryCount = linkedTx.filter((t) => isIncludedInHistory(t)).length;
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
    visibleHistoryCount,
    totalRecordCount: person.entries.length + linkedTx.length + groupRecords.length + settlements.length,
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
  return rows.map((r) => r.map(esc).join(',')).join('\n');
}
