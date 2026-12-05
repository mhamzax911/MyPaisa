/**
 * v4.1 verification — run with:  npx tsx scripts/verify-v41-features.ts
 *
 * Pure-function checks only (no DOM/storage, no user data, never the
 * backup file): settlement math (equal split + rounding remainder +
 * daily accumulation), checkbox flag defaults (undefined = history
 * shown), and the person-filter matching rules in src/lib/history.ts.
 *
 * It does NOT verify: rendered checkboxes, wallet-balance reversal on
 * a device, or the Android hardware-back listener — those need the
 * running app / a phone and are listed as unverified in the report.
 */

import { APP_VERSION } from '../src/lib/version';
import {
  equalSplit,
  greedySettlement,
  groupMemberBalances,
  personNet,
  round2,
  splitsMatchTotal,
} from '../src/lib/money';
import {
  isIncludedInHistory,
  isTransactionVisibleInHistory,
  transactionContextLabel,
  transactionMatchesPerson,
} from '../src/lib/history';
import type { BorrowLendGroup, BorrowLendPerson, Transaction } from '../src/types';

let failures = 0;
let checks = 0;

function check(name: string, cond: boolean, detail = ''): void {
  checks += 1;
  if (cond) {
    console.log(`  ok   ${name}`);
  } else {
    failures += 1;
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function tx(partial: Partial<Transaction>): Transaction {
  return {
    id: 'tx1',
    title: 'T',
    amount: 100,
    type: 'expense',
    mainCategory: 'OTHERS',
    category: 'OTHERS',
    date: '2026-12-01T00:00:00.000Z',
    paymentMethod: 'Other',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...partial,
  };
}

function main(): void {
  console.log('v4.1 checks: version constant');
  check('APP_VERSION is 4.3.0', (APP_VERSION as string) === '4.3.0', APP_VERSION);

  console.log('v4.1 checks: equal split + rounding remainder');
  const split100 = equalSplit(100, ['a', 'b', 'c']);
  check('100 / 3 sums to exactly 100', round2(split100.reduce((s, x) => s + x.amount, 0)) === 100, JSON.stringify(split100));
  check('100 / 3 last head absorbs remainder (33.34)', split100[2].amount === 33.34, JSON.stringify(split100));
  check('splitsMatchTotal(100/3)', splitsMatchTotal(split100, 100));
  const split10 = equalSplit(10, ['a', 'b', 'c']);
  check('10 / 3 sums to exactly 10', round2(split10.reduce((s, x) => s + x.amount, 0)) === 10, JSON.stringify(split10));
  const split1 = equalSplit(1, ['a', 'b', 'c']);
  check('1 / 3 sums to exactly 1 (no cent lost)', round2(split1.reduce((s, x) => s + x.amount, 0)) === 1, JSON.stringify(split1));
  check('equalSplit with no members is empty', equalSplit(50, []).length === 0);
  const splitEven = equalSplit(90, ['a', 'b', 'c']);
  check('90 / 3 is even (30 each)', splitEven.every((x) => x.amount === 30));

  console.log('v4.1 checks: group balances + greedy settlement');
  // A paid 100, shares 33.33/33.33/33.34: A is owed 66.67, B owes 33.33, C owes 33.34.
  const balances = groupMemberBalances([
    { personId: 'a', amount: 33.33, paid: 100 },
    { personId: 'b', amount: 33.33, paid: 0 },
    { personId: 'c', amount: 33.34, paid: 0 },
  ]);
  check('payer balance is -66.67 (is owed)', balances.find((b) => b.personId === 'a')?.balance === -66.67, JSON.stringify(balances));
  check('debtor balances are +33.33 / +33.34', balances.find((b) => b.personId === 'b')?.balance === 33.33 && balances.find((b) => b.personId === 'c')?.balance === 33.34);
  const settlement = greedySettlement(balances);
  check('settlement clears exactly the owed total', round2(settlement.reduce((s, x) => s + x.amount, 0)) === 66.67, JSON.stringify(settlement));
  check('settlement has 2 payments (B->A, C->A)', settlement.length === 2 && settlement.every((s) => s.toId === 'a'));
  check('settled balances produce no settlement', greedySettlement([{ personId: 'a', balance: 0 }, { personId: 'b', balance: 0 }]).length === 0);
  check('tiny balances under epsilon are ignored', greedySettlement([{ personId: 'a', balance: 0.004 }, { personId: 'b', balance: -0.004 }]).length === 0);

  console.log('v4.1 checks: daily accumulation');
  // Three daily food records: day1 A 300, day2 B 150, day3 A 90 — per-day
  // totals 300/150/90, running 300/450/540, A share 390, B share 150.
  const dailySplits = [
    { personId: 'a', amount: 150, paid: 300 },
    { personId: 'b', amount: 150, paid: 0 },
    { personId: 'a', amount: 75, paid: 0 },
    { personId: 'b', amount: 75, paid: 150 },
    { personId: 'a', amount: 45, paid: 90 },
    { personId: 'b', amount: 45, paid: 0 },
  ];
  const dailyBalances = groupMemberBalances(dailySplits);
  const aBal = dailyBalances.find((b) => b.personId === 'a')?.balance;
  const bBal = dailyBalances.find((b) => b.personId === 'b')?.balance;
  check('daily accumulation: A share 270, paid 390 -> -120', aBal === -120, `A=${aBal}`);
  check('daily accumulation: B share 270, paid 150 -> +120', bBal === 120, `B=${bBal}`);
  const dailySettlement = greedySettlement(dailyBalances);
  check('daily settlement: B pays A 120', dailySettlement.length === 1 && dailySettlement[0].fromId === 'b' && dailySettlement[0].toId === 'a' && dailySettlement[0].amount === 120, JSON.stringify(dailySettlement));

  console.log('v4.1 checks: history-flag defaults (undefined = shown)');
  check('undefined includeInHistory is shown', isIncludedInHistory({}) === true);
  check('undefined includeInHistory is shown (explicit undefined)', isIncludedInHistory({ includeInHistory: undefined }) === true);
  check('true is shown', isIncludedInHistory({ includeInHistory: true }) === true);
  check('false is hidden', isIncludedInHistory({ includeInHistory: false }) === false);
  check('null record is shown', isIncludedInHistory(null) === true);
  check('legacy transaction (no flag) is visible', isTransactionVisibleInHistory(tx({}), [], []) === true);
  check('transaction opted out is hidden', isTransactionVisibleInHistory(tx({ includeInHistory: false }), [], []) === false);
  const personWithHiddenEntry: BorrowLendPerson = {
    id: 'p1',
    name: 'Ali',
    createdAt: '2026-12-01T00:00:00.000Z',
    entries: [
      { id: 'e1', date: '2026-12-01T00:00:00.000Z', kind: 'lent', amount: 500, includeInHistory: false, linkedTransactionId: 'txL' },
    ],
  };
  check('linked tx of a hidden entry is hidden', isTransactionVisibleInHistory(tx({ id: 'txL', linkedEntryId: 'e1', relatedId: 'p1' }), [personWithHiddenEntry], []) === false);
  const personWithShownEntry: BorrowLendPerson = {
    ...personWithHiddenEntry,
    entries: [{ id: 'e1', date: '2026-12-01T00:00:00.000Z', kind: 'lent', amount: 500, linkedTransactionId: 'txL' }],
  };
  check('linked tx of a shown (undefined-flag) entry is visible', isTransactionVisibleInHistory(tx({ id: 'txL', linkedEntryId: 'e1', relatedId: 'p1' }), [personWithShownEntry], []) === true);
  const groupWithHiddenExpense: BorrowLendGroup = {
    id: 'g1',
    name: 'Mess',
    memberIds: ['p1'],
    expenses: [
      { id: 'x1', date: '2026-12-01T00:00:00.000Z', description: 'Food', payerPersonId: 'p1', totalAmount: 100, mode: 'equal', splits: [], includeInHistory: false, linkedTransactionId: 'txG' },
    ],
    createdAt: '2026-12-01T00:00:00.000Z',
  };
  check('linked tx of a hidden group expense is hidden', isTransactionVisibleInHistory(tx({ id: 'txG', relatedId: 'g1' }), [], [groupWithHiddenExpense]) === false);
  check('person net still counts a hidden entry (totals unchanged)', personNet(personWithHiddenEntry.entries) === 500);

  console.log('v4.1 checks: person-filter matching rules');
  const ali: BorrowLendPerson = {
    id: 'p1',
    name: 'Ali',
    createdAt: '2026-12-01T00:00:00.000Z',
    entries: [{ id: 'e1', date: '2026-12-01T00:00:00.000Z', kind: 'lent', amount: 500, signedDelta: 500, linkedTransactionId: 'txL' }],
  };
  const groups: BorrowLendGroup[] = [
    { id: 'g1', name: 'Mess', memberIds: ['p1', 'p2'], expenses: [], createdAt: '2026-12-01T00:00:00.000Z' },
    { id: 'g2', name: 'Trip', memberIds: ['p2'], removedMemberIds: ['p1'], expenses: [], createdAt: '2026-12-01T00:00:00.000Z' },
  ];
  check('relatedId match', transactionMatchesPerson(tx({ relatedId: 'p1' }), ali, groups) === true);
  check('linkedEntryId match', transactionMatchesPerson(tx({ linkedEntryId: 'e1' }), ali, groups) === true);
  check('linkedTransactionId match', transactionMatchesPerson(tx({ id: 'txL' }), ali, groups) === true);
  check('group membership match', transactionMatchesPerson(tx({ relatedId: 'g1' }), ali, groups) === true);
  check('removed-member group match (history kept)', transactionMatchesPerson(tx({ relatedId: 'g2' }), ali, groups) === true);
  check('unrelated relatedId does not match', transactionMatchesPerson(tx({ relatedId: 'p2' }), ali, groups) === false);
  check('free-text title alone does NOT match', transactionMatchesPerson(tx({ title: 'Lent to Ali' }), ali, groups) === false);
  check('plain unlinked transaction does not match', transactionMatchesPerson(tx({}), ali, groups) === false);
  check('context label is the person name', transactionContextLabel(tx({ relatedId: 'p1' }), [ali], groups) === 'Ali');
  check('context label is the group name', transactionContextLabel(tx({ relatedId: 'g1' }), [ali], groups) === 'Group: Mess');
  check('context label falls back via linkedEntryId', transactionContextLabel(tx({ linkedEntryId: 'e1' }), [ali], groups) === 'Ali');
  check('context label is null when unlinked', transactionContextLabel(tx({}), [ali], groups) === null);

  console.log(`\n${checks - failures}/${checks} checks passed.`);
  if (failures > 0) process.exit(1);
}

main();
