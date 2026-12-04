/**
 * Group normalisation + daily-record helpers (v4.2).
 * Pure functions, no DOM/storage. Tested by scripts/verify-v42-groups.ts.
 */
import type { BorrowLendGroup, GroupExpense } from '../types';
import { normalizeGroupName, round2 } from './money';

/** Heal a malformed stored group (D12): missing memberIds/expenses/splits become [], splits deduped by personId (first wins), split amounts/paid clamped to finite ≥ 0, settlement records validated. Never drops an expense. */
export function normalizeGroup(group: BorrowLendGroup): BorrowLendGroup {
  const memberIds = Array.isArray(group.memberIds)
    ? [...new Set(group.memberIds.filter((id) => typeof id === 'string' && id.trim()))]
    : [];
  const removedMemberIds = Array.isArray(group.removedMemberIds)
    ? [...new Set(group.removedMemberIds.filter((id) => typeof id === 'string' && id.trim() && !memberIds.includes(id)))]
    : [];
  const expenses = (Array.isArray(group.expenses) ? group.expenses : []).map((x) => normalizeGroupExpense(x));
  const settlements = (Array.isArray(group.settlements) ? group.settlements : [])
    .filter(
      (s) =>
        s &&
        typeof s.id === 'string' &&
        typeof s.fromPersonId === 'string' &&
        typeof s.toPersonId === 'string' &&
        s.fromPersonId !== s.toPersonId &&
        Number.isFinite(s.amount) &&
        s.amount > 0
    )
    .map((s) => ({ ...s, amount: round2(s.amount) }));
  return {
    ...group,
    name: normalizeGroupName(group.name || 'Group'),
    memberIds,
    removedMemberIds: removedMemberIds.length > 0 ? removedMemberIds : undefined,
    expenses,
    settlements: settlements.length > 0 ? settlements : undefined,
  };
}

export function normalizeGroupExpense(x: GroupExpense): GroupExpense {
  const seen = new Set<string>();
  const splits = (Array.isArray(x.splits) ? x.splits : [])
    .filter((s) => s && typeof s.personId === 'string' && s.personId.trim() && !seen.has(s.personId) && seen.add(s.personId))
    .map((s) => ({
      personId: s.personId,
      amount: Number.isFinite(s.amount) && s.amount > 0 ? round2(s.amount) : 0,
      paid: Number.isFinite(s.paid) && s.paid > 0 ? round2(s.paid) : 0,
    }));
  return {
    ...x,
    description: typeof x.description === 'string' ? x.description : '',
    totalAmount: Number.isFinite(x.totalAmount) && x.totalAmount > 0 ? round2(x.totalAmount) : splits.reduce((s, s2) => s + s2.amount, 0),
    mode: x.mode === 'daily' ? 'daily' : 'equal',
    splits,
  };
}

export function normalizeGroups(groups: BorrowLendGroup[] | null | undefined): BorrowLendGroup[] {
  if (!Array.isArray(groups)) return [];
  return groups.filter((g) => g && typeof g.id === 'string').map(normalizeGroup);
}

/** Members who actually participate in at least one expense (D14: the equal-share reference denominator). */
export function participatingMemberIds(group: BorrowLendGroup): string[] {
  const ids = new Set<string>();
  for (const x of group.expenses) for (const s of x.splits) ids.add(s.personId);
  return [...ids];
}

/** Per-day daily-mode aggregates: share totals + paid totals per person, record counts, running total. Uses ALL expenses (hidden contract: display-only hiding). */
export function dailyAggregates(expenses: readonly GroupExpense[]): {
  date: string;
  total: number;
  paidTotal: number;
  count: number;
  perPerson: { id: string; share: number; paid: number }[];
  runningTotal: number;
}[] {
  const byDay = new Map<string, { total: number; paidTotal: number; count: number; perPerson: Map<string, { share: number; paid: number }> }>();
  const sorted = [...expenses]
    .filter((x) => x.mode === 'daily')
    .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
  for (const x of sorted) {
    const key = new Date(x.date).toISOString().split('T')[0];
    let day = byDay.get(key);
    if (!day) {
      day = { total: 0, paidTotal: 0, count: 0, perPerson: new Map() };
      byDay.set(key, day);
    }
    day.total = round2(day.total + x.totalAmount);
    day.count += 1;
    for (const s of x.splits) {
      const cur = day.perPerson.get(s.personId) ?? { share: 0, paid: 0 };
      cur.share = round2(cur.share + s.amount);
      cur.paid = round2(cur.paid + s.paid);
      day.perPerson.set(s.personId, cur);
      day.paidTotal = round2(day.paidTotal + s.paid);
    }
  }
  let running = 0;
  return [...byDay.entries()].map(([date, d]) => {
    running = round2(running + d.total);
    return {
      date,
      total: d.total,
      paidTotal: d.paidTotal,
      count: d.count,
      perPerson: [...d.perPerson.entries()].map(([id, v]) => ({ id, ...v })),
      runningTotal: running,
    };
  });
}
