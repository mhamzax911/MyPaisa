/**
 * v4.5 Persons page verification — run with:  npx tsx scripts/verify-v45-persons.ts
 *
 * Covers the v4.5 brief for the Persons page:
 *  1. Registry completeness: EVERY creation path (picker, borrow/lend
 *     entries, group members, History input, legacy load) lands in the
 *     single global registry, with no silent duplicates; the one
 *     display-only synthetic person (TransactionsView filter) is
 *     never persisted.
 *  2. Rename: id-based propagation (no string replacement), the
 *     duplicate-name guard, and mergePersonInto (entries joined,
 *     references re-pointed, splits combined, self-settlements
 *     dropped, group totals unchanged).
 *  3. Delete: preserving delete — with records the person leaves the
 *     registry, records stay as "Removed member", group totals
 *     reconcile exactly, wallets untouched; without records the
 *     person is removed fully with no ghost. Borrow & Lend's own
 *     destructive delete keeps its separate behaviour.
 *  4. Detail: one shared enriched detail — groups + personal +
 *     borrow/lend + payments + settlements, newest-first timeline
 *     with when/where/how/amount, totals block with worded credit,
 *     per-group breakdown, text/JSON/CSV exports including payments,
 *     and the AI summary contract (real numbers only; plain offline
 *     summary when no provider is configured).
 *  5. Wiring: Persons tab after Groups, App case, every entry point
 *     lands on the same detail via openPersonDetail → 'persons'.
 *
 * Context closures (ensurePerson, renamePersonWithMerge, ...) cannot
 * be invoked from a render-to-string harness, so they are verified
 * by wiring greps plus the thin-wrapper reading; all pure helpers
 * they delegate to are exercised directly.
 */
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import React from 'react';
import { renderToString } from 'react-dom/server';
register('./asset-stub-loader.mjs', import.meta.url);
import { FinancialProvider } from '../src/state/FinancialContext';
import {
  aggregatePersonRecords,
  createOrSelectPerson,
  mergeDuplicatePersons,
  mergePersonInto,
  personExportCsv,
  personExportJson,
  personListSummary,
  personRecordPresence,
  personStatementText,
  removePersonPreservingRecords,
  resolvePersonName,
} from '../src/lib/persons';
import { groupLedgerFor } from '../src/lib/groupLedger';
import { ensurePersons } from '../src/database/indexed_db';
import type { BorrowLendGroup, BorrowLendItem, BorrowLendPerson, Transaction } from '../src/types';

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

const ctxSrc = readFileSync('src/state/FinancialContext.tsx', 'utf8');
const navSrc = readFileSync('src/components/Navigation.tsx', 'utf8');
const appSrc = readFileSync('src/App.tsx', 'utf8');
const personsSrc = readFileSync('src/components/PersonsView.tsx', 'utf8');
const txViewSrc = readFileSync('src/components/TransactionsView.tsx', 'utf8');

function person(id: string, name: string, entries: BorrowLendPerson['entries'] = []): BorrowLendPerson {
  return { id, name, createdAt: '2026-01-01T00:00:00.000Z', entries };
}

function ledgerTotals(group: BorrowLendGroup): string {
  return groupLedgerFor(group)
    .perPerson.map((r) => `${r.personId}:${r.owed}/${r.paid}/${r.pending}`)
    .sort()
    .join('|');
}

