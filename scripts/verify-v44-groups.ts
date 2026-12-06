/**
 * v4.4 Groups-page verification — run with:  npx tsx scripts/verify-v44-groups.ts
 *
 * Job: groups get their OWN page (like Borrow & Lend), with a simple
 * first screen — list -> group -> Equal divide / Custom -> save — while
 * the v4.3 machinery underneath (payments, Owed/Paid/Pending, share
 * statements, month cycle) keeps working exactly as before.
 *
 * Covers (pure functions + source wiring; rendered behaviour is
 * phone-unverified, see TEST-REPORT-v4.4.md):
 *  1. Separate Groups page exists and is reachable from navigation;
 *     BorrowLendView no longer hosts a competing group system.
 *  2. Equal-divide math incl. uneven splits / rounding: remainder
 *     cents go ONE CENT EACH to the FIRST members, in order, and
 *     splits always reconcile exactly to the entered amount.
 *  3. Custom per-person records (single split, nobody pays at save).
 *  4. Per-person totals + person-only record filtering.
 *  5. Payment / pending / share / month-cycle still correct on top
 *     of v4.4-built records (partial + overpayment/credit).
 *  6. Legacy v4.2/v4.3 group data loads unchanged (normalisation only).
 *  7. Version + workflow pins for 4.4.0 / 44000 in both jobs.
 *  8. Hook-order shape of the new page (no hook after the first
 *     conditional branch — the v4.3 crash pattern).
 */
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { equalSplit, equalSplitFirstRemainder, round2, splitsMatchTotal } from '../src/lib/money';
import { normalizeGroups } from '../src/lib/groups';
import {
  buildCustomPersonRecord,
  buildDailyRecord,
  buildEqualDivideRecord,
  buildGroupPayment,
  buildNextMonthGroup,
  groupLedgerFor,
} from '../src/lib/groupLedger';
import { groupFullStatementText, groupPersonStatementText, ledgerReconciles } from '../src/lib/groupStatements';
import { APP_VERSION } from '../src/lib/version';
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
const sum = (xs: number[]): number => round2(xs.reduce((s, x) => s + x, 0));

function src(rel: string): string {
  return readFileSync(join(process.cwd(), rel), 'utf8');
}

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
    totalAmount: 100,
    mode: 'equal',
    splits: [
      { personId: 'a', amount: 50, paid: 50 },
      { personId: 'b', amount: 50, paid: 0 },
    ],
    ...over,
  } as GroupExpense;
}

