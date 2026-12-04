/**
 * v4.2 groups verification — run with:  npx tsx scripts/verify-v42-groups.ts
 *
 * Property tests for the group engine (P0-0 + D1/D3/D5/D6/D11/D14/D15/D16/
 * D17): split syncing, equal-split refresh with manual edits, validation,
 * payment-minimal settlement, daily aggregates, and group normalisation.
 * Pure functions only — the rendered form is verified by code review + the
 * phone test list in TEST-REPORT-v4.2.md.
 */
import {
  equalSplit,
  optimalSettlement,
  applySettlementsToBalances,
  paidResidualWarning,
  parseAmountInput,
  refreshEqualSplits,
  syncExpenseSplits,
  validateGroupSplits,
} from '../src/lib/money';
import { dailyAggregates, normalizeGroups, participatingMemberIds } from '../src/lib/groups';
import type { BorrowLendGroup, GroupExpense } from '../src/types';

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

const eq = (a: number, b: number, eps = 0.005): boolean => Math.abs(a - b) < eps;

function mkExpense(over: Partial<GroupExpense> & { id: string }): GroupExpense {
  return {
    description: 'Test expense',
    totalAmount: 0,
    date: '2026-12-04',
    payerPersonId: 'a',
    mode: 'equal',
    splits: [],
    includeInHistory: true,
    walletAffected: false,
    ...over,
  };
}