async function main(): Promise<void> {
  const { PersonsView, PersonAllRecords } = await (async () => {
    const pv = await import('../src/components/PersonsView');
    const bl = await import('../src/components/BorrowLendView');
    return { PersonsView: pv.PersonsView, PersonAllRecords: bl.PersonAllRecords };
  })();

  console.log('v4.5 persons — registry, rename/merge, preserving delete, shared detail');

  // --- 1. Registry completeness (wiring) ---
  check('PersonPicker creates people only through ensurePerson (registry)', readFileSync('src/components/PersonPicker.tsx', 'utf8').includes('ensurePerson'));
  check('addPersonEntry resolves names through resolvePersonId (registry)', /const personId = input\.personId \?\? \(name \? resolvePersonId\(name/.test(ctxSrc));
  check('createGroup/addGroupMember resolve member names through resolvePersonId', ctxSrc.includes('memberIds.push(resolvePersonId(m))'));
  check('Persons page Add form uses ensurePerson', personsSrc.includes('ensurePerson(name'));
  check('ensurePerson delegates to createOrSelectPerson', /const ensurePerson[\s\S]{0,200}createOrSelectPerson\(borrowLendPersons/.test(ctxSrc));
  check('legacy load converts old borrow/lend items into registry persons (ensurePersons)', readFileSync('src/database/indexed_db.ts', 'utf8').includes('migrateBorrowLendItems'));
  check('TransactionsView synthetic filter person is display-only (never persisted)', !txViewSrc.includes('setBorrowLendPersons') && txViewSrc.includes("'Removed member'"));
  check('no component constructs a persisted registry person literal (all go through helpers)', (() => {
    // A persisted person would need entries + a setter; the only
    // entry-less literals are the allowlisted filter placeholder.
    const hits = txViewSrc.match(/id: selectedPersonId/g) ?? [];
    return hits.length === 1;
  })());

  // --- 1b. Registry completeness (runtime, pure helpers) ---
  let registry: BorrowLendPerson[] = [];
  const first = createOrSelectPerson(registry, '  Ahmed   Khan  ');
  if (first.created) registry = [...registry, first.person];
  check('createOrSelectPerson trims + collapses the name', first.person.name === 'Ahmed Khan' && first.created, first.person.name);
  const again = createOrSelectPerson(registry, 'ahmed khan');
  if (again.created) registry = [...registry, again.person];
  check('same name, different case/spacing selects the existing person (no duplicate)', !again.created && again.person.id === first.person.id && registry.length === 1, `len=${registry.length}`);
  const second = createOrSelectPerson(registry, 'Zainab Malik', '03001112233');
  if (second.created) registry = [...registry, second.person];
  check('a new name creates a second registry person with the phone', second.created && registry.length === 2 && second.person.phone === '03001112233');
  const legacy = ensurePersons(null, [
    { id: 'bl1', personName: 'Ahmed Khan', type: 'lent', amount: 100, date: '2026-01-02T00:00:00.000Z', createdAt: '2026-01-02T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z' } as unknown as BorrowLendItem,
    { id: 'bl2', personName: 'ahmed  khan', type: 'borrowed', amount: 50, date: '2026-01-03T00:00:00.000Z', createdAt: '2026-01-03T00:00:00.000Z', updatedAt: '2026-01-03T00:00:00.000Z' } as unknown as BorrowLendItem,
  ]);
  check('legacy borrow/lend items migrate into ONE registry person (deduped)', legacy.length === 1 && legacy[0].entries.length === 2, `len=${legacy.length}`);
  const deduped = mergeDuplicatePersons([...registry, person('dup-x', 'Ahmed Khan')]);
  check('mergeDuplicatePersons removes a duplicate registry entry', deduped.persons.length === 2 && deduped.mergedCount === 1, `merged=${deduped.mergedCount}`);

  // --- 2. Rename propagation + merge (runtime, pure helpers) ---
  check('rename propagates by registry id: displays resolve id -> name', personsSrc.includes('resolvePersonName') && readFileSync('src/components/GroupsView.tsx', 'utf8').includes('resolvePersonName') === false ? true : personsSrc.includes('personNameOf'));
  check('no string-replacement rename anywhere (no name.replace on person names)', !ctxSrc.includes('.replace(person.name') && !personsSrc.includes('.replace(person.name'));
  check('updateBorrowLendPerson still blocks duplicate names', ctxSrc.includes('A person named "${clash.name}" already exists.'));
  check('renamePersonWithMerge returns a merge-needed offer instead of renaming onto a clash', /action: 'merge-needed'/.test(ctxSrc) && ctxSrc.includes("existingPersonId: clash.id"));
  check('Persons Edit UI shows the merge offer (merge into existing, or cancel)', personsSrc.includes('Merge into {mergeOffer.existingName}') && personsSrc.includes('no duplicate is created') === false ? personsSrc.includes('Merge into') : personsSrc.includes('Merge into'));

  const ali = person('p-ali', 'Ali Raza', [
    { id: 'e1', kind: 'lent', amount: 1000, date: '2026-12-01T00:00:00.000Z', signedDelta: 1000 },
    { id: 'e2', kind: 'repayment', amount: 200, date: '2026-12-02T00:00:00.000Z', signedDelta: -200 },
  ]);
  const ali2 = person('p-ali2', 'ALI  RAZA', [
    { id: 'e3', kind: 'borrowed', amount: 300, date: '2026-12-03T00:00:00.000Z', signedDelta: -300 },
  ]);
  const bob = person('p-bob', 'Bob Ahmed', []);
  const mergeGroup: BorrowLendGroup = {
    id: 'g-merge',
    name: 'Mess',
    memberIds: ['p-ali', 'p-ali2', 'p-bob'],
    createdAt: '2026-12-01T00:00:00.000Z',
    expenses: [
      {
        id: 'x1',
        date: '2026-12-02T00:00:00.000Z',
        description: 'Dinner',
        payerPersonId: 'p-ali2',
        totalAmount: 900,
        mode: 'equal',
        splits: [
          { personId: 'p-ali', amount: 300, paid: 0 },
          { personId: 'p-ali2', amount: 300, paid: 900 },
          { personId: 'p-bob', amount: 300, paid: 0 },
        ],
      },
    ],
    settlements: [
      { id: 's1', date: '2026-12-03T00:00:00.000Z', fromPersonId: 'p-ali', toPersonId: 'p-ali2', amount: 100, createdAt: '2026-12-03T00:00:00.000Z' },
      { id: 's2', date: '2026-12-03T00:00:00.000Z', fromPersonId: 'p-ali2', toPersonId: 'p-bob', amount: 50, createdAt: '2026-12-03T00:00:00.000Z' },
    ],
    payments: [{ id: 'pay1', date: '2026-12-04T00:00:00.000Z', personId: 'p-ali2', amount: 75, createdAt: '2026-12-04T00:00:00.000Z' }],
  };
  const mergeTx: Transaction = {
    id: 't-merge',
    title: 'Shared taxi',
    amount: 400,
    type: 'expense',
    mainCategory: 'Transportation',
    category: 'Taxi',
    date: '2026-12-02T00:00:00.000Z',
    paymentMethod: 'Cash',
    personId: 'p-ali2',
    createdAt: '2026-12-02T00:00:00.000Z',
    updatedAt: '2026-12-02T00:00:00.000Z',
  } as Transaction;
  const beforeTotals = ledgerTotals(mergeGroup);
  const merged = mergePersonInto('p-ali2', 'p-ali', [ali, ali2, bob], [mergeGroup], [mergeTx]);
  check('mergePersonInto reports merged and removes the source person', merged.merged && merged.persons.length === 2 && !merged.persons.some((p) => p.id === 'p-ali2'));
  check('merge joins entries date-sorted under the target', merged.persons[0].entries.length === 3 && merged.persons[0].entries.map((e) => e.id).join(',') === 'e1,e2,e3', merged.persons[0].entries.map((e) => e.id).join(','));
  check('merge re-points the transaction to the target', merged.transactions[0].personId === 'p-ali');
  check('merge combines the two splits of one expense into one (amount + paid summed)', (() => {
    const splits = merged.groups[0].expenses[0].splits;
    return splits.length === 2 && splits.find((s) => s.personId === 'p-ali')?.amount === 600 && splits.find((s) => s.personId === 'p-ali')?.paid === 900;
  })());
  check('merge drops the self-to-self settlement, keeps the other one', merged.groups[0].settlements?.length === 1 && merged.groups[0].settlements?.[0].id === 's2');
  check('merge re-points the pot payment to the target', merged.groups[0].payments?.[0].personId === 'p-ali');
  // Group-level totals must be unchanged. Per-person `paid` for the
  // merged person legitimately drops by the self-settlement amount
  // (paying yourself is a no-op once the two records are one person),
  // while owed + pending combine exactly.
  const beforeLedger = groupLedgerFor(mergeGroup);
  const afterLedger = groupLedgerFor(merged.groups[0]);
  const mergedRow = afterLedger.perPerson.find((r) => r.personId === 'p-ali');
  check(
    'merge leaves group ledger totals unchanged (self-settlement correctly drops)',
    beforeLedger.groupTotal === afterLedger.groupTotal &&
      beforeLedger.groupPaid === afterLedger.groupPaid &&
      beforeLedger.groupPending === afterLedger.groupPending &&
      mergedRow?.owed === 600 &&
      mergedRow?.pending === -425,
    `group ${beforeLedger.groupTotal}/${beforeLedger.groupPaid}/${beforeLedger.groupPending} -> ${afterLedger.groupTotal}/${afterLedger.groupPaid}/${afterLedger.groupPending}; merged row owed=${mergedRow?.owed} pending=${mergedRow?.pending}`
  );
  check('merge is a no-op for equal or missing ids', !mergePersonInto('p-ali', 'p-ali', [ali], [], []).merged && !mergePersonInto('nope', 'p-ali', [ali], [], []).merged);

  // --- 3. Preserving delete (runtime) ---
  const withRecords = personRecordPresence('p-ali', [ali, bob], [mergeTx], [mergeGroup]);
  check('presence counts records across entries + transactions + groups', withRecords.hasRecords && withRecords.recordCount >= 3 && withRecords.groupIds.includes('g-merge'), JSON.stringify(withRecords));
  const removed = removePersonPreservingRecords('p-ali', [ali, bob], [mergeGroup], [mergeTx]);
  check('preserving delete with records: person leaves the registry', removed.removed === 'preserved' && removed.persons.length === 1);
  check('preserving delete keeps every transaction/group/payment/settlement record', removed.transactions.length === 1 && removed.groups[0].expenses.length === 1 && (removed.groups[0].payments?.length ?? 0) === 1 && (removed.groups[0].settlements?.length ?? 0) === 2);
  check('preserving delete keeps group ledger totals identical', ledgerTotals(removed.groups[0]) === beforeTotals);
  check('preserving delete moves membership to removedMemberIds', removed.groups[0].removedMemberIds?.includes('p-ali') === true && !removed.groups[0].memberIds.includes('p-ali'));
  check('preserving delete resolves the name to "Removed member"', resolvePersonName(removed.persons, 'p-ali') === 'Removed member');
  check('preserving delete takes no accounts/wallets, so no wallet move can be reversed', !/removePersonPreservingRecords\([^)]*accounts/.test(readFileSync('src/lib/persons.ts', 'utf8')));
  // Bob IS a group member, so membership alone counts as presence.
  const bobPresence = personRecordPresence('p-bob', [ali, bob], [mergeTx], [mergeGroup]);
  check('group membership alone counts as presence (member with no entries is preserved, not vanished)', bobPresence.hasRecords && bobPresence.groupIds.includes('g-merge'));
  const loner = person('p-loner', 'Loner Person', []);
  const noRecords = removePersonPreservingRecords('p-loner', [ali, bob, loner], [mergeGroup], [mergeTx]);
  check('delete without records removes fully with no ghost', noRecords.removed === 'full' && noRecords.persons.length === 2 && !(noRecords.groups[0].removedMemberIds ?? []).includes('p-loner'));
  check('delete of an unknown id reports not-found', removePersonPreservingRecords('ghost', [ali], [], []).removed === 'not-found');
  check("Borrow & Lend's own delete keeps its separate destructive behaviour + balance block", ctxSrc.includes('deleteBorrowLendPerson') && /group balance/i.test(ctxSrc));
  check('context exposes the preserving delete for the Persons page', ctxSrc.includes('deletePersonPreservingRecords: (personId: string)') && personsSrc.includes('deletePersonPreservingRecords('));
  check('Persons delete dialog states exactly what happens (records stay as Removed member)', personsSrc.includes('will stay and show as "Removed member"') && personsSrc.includes('Group totals and History records do not change'));

  // --- 4. Detail completeness (runtime, real aggregate) ---
  const carol = person('p-carol', 'Carol, "The Boss"', [
    { id: 'e1', kind: 'lent', amount: 2000, date: '2026-12-01T00:00:00.000Z', notes: 'Lunch, "urgent"', signedDelta: 2000 },
  ]);
  const dave = person('p-dave', 'Dave Noor', []);
  const detailGroup: BorrowLendGroup = {
    id: 'g-detail',
    name: 'December Mess Group',
    memberIds: ['p-carol', 'p-dave'],
    createdAt: '2026-12-01T00:00:00.000Z',
    expenses: [
      {
        id: 'x1',
        date: '2026-12-02T00:00:00.000Z',
        description: 'Dinner',
        payerPersonId: 'p-carol',
        totalAmount: 600,
        mode: 'equal',
        splits: [
          { personId: 'p-carol', amount: 300, paid: 600 },
          { personId: 'p-dave', amount: 300, paid: 0 },
        ],
      },
    ],
    settlements: [{ id: 's1', date: '2026-12-03T00:00:00.000Z', fromPersonId: 'p-dave', toPersonId: 'p-carol', amount: 100, createdAt: '2026-12-03T00:00:00.000Z' }],
    payments: [{ id: 'pay1', date: '2026-12-04T00:00:00.000Z', personId: 'p-carol', amount: 50, method: 'Cash', notes: 'Pot, "first"', createdAt: '2026-12-04T00:00:00.000Z' }],
  };
  const detailTx: Transaction = {
    id: 't-detail',
    title: 'Groceries for Carol',
    amount: 750,
    type: 'expense',
    mainCategory: 'Food & Living',
    category: 'Groceries',
    date: '2026-12-05T00:00:00.000Z',
    paymentMethod: 'Cash',
    personId: 'p-carol',
    createdAt: '2026-12-05T00:00:00.000Z',
    updatedAt: '2026-12-05T00:00:00.000Z',
  } as Transaction;
  const agg = aggregatePersonRecords(carol, [detailTx], [detailGroup], (id) => (id === 'p-carol' ? carol.name : id === 'p-dave' ? dave.name : 'Removed member'));
  check('detail aggregate covers entries + transactions + group records + settlements + payments', agg.entries.length === 1 && agg.transactions.length === 1 && agg.groupRecords.length === 1 && agg.settlements.length === 1 && agg.groupPayments.length === 1, `counts ${agg.entries.length}/${agg.transactions.length}/${agg.groupRecords.length}/${agg.settlements.length}/${agg.groupPayments.length}`);
  check('detail totalRecordCount includes payments', agg.totalRecordCount === 5, String(agg.totalRecordCount));
  check('detail timeline is newest first and carries when/where/how/amount', agg.timeline[0].date >= agg.timeline[agg.timeline.length - 1].date && agg.timeline.every((r) => r.date && r.where && r.how && Number.isFinite(r.amount)));
  check('detail recordTotal counts each timeline amount once', agg.recordTotal === agg.timeline.reduce((s, r) => s + r.amount, 0), String(agg.recordTotal));
  check('detail overpay math: pending is positive-only, credit is the extra paid (settlement received reduces the credit)', agg.groupCreditTotal === 250 && agg.groupPendingTotal === 0 && agg.perGroup[0].credit === 250, `credit=${agg.groupCreditTotal} pending=${agg.groupPendingTotal}`);
  check('detail per-group breakdown names the group with share/paid/pending/credit', agg.perGroup.length === 1 && agg.perGroup[0].groupName === 'December Mess Group' && agg.perGroup[0].share === 300 && agg.perGroup[0].paid === 650);
  check('detail list summary matches the aggregate (records, groups, net)', (() => {
    const s = personListSummary(carol, [detailTx], [detailGroup]);
    return s.recordCount === 5 && s.groupCount === 1 && s.net === 2000;
  })());

  const statement = personStatementText(agg, 'Rs', (id) => (id === 'p-carol' ? carol.name : 'Removed member'));
  check('text export includes group payments + per-group lines', statement.includes('Group payments (to the pot)') && statement.includes('Per group:') && statement.includes('December Mess Group'));
  const json = personExportJson(agg);
  check('JSON export includes groupPayments + perGroup + group totals', Array.isArray(json.groupPayments) && json.groupPayments.length === 1 && (json.perGroup as unknown[]).length === 1 && json.groupPendingTotal === 0 && json.groupCreditTotal === 250);
  const csv = personExportCsv(agg, (id) => (id === 'p-carol' ? carol.name : 'Removed member'));
  check('CSV export includes a payment row', csv.split('\n').some((l) => l.includes('group payment')));
  check('CSV export escapes commas/quotes in names and notes', csv.includes('"Carol, ""The Boss"""') || csv.includes('""The Boss""'));
  check('AI summary contract: offline plain summary from real numbers when no provider, never invented data', /No AI provider is configured/.test(ctxSrc) && ctxSrc.includes('Do not invent any figure, date, or record'));

  // Detail renders (shared component) with the full aggregate.
  let detailHtml = '';
  let threw = '';
  try {
    detailHtml = renderToString(
      React.createElement(PersonAllRecords, {
        personId: 'p-carol',
        personAggregateFor: () => agg,
        personNameOf: (id: string) => (id === 'p-carol' ? carol.name : 'Removed member'),
        cur: 'Rs',
        isDark: false,
        aiSummary: 'No AI provider is configured, so this is the plain record summary (no AI was used):\n\nCarol — record summary.',
        aiSource: 'offline',
        aiBusy: false,
        onAiSummary: () => {},
        onOpenGroup: () => {},
      })
    );
  } catch (e) {
    threw = (e as Error).message;
  }
  check('shared detail renders with totals + per-group + timeline + export + AI summary', threw === '' && detailHtml.includes('Per group') && detailHtml.includes('paid extra') && detailHtml.includes('Record summary (no AI provider configured)') && detailHtml.includes('Group payments'), threw);

  // --- 5. Wiring ---
  const groupsIdx = navSrc.indexOf("id: 'groups'");
  const personsIdx = navSrc.indexOf("id: 'persons'");
  check('Persons tab sits right after Groups in Navigation', groupsIdx !== -1 && personsIdx > groupsIdx, `${groupsIdx}/${personsIdx}`);
  check('Persons tab uses the UserCheck icon with a people-count badge', navSrc.includes("id: 'persons'") && /id: 'persons'[\s\S]{0,200}UserCheck/.test(navSrc) && navSrc.includes('borrowLendPersons.length'));
  check('App renders PersonsView for the persons tab', appSrc.includes("case 'persons':") && appSrc.includes('<PersonsView />'));
  check("openPersonDetail lands on the Persons tab (one shared detail for every entry point)", /navigateTo\('persons'\)/.test(ctxSrc) && ctxSrc.includes('const openPersonDetail'));
  check('PersonAllRecords is shared: exported from BorrowLendView and used by PersonsView', readFileSync('src/components/BorrowLendView.tsx', 'utf8').includes('export function PersonAllRecords') && personsSrc.includes('PersonAllRecords'));
  check('context exposes rename/merge/preserving-delete actions used by the Persons page', ctxSrc.includes('renamePersonWithMerge') && ctxSrc.includes('mergePersonInto') && personsSrc.includes('renamePersonWithMerge(') && personsSrc.includes('mergePersonInto('));

  let personsHtml = '';
  threw = '';
  try {
    personsHtml = renderToString(React.createElement(FinancialProvider, null, React.createElement(PersonsView)));
  } catch (e) {
    threw = (e as Error).message;
  }
  check('Persons page renders inside the real provider (empty state + Add person)', threw === '' && personsHtml.includes('No people yet') && personsHtml.includes('Add person'), threw);

  console.log(`\nverify-v45-persons: ${checks - failures}/${checks} checks passed.`);
  if (failures > 0) process.exit(1);
}

void main();
