/**
 * Group ledger (v4.3) — the ONE place Hamza's group flow is computed.
 * Pure functions, no DOM/storage. Tested by scripts/verify-v43-groups.ts.
 *
 * THE FLOW (nobody pays at record time):
 *   daily record  -> each PRESENT member's OWED grows by their share
 *   payment       -> that member's PAID grows; PENDING falls
 *   pending       -> owed - paid (+ settlements received, - settlements paid out)
 *   credit        -> pending < 0: the member paid extra; shown as credit,
 *                    never hidden, never clamped to zero.
 *
 * INVARIANTS (checked in tests):
 *   sum(pending) = group total - group paid, where group paid counts
 *   split-paid + pot payments (inter-member settlements net to zero).
 *   Who-pays-whom (optimalSettlement over pending balances) clears
 *   every pending balance exactly.
 *   Archived groups never leak into a new month's totals: the month
 *   cycle builds a separate group object with an empty ledger.
 */
import type { BorrowLendGroup, GroupExpense, GroupPayment, GroupSettlement } from '../types';
import { equalSplit, equalSplitFirstRemainder, greedySettlement, groupMemberBalances, optimalSettlement, round2 } from './money';
import { expensePresentIds, isGroupArchived, normalizeGroup } from './groups';
import { uid } from './id';

export type MealLabel = 'Breakfast' | 'Lunch' | 'Dinner' | 'Other';

export interface LedgerRow {
  personId: string;
  /** Total share of all daily/legacy records. */
  owed: number;
  /** Paid inside expense splits (legacy only — v4.3 daily records record paid 0). */
  splitPaid: number;
  /** Pot payments made by this member. */
  payments: number;
  /** Paid directly to another member (settlements out). */
  settlementOut: number;
  /** Received from another member (settlements in). */
  settlementIn: number;
  /** Everything this member has paid: splitPaid + payments + settlementOut. */
  paid: number;
  /** owed - paid + settlementIn. Negative = credit (paid extra). */
  pending: number;
}

export interface GroupLedger {
  groupTotal: number;
  /** splitPaid + pot payments across all members (settlements net to zero). */
  groupPaid: number;
  groupPending: number;
  perPerson: LedgerRow[];
  /** Who-pays-whom that clears every pending balance. */
  settlements: { fromId: string; toId: string; amount: number }[];
}

export function groupLedgerFor(group: BorrowLendGroup): GroupLedger {
  const byId = new Map<string, LedgerRow>();
  const ensure = (id: string): LedgerRow => {
    let row = byId.get(id);
    if (!row) {
      row = { personId: id, owed: 0, splitPaid: 0, payments: 0, settlementOut: 0, settlementIn: 0, paid: 0, pending: 0 };
      byId.set(id, row);
    }
    return row;
  };
  for (const id of group.memberIds) ensure(id);
  for (const id of group.removedMemberIds ?? []) ensure(id);
  let groupTotal = 0;
  for (const x of group.expenses) {
    groupTotal = round2(groupTotal + x.totalAmount);
    for (const s of x.splits) {
      const row = ensure(s.personId);
      row.owed = round2(row.owed + s.amount);
      row.splitPaid = round2(row.splitPaid + s.paid);
    }
  }
  for (const p of group.payments ?? []) {
    ensure(p.personId).payments = round2(ensure(p.personId).payments + p.amount);
  }
  for (const s of group.settlements ?? []) {
    ensure(s.fromPersonId).settlementOut = round2(ensure(s.fromPersonId).settlementOut + s.amount);
    ensure(s.toPersonId).settlementIn = round2(ensure(s.toPersonId).settlementIn + s.amount);
  }
  const perPerson = [...byId.values()].map((row) => {
    const paid = round2(row.splitPaid + row.payments + row.settlementOut);
    return { ...row, paid, pending: round2(row.owed - paid + row.settlementIn) };
  });
  const groupPaid = round2(perPerson.reduce((s, r) => s + r.splitPaid + r.payments, 0));
  const groupPending = round2(perPerson.reduce((s, r) => s + r.pending, 0));
  const settlements = optimalSettlement(perPerson.map((r) => ({ personId: r.personId, balance: r.pending })));
  return { groupTotal: round2(groupTotal), groupPaid, groupPending, perPerson, settlements };
}

