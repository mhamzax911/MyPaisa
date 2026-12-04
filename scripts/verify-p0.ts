/**
 * P0 verification (v3.2) — run with:  npm run verify:p0
 *
 * Exercises the pure/storage pieces that can run outside a browser:
 * PIN hashing + lockout, backup validation/stripping, v2-fixture restore,
 * secret preservation rules, and fixed-bill monthly reset.
 *
 * It does NOT verify: the rendered lock screen, keypad countdown, profile
 * switching UI, or live server calls — those need a device/browser and are
 * listed as unverified in the P0 report. StorageEngine runs here against
 * its in-memory fallback (no IndexedDB/localStorage in Node).
 */
import { readFileSync } from 'node:fs';
import { StorageEngine, DEFAULT_PROFILE, resetStaleFixedBills } from '../src/database/indexed_db';
import { validateBackupObject } from '../src/lib/backupValidation';
import {
  clearPinLockState,
  hashPin,
  isPinLocked,
  pinLockRemainingSeconds,
  recordPinFailure,
  resetPinFailures,
  verifyPin,
} from '../src/lib/pinSecurity';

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

function freshEngine(): StorageEngine {
  // StorageEngine is a singleton; create a new logical instance via the
  // class only if the singleton was already used — here each run is a
  // fresh process, so getInstance() is fresh.
  return StorageEngine.getInstance();
}

