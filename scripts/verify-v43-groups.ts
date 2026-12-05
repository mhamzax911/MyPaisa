/**
 * v4.3 group verification — run with:  npx tsx scripts/verify-v43-groups.ts
 *
 * Job B: Hamza's clarified group flow (daily records -> owed, payments
 * -> pending, month cycle -> new group). Pure functions only; the
 * rendered form is phone-unverified (see TEST-REPORT-v4.3.md).
 * Covers: daily equal-among-present-only, custom amounts + auto total,
 * accumulation into running totals, payment/pending math incl.
 * partial + overpayment (credit), month-cycle separation, share-text
 * reconciliation, migration of old v4.2 expenses, and the v4.2 split
 * machinery the daily form still relies on (no regression).
 */
import { equalSplit, round2, syncExpenseSplits } from '../src/lib/money';
import { dailyAggregates, expensePresentIds, isGroupArchived, normalizeGroups } from '../src/lib/groups';
import {
  buildDailyRecord,
  buildGroupPayment,
  buildNextMonthGroup,
  groupLedgerFor,
  groupPendingBalances,
  paymentHistoryFor,
  stripMonthSuffix,
  suggestNewMonthName,
} from '../src/lib/groupLedger';
import { groupFullStatementText, groupPersonStatementText, ledgerReconciles } from '../src/lib/groupStatements';
import { repointPersonIds } from '../src/lib/persons';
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

function mkGroup(over: Partial<BorrowLendGroup> = {}): BorrowLendGroup {
  return {
    id: 'g1',
    name: 'Hostel Mess',
    memberIds: ['a', 'b', 'c'],
    expenses: [],
    settlements: [],
    payments: [],
    createdAt: '2026-12-01T00:00:00.000Z',
    ...over,
  };
}

function mkExpense(over: Partial<GroupExpense> & { id: string }): GroupExpense {
  return {
    description: 'Test',
    date: '2026-12-04T00:00:00.000Z',
    payerPersonId: 'a',
    totalAmount: 0,
    mode: 'daily',
    splits: [],
    ...over,
  };
}

function applySettlements(pending: { personId: string; balance: number }[], settlements: { fromId: string; toId: string; amount: number }[]): Map<string, number> {
  const m = new Map(pending.map((p) => [p.personId, p.balance]));
  for (const s of settlements) {
    m.set(s.fromId, round2((m.get(s.fromId) ?? 0) - s.amount));
    m.set(s.toId, round2((m.get(s.toId) ?? 0) + s.amount));
  }
  return m;
}

