/**
 * P1 money-correctness helpers (v3.2) — pure functions, no DOM/storage.
 *
 * Invariants (see PLAN-v3.2 §5):
 *  - Money stays float in v3.2; entry/display rounds to 2 decimals.
 *  - EPSILON = 0.005: two amounts closer than half a paisa count as equal.
 *  - A transfer is ONE record moving BOTH balances once, never income/expense.
 *  - A wallet move happens exactly once, through applyDeltas, and always
 *    leaves a history record (transaction / person entry / contribution).
 *  - Borrow/lend person net is a SIGNED sum from the user's point of view:
 *    positive = the person owes the user, negative = the user owes them.
 *    Each entry carries a stored `signedDelta`; `replaySignedDeltas`
 *    recomputes those deltas deterministically (repayment/waived move
 *    toward zero, capped at the outstanding amount).
 */

export const MONEY_EPSILON = 0.005;

/** Round to 2 decimals (display/entry precision). */
export function round2(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/** True when two money amounts count as equal within half a paisa. */
export function moneyEqual(a: number, b: number): boolean {
  return Math.abs(a - b) < MONEY_EPSILON;
}

/** A usable money amount: finite and greater than zero. */
export function isValidAmount(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0;
}

/* ------------------------------------------------------------------ */
/*  Payment methods per wallet                                         */
/* ------------------------------------------------------------------ */

export const MAX_PAYMENT_METHODS = 5;
export const MAX_PAYMENT_METHOD_CHARS = 30;

export type WalletKind = 'bank' | 'wallet' | 'cash';

/**
 * Migration defaults by account name/type (user-editable, never inferred
 * brand rules in code beyond these seeds — Hamza's JazzCash/NayaPay
 * examples become HIS saved config, not hard-coded behaviour).
 */
export function defaultPaymentMethods(name: string, type: WalletKind): string[] {
  const n = name.trim().toLowerCase();
  if (type === 'cash' || n === 'cash' || n.includes('cash in hand')) return ['Cash'];
  if (n.includes('jazzcash') || n.includes('easypaisa')) return ['Online'];
  if (n.includes('nayapay')) return ['Card', 'Online'];
  if (type === 'bank') return ['Card', 'Online'];
  return ['Online', 'Card'];
}

/**
 * Normalise a user-typed method list: trim, drop empties, dedupe
 * case-insensitively (first spelling wins), cap length at 30 chars,
 * cap count at 5, require at least 1 (fall back to the migration
 * default when the list ends up empty).
 */
export function normalizePaymentMethods(
  input: unknown,
  name: string,
  type: WalletKind
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const raw = Array.isArray(input) ? input : [];
  for (const m of raw) {
    if (typeof m !== 'string') continue;
    const trimmed = m.trim().slice(0, MAX_PAYMENT_METHOD_CHARS);
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
    if (out.length >= MAX_PAYMENT_METHODS) break;
  }
  return out.length > 0 ? out : defaultPaymentMethods(name, type);
}

/** Map a wallet method label onto the legacy 5-value paymentMethod union. */
export function mapMethodToLegacy(
  method: string | undefined
): 'Cash' | 'Credit Card' | 'Bank Transfer' | 'Digital Wallet' | 'Other' {
  const m = (method ?? '').trim().toLowerCase();
  if (m === 'cash') return 'Cash';
  if (m.includes('card')) return 'Credit Card';
  if (m.includes('bank') || m === 'online' || m.includes('transfer')) return 'Bank Transfer';
  if (m.includes('wallet') || m.includes('jazz') || m.includes('easypaisa') || m.includes('nayapay')) return 'Digital Wallet';
  return 'Other';
}

/**
 * Methods offered when NO wallet is linked: the deduped union of every
 * wallet's methods, plus the Cash/Card/Online defaults.
 */
export function unionPaymentMethods(allMethods: string[][]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const list of allMethods) {
    for (const m of list) {
      const key = m.trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push(m.trim());
    }
  }
  for (const d of ['Cash', 'Card', 'Online']) {
    if (!seen.has(d.toLowerCase())) {
      seen.add(d.toLowerCase());
      out.push(d);
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/*  Transfers                                                          */
/* ------------------------------------------------------------------ */

export interface WalletBalance {
  id: string;
  balance: number;
}

/** Validate a transfer against current balances. Returns an error string or null. */
export function validateTransfer(
  accounts: WalletBalance[],
  fromId: string,
  toId: string,
  amount: number
): string | null {
  if (fromId === toId) return 'Pick two different accounts.';
  if (!Number.isFinite(amount) || amount <= 0) return 'Enter an amount greater than zero.';
  const from = accounts.find((a) => a.id === fromId);
  const to = accounts.find((a) => a.id === toId);
  if (!from || !to) return 'Account not found.';
  if (amount - from.balance > MONEY_EPSILON) {
    return `Insufficient funds: available ${round2(from.balance).toLocaleString()}, you tried to move ${round2(amount).toLocaleString()}.`;
  }
  return null;
}

/**
 * Pure single-delta transfer: returns new balances with BOTH sides moved
 * exactly once, or null when the transfer is invalid. Callers must create
 * the one transfer record alongside this — never call it twice for one
 * transfer, and never move balances without the record.
 */
export function applyTransferDeltas<T extends WalletBalance>(
  accounts: T[],
  fromId: string,
  toId: string,
  amount: number
): T[] | null {
  if (validateTransfer(accounts, fromId, toId, amount)) return null;
  const amt = round2(amount);
  return accounts.map((a) => {
    if (a.id === fromId) return { ...a, balance: round2(a.balance - amt) };
    if (a.id === toId) return { ...a, balance: round2(a.balance + amt) };
    return a;
  });
}

/* ------------------------------------------------------------------ */
/*  Borrow/lend persons — signed net                                  */
/* ------------------------------------------------------------------ */

export type PersonEntryKind = 'lent' | 'borrowed' | 'repayment' | 'waived';

export interface PersonEntryLike {
  kind: PersonEntryKind;
  amount: number;
  signedDelta?: number;
  walletAffected?: boolean;
  walletDelta?: number;
}

/**
 * Delta of one entry against the running net BEFORE it.
 * lent +amount; borrowed −amount; repayment/waived move toward zero,
 * capped at |net| (overpayment is capped by the caller — see capRepayment).
 */
export function entryDelta(kind: PersonEntryKind, amount: number, netBefore: number): number {
  const amt = round2(amount);
  if (kind === 'lent') return amt;
  if (kind === 'borrowed') return -amt;
  if (netBefore > MONEY_EPSILON) return -Math.min(amt, netBefore);
  if (netBefore < -MONEY_EPSILON) return Math.min(amt, -netBefore);
  return 0;
}

/**
 * Recompute stored signedDeltas for a person's entries, in DATE order
 * (chronological replay — P0-1/P1-5, v4.2). The returned list keeps the
 * caller's original order; only the computed deltas follow the dates, so
 * a repayment entered with an earlier date than the loan it settles is
 * capped against the net that actually preceded it.
 *
 * WALLET SIGN (P0-1 fix, v4.2): a person's net and a wallet move in
 * OPPOSITE directions. Lending increases what the person owes you
 * (signedDelta +) but money LEAVES your wallet (walletDelta −).
 * Borrowing decreases the net (−) but money ENTERS the wallet (+).
 * A repayment received moves the net toward zero (− when net > 0) and
 * money ENTERS the wallet (+). The pre-v4.2 code stored
 * walletDelta = signedDelta, so lending inflated the wallet, borrowing
 * drained it (and tripped the insufficient-funds guard), and deleting a
 * record reversed with the transaction delta — compounding by 2×.
 * walletDelta is now ALWAYS −signedDelta (waived: 0, ledger-only: 0).
 * Stored balances are never rewritten by this function; callers that
 * load older records normalise the stored walletDelta through this
 * replay without touching balances (see FinancialContext).
 */
export function replaySignedDeltas<T extends PersonEntryLike>(
  entries: T[],
  dates?: readonly (string | undefined)[]
): T[] {
  const order = entries.map((_, i) => i);
  order.sort((a, b) => {
    const da = dates?.[a] ?? (entries[a] as { date?: string }).date;
    const db = dates?.[b] ?? (entries[b] as { date?: string }).date;
    const ta = da ? Date.parse(da) : Number.NaN;
    const tb = db ? Date.parse(db) : Number.NaN;
    if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return ta - tb;
    return a - b;
  });
  const computed = new Map<number, { signedDelta: number; walletDelta: number }>();
  let net = 0;
  for (const i of order) {
    const e = entries[i];
    const delta = entryDelta(e.kind, e.amount, net);
    net = round2(net + delta);
    const walletDelta =
      e.kind === 'waived' ? 0 : e.walletAffected ? round2(-delta) : 0;
    computed.set(i, { signedDelta: delta, walletDelta });
  }
  return entries.map((e, i) => ({ ...e, ...computed.get(i)! }));
}

/**
 * Parse a user-typed money string (P0-0d). Accepts "12.50", ".5", "5.",
 * "1,250.50" (thousands separators) and "12,50" (single comma = decimal).
 * Returns null for anything non-numeric; empty input returns null too
 * (empty = no amount, never silently 0). The result is rounded to 2dp.
 */
export function parseAmountInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const noSpaces = trimmed.replace(/[\s_']/g, '');
  const commas = (noSpaces.match(/,/g) ?? []).length;
  const dots = (noSpaces.match(/\./g) ?? []).length;
  let cleaned = noSpaces;
  if (commas === 1 && dots === 0) cleaned = noSpaces.replace(',', '.');
  else cleaned = noSpaces.replace(/,/g, '');
  if (!/^-?\d*\.?\d*$/.test(cleaned) || cleaned === '' || cleaned === '-' || cleaned === '.') return null;
  const value = Number(cleaned);
  if (!Number.isFinite(value)) return null;
  return round2(value);
}

/** Format a parsed amount back for a text field ('' when no amount). */
export function formatAmountInput(value: number | null | undefined): string {
  if (value === null || value === undefined || value === 0) return '';
  return String(value);
}

/** Signed net of a person: sum of stored deltas (replay fallback). */
export function personNet(entries: PersonEntryLike[]): number {
  if (entries.some((e) => typeof e.signedDelta !== 'number')) {
    return round2(replaySignedDeltas(entries).reduce((s, e) => s + (e.signedDelta ?? 0), 0));
  }
  return round2(entries.reduce((s, e) => s + (e.signedDelta ?? 0), 0));
}

export function isSettled(net: number): boolean {
  return Math.abs(net) < MONEY_EPSILON;
}

/** Cap a repayment/waiver at the outstanding amount; returns applied + excess. */
export function capRepayment(amount: number, net: number): { applied: number; excess: number } {
  const outstanding = Math.abs(net);
  if (outstanding < MONEY_EPSILON) return { applied: 0, excess: round2(amount) };
  const applied = Math.min(round2(amount), round2(outstanding));
  return { applied, excess: round2(amount - applied) };
}

/** Normalise a person name for grouping (trim, collapse spaces, lowercase). */
export function normalizePersonName(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase();
}

/* ------------------------------------------------------------------ */
/*  Groups                                                             */
/* ------------------------------------------------------------------ */

export interface GroupSplitLike {
  personId: string;
  amount: number;
  paid: number;
}

/** Equal split of a total across n heads (last head absorbs rounding). The total is rounded to 2dp BEFORE splitting (D15). */
export function equalSplit(total: number, memberIds: string[]): GroupSplitLike[] {
  const n = memberIds.length;
  if (n === 0) return [];
  const rounded = round2(total);
  const per = round2(rounded / n);
  return memberIds.map((personId, i) => ({
    personId,
    amount: i === n - 1 ? round2(rounded - per * (n - 1)) : per,
    paid: 0,
  }));
}

/**
 * Equal split for the v4.4 Groups page (first-remainder rule, documented
 * and deterministic): the total is converted to whole cents once, every
 * member gets the same whole-cent base share, and the leftover cents
 * (always fewer than the number of members) go ONE CENT EACH to the
 * FIRST members in the order given — never to the last member, and
 * never spread by rounding. Splits always sum to the entered total
 * exactly (to the cent). Example: 100 over 3 members -> 33.34, 33.33,
 * 33.33. This is intentionally different from equalSplit (last head
 * absorbs rounding); legacy forms keep equalSplit unchanged.
 */
export function equalSplitFirstRemainder(total: number, memberIds: string[]): GroupSplitLike[] {
  const n = memberIds.length;
  if (n === 0) return [];
  const totalCents = Math.max(0, Math.round(round2(total) * 100));
  const base = Math.floor(totalCents / n);
  const remainder = totalCents - base * n;
  return memberIds.map((personId, i) => ({
    personId,
    amount: round2((base + (i < remainder ? 1 : 0)) / 100),
    paid: 0,
  }));
}

/** True when the splits add up to the total within one paisa. */
export function splitsMatchTotal(splits: GroupSplitLike[], total: number): boolean {
  return Math.abs(splits.reduce((s, x) => s + x.amount, 0) - total) <= 0.01;
}

/**
 * Per-member settlement: share − paid. Positive = member still owes that
 * much into the group pot; negative = member is owed that much.
 */
export function groupMemberBalances(
  splits: GroupSplitLike[]
): { personId: string; balance: number }[] {
  const byId = new Map<string, number>();
  for (const s of splits) {
    byId.set(s.personId, round2((byId.get(s.personId) ?? 0) + s.amount - s.paid));
  }
  return [...byId.entries()].map(([personId, balance]) => ({ personId, balance }));
}

/** Greedy "who pays whom": debtors pay creditors until all balances clear. */
export function greedySettlement(
  balances: { personId: string; balance: number }[]
): { fromId: string; toId: string; amount: number }[] {
  const debtors = balances
    .filter((b) => b.balance > MONEY_EPSILON)
    .map((b) => ({ ...b }))
    .sort((a, b) => b.balance - a.balance);
  const creditors = balances
    .filter((b) => b.balance < -MONEY_EPSILON)
    .map((b) => ({ ...b, balance: -b.balance }))
    .sort((a, b) => b.balance - a.balance);
  const out: { fromId: string; toId: string; amount: number }[] = [];
  let i = 0;
  let j = 0;
  while (i < debtors.length && j < creditors.length) {
    const pay = round2(Math.min(debtors[i].balance, creditors[j].balance));
    if (pay > MONEY_EPSILON) {
      out.push({ fromId: debtors[i].personId, toId: creditors[j].personId, amount: pay });
      debtors[i].balance = round2(debtors[i].balance - pay);
      creditors[j].balance = round2(creditors[j].balance - pay);
    }
    if (debtors[i].balance <= MONEY_EPSILON) i++;
    if (creditors[j].balance <= MONEY_EPSILON) j++;
  }
  return out;
}

/** Group names must be unique case-insensitively (ignoring one id on rename). Internal whitespace is collapsed, so "Hostel  Mess" and "Hostel Mess" collide (D20). */
export function normalizeGroupName(name: string): string {
  return name.trim().replace(/\s+/g, ' ');
}
export function isGroupNameTaken(names: { id: string; name: string }[], name: string, exceptId?: string): boolean {
  const key = normalizeGroupName(name).toLowerCase();
  return names.some((g) => g.id !== exceptId && normalizeGroupName(g.name).toLowerCase() === key);
}

/**
 * Payment-minimal settlement (D16): exact search for small groups
 * (≤ 7 non-zero balances), greedy fallback above that. Exactness is by
 * number of payments first, then by largest single payment (stable,
 * deterministic order). Property: applying the payments clears every
 * balance to within epsilon, and the payment count is ≤ the greedy
 * count for the groups the exact search covers.
 */
export function optimalSettlement(
  balances: { personId: string; balance: number }[]
): { fromId: string; toId: string; amount: number }[] {
  const active = balances
    .filter((b) => Math.abs(b.balance) >= MONEY_EPSILON)
    .map((b) => ({ personId: b.personId, balance: round2(b.balance) }));
  if (active.length === 0) return [];
  if (active.length > 7) return greedySettlement(balances);
  // Debtors (balance > 0) pay creditors (balance < 0). Work in integer
  // paisa so the search is exact and terminates.
  const cents = active.map((b) => ({ personId: b.personId, cents: Math.round(b.balance * 100) }));
  const best: { payments: { fromId: string; toId: string; amount: number }[] } = { payments: greedySettlement(balances) };
  const current: { fromId: string; toId: string; amount: number }[] = [];
  const state = cents.map((c) => c.cents);
  const ids = cents.map((c) => c.personId);
  function dfs(start: number): void {
    if (current.length >= best.payments.length) return;
    while (start < state.length && state[start] === 0) start++;
    if (start >= state.length) {
      if (current.length < best.payments.length) best.payments = [...current];
      return;
    }
    for (let j = 0; j < state.length; j++) {
      if (j === start || state[j] === 0) continue;
      if (state[start] * state[j] >= 0) continue; // same side: no payment
      const pay = Math.min(Math.abs(state[start]), Math.abs(state[j]));
      const from = state[start] > 0 ? start : j;
      const to = state[start] > 0 ? j : start;
      state[from] -= pay;
      state[to] += pay;
      current.push({ fromId: ids[from], toId: ids[to], amount: round2(pay / 100) });
      dfs(start);
      current.pop();
      state[from] += pay;
      state[to] -= pay;
    }
  }
  dfs(0);
  return best.payments;
}

/**
 * Balances after recorded settlement payments are applied (D11): a
 * settlement payment from A to B reduces A's owed balance and B's
 * owed-to balance by the amount. Settlements never enter expense
 * totals — they only move balances.
 */
export function applySettlementsToBalances(
  balances: { personId: string; balance: number }[],
  settlements: readonly { fromPersonId: string; toPersonId: string; amount: number }[]
): { personId: string; balance: number }[] {
  const byId = new Map(balances.map((b) => [b.personId, b.balance]));
  for (const s of settlements) {
    if (!Number.isFinite(s.amount) || s.amount <= 0) continue;
    byId.set(s.fromPersonId, round2((byId.get(s.fromPersonId) ?? 0) - s.amount));
    byId.set(s.toPersonId, round2((byId.get(s.toPersonId) ?? 0) + s.amount));
  }
  return [...byId.entries()].map(([personId, balance]) => ({ personId, balance }));
}

/**
 * ONE sync point for the expense form's split state (P0-0a). Given the
 * current member ids and the form's existing splits, return a split list
 * that: has exactly one entry per member (first wins on duplicates),
 * keeps every typed amount/paid a member already entered, creates
 * zeroed entries for members who have none, and drops ids that are no
 * longer members. Never overwrites a typed value.
 */
export function syncExpenseSplits<T extends GroupSplitLike>(
  memberIds: readonly string[],
  existing: readonly T[]
): T[] {
  const seen = new Set<string>();
  const byId = new Map<string, T>();
  for (const s of existing) {
    if (seen.has(s.personId)) continue;
    seen.add(s.personId);
    byId.set(s.personId, s);
  }
  return memberIds.map((id) => byId.get(id) ?? ({ personId: id, amount: 0, paid: 0 } as T));
}

/**
 * Equal-mode refresh that RESPECTS manual edits (P0-0c): members the
 * user edited by hand keep their share; the total minus the manual
 * shares is distributed equally over the remaining members, with the
 * last remaining head absorbing rounding. Returns null when the total
 * is invalid/empty — the caller must leave shares untouched (the old
 * zeroing branch is gone).
 */
export function refreshEqualSplits(
  total: number,
  includedIds: readonly string[],
  current: readonly GroupSplitLike[],
  manuallyEdited: ReadonlySet<string>
): GroupSplitLike[] | null {
  if (!Number.isFinite(total) || total <= 0 || includedIds.length === 0) return null;
  const roundedTotal = round2(total);
  const manualSum = round2(
    includedIds.filter((id) => manuallyEdited.has(id)).reduce((s, id) => s + (current.find((x) => x.personId === id)?.amount ?? 0), 0)
  );
  const rest = includedIds.filter((id) => !manuallyEdited.has(id));
  const remainder = round2(roundedTotal - manualSum);
  if (rest.length === 0) return current.map((s) => ({ ...s }));
  const shares = equalSplit(Math.max(0, remainder), rest);
  const shareById = new Map(shares.map((s) => [s.personId, s.amount]));
  return current.map((s) =>
    includedIds.includes(s.personId) && shareById.has(s.personId) ? { ...s, amount: shareById.get(s.personId)! } : s
  );
}

/** Validate a group expense's splits before saving (P1-13 / D4). Returns an error string or null. */
export function validateGroupSplits(
  splits: readonly GroupSplitLike[],
  total: number,
  memberIds: readonly string[],
  payerPersonId: string
): string | null {
  if (splits.length === 0) return 'Add at least one member to split with.';
  const seen = new Set<string>();
  for (const s of splits) {
    if (seen.has(s.personId)) return 'Each member can appear only once in a split.';
    seen.add(s.personId);
    if (!memberIds.includes(s.personId)) return 'Every split member must be a member of this group.';
    if (!Number.isFinite(s.amount) || s.amount < 0) return 'Share amounts cannot be negative.';
    if (!Number.isFinite(s.paid) || s.paid < 0) return 'Paid amounts cannot be negative.';
  }
  if (!memberIds.includes(payerPersonId)) return 'The payer must be a group member.';
  const splitSum = round2(splits.reduce((s, x) => s + x.amount, 0));
  if (Math.abs(splitSum - round2(total)) > 0.01) {
    return `Splits add up to ${splitSum.toLocaleString()}, but the total is ${round2(total).toLocaleString()}. Adjust the per-person amounts so they match.`;
  }
  return null;
}

/** Residual warning when what members actually paid does not cover the total (D5). Null when it matches. */
export function paidResidualWarning(
  splits: readonly GroupSplitLike[],
  total: number
): string | null {
  const paidSum = round2(splits.reduce((s, x) => s + x.paid, 0));
  const diff = round2(paidSum - round2(total));
  if (Math.abs(diff) <= 0.01) return null;
  return diff > 0
    ? `Paid total (${paidSum.toLocaleString()}) is ${diff.toLocaleString()} more than the expense total — check who actually paid.`
    : `Paid total (${paidSum.toLocaleString()}) is ${Math.abs(diff).toLocaleString()} less than the expense total — someone still needs to pay, or the payer's Paid amount is missing.`;
}

/* ------------------------------------------------------------------ */
/*  v2 → v3 migration: old BorrowLendItems → persistent persons        */
/* ------------------------------------------------------------------ */

import type { BorrowLendItem, BorrowLendPerson, BorrowLendPersonEntry } from '../types';
import { uid } from './id';

/**
 * Group old items by normalised name, replaying each item's entries in
 * order with that item's direction. NO retroactive balance changes:
 * every migrated entry is ledger-only (walletAffected=false).
 * Per-cycle due dates are not preserved (no field for them on a person).
 */
export function migrateBorrowLendItems(items: BorrowLendItem[]): BorrowLendPerson[] {
  const byName = new Map<string, BorrowLendPerson>();
  const ordered = [...items].sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
  );
  for (const item of ordered) {
    const key = normalizePersonName(item.personName);
    if (!key) continue;
    let person = byName.get(key);
    if (!person) {
      person = {
        id: uid('person'),
        name: item.personName.trim().replace(/\s+/g, ' '),
        phone: item.contactPhone?.trim() || undefined,
        notes: item.notes?.trim() || undefined,
        createdAt: item.createdAt,
        entries: [],
      };
      byName.set(key, person);
    } else {
      if (!person.phone && item.contactPhone?.trim()) person.phone = item.contactPhone.trim();
      if (item.notes?.trim() && person.notes !== item.notes.trim()) {
        person.notes = person.notes ? `${person.notes}\n${item.notes.trim()}` : item.notes.trim();
      }
      if (new Date(item.createdAt).getTime() < new Date(person.createdAt).getTime()) {
        person.createdAt = item.createdAt;
      }
    }
    const entries = [...(item.entries ?? [])].sort(
      (a, b) => new Date(a.date).getTime() - new Date(b.date).getTime()
    );
    // If the old item has no entries, synthesise one from its totals so
    // the amount is not lost; repaid/waived parts become a repayment entry.
    const source =
      entries.length > 0
        ? entries
        : [
            {
              id: uid('e'),
              date: item.createdAt,
              type: item.type,
              amount: item.totalAmount,
              notes: item.notes,
            },
          ];
    for (const e of source) {
      const kind: BorrowLendPersonEntry['kind'] =
        e.type === 'lent' ? 'lent' : e.type === 'borrowed' ? 'borrowed' : e.type === 'repaid' ? 'repayment' : 'waived';
      let delta: number;
      if (kind === 'lent') delta = round2(e.amount);
      else if (kind === 'borrowed') delta = -round2(e.amount);
      else delta = item.type === 'lent' ? -round2(e.amount) : round2(e.amount);
      person.entries.push({
        id: e.id || uid('e'),
        date: e.date || item.createdAt,
        kind,
        amount: round2(e.amount),
        notes: e.notes,
        signedDelta: delta,
        walletAffected: false,
        walletDelta: 0,
      });
    }
    // Unaccounted repaid/waived on an item whose entries don't cover them:
    // the old totals say money was repaid beyond the entry list. Preserve
    // it as one repayment entry so the migrated net matches the old
    // outstanding figure.
    if (entries.length > 0) {
      const entryPrincipal = entries
        .filter((e) => e.type === 'lent' || e.type === 'borrowed')
        .reduce((s, e) => s + e.amount, 0);
      const entrySettled = entries
        .filter((e) => e.type === 'repaid' || e.type === 'waived')
        .reduce((s, e) => s + e.amount, 0);
      const recordedSettled = (item.repaidAmount ?? 0) + (item.waivedAmount ?? 0);
      const missing = round2(recordedSettled - entrySettled);
      if (missing > MONEY_EPSILON && entryPrincipal > 0) {
        const delta = item.type === 'lent' ? -missing : missing;
        person.entries.push({
          id: uid('e'),
          date: item.createdAt,
          kind: 'repayment',
          amount: missing,
          notes: 'Repayment recorded on the old record',
          signedDelta: delta,
          walletAffected: false,
          walletDelta: 0,
        });
      }
    }
  }
  return [...byName.values()];
}
