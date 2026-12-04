/**
 * P1 verification (v3.2) — run with:  npm run verify:p1
 *
 * Exercises the PURE P1 pieces that can run outside a browser:
 * transfer validation/single-delta, person signed nets + overpayment cap,
 * group splits/settlement/unique names, payment-method normalisation +
 * migration defaults, category seeding, v2→v3 person migration, backup
 * validation for the new stores, and a v2-fixture restore through the
 * storage engine (persons/categories/methods created, balances unchanged,
 * secrets still stripped).
 *
 * It does NOT verify rendered UI, double-tap behaviour in React, or a real
 * device — those need a browser/device and are listed as unverified in
 * the P1 report. The context-level "delta at most once" rules are
 * enforced by code structure (single delta path + walletDeltaApplied
 * flags + op-key guards) and were reviewed, not executed here.
 */
import { readFileSync } from 'node:fs';
import { StorageEngine } from '../src/database/indexed_db';
import { validateBackupObject } from '../src/lib/backupValidation';
import {
  applyTransferDeltas,
  capRepayment,
  defaultPaymentMethods,
  equalSplit,
  greedySettlement,
  groupMemberBalances,
  isGroupNameTaken,
  isSettled,
  migrateBorrowLendItems,
  normalizePaymentMethods,
  personNet,
  replaySignedDeltas,
  splitsMatchTotal,
  validateTransfer,
  type PersonEntryLike,
} from '../src/lib/money';
import { findDefinition, mainNames, seedCategories, subNames } from '../src/lib/categories';
import type { BorrowLendItem } from '../src/types';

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