function main(): void {
  // --- equalSplit: total rounded BEFORE splitting, last head absorbs rounding (D15) ---
  const split3 = equalSplit(100.01, ['a', 'b', 'c']);
  check('equalSplit(100.01, 3) sums to the total', eq(split3.reduce((s, x) => s + x.amount, 0), 100.01), JSON.stringify(split3));
  check('equalSplit rounding remainder follows member order (last head)', split3[0].amount === 33.34 && split3[1].amount === 33.34 && split3[2].amount === 33.33, JSON.stringify(split3));
  const split2 = equalSplit(10, ['a', 'b']);
  check('equalSplit(10, 2) is 5/5', split2[0].amount === 5 && split2[1].amount === 5);

  // --- parseAmountInput (P0-0 d) ---
  check('parse "12.50" → 12.5', parseAmountInput('12.50') === 12.5);
  check('parse ".5" → 0.5', parseAmountInput('.5') === 0.5);
  check('parse "5." → 5', parseAmountInput('5.') === 5);
  check('parse "1,000.50" → 1000.5 (thousands separator)', parseAmountInput('1,000.50') === 1000.5);
  check('parse "1,5" → 1.5 (single comma = decimal)', parseAmountInput('1,5') === 1.5);
  check('parse " 250 " → 250 (trimmed)', parseAmountInput(' 250 ') === 250);
  check('parse "" → null (empty is no amount, not 0)', parseAmountInput('') === null);
  check('parse "abc" → null', parseAmountInput('abc') === null);
  check('parse "12.345" rounds to 2dp', parseAmountInput('12.345') === 12.35);

  // --- syncExpenseSplits (P0-0 a): upsert, never overwrite, dedupe, drop non-members ---
  const synced = syncExpenseSplits(['a', 'b', 'c'], [
    { personId: 'a', amount: 25, paid: 25 },
    { personId: 'a', amount: 999, paid: 999 },
    { personId: 'gone', amount: 10, paid: 10 },
  ]);
  check('syncExpenseSplits keeps typed values (no overwrite)', synced.find((s) => s.personId === 'a')?.amount === 25);
  check('syncExpenseSplits dedupes by personId keeping first', synced.filter((s) => s.personId === 'a').length === 1);
  check('syncExpenseSplits upserts missing members with zeroes', synced.find((s) => s.personId === 'b')?.amount === 0 && synced.find((s) => s.personId === 'c')?.paid === 0);
  check('syncExpenseSplits drops ids that are no longer members', !synced.some((s) => s.personId === 'gone'));
  check('syncExpenseSplits returns one entry per member', synced.length === 3);

  // --- refreshEqualSplits (P0-0 c): manual edits survive, remainder distributed, invalid total untouched ---
  const refreshed = refreshEqualSplits(90, ['a', 'b', 'c'], [
    { personId: 'a', amount: 10, paid: 0 },
    { personId: 'b', amount: 0, paid: 0 },
    { personId: 'c', amount: 0, paid: 0 },
  ], new Set(['a']));
  check('refreshEqualSplits skips the manually edited member', refreshed !== null && refreshed.find((s) => s.personId === 'a')?.amount === 10);
  check('refreshEqualSplits distributes the remainder among the rest', refreshed !== null && refreshed.find((s) => s.personId === 'b')?.amount === 40 && refreshed.find((s) => s.personId === 'c')?.amount === 40);
  check('refreshEqualSplits returns null on invalid/empty total (shares untouched)', refreshEqualSplits(NaN, ['a'], [{ personId: 'a', amount: 7, paid: 0 }], new Set()) === null);
  check('refreshEqualSplits returns null when no members are included', refreshEqualSplits(50, [], [], new Set()) === null);

  // --- validateGroupSplits (P1-13 / D4) ---
  const members = ['a', 'b', 'c'];
  const good = validateGroupSplits(
    [
      { personId: 'a', amount: 30, paid: 90 },
      { personId: 'b', amount: 30, paid: 0 },
      { personId: 'c', amount: 30, paid: 0 },
    ],
    90,
    members,
    'a'
  );
  check('validateGroupSplits accepts a valid split (null = valid)', good === null, String(good));
  check('validateGroupSplits rejects a non-member split', validateGroupSplits([{ personId: 'x', amount: 1, paid: 0 }], 1, members, 'a') !== null);
  check('validateGroupSplits rejects duplicate personIds', validateGroupSplits([{ personId: 'a', amount: 1, paid: 0 }, { personId: 'a', amount: 1, paid: 0 }], 2, members, 'a') !== null);
  check('validateGroupSplits rejects negative amounts', validateGroupSplits([{ personId: 'a', amount: -1, paid: 0 }], -1, members, 'a') !== null);
  check('validateGroupSplits rejects a payer outside the group', validateGroupSplits([{ personId: 'a', amount: 1, paid: 0 }], 1, members, 'x') !== null);
  check('validateGroupSplits rejects splits whose shares do not sum to the total', validateGroupSplits([{ personId: 'a', amount: 10, paid: 0 }], 90, members, 'a') !== null);

  // --- paid residual warning (D5) ---
  check('paidResidualWarning is null when paid sums to the total', paidResidualWarning([{ personId: 'a', amount: 30, paid: 90 }, { personId: 'b', amount: 30, paid: 0 }], 90) === null);
  check('paidResidualWarning warns when paid != total', (paidResidualWarning([{ personId: 'a', amount: 30, paid: 50 }], 90) ?? '').length > 0);

  // --- optimalSettlement (D16): payment-minimal, exact for small groups ---
  // Balances are debtor-positive: balance > 0 = owes. Settlements use
  // fromId/toId; recorded settlements (fromPersonId/toPersonId) are the
  // input shape of applySettlementsToBalances.
  const toRecorded = (ps: { fromId: string; toId: string; amount: number }[]) =>
    ps.map((p) => ({ fromPersonId: p.fromId, toPersonId: p.toId, amount: p.amount }));
  const balances3 = [
    { personId: 'a', balance: 50 },
    { personId: 'b', balance: -30 },
    { personId: 'c', balance: -20 },
  ];
  const settle3 = optimalSettlement(balances3);
  check('optimalSettlement settles 3 people in 2 payments (minimal)', settle3.length === 2, JSON.stringify(settle3));
  const after3 = applySettlementsToBalances(balances3, toRecorded(settle3));
  check('optimalSettlement zeroes every balance', after3.every((b) => eq(b.balance, 0)), JSON.stringify(after3));
  const balances4 = [
    { personId: 'a', balance: 100 },
    { personId: 'b', balance: -40 },
    { personId: 'c', balance: -35 },
    { personId: 'd', balance: -25 },
  ];
  const settle4 = optimalSettlement(balances4);
  check('optimalSettlement settles 4 people in 3 payments (minimal)', settle4.length === 3, JSON.stringify(settle4));
  check('optimalSettlement never creates a non-positive payment', settle4.every((s) => s.amount > 0));
  // Greedy fallback above 7 non-zero balances still settles.
  const many = Array.from({ length: 9 }, (_, i) => ({ personId: `p${i}`, balance: i === 0 ? 80 : -10 }));
  const settleMany = optimalSettlement(many);
  const afterMany = applySettlementsToBalances(many, toRecorded(settleMany));
  check('optimalSettlement settles 9 balances (greedy fallback)', afterMany.every((b) => eq(b.balance, 0)), JSON.stringify(settleMany));
  // Rounding: shares that sum exactly, balances that sum to zero.
  const balancesRound = [
    { personId: 'a', balance: 33.34 },
    { personId: 'b', balance: -16.67 },
    { personId: 'c', balance: -16.67 },
  ];
  const settleRound = optimalSettlement(balancesRound);
  const afterRound = applySettlementsToBalances(balancesRound, toRecorded(settleRound));
  check('optimalSettlement handles cent rounding without residue', afterRound.every((b) => eq(b.balance, 0)), JSON.stringify(settleRound));
  // Recorded settlements move balances without touching expense totals (D11).
  const withRecorded = applySettlementsToBalances(balances3, [{ fromPersonId: 'a', toPersonId: 'b', amount: 30 }]);
  check('recorded settlement reduces the payer balance and the receiver claim', withRecorded.find((b) => b.personId === 'a')?.balance === 20 && withRecorded.find((b) => b.personId === 'b')?.balance === 0, JSON.stringify(withRecorded));

  // --- dailyAggregates (D17): share = spent, paid = paid, running total, ALL expenses ---
  const daily = dailyAggregates([
    mkExpense({ id: 'e1', totalAmount: 100, date: '2026-12-01', mode: 'daily', includeInHistory: true, splits: [{ personId: 'a', amount: 60, paid: 100 }, { personId: 'b', amount: 40, paid: 0 }] }),
    mkExpense({ id: 'e2', totalAmount: 50, date: '2026-12-01', mode: 'daily', includeInHistory: false, splits: [{ personId: 'a', amount: 50, paid: 50 }] }),
    mkExpense({ id: 'e3', totalAmount: 30, date: '2026-12-02', mode: 'daily', includeInHistory: true, splits: [{ personId: 'b', amount: 30, paid: 30 }] }),
  ]);
  check('dailyAggregates groups by date', daily.length === 2);
  const day1 = daily.find((d) => d.date === '2026-12-01');
  check('dailyAggregates day total includes history-off records (display-only contract)', day1?.total === 150, JSON.stringify(day1));
  check('dailyAggregates share = what the person spent that day', day1?.perPerson.find((p) => p.id === 'a')?.share === 110);
  check('dailyAggregates paid = what the person actually paid that day', day1?.perPerson.find((p) => p.id === 'a')?.paid === 150);
  check('dailyAggregates running total accumulates across days', daily[1]?.runningTotal === 180, JSON.stringify(daily[1]));
  check('dailyAggregates counts records per day', day1?.count === 2);

  // --- participatingMemberIds (D14) + normalizeGroups (D12) ---
  const group: BorrowLendGroup = {
    id: 'g1',
    name: '  Trip   Group  ',
    createdAt: '2026-01-01T00:00:00.000Z',
    memberIds: ['a', 'b'],
    expenses: [
      mkExpense({ id: 'e1', totalAmount: 90, payerPersonId: 'a', splits: [{ personId: 'a', amount: 30, paid: 90 }, { personId: 'b', amount: 30, paid: 0 }, { personId: 'c', amount: 30, paid: 0 }] }),
    ],
  };
  const healed = normalizeGroups([group as unknown as BorrowLendGroup, { id: 'g2', name: 'Broken' } as unknown as BorrowLendGroup]);
  check('normalizeGroups heals missing memberIds/expenses without dropping groups', healed.length === 2 && Array.isArray(healed[1].memberIds) && Array.isArray(healed[1].expenses));
  check('normalizeGroups collapses internal whitespace in the group name', healed[0].name === 'Trip Group', healed[0].name);
  const participants = participatingMemberIds(healed[0]);
  check('participatingMemberIds covers everyone who appears in splits (D14 input)', participants.includes('c') && participants.includes('a') && participants.includes('b'), JSON.stringify(participants));
  const malformed = normalizeGroups([
    {
      id: 'g3',
      name: 'Bad',
      createdAt: '2026-01-01T00:00:00.000Z',
      memberIds: ['a'],
      expenses: [mkExpense({ id: 'e9', totalAmount: -5, splits: [{ personId: 'a', amount: -5, paid: -1 }, { personId: 'a', amount: 5, paid: 0 }] })],
    } as unknown as BorrowLendGroup,
  ]);
  check('normalizeGroups clamps negative amounts/paid to >= 0', malformed[0].expenses[0].totalAmount === 0 && malformed[0].expenses[0].splits[0].amount === 0 && malformed[0].expenses[0].splits[0].paid === 0);
  check('normalizeGroups dedupes splits keeping first', malformed[0].expenses[0].splits.length === 1);

  console.log(`\n${checks - failures}/${checks} groups checks passed.`);
  if (failures > 0) process.exit(1);
}

main();
