/**
 * v4.1 history-visibility + person-filter helpers — pure functions, no
 * DOM/storage. Tested by scripts/verify-v41-features.ts.
 *
 * HISTORY SEMANTICS (v4.1, Hamza's brief):
 *  - `includeInHistory === false` hides a record from the History /
 *    Transactions list and from person/group timelines ONLY. It never
 *    changes totals: income/expense totals, person nets and group
 *    balances still include the record, and a wallet move it made is
 *    NOT reversed. `undefined` (every pre-v4.1 record) means shown.
 *  - A wallet-linked transaction inherits the visibility of the person
 *    entry / group expense it belongs to: hiding the entry hides its
 *    linked history record too, so the two can never disagree.
 *
 * PERSON-FILTER MATCHING RULE (v4.1, exact — no fuzzy name matching):
 *  A transaction matches a person when ANY of these holds:
 *   1. tx.relatedId === person.id (wallet-linked person-entry record,
 *      or any record explicitly linked to the person);
 *   2. tx.linkedEntryId is one of the person's entry ids;
 *   3. tx.id is the linkedTransactionId of one of the person's entries;
 *   4. tx.relatedId is a group id and the person is a current or
 *      removed member of that group (group-expense linked records).
 *  Plain income/expense/borrow/lend records created without a person
 *  link (free-text title only) do NOT match — they carry no person id.
 */

import type { BorrowLendGroup, BorrowLendPerson, Transaction } from '../types';

export interface HistoryFlaggable {
  includeInHistory?: boolean;
}

/** True unless explicitly opted out. `undefined` = shown (all legacy records). */
export function isIncludedInHistory(record: HistoryFlaggable | null | undefined): boolean {
  return record?.includeInHistory !== false;
}

/** True when a transaction may appear in the History / Transactions list. */
export function isTransactionVisibleInHistory(
  tx: Transaction,
  persons: readonly BorrowLendPerson[],
  groups: readonly BorrowLendGroup[]
): boolean {
  if (!isIncludedInHistory(tx)) return false;
  if (tx.linkedEntryId) {
    for (const p of persons) {
      const entry = p.entries.find((e) => e.id === tx.linkedEntryId);
      if (entry) return isIncludedInHistory(entry);
    }
  }
  if (tx.relatedId) {
    const group = groups.find((g) => g.id === tx.relatedId);
    if (group) {
      const expense = group.expenses.find((x) => x.linkedTransactionId === tx.id);
      if (expense) return isIncludedInHistory(expense);
    }
  }
  return true;
}

/** Exact person-matching rule above. v4.2: tx.personId (the History person field) also matches. */
export function transactionMatchesPerson(
  tx: Transaction,
  person: BorrowLendPerson,
  groups: readonly BorrowLendGroup[]
): boolean {
  if (tx.personId === person.id) return true;
  if (tx.relatedId === person.id) return true;
  if (tx.linkedEntryId && person.entries.some((e) => e.id === tx.linkedEntryId)) return true;
  if (person.entries.some((e) => e.linkedTransactionId === tx.id)) return true;
  if (tx.relatedId) {
    const group = groups.find((g) => g.id === tx.relatedId);
    if (group) {
      const memberIds = [...group.memberIds, ...(group.removedMemberIds ?? [])];
      if (memberIds.includes(person.id)) return true;
    }
  }
  return false;
}

/** Person/group name to show beside a record in the History list, if linked. */
export function transactionContextLabel(
  tx: Transaction,
  persons: readonly BorrowLendPerson[],
  groups: readonly BorrowLendGroup[]
): string | null {
  if (tx.personId) {
    const person = persons.find((p) => p.id === tx.personId);
    if (person) return person.name;
  }
  if (tx.relatedId) {
    const person = persons.find((p) => p.id === tx.relatedId);
    if (person) return person.name;
    const group = groups.find((g) => g.id === tx.relatedId);
    if (group) return `Group: ${group.name}`;
  }
  if (tx.linkedEntryId) {
    for (const p of persons) {
      if (p.entries.some((e) => e.id === tx.linkedEntryId)) return p.name;
    }
  }
  return null;
}