async function main(): Promise<void> {
  console.log('P1 checks: transfers (single delta, insufficient-funds block)');
  const accounts = [
    { id: 'a1', balance: 1000 },
    { id: 'a2', balance: 200 },
  ];
  check('transfer over balance is blocked', validateTransfer(accounts, 'a1', 'a2', 1000.01) !== null);
  check('transfer equal to balance is allowed', validateTransfer(accounts, 'a1', 'a2', 1000) === null);
  check('transfer to self is blocked', validateTransfer(accounts, 'a1', 'a1', 10) !== null);
  check('transfer of zero/negative blocked', validateTransfer(accounts, 'a1', 'a2', 0) !== null);
  const moved = applyTransferDeltas(accounts, 'a1', 'a2', 300);
  check(
    'single transfer moves both sides exactly once, net zero',
    moved !== null && moved[0].balance === 700 && moved[1].balance === 500 && moved[0].balance + moved[1].balance === 1200
  );
  const reversed = moved ? applyTransferDeltas(moved, 'a2', 'a1', 300) : null;
  check('reversing a transfer restores both balances', reversed !== null && reversed[0].balance === 1000 && reversed[1].balance === 200);

  console.log('P1 checks: person nets (flip, settled, overpayment cap)');
  const entries = replaySignedDeltas([
    { kind: 'lent' as const, amount: 5000, walletAffected: false },
    { kind: 'repayment' as const, amount: 5000, walletAffected: false },
    { kind: 'borrowed' as const, amount: 2000, walletAffected: false },
  ]);
  check('lent then fully repaid then borrowed flips the net', personNet(entries) === -2000);
  check('settled when net is zero', isSettled(personNet(replaySignedDeltas([{ kind: 'lent' as const, amount: 100, walletAffected: false }, { kind: 'repayment' as const, amount: 100, walletAffected: false }]))));
  const cap = capRepayment(8000, 5000);
  check('repayment capped at outstanding, excess reported', cap.applied === 5000 && cap.excess === 3000);
  const cap2 = capRepayment(500, -500);
  check('repayment against a negative net caps at |net|', cap2.applied === 500 && cap2.excess === 0);
  const waived: PersonEntryLike[] = replaySignedDeltas([
    { kind: 'lent' as const, amount: 1000, walletAffected: false },
    { kind: 'waived' as const, amount: 400, walletAffected: false },
  ]);
  check('waived moves the net toward zero', personNet(waived) === 600);
  const replayedWaived = replaySignedDeltas(waived);
  check('waived entries never carry a wallet delta', replayedWaived.every((e) => (e.walletDelta ?? 0) === 0));

  console.log('P1 checks: groups (equal split, per-person edit, settlement, unique names)');
  const split = equalSplit(1000, ['p1', 'p2', 'p3']);
  check('equal split sums to the total', splitsMatchTotal(split, 1000));
  check('equal split is 333.33/333.33/333.34', split[0].amount === 333.33 && split[2].amount === 333.34);
  const edited = [
    { personId: 'p1', amount: 500, paid: 1000 },
    { personId: 'p2', amount: 300, paid: 0 },
    { personId: 'p3', amount: 200, paid: 0 },
  ];
  check('edited splits still match the total', splitsMatchTotal(edited, 1000));
  check('mismatched splits are rejected', !splitsMatchTotal(edited, 999));
  const balances = groupMemberBalances(edited);
  check('group balance = share − paid', balances.find((b) => b.personId === 'p1')?.balance === -500);
  const settlements = greedySettlement(balances);
  check(
    'greedy settlement clears everyone',
    settlements.length === 2 &&
      settlements.reduce((s, x) => s + x.amount, 0) === 500 &&
      settlements.every((x) => x.toId === 'p1')
  );
  check(
    'duplicate group name blocked case-insensitively',
    isGroupNameTaken([{ id: 'g1', name: 'Hostel Mess' }], 'hostel mess') &&
      !isGroupNameTaken([{ id: 'g1', name: 'Hostel Mess' }], 'Hostel Mess', 'g1')
  );

  console.log('P1 checks: payment methods (max 5, dedupe, migration defaults)');
  check(
    'dedupe is case-insensitive, trims, caps at 5',
    JSON.stringify(normalizePaymentMethods([' Online ', 'online', 'Card', 'card', 'Cash', 'QR', 'Extra'], 'X', 'wallet')) ===
      JSON.stringify(['Online', 'Card', 'Cash', 'QR', 'Extra'])
  );
  check('empty list falls back to the migration default', JSON.stringify(normalizePaymentMethods([], 'Cash in Hand', 'cash')) === JSON.stringify(['Cash']));
  check('cash defaults to Cash', JSON.stringify(defaultPaymentMethods('Cash', 'cash')) === JSON.stringify(['Cash']));
  check('bank defaults to Card+Online', JSON.stringify(defaultPaymentMethods('Meezan Bank', 'bank')) === JSON.stringify(['Card', 'Online']));
  check('JazzCash defaults to Online only', JSON.stringify(defaultPaymentMethods('JazzCash', 'wallet')) === JSON.stringify(['Online']));
  check('NayaPay defaults to Card+Online', JSON.stringify(defaultPaymentMethods('NayaPay', 'wallet')) === JSON.stringify(['Card', 'Online']));
  check('long method label is capped at 30 chars', normalizePaymentMethods(['a'.repeat(40)], 'X', 'wallet')[0].length === 30);

  console.log('P1 checks: categories (seed, lookup)');
  const seeded = seedCategories();
  check('seed covers all preset mains', mainNames(seeded).length === 11);
  check('seed has subs under Food & Living', subNames(seeded, 'Food & Living').includes('Groceries'));
  check('preset definition found case-insensitively', !!findDefinition(seeded, 'food & living', 'groceries'));
  check('unknown category not found', findDefinition(seeded, 'Pets') === undefined);

  console.log('P1 checks: v2 person migration (no balance change, ledger-only)');
  const oldItems: BorrowLendItem[] = [
    {
      id: 'bl1', personName: 'Ali', type: 'lent', totalAmount: 15000, repaidAmount: 5000, waivedAmount: 0,
      dueDate: '2026-09-15', contactPhone: '', notes: 'help', status: 'active', createdAt: '2026-10-01T09:00:00.000Z',
      entries: [
        { id: 'e1', date: '2026-10-01T09:00:00.000Z', type: 'lent', amount: 15000, notes: 'Initial' },
      ],
    },
    {
      id: 'bl2', personName: '  ali ', type: 'borrowed', totalAmount: 4000, repaidAmount: 4000, waivedAmount: 0,
      dueDate: '2026-10-20', status: 'settled', createdAt: '2026-10-20T09:00:00.000Z',
      entries: [
        { id: 'e2', date: '2026-10-20T09:00:00.000Z', type: 'borrowed', amount: 4000 },
        { id: 'e3', date: '2026-10-25T09:00:00.000Z', type: 'repaid', amount: 4000 },
      ],
    },
  ];
  const persons = migrateBorrowLendItems(oldItems);
  check('same-name items merge into one person', persons.length === 1 && persons[0].name === 'Ali');
  check('migrated net matches old outstanding (15000−5000−4000+4000)', personNet(persons[0].entries) === 10000);
  check('migrated entries are ledger-only', persons[0].entries.every((e) => e.walletAffected === false && (e.walletDelta ?? 0) === 0));
  check('settled cycle history is preserved', persons[0].entries.length === 4);

  console.log('P1 checks: backup validation for new stores');
  const v3 = validateBackupObject({
    schemaVersion: 3,
    appName: 'My Paisa',
    transactions: [
      { id: 't1', title: 'Transfer', amount: 500, type: 'transfer', mainCategory: 'OTHERS', category: 'Transfer', date: '2026-12-01', fromAccountId: 'a1', toAccountId: 'a2' },
    ],
    categories: [{ id: 'c1', main: 'Pets', sub: 'Food', isCustom: true, createdAt: '2026-12-01' }],
    borrowLendPersons: [{ id: 'p1', name: 'Ali', createdAt: '2026-12-01', entries: [{ id: 'e1', date: '2026-12-01', kind: 'lent', amount: 100 }] }],
    borrowLendGroups: [{ id: 'g1', name: 'Mess', memberIds: ['p1'], expenses: [] }],
    financialAccounts: [{ id: 'a1', name: 'JazzCash', balance: 100, paymentMethods: ['Online'] }],
  });
  check('v3 backup with new stores validates', v3.ok === true, v3.ok ? '' : (v3 as { message: string }).message);
  const badTransfer = validateBackupObject({
    schemaVersion: 3,
    transactions: [{ id: 't1', title: 'Bad', amount: 1, type: 'transfer', mainCategory: 'OTHERS', category: 'x', date: '2026-12-01' }],
  });
  check('transfer without endpoints is dropped', badTransfer.ok === false || (badTransfer.ok && badTransfer.data.transactions.length === 0));
  const tooManyMethods = validateBackupObject({
    schemaVersion: 3,
    financialAccounts: [{ id: 'a1', name: 'X', balance: 1, paymentMethods: ['1', '2', '3', '4', '5', '6'] }],
  });
  check('account with 6 methods is dropped', tooManyMethods.ok === false || (tooManyMethods.ok && tooManyMethods.data.financialAccounts.length === 0));

  console.log('P1 checks: v2 fixture restore through the storage engine');
  const fixture = readFileSync(new URL('./fixtures/v2-backup.json', import.meta.url), 'utf8');
  const engine = StorageEngine.getInstance();
  const result = await engine.importBackupJSON(fixture);
  check('v2 fixture still imports ok', result.ok, result.message);
  const data = await engine.loadAllData();
  check('v2 fixture migrates to exactly one person (Ali)', data.borrowLendPersons.length === 1 && data.borrowLendPersons[0].name === 'Ali');
  check('migrated person net is 10000 (no balance change)', personNet(data.borrowLendPersons[0].entries) === 10000);
  check('account balances unchanged by migration', data.financialAccounts.find((a) => a.name === 'Meezan Bank')?.balance === 145000);
  check('Meezan Bank methods defaulted to Card+Online', JSON.stringify(data.financialAccounts.find((a) => a.name === 'Meezan Bank')?.paymentMethods) === JSON.stringify(['Card', 'Online']));
  check('Cash in Hand methods defaulted to Cash', JSON.stringify(data.financialAccounts.find((a) => a.name === 'Cash in Hand')?.paymentMethods) === JSON.stringify(['Cash']));
  check('categories seeded on v2 restore', data.categories.length > 0 && mainNames(data.categories).includes('Food & Living'));
  check('legacy transactions gain explicit wallet flags', data.transactions.every((t) => typeof t.walletDeltaApplied === 'boolean'));
  const exported = await engine.exportBackupJSON();
  const parsed = JSON.parse(exported) as Record<string, unknown>;
  check('export round-trips persons', Array.isArray(parsed.borrowLendPersons) && (parsed.borrowLendPersons as unknown[]).length === 1);
  check('export round-trips categories', Array.isArray(parsed.categories) && (parsed.categories as unknown[]).length > 0);
  check('export round-trips payment methods', JSON.stringify(parsed.financialAccounts).includes('paymentMethods'));
  check('export still strips PIN hash', !exported.includes('pinHash') && !exported.includes('deadbeef'));
  check('export still strips the Gemini key', !exported.includes('SECRET-GEMINI-KEY'));
  const reimported = await engine.importBackupJSON(exported);
  check('exported v3 file re-imports ok', reimported.ok, reimported.message);
  const data2 = await engine.loadAllData();
  check('person survives the round-trip', data2.borrowLendPersons.length === 1 && personNet(data2.borrowLendPersons[0].entries) === 10000);

  console.log(`\n${checks - failures}/${checks} checks passed.`);
  if (failures > 0) process.exit(1);
}

void main().catch((e: unknown) => {
  console.error('verify-p1 crashed:', e);
  process.exit(1);
});