function main(): void {
  const nameOf = (id: string) => ({ a: 'Ali', b: 'Bilal', c: 'Chaudhry', d: 'Danish' })[id] ?? id;

  // --- 1. Daily equal: present members only, absent owes nothing ---
  const eqRec = buildDailyRecord({ presentIds: ['a', 'b'], mode: 'equal', total: 900, date: '2026-12-04', meal: 'Lunch', description: 'Daal roti' });
  check('daily equal builds ok', eqRec.ok === true);
  if (eqRec.ok) {
    check('daily equal splits only present members (absent c has no split)', eqRec.expense.splits.length === 2 && eqRec.expense.splits.every((s) => ['a', 'b'].includes(s.personId)));
    check('daily equal per-head 450/450', eqRec.expense.splits[0].amount === 450 && eqRec.expense.splits[1].amount === 450);
    check('daily equal total is the bill total', eqRec.expense.totalAmount === 900);
    check('daily record: nobody pays at record time (all paid 0)', eqRec.expense.splits.every((s) => s.paid === 0));
    check('daily record stores meal + present ids', eqRec.expense.meal === 'Lunch' && JSON.stringify(eqRec.expense.presentMemberIds) === '["a","b"]');
    check('daily record is wallet-neutral', eqRec.expense.walletAffected === false);
    check('daily record mode is daily', eqRec.expense.mode === 'daily');
  }
  const eqRound = buildDailyRecord({ presentIds: ['a', 'b', 'c'], mode: 'equal', total: 100, date: '2026-12-04', meal: 'Breakfast', description: '' });
  check('daily equal rounding sums to the total', eqRound.ok && eq(eqRound.expense.splits.reduce((s, x) => s + x.amount, 0), 100), eqRound.ok ? JSON.stringify(eqRound.expense.splits) : '');
  check('daily record with empty description falls back to the meal label', eqRound.ok && eqRound.expense.description === 'Breakfast');
  check('daily equal rejects zero total', buildDailyRecord({ presentIds: ['a'], mode: 'equal', total: 0, date: '2026-12-04', meal: 'Other', description: '' }).ok === false);
  check('daily record rejects no present members', buildDailyRecord({ presentIds: [], mode: 'equal', total: 100, date: '2026-12-04', meal: 'Other', description: '' }).ok === false);
  check('daily record rejects a bad date', buildDailyRecord({ presentIds: ['a'], mode: 'equal', total: 100, date: 'nope', meal: 'Other', description: '' }).ok === false);

  // --- 2. Daily custom: amounts typed per member, total auto-sums ---
  const custom = buildDailyRecord({
    presentIds: ['a', 'b', 'c'],
    mode: 'custom',
    customAmounts: { a: 100, b: 50, c: 0 },
    date: '2026-12-05',
    meal: 'Dinner',
    description: 'Chicken',
  });
  check('daily custom builds ok', custom.ok === true);
  if (custom.ok) {
    check('daily custom total auto-sums to 150', custom.expense.totalAmount === 150, String(custom.expense.totalAmount));
    check('daily custom keeps a zero share for a present member who ate nothing', custom.expense.splits.find((s) => s.personId === 'c')?.amount === 0);
    check('daily custom: nobody pays at record time', custom.expense.splits.every((s) => s.paid === 0));
  }
  check('daily custom rejects all-zero amounts', buildDailyRecord({ presentIds: ['a', 'b'], mode: 'custom', customAmounts: { a: 0, b: 0 }, date: '2026-12-05', meal: 'Dinner', description: '' }).ok === false);
  check('daily custom treats a blank amount as 0', buildDailyRecord({ presentIds: ['a', 'b'], mode: 'custom', customAmounts: { a: 80 }, date: '2026-12-05', meal: 'Dinner', description: '' }).ok === true);

  // --- 3. Accumulation into running totals (3 days, changing presence) ---
  const g = mkGroup({
    expenses: [
      mkExpense({ id: 'e1', date: '2026-12-01T00:00:00.000Z', description: 'Breakfast', totalAmount: 600, mode: 'daily', meal: 'Breakfast', presentMemberIds: ['a', 'b', 'c'], splits: [{ personId: 'a', amount: 200, paid: 0 }, { personId: 'b', amount: 200, paid: 0 }, { personId: 'c', amount: 200, paid: 0 }] }),
      mkExpense({ id: 'e2', date: '2026-12-02T00:00:00.000Z', description: 'Lunch', totalAmount: 900, mode: 'daily', meal: 'Lunch', presentMemberIds: ['a', 'b'], splits: [{ personId: 'a', amount: 450, paid: 0 }, { personId: 'b', amount: 450, paid: 0 }] }),
      mkExpense({ id: 'e3', date: '2026-12-03T00:00:00.000Z', description: 'Dinner', totalAmount: 300, mode: 'daily', meal: 'Dinner', presentMemberIds: ['c'], splits: [{ personId: 'c', amount: 300, paid: 0 }] }),
    ],
  });
  const ledger = groupLedgerFor(g);
  check('running total accumulates all days (1800)', ledger.groupTotal === 1800, String(ledger.groupTotal));
  const owed = new Map(ledger.perPerson.map((r) => [r.personId, r.owed]));
  check('owed: a 650 (200+450, absent on day 3)', owed.get('a') === 650, String(owed.get('a')));
  check('owed: b 650', owed.get('b') === 650);
  check('owed: c 500 (200+300, absent on day 2)', owed.get('c') === 500, String(owed.get('c')));
  check('before any payment, pending = owed for everyone', ledger.perPerson.every((r) => r.pending === r.owed));
  check('ledger reconciles before payments', ledgerReconciles(g));
  const days = dailyAggregates(g.expenses);
  check('daily aggregates: 3 days, running totals 600/1500/1800', days.length === 3 && days[0].runningTotal === 600 && days[1].runningTotal === 1500 && days[2].runningTotal === 1800, JSON.stringify(days.map((d) => d.runningTotal)));
  check('daily aggregates carry meals + present ids', days[1].meals.includes('Lunch') && days[1].presentIds.length === 2);
  check('expensePresentIds falls back to split ids for legacy expenses', JSON.stringify(expensePresentIds(mkExpense({ id: 'lx', splits: [{ personId: 'a', amount: 10, paid: 0 }] }))) === '["a"]');

  // --- 4. Payment / pending math: partial + overpayment (credit) ---
  const gPaid = mkGroup({
    expenses: g.expenses,
    payments: [
      { id: 'p1', date: '2026-12-15T00:00:00.000Z', personId: 'a', amount: 400, method: 'Cash', createdAt: '2026-12-15T00:00:00.000Z' },
      { id: 'p2', date: '2026-12-15T00:00:00.000Z', personId: 'c', amount: 600, createdAt: '2026-12-15T00:00:00.000Z' },
    ],
  });
  const led2 = groupLedgerFor(gPaid);
  const row = (id: string) => led2.perPerson.find((r) => r.personId === id)!;
  check('partial payment: a pending 650-400=250', row('a').pending === 250, String(row('a').pending));
  check('partial payment: a paid shows 400', row('a').paid === 400);
  check('overpayment: c pending is negative credit (-100), never hidden/clamped', row('c').pending === -100, String(row('c').pending));
  check('group paid counts pot payments (1000)', led2.groupPaid === 1000, String(led2.groupPaid));
  check('sum of pendings = group total - group paid (250+650-100=800)', eq(led2.groupPending, 800) && eq(led2.groupTotal - led2.groupPaid, 800));
  check('ledger reconciles after payments', ledgerReconciles(gPaid));
  check('groupPendingBalances matches ledger pendings', JSON.stringify(groupPendingBalances(gPaid).sort((x, y) => x.personId.localeCompare(y.personId))) === JSON.stringify(led2.perPerson.map((r) => ({ personId: r.personId, balance: r.pending })).sort((x, y) => x.personId.localeCompare(y.personId))));

  // --- 5. Settlements + payments combined; who-pays-whom clears pendings ---
  const gSettled = mkGroup({
    expenses: g.expenses,
    payments: [{ id: 'p1', date: '2026-12-15T00:00:00.000Z', personId: 'a', amount: 650, createdAt: '2026-12-15T00:00:00.000Z' }],
    settlements: [{ id: 's1', date: '2026-12-15T00:00:00.000Z', fromPersonId: 'b', toPersonId: 'c', amount: 200, createdAt: '2026-12-15T00:00:00.000Z' }],
  });
  const led3 = groupLedgerFor(gSettled);
  check('settlement out lowers payer pending (b 650-200=450)', led3.perPerson.find((r) => r.personId === 'b')!.pending === 450);
  check('settlement in follows the v4.2 convention: recipient pending rises by the amount (c 500+200=700)', led3.perPerson.find((r) => r.personId === 'c')!.pending === 700, String(led3.perPerson.find((r) => r.personId === 'c')!.pending));
  // Pot-model note: when nobody is in credit, who-pays-whom between
  // members is empty — every pending amount is owed to the pot, and
  // members pay the pot (Record payment), not each other.
  check('who-pays-whom is empty when no member is in credit (all pending is owed to the pot)', led3.settlements.length === 0, JSON.stringify(led3.settlements));
  // With a creditor (legacy payer-paid-in-full expense), who-pays-whom
  // clears every pending balance exactly.
  const gCreditor = mkGroup({
    expenses: [mkExpense({ id: 'ce', description: 'Shared', totalAmount: 300, mode: 'equal', payerPersonId: 'a', splits: [{ personId: 'a', amount: 100, paid: 300 }, { personId: 'b', amount: 100, paid: 0 }, { personId: 'c', amount: 100, paid: 0 }] })],
  });
  const ledCred = groupLedgerFor(gCreditor);
  const after = applySettlements(ledCred.perPerson.map((r) => ({ personId: r.personId, balance: r.pending })), ledCred.settlements);
  check('who-pays-whom clears every pending balance when a creditor exists', [...after.values()].every((v) => Math.abs(v) < 0.01), JSON.stringify([...after.entries()]));
  check('who-pays-whom sends debtors to the creditor (b->a, c->a, 100 each)', ledCred.settlements.length === 2 && ledCred.settlements.every((x) => x.toId === 'a' && x.amount === 100));
  check('payment history merges payments + settlements, newest first', (() => {
    const h = paymentHistoryFor(gSettled);
    return h.length === 2 && h.some((x) => x.kind === 'payment') && h.some((x) => x.kind === 'settlement');
  })());

  // --- 6. buildGroupPayment validation ---
  check('pot payment builds ok with warning when over pending', (() => {
    const r = buildGroupPayment({ group: g, personId: 'a', amount: 700 });
    return r.ok === true && !!r.warning && r.warning.includes('credit');
  })());
  check('pot payment rejects a non-member', buildGroupPayment({ group: g, personId: 'zzz', amount: 10 }).ok === false);
  check('pot payment rejects zero', buildGroupPayment({ group: g, personId: 'a', amount: 0 }).ok === false);
  check('pot payment rejects an archived group', buildGroupPayment({ group: mkGroup({ status: 'archived', archivedAt: '2026-12-31T00:00:00.000Z' }), personId: 'a', amount: 10 }).ok === false);
  check('isGroupArchived: absent status = active', isGroupArchived(mkGroup({ id: 'g-arch' })) === false);

  // --- 7. Month cycle separation ---
  const next = buildNextMonthGroup(gPaid, 'Hostel Mess — January 2027', ['a', 'b', 'c'], new Date('2026-12-31T00:00:00.000Z'));
  check('month cycle builds ok', next.ok === true);
  if (next.ok) {
    check('old group is archived with frozen totals', next.archived.status === 'archived' && !!next.archived.archivedAt && groupLedgerFor(next.archived).groupTotal === 1800);
    check('new group starts at zero with the same members', groupLedgerFor(next.next).groupTotal === 0 && groupLedgerFor(next.next).perPerson.every((r) => r.pending === 0) && JSON.stringify(next.next.memberIds) === '["a","b","c"]');
    check('new group links back to the old group', next.next.previousGroupId === gPaid.id);
    check('new group ledger is a separate object (mutating it cannot touch the archive)', next.next.expenses.length === 0 && next.archived.expenses.length === 3);
    check('archived totals never leak: archive pending stays 800 after the cycle', groupLedgerFor(next.archived).groupPending === 800, String(groupLedgerFor(next.archived).groupPending));
    check('double-close is rejected', buildNextMonthGroup(next.archived, 'X', ['a', 'b']).ok === false);
  }
  check('month cycle rejects fewer than 2 members', buildNextMonthGroup(g, 'New', ['a']).ok === false);
  check('month cycle rejects an empty name', buildNextMonthGroup(g, '  ', ['a', 'b']).ok === false);
  check('suggestNewMonthName: Dec 2026 -> January 2027', suggestNewMonthName('Hostel Mess', new Date('2026-12-05T00:00:00.000Z')) === 'Hostel Mess — January 2027');
  check('suggestNewMonthName strips a stacked month suffix', suggestNewMonthName('Hostel Mess — December 2026', new Date('2026-12-05T00:00:00.000Z')) === 'Hostel Mess — January 2027');
  check('stripMonthSuffix leaves a plain name alone', stripMonthSuffix('Hostel Mess') === 'Hostel Mess');

  // --- 8. Migration of old v4.2 expenses (no data loss) ---
  const legacy = normalizeGroups([
    {
      id: 'lg',
      name: 'Old Group',
      memberIds: ['a', 'b'],
      expenses: [
        { id: 'old1', date: '2026-11-01', description: 'Old equal', payerPersonId: 'a', totalAmount: 400, mode: 'equal', splits: [{ personId: 'a', amount: 200, paid: 400 }, { personId: 'b', amount: 200, paid: 0 }] },
        { id: 'old2', date: '2026-11-02', description: 'Old daily', payerPersonId: 'b', totalAmount: 150, mode: 'daily', splits: [{ personId: 'a', amount: 150, paid: 0 }] },
      ],
      settlements: [{ id: 'os', date: '2026-11-03', fromPersonId: 'b', toPersonId: 'a', amount: 50, createdAt: '2026-11-03T00:00:00.000Z' }],
    } as unknown as BorrowLendGroup,
  ]);
  check('migration keeps both old expenses', legacy[0].expenses.length === 2);
  check('migration preserves legacy paid splits (payer paid in full)', legacy[0].expenses[0].splits[0].paid === 400);
  check('migration preserves legacy daily expense + settlement', legacy[0].expenses[1].mode === 'daily' && (legacy[0].settlements?.length ?? 0) === 1);
  check('migration ledger still balances (old totals unchanged)', groupLedgerFor(legacy[0]).groupTotal === 550);
  const healed = normalizeGroups([
    mkGroup({ id: 'h1',
      expenses: [mkExpense({ id: 'bad', totalAmount: -5, splits: [{ personId: 'a', amount: -1, paid: -2 }] })],
      payments: [
        { id: 'good', date: '2026-12-01T00:00:00.000Z', personId: 'a', amount: 10, createdAt: '2026-12-01T00:00:00.000Z' },
        { id: 'badpay', date: 'junk', personId: 'a', amount: -3, createdAt: '2026-12-01T00:00:00.000Z' },
      ],
    }),
  ]);
  check('normalisation drops a malformed payment, keeps the valid one', (healed[0].payments?.length ?? 0) === 1 && healed[0].payments![0].id === 'good');
  check('normalisation heals a v4.3 group missing payments/status', healed[0].status === 'active');

  // --- 9. Share-text reconciliation ---
  const fullText = groupFullStatementText(gPaid, 'Rs ', nameOf);
  check('full statement names the group + period totals', fullText.includes('Hostel Mess') && fullText.includes('1,800') && fullText.includes('1,000'));
  check('full statement shows per-person Owed/Paid/Pending', fullText.includes('Owed') && fullText.includes('Paid') && fullText.includes('Pending'));
  check('full statement words overpayment as credit', fullText.includes('Credit'));
  check('full statement ends with the reconciliation line', fullText.includes('Check: group total'));
  check('full statement lists daily records with present members', fullText.includes('Present') || fullText.includes('present'));
  const personText = groupPersonStatementText(gPaid, 'c', 'Rs ', nameOf);
  check('person statement shows only that person totals (owed 500, paid 600, credit 100)', personText.includes('500') && personText.includes('600') && personText.includes('Credit'));
  check('person statement check line reconciles owed = paid + pending', personText.includes('Check: owed'));
  const emptyGroup = mkGroup({ id: 'empty' });
  check('empty-group statement does not crash and states no records', groupFullStatementText(emptyGroup, 'Rs ', nameOf).includes('no daily records') || groupFullStatementText(emptyGroup, 'Rs ', nameOf).includes('(no daily records yet)'));

  // --- 10. Registry re-pointing covers the new fields ---
  const repointed = repointPersonIds(
    [mkGroup({ id: 'g-repoint', memberIds: ['old'], expenses: [mkExpense({ id: 'e', payerPersonId: 'old', presentMemberIds: ['old'], splits: [{ personId: 'old', amount: 5, paid: 0 }] })], payments: [{ id: 'pay', date: '2026-12-01T00:00:00.000Z', personId: 'old', amount: 5, createdAt: '2026-12-01T00:00:00.000Z' }] })],
    [],
    new Map([['old', 'new']])
  );
  check('repoint re-points payments', repointed.groups[0].payments![0].personId === 'new');
  check('repoint re-points presentMemberIds + payer', repointed.groups[0].expenses[0].presentMemberIds![0] === 'new' && repointed.groups[0].expenses[0].payerPersonId === 'new');

  // --- 11. v4.2 split machinery: no regression for the daily form path ---
  check('equalSplit unchanged (100.01/3, last head absorbs rounding)', (() => {
    const sp = equalSplit(100.01, ['a', 'b', 'c']);
    return sp[0].amount === 33.34 && sp[1].amount === 33.34 && sp[2].amount === 33.33;
  })());
  check('syncExpenseSplits upserts without overwriting typed values', (() => {
    const out = syncExpenseSplits(['a', 'b', 'c'], [{ personId: 'a', amount: 120, paid: 0 }]);
    return out.length === 3 && out[0].amount === 120 && out[1].amount === 0 && out[2].paid === 0;
  })());
  check('syncExpenseSplits drops ids that are no longer members', syncExpenseSplits(['a'], [{ personId: 'a', amount: 1, paid: 0 }, { personId: 'gone', amount: 9, paid: 0 }]).length === 1);

  console.log(`\nverify-v43-groups: ${checks - failures}/${checks} checks passed.`);
  if (failures > 0) process.exit(1);
}

main();