async function main(): Promise<void> {
  console.log('P0 checks: PIN hashing + lockout');
  const hash = await hashPin('1234', 'salty-salt');
  check('hashPin returns a 64-char hex digest', typeof hash === 'string' && /^[0-9a-f]{64}$/.test(hash ?? ''));
  check('verifyPin accepts the right PIN', hash !== null && (await verifyPin('1234', hash, 'salty-salt')));
  check('verifyPin rejects a wrong PIN', hash !== null && !(await verifyPin('9999', hash, 'salty-salt')));
  check('verifyPin rejects a different salt', hash !== null && !(await verifyPin('1234', hash, 'other-salt')));

  clearPinLockState();
  check('not locked initially', !isPinLocked());
  for (let i = 0; i < 5; i++) recordPinFailure();
  check('locked after 5 failures', isPinLocked());
  check('lock remaining is 1..30 seconds', pinLockRemainingSeconds() >= 1 && pinLockRemainingSeconds() <= 30);
  resetPinFailures();
  check('lock cleared after success reset', !isPinLocked());

  console.log('P0 checks: backup validation');
  check('invalid JSON rejected', (await freshEngine().importBackupJSON('{nope')).ok === false);
  const wrongSchema = await freshEngine().importBackupJSON(JSON.stringify({ schemaVersion: 99, transactions: [] }));
  check('schema version 99 rejected with specific message', !wrongSchema.ok && wrongSchema.message.includes('99'));
  const stringSchema = await freshEngine().importBackupJSON(JSON.stringify({ schemaVersion: '2', transactions: [] }));
  check('string schema version rejected', !stringSchema.ok);
  const wrongApp = await freshEngine().importBackupJSON(JSON.stringify({ appName: 'OtherApp', transactions: [] }));
  check('wrong appName rejected', !wrongApp.ok && wrongApp.message.includes('OtherApp'));
  const noRecords = await freshEngine().importBackupJSON(JSON.stringify({ appName: 'My Paisa', schemaVersion: 2 }));
  check('file with no records rejected', !noRecords.ok && noRecords.message.includes('No My Paisa records'));
  const badShape = await freshEngine().importBackupJSON(JSON.stringify({ transactions: 'not-an-array' }));
  check('non-array store rejected, nothing written', !badShape.ok && badShape.message.includes('transactions'));
  const direct = validateBackupObject({ schemaVersion: 3, transactions: [{ id: 'x', title: 'T', amount: 1, type: 'income', mainCategory: 'Income', category: 'Income', date: '2026-12-01' }] });
  check('v3 shape validates', direct.ok === true);

  console.log('P0 checks: v2 fixture restore');
  const fixturePath = new URL('./fixtures/v2-backup.json', import.meta.url);
  const fixture = readFileSync(fixturePath, 'utf8');
  const engine = freshEngine();
  const result = await engine.importBackupJSON(fixture);
  // Valid records: 2 tx + 1 budget + 1 goal + 1 borrowLend + 2 bills +
  // 1 memory + 1 account + 1 tracked item + 2 financial accounts = 12.
  // The corrupt transaction is skipped.
  check('v2 fixture imports ok', result.ok, result.message);
  check('v2 fixture restored count is 12', result.restored === 12, `got ${result.restored}`);
  check('v2 fixture message reports the skipped record', result.message.includes('Skipped 1'));

  const exported = await engine.exportBackupJSON();
  check('export is schemaVersion 3', JSON.parse(exported).schemaVersion === 3);
  check('export contains no pinCode', !exported.includes('pinCode'));
  check('export contains no pinHash', !exported.includes('pinHash'));
  check('export contains no geminiApiKey', !exported.includes('geminiApiKey'));
  check('export contains no fixture secret value', !exported.includes('SECRET-GEMINI-KEY'));
  check('export contains no fixture PIN value', !exported.includes('deadbeef'));
  const parsed = JSON.parse(exported) as {
    financialAccounts: { balance: number; name: string }[];
    fixedObligations: { title: string; isPaid: boolean; lastPaidDate?: string }[];
    transactions: { id: string; amount: number }[];
  };
  check(
    'account balances preserved through v2 restore',
    parsed.financialAccounts.find((a) => a.name === 'Meezan Bank')?.balance === 145000 &&
      parsed.financialAccounts.find((a) => a.name === 'Cash in Hand')?.balance === 3000
  );
  check(
    'transaction amounts preserved (corrupt record dropped)',
    parsed.transactions.length === 2 && parsed.transactions.some((t) => t.id === 'v2-tx-1' && t.amount === 100000)
  );
  const rent = parsed.fixedObligations.find((o) => o.title === 'House Rent');
  const net = parsed.fixedObligations.find((o) => o.title === 'Internet Package');
  check('bill paid last month resets to unpaid', rent?.isPaid === false);
  check('bill paid last month keeps lastPaidDate', rent?.lastPaidDate === '2026-11-05T09:00:00.000Z');
  check('bill paid this month stays paid', net?.isPaid === true);

  console.log('P0 checks: secret preservation on import');
  engine.saveUserProfile({ ...DEFAULT_PROFILE, pinHash: 'keepme-hash', geminiApiKey: 'keepme-key', isPinProtected: true });
  const preserved = await engine.importBackupJSON(fixture);
  check('import with secrets present still ok', preserved.ok, preserved.message);
  const afterPreserve = await engine.loadAllData();
  check('current PIN hash kept across normal restore', afterPreserve.userProfile.pinHash === 'keepme-hash');
  check('current Gemini key kept across normal restore', afterPreserve.userProfile.geminiApiKey === 'keepme-key');
  const noPreserve = await engine.importBackupJSON(fixture, { preserveLocalSecrets: false });
  check('lock-screen restore ok', noPreserve.ok, noPreserve.message);
  const afterClear = await engine.loadAllData();
  check('lock-screen restore clears PIN hash', !afterClear.userProfile.pinHash);
  check('lock-screen restore clears PIN flag', afterClear.userProfile.isPinProtected === false);
  check('lock-screen restore does not restore a key from file', !afterClear.userProfile.geminiApiKey);

  console.log('P0 checks: export strips secrets set directly');
  engine.saveUserProfile({ ...DEFAULT_PROFILE, pinHash: 'abc123hash', geminiApiKey: 'k-secret-value', isPinProtected: true });
  const stripped = await engine.exportBackupJSON();
  check('directly-set key never appears in export', !stripped.includes('k-secret-value'));
  check('directly-set hash never appears in export', !stripped.includes('abc123hash'));

  console.log('P0 checks: fixed-bill reset helper');
  const now = new Date('2026-12-02T10:00:00.000Z');
  const bills = resetStaleFixedBills(
    [
      { id: 'a', title: 'Last month', amount: 1, dueDateDay: 1, category: 'OTHERS', isPaid: true, lastPaidDate: '2026-11-30T00:00:00.000Z' },
      { id: 'b', title: 'This month', amount: 1, dueDateDay: 1, category: 'OTHERS', isPaid: true, lastPaidDate: '2026-12-01T00:00:00.000Z' },
      { id: 'c', title: 'No date', amount: 1, dueDateDay: 1, category: 'OTHERS', isPaid: true },
      { id: 'd', title: 'Bad date', amount: 1, dueDateDay: 1, category: 'OTHERS', isPaid: true, lastPaidDate: 'not-a-date' },
      { id: 'e', title: 'Unpaid', amount: 1, dueDateDay: 1, category: 'OTHERS', isPaid: false, lastPaidDate: '2026-10-01T00:00:00.000Z' },
    ],
    now
  );
  check('earlier-month bill resets', bills[0].isPaid === false);
  check('this-month bill stays paid', bills[1].isPaid === true);
  check('bill without lastPaidDate resets to unpaid (v4.2 P1-16)', bills[2].isPaid === false);
  check('bill with unparseable date resets to unpaid (v4.2 P1-16)', bills[3].isPaid === false);
  check('unpaid bill untouched', bills[4].isPaid === false);

  console.log(`\n${checks - failures}/${checks} checks passed.`);
  if (failures > 0) process.exit(1);
}

void main().catch((e: unknown) => {
  console.error('verify-p0 crashed:', e);
  process.exit(1);
});