/** Pending balances in the v4.2 groupBalancesFor shape (positive = owes). Includes pot payments, so it IS the pending ledger. */
export function groupPendingBalances(group: BorrowLendGroup): { personId: string; balance: number }[] {
  return groupLedgerFor(group).perPerson.map((r) => ({ personId: r.personId, balance: r.pending }));
}

/** One payment history, newest first: pot payments + inter-member settlements merged, each tagged with its kind so delete/edit routes correctly. */
export type PaymentHistoryEntry =
  | { kind: 'payment'; id: string; date: string; personId: string; amount: number; method?: string; notes?: string; includeInHistory?: boolean }
  | { kind: 'settlement'; id: string; date: string; personId: string; toPersonId: string; amount: number; notes?: string; includeInHistory?: boolean };

export function paymentHistoryFor(group: BorrowLendGroup): PaymentHistoryEntry[] {
  const entries: PaymentHistoryEntry[] = [];
  for (const p of group.payments ?? []) {
    entries.push({ kind: 'payment', id: p.id, date: p.date, personId: p.personId, amount: p.amount, method: p.method, notes: p.notes, includeInHistory: p.includeInHistory });
  }
  for (const s of group.settlements ?? []) {
    entries.push({ kind: 'settlement', id: s.id, date: s.date, personId: s.fromPersonId, toPersonId: s.toPersonId, amount: s.amount, notes: s.notes, includeInHistory: s.includeInHistory });
  }
  return entries.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
}

/* ------------------------------------------------------------------ */
/*  Daily record builder (the v4.3 form's save path, pure)             */
/* ------------------------------------------------------------------ */

export interface DailyRecordInput {
  presentIds: readonly string[];
  mode: 'equal' | 'custom';
  /** Equal mode: the bill total. Custom mode: ignored (total auto-sums). */
  total?: number;
  /** Custom mode: amount per present member (blank = 0). */
  customAmounts?: Readonly<Record<string, number>>;
  date: string;
  meal: MealLabel;
  description: string;
  includeInHistory?: boolean;
}

export function buildDailyRecord(input: DailyRecordInput): { ok: true; expense: GroupExpense } | { ok: false; message: string } {
  const present = [...new Set(input.presentIds.filter((id) => typeof id === 'string' && id.trim()))];
  if (present.length === 0) return { ok: false, message: 'Tick at least one member who was present.' };
  if (Number.isNaN(Date.parse(input.date))) return { ok: false, message: 'Pick a valid date.' };
  let splits: { personId: string; amount: number; paid: number }[];
  let total: number;
  if (input.mode === 'equal') {
    total = round2(input.total ?? 0);
    if (!Number.isFinite(total) || total <= 0) return { ok: false, message: 'Enter the bill total (more than zero).' };
    splits = equalSplit(total, present);
  } else {
    splits = present.map((personId) => {
      const raw = input.customAmounts?.[personId] ?? 0;
      const amount = Number.isFinite(raw) && raw >= 0 ? round2(raw) : 0;
      return { personId, amount, paid: 0 };
    });
    total = round2(splits.reduce((s, x) => s + x.amount, 0));
    if (total <= 0) return { ok: false, message: 'Enter an amount for at least one present member.' };
  }
  // Nobody pays at record time: every split's paid is 0 by construction.
  const expense: GroupExpense = {
    id: uid('gex'),
    date: new Date(input.date).toISOString(),
    description: input.description.trim() || input.meal,
    payerPersonId: present[0],
    totalAmount: total,
    mode: 'daily',
    splits,
    meal: input.meal,
    presentMemberIds: present,
    walletAffected: false,
    includeInHistory: input.includeInHistory ?? true,
  };
  return { ok: true, expense };
}

