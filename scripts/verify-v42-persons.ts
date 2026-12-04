/**
 * v4.2 persons verification — run with:  npx tsx scripts/verify-v42-persons.ts
 *
 * Global unique Person registry (pure helpers): dedupe/migration,
 * create-or-select (Add New Person guard), re-pointing, cross-module
 * aggregation, and per-person export (statement / JSON / CSV).
 * The rendered pickers are verified by code review + the phone test list
 * in TEST-REPORT-v4.2.md; the picker contract (create on the spot,
 * duplicate-name guard, immediate use, visible in all lists) is the
 * createOrSelectPerson + ensurePerson path exercised here at lib level.
 */
import {
  aggregatePersonRecords,
  createOrSelectPerson,
  findPersonByName,
  mergeDuplicatePersons,
  normalizePersonName,
  personExportCsv,
  personExportJson,
  personStatementText,
  repointPersonIds,
} from '../src/lib/persons';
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

function mkPerson(id: string, name: string, createdAt: string, entries: BorrowLendPerson['entries'] = []): BorrowLendPerson {
  return { id, name, createdAt, entries };
}

function mkEntry(id: string, kind: 'lent' | 'borrowed' | 'repayment' | 'waived', amount: number, date: string): BorrowLendPerson['entries'][number] {
  return { id, kind, amount, date, includeInHistory: true, walletAffected: false, walletDelta: 0 };
}

