/**
 * Group normalisation + daily-record helpers (v4.2, extended v4.3).
 * Pure functions, no DOM/storage. Tested by scripts/verify-v42-groups.ts
 * and scripts/verify-v43-groups.ts.
 */
import type { BorrowLendGroup, GroupExpense, GroupPayment } from '../types';
import { normalizeGroupName, round2 } from './money';

/** A group is read-only once archived (v4.3 month cycle). Absent status = active. */
export function isGroupArchived(group: BorrowLendGroup): boolean {
  return group.status === 'archived';
}

/** Members present for one expense: stored presentMemberIds when valid, else the split ids (legacy fallback). */
export function expensePresentIds(expense: GroupExpense): string[] {
  if (Array.isArray(expense.presentMemberIds) && expense.presentMemberIds.length > 0) {
    return [...new Set(expense.presentMemberIds.filter((id) => typeof id === 'string' && id.trim()))];
  }
  return [...new Set(expense.splits.map((s) => s.personId))];
}

/** Heal one v4.3 pot payment: bad ids/amounts/dates are dropped by the caller-level filter in normalizeGroup. */
export function normalizeGroupPayment(x: GroupPayment): GroupPayment {
  return {
    ...x,
    amount: Number.isFinite(x.amount) && x.amount > 0 ? round2(x.amount) : 0,
    method: typeof x.method === 'string' && x.method.trim() ? x.method.trim().slice(0, 40) : undefined,
    notes: typeof x.notes === 'string' ? x.notes : undefined,
  };
}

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
  // v4.3 payments: keep only well-formed ones (valid id/person/date/amount). A damaged payment is dropped, never repaired into money.
  const payments = (Array.isArray(group.payments) ? group.payments : [])
    .filter(
      (p) =>
        p &&
        typeof p.id === 'string' &&
        typeof p.personId === 'string' &&
        p.personId.trim() &&
        Number.isFinite(p.amount) &&
        p.amount > 0 &&
        typeof p.date === 'string' &&
        !Number.isNaN(Date.parse(p.date))
    )
    .map((p) => normalizeGroupPayment(p));
  return {
    ...group,
    name: normalizeGroupName(group.name || 'Group'),
    memberIds,
    removedMemberIds: removedMemberIds.length > 0 ? removedMemberIds : undefined,
    expenses,
    settlements: settlements.length > 0 ? settlements : undefined,
    payments: payments.length > 0 ? payments : undefined,
    status: group.status === 'archived' ? 'archived' : 'active',
    archivedAt: group.status === 'archived' && typeof group.archivedAt === 'string' ? group.archivedAt : undefined,
    previousGroupId: typeof group.previousGroupId === 'string' && group.previousGroupId ? group.previousGroupId : undefined,
    periodLabel: typeof group.periodLabel === 'string' && group.periodLabel.trim() ? group.periodLabel.trim() : undefined,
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
  const meal = x.meal === 'Breakfast' || x.meal === 'Lunch' || x.meal === 'Dinner' || x.meal === 'Other' ? x.meal : undefined;
  const present = Array.isArray(x.presentMemberIds)
    ? [...new Set(x.presentMemberIds.filter((id) => typeof id === 'string' && id.trim()))]
    : undefined;
  return {
    ...x,
    description: typeof x.description === 'string' ? x.description : '',
    totalAmount: Number.isFinite(x.totalAmount) && x.totalAmount > 0 ? round2(x.totalAmount) : splits.reduce((s, s2) => s + s2.amount, 0),
    mode: x.mode === 'daily' ? 'daily' : 'equal',
    splits,
    meal,
    presentMemberIds: present && present.length > 0 ? present : undefined,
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

/** Per-day daily-mode aggregates: share totals + paid totals per person, record counts, running total. Uses ALL expenses (hidden contract: display-only hiding). v4.3 also returns each day's meals, descriptions and present member ids (stored presentMemberIds, else split ids). */
export function dailyAggregates(expenses: readonly GroupExpense[]): {
  date: string;
  total: number;
  paidTotal: number;
  count: number;
  perPerson: { id: string; share: number; paid: number }[];
  runningTotal: number;
  meals: string[];
  descriptions: string[];
  presentIds: string[];
}[] {
  const byDay = new Map<string, { total: number; paidTotal: number; count: number; perPerson: Map<string, { share: number; paid: number }>; meals: Set<string>; descriptions: string[]; present: Set<string> }>();
  const sorted = [...expenses]
    .filter((x) => x.mode === 'daily')
    .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
  for (const x of sorted) {
    const key = new Date(x.date).toISOString().split('T')[0];
    let day = byDay.get(key);
    if (!day) {
      day = { total: 0, paidTotal: 0, count: 0, perPerson: new Map(), meals: new Set(), descriptions: [], present: new Set() };
      byDay.set(key, day);
    }
    day.total = round2(day.total + x.totalAmount);
    day.count += 1;
    if (x.meal) day.meals.add(x.meal);
    if (x.description) day.descriptions.push(x.description);
    for (const id of expensePresentIds(x)) day.present.add(id);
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
      meals: [...d.meals],
      descriptions: d.descriptions,
      presentIds: [...d.present],
    };
  });
}