/* ------------------------------------------------------------------ */
/*  v4.4 simple Groups-page builders (presentation-only seam: the     */
/*  stored expense shape and the ledger are identical to v4.3)       */
/* ------------------------------------------------------------------ */

export interface EqualDivideRecordInput {
  /** Members sharing the amount, in display order (remainder cents go to the first members — see equalSplitFirstRemainder). */
  memberIds: readonly string[];
  total: number;
  date: string;
  /** Optional short note; blank becomes "Equal divide". */
  note?: string;
  includeInHistory?: boolean;
}

/**
 * One "Equal divide" record for the v4.4 Groups page: ONE amount split
 * equally among the given members with the first-remainder rule, stored
 * as a v4.3 daily record (mode 'daily', meal 'Other') so daily totals,
 * statements and the ledger treat it exactly like any other daily
 * record. Nobody pays at record time (paid is 0 on every split).
 */
export function buildEqualDivideRecord(input: EqualDivideRecordInput): { ok: true; expense: GroupExpense } | { ok: false; message: string } {
  const members = [...new Set(input.memberIds.filter((id) => typeof id === 'string' && id.trim()))];
  if (members.length === 0) return { ok: false, message: 'Tick at least one member to share with.' };
  if (Number.isNaN(Date.parse(input.date))) return { ok: false, message: 'Pick a valid date.' };
  const total = round2(input.total);
  if (!Number.isFinite(total) || total <= 0) return { ok: false, message: 'Enter an amount greater than zero.' };
  const splits = equalSplitFirstRemainder(total, members);
  const expense: GroupExpense = {
    id: uid('gex'),
    date: new Date(input.date).toISOString(),
    description: input.note?.trim() ? input.note.trim() : 'Equal divide',
    payerPersonId: members[0],
    totalAmount: total,
    mode: 'daily',
    splits,
    meal: 'Other',
    presentMemberIds: members,
    walletAffected: false,
    includeInHistory: input.includeInHistory ?? true,
  };
  return { ok: true, expense };
}

export interface CustomPersonRecordInput {
  personId: string;
  amount: number;
  date: string;
  /** Optional short note; blank becomes "Custom". */
  note?: string;
  includeInHistory?: boolean;
}

/**
 * One "Custom" record for the v4.4 Groups page: exactly one person's
 * amount, stored as a v4.3 daily record with that single member
 * present — the same shape buildDailyRecord produces in custom mode,
 * so totals and statements reconcile unchanged. Saving several in a
 * row ("save and add another") is a UI loop over this builder; each
 * record is independent and nobody pays at record time.
 */
export function buildCustomPersonRecord(input: CustomPersonRecordInput): { ok: true; expense: GroupExpense } | { ok: false; message: string } {
  if (typeof input.personId !== 'string' || !input.personId.trim()) return { ok: false, message: 'Pick a person.' };
  const built = buildDailyRecord({
    presentIds: [input.personId],
    mode: 'custom',
    customAmounts: { [input.personId]: input.amount },
    date: input.date,
    meal: 'Other',
    description: input.note?.trim() ? input.note.trim() : 'Custom',
    includeInHistory: input.includeInHistory,
  });
  return built;
}

/* ------------------------------------------------------------------ */
/*  Pot-payment builder (pure validation; the context persists it)     */
/* ------------------------------------------------------------------ */

export interface GroupPaymentInput {
  group: BorrowLendGroup;
  personId: string;
  amount: number;
  date?: string;
  method?: string;
  notes?: string;
  includeInHistory?: boolean;
}

