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

/** Recompute stored signedDeltas for a person's entries, in stored order. */
export function replaySignedDeltas<T extends PersonEntryLike>(entries: T[]): T[] {
  let net = 0;
  return entries.map((e) => {
    const delta = entryDelta(e.kind, e.amount, net);
    net = round2(net + delta);
    const walletDelta =
      e.kind === 'waived' ? 0 : e.walletAffected ? delta : 0;
    return { ...e, signedDelta: delta, walletDelta };
  });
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

/** Equal split of a total across n heads (last head absorbs rounding). */
export function equalSplit(total: number, memberIds: string[]): GroupSplitLike[] {
  const n = memberIds.length;
  if (n === 0) return [];
  const per = round2(total / n);
  return memberIds.map((personId, i) => ({
    personId,
    amount: i === n - 1 ? round2(total - per * (n - 1)) : per,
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

/** Group names must be unique case-insensitively (ignoring one id on rename). */
export function isGroupNameTaken(names: { id: string; name: string }[], name: string, exceptId?: string): boolean {
  const key = name.trim().toLowerCase();
  return names.some((g) => g.id !== exceptId && g.name.trim().toLowerCase() === key);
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