function main(): void {
  // --- 1. Separate page + navigation wiring (source) ---
  console.log('v4.4 checks: separate Groups page + navigation');
  const groupsView = existsSync(join(process.cwd(), 'src/components/GroupsView.tsx')) ? src('src/components/GroupsView.tsx') : '';
  check('GroupsView.tsx exists', groupsView.length > 0);
  check('GroupsView exports GroupsView', groupsView.includes('export const GroupsView'));
  check('GroupsView shows the two big choices', groupsView.includes('Equal divide') && groupsView.includes('Custom'));
  check('GroupsView has New Group + group list', groupsView.includes('New Group') && groupsView.includes('No groups yet'));
  check('GroupsView has Save record + save-and-add-another', groupsView.includes('Save record') && groupsView.includes('Save &amp; add another person'));
  check('GroupsView keeps payment/share/month-cycle behind More options', groupsView.includes('More options') && groupsView.includes('Record payment') && groupsView.includes('Share full group record') && groupsView.includes('Start a new month'));
  check('GroupsView uses the person picker with Add New Person', groupsView.includes('PersonPicker') && groupsView.includes('Add New Person'));
  check('GroupsView consumes the group deep link', groupsView.includes('requestedGroupId') && groupsView.includes('clearRequestedGroup'));
  const app = src('src/App.tsx');
  check('App routes the groups tab to GroupsView', app.includes("case 'groups'") && app.includes('<GroupsView'));
  const nav = src('src/components/Navigation.tsx');
  check('Navigation has a top-level Groups tab', nav.includes("id: 'groups'") && nav.includes("label: 'Groups'"));
  check('Navigation Groups tab sits next to Borrow & Lend', nav.indexOf("id: 'borrow_lend'") !== -1 && nav.indexOf("id: 'groups'") > nav.indexOf("id: 'borrow_lend'"));
  const borrow = src('src/components/BorrowLendView.tsx');
  check('BorrowLendView links to the Groups page (single link, no second system)', borrow.includes("setActiveTab('groups')"));
  check('BorrowLendView has no groups tab branch', !borrow.includes("tab === 'groups'") && !borrow.includes('openGroupId'));
  check('BorrowLendView has no group create/list UI left', !borrow.includes('New group') && !borrow.includes('Create group') && !borrow.includes('borrowLendGroups'));
  check('BorrowLendView person detail still links group totals to Groups', borrow.includes('Open in Groups') && borrow.includes('openGroupDetail'));
  const ctx = src('src/state/FinancialContext.tsx');
  check('Context exposes openGroupDetail / requestedGroupId / clearRequestedGroup', ctx.includes('openGroupDetail') && ctx.includes('requestedGroupId') && ctx.includes('clearRequestedGroup'));
  check('openGroupDetail navigates to the groups tab', ctx.includes("navigateTo('groups')"));

  // --- 2. Equal-divide rounding: first-remainder rule, exact reconcile ---
  console.log('v4.4 checks: Equal divide math (first-remainder rule)');
  const s100 = equalSplitFirstRemainder(100, ['a', 'b', 'c']);
  check('100 / 3: first member gets the remainder cent (33.34, 33.33, 33.33)', s100[0].amount === 33.34 && s100[1].amount === 33.33 && s100[2].amount === 33.33, JSON.stringify(s100));
  check('100 / 3 sums to exactly 100', sum(s100.map((s) => s.amount)) === 100);
  check('100 / 3 passes splitsMatchTotal', splitsMatchTotal(s100, 100));
  const s10 = equalSplitFirstRemainder(10, ['a', 'b', 'c']);
  check('10 / 3: 3.34, 3.33, 3.33 sums to exactly 10', s10[0].amount === 3.34 && sum(s10.map((s) => s.amount)) === 10, JSON.stringify(s10));
  const s1000 = equalSplitFirstRemainder(1000, ['a', 'b', 'c', 'd', 'e', 'f', 'g']);
  check('1000 / 7: 142.86 x5 + 142.85 x2 (5 remainder cents to the first five), sums to exactly 1000', s1000.slice(0, 5).every((s) => s.amount === 142.86) && s1000.slice(5).every((s) => s.amount === 142.85) && sum(s1000.map((s) => s.amount)) === 1000, JSON.stringify(s1000));
  const s4 = equalSplitFirstRemainder(100, ['a', 'b', 'c', 'd']);
  check('100 / 4 is exact (25 each)', s4.every((s) => s.amount === 25));
  const s1 = equalSplitFirstRemainder(100, ['a']);
  check('100 / 1 is the whole amount', s1.length === 1 && s1[0].amount === 100);
  const sCent = equalSplitFirstRemainder(0.01, ['a', 'b', 'c']);
  check('0.01 / 3: one cent to the first member only, sums to 0.01', sCent[0].amount === 0.01 && sCent[1].amount === 0 && sCent[2].amount === 0 && sum(sCent.map((s) => s.amount)) === 0.01, JSON.stringify(sCent));
  const s3c = equalSplitFirstRemainder(0.03, ['a', 'b', 'c']);
  check('0.03 / 3 is 0.01 each', s3c.every((s) => s.amount === 0.01));
  check('empty member list splits to nothing', equalSplitFirstRemainder(100, []).length === 0);
  const sOrder = equalSplitFirstRemainder(100, ['b', 'a', 'c']);
  check('remainder follows the GIVEN order (first id gets the cent)', sOrder[0].personId === 'b' && sOrder[0].amount === 33.34 && sOrder[1].amount === 33.33);
  check('first-remainder split is deterministic', JSON.stringify(equalSplitFirstRemainder(100, ['a', 'b', 'c'])) === JSON.stringify(equalSplitFirstRemainder(100, ['a', 'b', 'c'])));
  check('first-remainder splits always have paid 0 (nobody pays at save)', equalSplitFirstRemainder(100, ['a', 'b']).every((s) => s.paid === 0));
  for (const [total, n] of [[99.99, 4], [250, 6], [7.77, 3], [1234.56, 5]] as const) {
    const ids = Array.from({ length: n }, (_, i) => `m${i}`);
    const sp = equalSplitFirstRemainder(total, ids);
    check(`${total} / ${n} reconciles exactly`, sum(sp.map((s) => s.amount)) === round2(total) && splitsMatchTotal(sp, total), JSON.stringify(sp));
  }
  // Legacy equalSplit is untouched (last head absorbs rounding).
  const legacy = equalSplit(100, ['a', 'b', 'c']);
  check('legacy equalSplit unchanged: last head absorbs remainder (33.34 last)', legacy[2].amount === 33.34 && legacy[0].amount === 33.33, JSON.stringify(legacy));

  // --- 3. Equal + Custom builders ---
  console.log('v4.4 checks: Equal / Custom record builders');
  const equalBuilt = buildEqualDivideRecord({ memberIds: ['a', 'b', 'c'], total: 100, date: '2026-12-05', note: 'Lunch' });
  check('Equal builder succeeds', equalBuilt.ok === true);
  if (equalBuilt.ok) {
    check('Equal record splits sum to the entered total', sum(equalBuilt.expense.splits.map((s) => s.amount)) === 100);
    check('Equal record is a v4.3 daily record (mode daily, meal Other)', equalBuilt.expense.mode === 'daily' && equalBuilt.expense.meal === 'Other');
    check('Equal record: nobody paid at save (all paid 0)', equalBuilt.expense.splits.every((s) => s.paid === 0));
    check('Equal record: present members are exactly the sharing members', JSON.stringify(equalBuilt.expense.presentMemberIds) === JSON.stringify(['a', 'b', 'c']));
    check('Equal record: first member is the remainder holder', equalBuilt.expense.splits[0].amount === 33.34);
    check('Equal record keeps the note as its description', equalBuilt.expense.description === 'Lunch');
  }
  const equalBlank = buildEqualDivideRecord({ memberIds: ['a', 'b'], total: 50, date: '2026-12-05' });
  check('Equal record without a note is labelled Equal divide', equalBlank.ok === true && equalBlank.ok && equalBlank.expense.description === 'Equal divide');
  check('Equal builder rejects no members', buildEqualDivideRecord({ memberIds: [], total: 50, date: '2026-12-05' }).ok === false);
  check('Equal builder rejects zero total', buildEqualDivideRecord({ memberIds: ['a', 'b'], total: 0, date: '2026-12-05' }).ok === false);
  check('Equal builder rejects a bad date', buildEqualDivideRecord({ memberIds: ['a', 'b'], total: 50, date: 'not-a-date' }).ok === false);
  const customBuilt = buildCustomPersonRecord({ personId: 'b', amount: 75, date: '2026-12-05', note: 'Extra item' });
  check('Custom builder succeeds', customBuilt.ok === true);
  if (customBuilt.ok) {
    check('Custom record has exactly one split for that person', customBuilt.expense.splits.length === 1 && customBuilt.expense.splits[0].personId === 'b' && customBuilt.expense.splits[0].amount === 75);
    check('Custom record total is that person amount', customBuilt.expense.totalAmount === 75);
    check('Custom record is a v4.3 daily record with nobody paid', customBuilt.expense.mode === 'daily' && customBuilt.expense.splits[0].paid === 0);
    check('Custom record keeps the note', customBuilt.expense.description === 'Extra item');
  }
  check('Custom builder rejects no person', buildCustomPersonRecord({ personId: '', amount: 75, date: '2026-12-05' }).ok === false);
  check('Custom builder rejects zero amount', buildCustomPersonRecord({ personId: 'b', amount: 0, date: '2026-12-05' }).ok === false);
  // Save-and-add-another is a UI loop over the same builder: two
  // independent records, each reconciling on its own.
  const c1 = buildCustomPersonRecord({ personId: 'a', amount: 40, date: '2026-12-05' });
  const c2 = buildCustomPersonRecord({ personId: 'b', amount: 60, date: '2026-12-05' });
  check('two Custom records in a row are independent and each reconciles', c1.ok && c2.ok && c1.expense.totalAmount === 40 && c2.expense.totalAmount === 60 && c1.expense.id !== c2.expense.id);
  const dailyCustom = buildDailyRecord({ presentIds: ['b'], mode: 'custom', customAmounts: { b: 75 }, date: '2026-12-05', meal: 'Other', description: 'Extra item' });
  check('Custom builder matches the v4.3 daily custom path (total + splits)', dailyCustom.ok && customBuilt.ok && dailyCustom.expense.totalAmount === customBuilt.expense.totalAmount && JSON.stringify(dailyCustom.expense.splits) === JSON.stringify(customBuilt.expense.splits));

  // --- 4. Per-person totals + person-only view ---
  console.log('v4.4 checks: per-person totals + person-only view');
  const group = mkGroup();
  if (equalBuilt.ok) group.expenses.push(equalBuilt.expense);
  if (customBuilt.ok) group.expenses.push(customBuilt.expense);
  const ledger = groupLedgerFor(group);
  check('ledger group total is Equal + Custom (100 + 75)', eq(ledger.groupTotal, 175), String(ledger.groupTotal));
  const owed = new Map(ledger.perPerson.map((r) => [r.personId, r]));
  check('per-person owed: a 33.34, b 108.33, c 33.33', eq(owed.get('a')?.owed ?? -1, 33.34) && eq(owed.get('b')?.owed ?? -1, 108.33) && eq(owed.get('c')?.owed ?? -1, 33.33), JSON.stringify(ledger.perPerson));
  check('per-person paid is 0 before any payment', ledger.perPerson.every((r) => r.paid === 0));
  check('per-person pending equals owed before any payment', ledger.perPerson.every((r) => eq(r.pending, r.owed)));
  check('ledger reconciles (sum pending = total - paid)', ledgerReconciles(group));
  const personOnly = group.expenses.filter((x) => x.payerPersonId === 'b' || x.splits.some((s) => s.personId === 'b'));
  check('person-only view for b shows both records (split in Equal, sole in Custom)', personOnly.length === 2);
  const personOnlyC = group.expenses.filter((x) => x.payerPersonId === 'c' || x.splits.some((s) => s.personId === 'c'));
  check('person-only view for c shows only the Equal record', personOnlyC.length === 1);
  check('person statement names the person + reconciles', (() => {
    const text = groupPersonStatementText(group, 'b', 'Rs', (id) => id.toUpperCase());
    return text.includes('B') && text.includes('Check: owed');
  })());
  check('full statement reconciles total = paid + pending', (() => {
    const text = groupFullStatementText(group, 'Rs', (id) => id.toUpperCase());
    return text.includes('Check: group total Rs175 = group paid Rs0 + group pending Rs175.');
  })());

  // --- 5. Payment / pending / share / month cycle on v4.4 records ---
  console.log('v4.4 checks: payments, pending, share, month cycle');
  const partial = buildGroupPayment({ group, personId: 'a', amount: 20, date: '2026-12-06' });
  check('partial payment builds without a warning when under pending', partial.ok === true && partial.ok && partial.warning === undefined);
  const paidGroup = mkGroup({ expenses: group.expenses, payments: partial.ok ? [partial.payment] : [] });
  const ledgerAfter = groupLedgerFor(paidGroup);
  check('partial payment lowers only that person pending (33.34 -> 13.34)', eq(ledgerAfter.perPerson.find((r) => r.personId === 'a')?.pending ?? -1, 13.34) && eq(ledgerAfter.perPerson.find((r) => r.personId === 'b')?.pending ?? -1, 108.33));
  check('ledger still reconciles after a partial payment', ledgerReconciles(paidGroup));
  const over = buildGroupPayment({ group, personId: 'a', amount: 200, date: '2026-12-06' });
  check('overpayment warns about credit', over.ok === true && over.ok && typeof over.warning === 'string' && over.warning.includes('credit'));
  const overGroup = mkGroup({ expenses: group.expenses, payments: over.ok ? [over.payment] : [] });
  const overLedger = groupLedgerFor(overGroup);
  check('overpayment shows as negative pending (credit), never clamped', (overLedger.perPerson.find((r) => r.personId === 'a')?.pending ?? 0) < 0);
  const cycled = buildNextMonthGroup(paidGroup, 'Hostel Mess — January 2027', ['a', 'b', 'c'], new Date('2026-12-31T00:00:00.000Z'));
  check('month cycle succeeds', cycled.ok === true);
  if (cycled.ok) {
    check('old group is archived with its ledger frozen', cycled.archived.status === 'archived' && eq(groupLedgerFor(cycled.archived).groupTotal, 175));
    check('new group starts empty with the same members', cycled.next.expenses.length === 0 && cycled.next.payments?.length === 0 && JSON.stringify(cycled.next.memberIds) === JSON.stringify(['a', 'b', 'c']));
    check('new group links back to the old group', cycled.next.previousGroupId === 'g1');
    check('new group ledger is separate (totals cannot mix)', eq(groupLedgerFor(cycled.next).groupTotal, 0));
  }

  // --- 6. Legacy v4.2/v4.3 data loads unchanged ---
  console.log('v4.4 checks: legacy group data loads unchanged');
  const legacyGroup = mkGroup({
    expenses: [
      mkExpense({ id: 'x1', mode: 'equal', totalAmount: 100, splits: [{ personId: 'a', amount: 50, paid: 50 }, { personId: 'b', amount: 50, paid: 0 }] }),
      mkExpense({ id: 'x2', mode: 'daily', meal: 'Lunch', totalAmount: 90, payerPersonId: 'b', presentMemberIds: ['a', 'b', 'c'], splits: [{ personId: 'a', amount: 30, paid: 0 }, { personId: 'b', amount: 30, paid: 0 }, { personId: 'c', amount: 30, paid: 0 }] }),
    ],
    settlements: [{ id: 's1', date: '2026-12-04T00:00:00.000Z', fromPersonId: 'b', toPersonId: 'a', amount: 10, createdAt: '2026-12-04T00:00:00.000Z' }],
    payments: [{ id: 'p1', date: '2026-12-05T00:00:00.000Z', personId: 'a', amount: 20, createdAt: '2026-12-05T00:00:00.000Z' }],
  });
  const healed = normalizeGroups([legacyGroup, mkGroup({ id: 'g2', name: 'Archived Mess', status: 'archived', archivedAt: '2026-11-30T00:00:00.000Z', expenses: [mkExpense({ id: 'x9' })] })]);
  check('both legacy groups survive normalisation', healed.length === 2);
  check('legacy expenses, payments and settlements are all kept', healed[0].expenses.length === 2 && healed[0].payments?.length === 1 && healed[0].settlements?.length === 1);
  check('archived legacy group stays archived', healed[1].status === 'archived');
  const legacyLedger = groupLedgerFor(healed[0]);
  check('legacy ledger total is 190 (100 + 90)', eq(legacyLedger.groupTotal, 190), String(legacyLedger.groupTotal));
  check('legacy ledger reconciles', ledgerReconciles(healed[0]));
  const healedMalformed = normalizeGroups([{ id: 'gm', name: 'Broken' } as never]);
  check('malformed stored group is healed, never dropped', healedMalformed.length === 1 && Array.isArray(healedMalformed[0].expenses));
  check('v4.4 Equal/Custom records normalise without loss', normalizeGroups([group])[0].expenses.length === 2);

  // --- 7. Version + workflow pins ---
  console.log('v4.4 checks: version + workflow');
  check('APP_VERSION is 4.4.0', APP_VERSION === '4.4.0', APP_VERSION);
  const pkg = JSON.parse(src('package.json')) as { version?: string };
  check('package.json version is 4.4.0', pkg.version === '4.4.0', String(pkg.version));
  const wf = src('.github/workflows/build-apk.yml');
  const debugJob = wf.split('release-apk:')[0];
  const releaseJob = wf.split('release-apk:')[1] ?? '';
  check('debug job pins versionCode 44000 / versionName 4.4.0', debugJob.includes('versionCode 44000') && debugJob.includes('versionName "4.4.0"'));
  check('release job pins versionCode 44000 / versionName 4.4.0', releaseJob.includes('versionCode 44000') && releaseJob.includes('versionName "4.4.0"'));
  check('no old version pins remain in the workflow', !wf.includes('43100') && !wf.includes('4.3.1'));
  check('workflow sed pattern matches Capacitor 8 defaults (versionCode 1 / "1.0" comment)', wf.includes('versionCode 1') && wf.includes('versionName "1.0"'));
  check('workflow keeps JDK 21 (temurin) in both jobs', (wf.match(/distribution: 'temurin'/g) ?? []).length === 2 && (wf.match(/java-version: '21'/g) ?? []).length === 2);

  // --- 8. Hook-order shape of the new page ---
  console.log('v4.4 checks: new-page hook-order shape');
  const gvLines = groupsView.split('\n');
  const hookIdx = gvLines.map((l, i) => (/^\s*(const|let|var)\s+.*=\s*use(State|Effect|Memo|Callback|Ref)\s*\(/.test(l) || /^\s*useModalBack\s*\(/.test(l) ? i : -1)).filter((i) => i >= 0);
  const branchIdx = gvLines.findIndex((l) => l === '  if (!activeGroup) {');
  check('every hook in GroupsView is declared before the home/detail branch', hookIdx.length > 0 && branchIdx > 0 && hookIdx.every((i) => i < branchIdx), `hooks@${hookIdx.join(',')} branch@${branchIdx}`);
  check('no signing material or fallback constant in the new code', !groupsView.includes('APP_FALLBACK_SECRET') && !/keystore|\.jks/i.test(groupsView));
  check('TransactionDetailModal hook fix still intact', src('src/components/TransactionDetailModal.tsx').includes('confirmDelete'));

  console.log(`\nverify-v44-groups: ${checks - failures}/${checks} checks passed.`);
  if (failures > 0) process.exit(1);
}

main();