export function buildGroupPayment(input: GroupPaymentInput): { ok: true; payment: GroupPayment; warning?: string } | { ok: false; message: string } {
  const group = input.group;
  if (isGroupArchived(group)) return { ok: false, message: 'This group is archived (read-only). Start a new month to record payments.' };
  const memberIds = new Set([...group.memberIds, ...(group.removedMemberIds ?? [])]);
  if (!memberIds.has(input.personId)) return { ok: false, message: 'The person who paid must be a group member.' };
  const amount = round2(input.amount);
  if (!Number.isFinite(amount) || amount <= 0) return { ok: false, message: 'Enter an amount greater than zero.' };
  const date = input.date ? new Date(input.date) : new Date();
  if (Number.isNaN(date.getTime())) return { ok: false, message: 'Pick a valid date.' };
  const ledger = groupLedgerFor(group);
  const pending = ledger.perPerson.find((r) => r.personId === input.personId)?.pending ?? 0;
  const now = new Date().toISOString();
  const payment: GroupPayment = {
    id: uid('gpay'),
    date: date.toISOString(),
    personId: input.personId,
    amount,
    method: input.method?.trim() ? input.method.trim().slice(0, 40) : undefined,
    notes: input.notes?.trim() || undefined,
    includeInHistory: input.includeInHistory ?? true,
    createdAt: now,
  };
  const warning =
    amount - pending > 0.005
      ? ` Note: this payment is more than the pending amount (${pending.toLocaleString()}) — the extra will show as credit.`
      : undefined;
  return { ok: true, payment, warning };
}

/* ------------------------------------------------------------------ */
/*  Month cycle (pure)                                                 */
/* ------------------------------------------------------------------ */

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "Hostel Mess — December 2026" -> "Hostel Mess". Strips a trailing month/year suffix (with optional dash) so the new name does not stack months. */
export function stripMonthSuffix(name: string): string {
  const monthAlt = MONTH_NAMES.join('|');
  return name
    .trim()
    .replace(new RegExp(`\\s*[-–—:]?\\s*(?:${monthAlt})\\s+\\d{4}\\s*$`, 'i'), '')
    .trim();
}

/** Default suggestion for the new month's group: base name + next calendar month/year, editable by the user. */
export function suggestNewMonthName(name: string, now: Date = new Date()): string {
  const next = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  return `${stripMonthSuffix(name)} — ${MONTH_NAMES[next.getMonth()]} ${next.getFullYear()}`;
}

/** Period label for a group from a date (used on statements). */
export function monthLabel(date: Date = new Date()): string {
  return `${MONTH_NAMES[date.getMonth()]} ${date.getFullYear()}`;
}

/**
 * Close one month and open the next (pure): the old group becomes a
 * read-only archive with its ledger frozen in place; the new group
 * carries the same members, an empty ledger, and a link back to the
 * old group. The two ledgers are separate objects — totals can never
 * mix. Returns an error when the group is already archived.
 */
export function buildNextMonthGroup(
  group: BorrowLendGroup,
  newName: string,
  memberIds: readonly string[],
  now: Date = new Date()
): { ok: true; archived: BorrowLendGroup; next: BorrowLendGroup } | { ok: false; message: string } {
  if (isGroupArchived(group)) return { ok: false, message: 'This group is already archived.' };
  const clean = newName.trim().replace(/\s+/g, ' ');
  if (!clean) return { ok: false, message: 'Enter a name for the new group.' };
  const members = [...new Set(memberIds.filter((id) => typeof id === 'string' && id.trim()))];
  if (members.length < 2) return { ok: false, message: 'The new group needs at least 2 members.' };
  const iso = now.toISOString();
  const archived: BorrowLendGroup = normalizeGroup({ ...group, status: 'archived', archivedAt: iso });
  const next: BorrowLendGroup = {
    id: uid('grp'),
    name: clean,
    memberIds: members,
    expenses: [],
    settlements: [],
    payments: [],
    status: 'active',
    previousGroupId: group.id,
    periodLabel: monthLabel(now),
    createdAt: iso,
  };
  return { ok: true, archived, next };
}

/** Greedy who-pays-whom over an arbitrary balance list (kept for the daily-only view). */
export function whoPaysWhom(balances: { personId: string; balance: number }[]): { fromId: string; toId: string; amount: number }[] {
  return greedySettlement(balances);
}

export { groupMemberBalances };