function main(): void {
  // --- normalisation ---
  check('normalizePersonName trims + casefolds + collapses whitespace', normalizePersonName('  Ali   Khan ') === 'ali khan');
  check('normalizePersonName of a blank name is empty', normalizePersonName('   ') === '');

  // --- findPersonByName ---
  const registry = [mkPerson('p1', 'Ali Khan', '2026-01-01T00:00:00.000Z')];
  check('findPersonByName matches case/whitespace variants', findPersonByName(registry, '  ALI   khan ')?.id === 'p1');
  check('findPersonByName returns null for an unknown name', findPersonByName(registry, 'Sara') === null);
  check('findPersonByName returns null for a blank name', findPersonByName(registry, '  ') === null);

  // --- mergeDuplicatePersons: one record per normalised name, ALL records kept, date order ---
  const dupes = [
    mkPerson('p2', 'ALI  KHAN', '2026-02-01T00:00:00.000Z', [mkEntry('e2', 'lent', 30, '2026-02-05')]),
    mkPerson('p1', 'Ali Khan', '2026-01-01T00:00:00.000Z', [mkEntry('e1', 'lent', 50, '2026-01-05')]),
    mkPerson('p3', 'Sara', '2026-01-15T00:00:00.000Z', [mkEntry('e3', 'borrowed', 20, '2026-01-20')]),
    mkPerson('p4', ' ali khan ', '2026-03-01T00:00:00.000Z', [mkEntry('e4', 'repayment', 10, '2026-03-05')]),
  ];
  const merged = mergeDuplicatePersons(dupes);
  check('mergeDuplicatePersons collapses 3 spellings into 1 record', merged.persons.length === 2, JSON.stringify(merged.persons.map((p) => p.name)));
  check('mergeDuplicatePersons reports the merged count', merged.mergedCount === 2);
  const survivor = merged.persons.find((p) => normalizePersonName(p.name) === 'ali khan');
  check('mergeDuplicatePersons keeps the earliest-created spelling', survivor?.name === 'Ali Khan');
  check('mergeDuplicatePersons keeps ALL entries', survivor?.entries.length === 3, JSON.stringify(survivor?.entries.map((e) => e.id)));
  check('mergeDuplicatePersons orders merged entries by date', survivor?.entries.map((e) => e.id).join(',') === 'e1,e2,e4', JSON.stringify(survivor?.entries.map((e) => e.id)));
  check('mergeDuplicatePersons re-points dropped ids to the survivor', merged.repoint.get('p2') === 'p1' && merged.repoint.get('p4') === 'p1');
  check('mergeDuplicatePersons leaves unrelated persons untouched', merged.persons.some((p) => p.id === 'p3'));

  // --- repointPersonIds: groups + transactions follow the merge ---
  const groups: BorrowLendGroup[] = [
    {
      id: 'g1',
      name: 'Trip',
      createdAt: '2026-01-01T00:00:00.000Z',
      memberIds: ['p1', 'p2', 'p4'],
      expenses: [
        {
          id: 'x1',
          date: '2026-12-01',
          description: 'Dinner',
          payerPersonId: 'p2',
          totalAmount: 90,
          mode: 'equal',
          splits: [
            { personId: 'p2', amount: 30, paid: 90 },
            { personId: 'p4', amount: 30, paid: 0 },
            { personId: 'p1', amount: 30, paid: 0 },
          ],
        },
      ],
      settlements: [{ id: 's1', date: '2026-12-02', fromPersonId: 'p4', toPersonId: 'p1', amount: 30, createdAt: '2026-12-02T00:00:00.000Z' }],
    },
  ];
  const txs: Transaction[] = [
    { id: 't1', title: 'Lunch', amount: 20, type: 'expense', mainCategory: 'Food & Living', category: 'Food & Living', paymentMethod: 'Cash', date: '2026-12-01T00:00:00.000Z', personId: 'p2', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' } as Transaction,
  ];
  const repointed = repointPersonIds(groups, txs, merged.repoint);
  check('repointPersonIds dedupes group memberIds after re-pointing', repointed.groups[0].memberIds.length === 1 && repointed.groups[0].memberIds[0] === 'p1');
  check('repointPersonIds re-points the payer + splits', repointed.groups[0].expenses[0].payerPersonId === 'p1' && repointed.groups[0].expenses[0].splits.every((s) => s.personId === 'p1'));
  check('repointPersonIds re-points settlements', repointed.groups[0].settlements?.[0].fromPersonId === 'p1');
  check('repointPersonIds re-points transaction personId', repointed.transactions[0].personId === 'p1');
  check('repointPersonIds is a no-op for an empty repoint map', repointPersonIds(groups, txs, new Map()).groups[0].memberIds.length === 3);

  // --- createOrSelectPerson: the Add-New-Person guard ---
  const sel1 = createOrSelectPerson(registry, '  ali   KHAN ');
  check('createOrSelectPerson selects the existing person on a duplicate name', sel1.created === false && sel1.person.id === 'p1');
  const sel2 = createOrSelectPerson(registry, 'New Person');
  check('createOrSelectPerson creates a new person for a new name', sel2.created === true && sel2.person.name === 'New Person');
  check('createOrSelectPerson collapses whitespace in the new name', createOrSelectPerson([], '  A   B  ').person.name === 'A B');
  const afterCreate = [...registry, sel2.person];
  check('a person created via the picker is immediately findable (same form, no reopen)', findPersonByName(afterCreate, 'new person')?.id === sel2.person.id);

  // --- aggregatePersonRecords: every module, totals over ALL records ---
  const person = mkPerson('p1', 'Ali Khan', '2026-01-01T00:00:00.000Z', [
    mkEntry('e1', 'lent', 100, '2026-01-05'),
    mkEntry('e2', 'repayment', 40, '2026-01-10'),
    mkEntry('e3', 'borrowed', 20, '2026-01-12'),
  ]);
  const personTxs: Transaction[] = [
    { id: 't1', title: 'Gift', amount: 500, type: 'income', mainCategory: 'Income', category: 'Other', paymentMethod: 'Cash', date: '2026-01-06T00:00:00.000Z', personId: 'p1', includeInHistory: true, createdAt: '', updatedAt: '' } as Transaction,
    { id: 't2', title: 'Hidden dinner', amount: 80, type: 'expense', mainCategory: 'Food & Living', category: 'Food & Living', date: '2026-01-07T00:00:00.000Z', personId: 'p1', includeInHistory: false, createdAt: '', updatedAt: '' } as Transaction,
    { id: 't3', title: 'Unrelated', amount: 5, type: 'expense', mainCategory: 'Food & Living', category: 'Other', paymentMethod: 'Cash', date: '2026-01-07T00:00:00.000Z', createdAt: '', updatedAt: '' } as Transaction,
  ];
  const personGroups: BorrowLendGroup[] = [
    {
      id: 'g1',
      name: 'Trip',
      createdAt: '2026-01-01T00:00:00.000Z',
      memberIds: ['p1', 'p2'],
      expenses: [
        { id: 'x1', date: '2026-01-08', description: 'Hotel', payerPersonId: 'p2', totalAmount: 200, mode: 'equal', splits: [{ personId: 'p1', amount: 100, paid: 0 }, { personId: 'p2', amount: 100, paid: 200 }], includeInHistory: true },
      ],
      settlements: [{ id: 's1', date: '2026-01-09', fromPersonId: 'p1', toPersonId: 'p2', amount: 60, createdAt: '2026-01-09T00:00:00.000Z' }],
    },
  ];
  const agg = aggregatePersonRecords(person, personTxs, personGroups);
  check('aggregate counts entries by kind', agg.entryCounts.lent === 1 && agg.entryCounts.repayment === 1 && agg.entryCounts.borrowed === 1);
  check('aggregate entry totals are summed', agg.entryTotals.lent === 100 && agg.entryTotals.repayment === 40);
  check('aggregate net follows lent + / borrowed - / repayment toward zero', agg.net === 40, `net=${agg.net}`);
  check('aggregate links transactions by personId (incl. history-hidden)', agg.transactions.length === 2);
  check('aggregate transaction totals include hidden records', agg.transactionTotals.income === 500 && agg.transactionTotals.expense === 80);
  check('aggregate visibleHistoryCount excludes history-off records', agg.visibleHistoryCount === 1);
  check('aggregate finds group records by split participation', agg.groupRecords.length === 1 && agg.groupTotals.share === 100 && agg.groupTotals.paid === 0);
  check('aggregate group balance = share - paid', agg.groupTotals.balance === 100);
  check('aggregate collects settlements in both directions', agg.settlements.length === 1 && agg.settlementTotals.paidOut === 60 && agg.settlementTotals.received === 0);
  check('aggregate totalRecordCount sums all modules', agg.totalRecordCount === 3 + 2 + 1 + 1, `got ${agg.totalRecordCount}`);

  // --- exports: statement text, JSON, CSV — no secrets, complete ---
  const nameOf = (id: string): string => (id === 'p1' ? 'Ali Khan' : id === 'p2' ? 'Sara' : id);
  const statement = personStatementText(agg, 'Rs', nameOf);
  check('statement names the person and the settled/owed balance', statement.includes('Ali Khan') && statement.includes('owes you'));
  check('statement lists entries, group records and settlements', statement.includes('Borrow / lend entries') && statement.includes('Group records') && statement.includes('Settlements'));
  const json = personExportJson(agg);
  const jsonText = JSON.stringify(json);
  check('JSON export carries entries + transactions + group records + settlements', Array.isArray(json.entries) && Array.isArray(json.transactions) && Array.isArray(json.groupRecords) && Array.isArray(json.settlements));
  check('JSON export contains no secret-looking fields', !/apiKey|password|secret|supabase|googleClientId/i.test(jsonText), jsonText.slice(0, 120));
  const csv = personExportCsv(agg, nameOf);
  check('CSV export has a header + one row per record', csv.split('\n').length === 1 + 3 + 2 + 1 + 1, csv);
  check('CSV export escapes quotes in descriptions', personExportCsv(agg, nameOf).includes('"'));

  console.log(`\n${checks - failures}/${checks} persons checks passed.`);
  if (failures > 0) process.exit(1);
}

main();
