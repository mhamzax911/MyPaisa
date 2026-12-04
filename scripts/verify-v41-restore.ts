/**
 * v4.1 restore verification — run with:  npx tsx scripts/verify-v41-restore.ts
 *
 * Exercises the encrypted-backup path with SYNTHETIC data only:
 * envelope encode/decode round-trips (app-key + password), password-error
 * paths, envelope detection, and decode-then-validate for a v2-shaped
 * backup (the shape the v3.3 exporter produces once decrypted).
 *
 * It NEVER reads the user's real backup file or any decrypted record
 * content. The phone restore with the real file is still untested here
 * and is listed as such in TEST-REPORT-v4.1.md.
 */
import {
  BackupPasswordError,
  backupNeedsPassword,
  canEncryptBackups,
  decodeBackup,
  describeBackupFile,
  encodeBackup,
} from '../src/lib/backupCrypto';
import { validateBackupObject } from '../src/lib/backupValidation';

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

async function throwsPasswordError(promise: Promise<unknown>): Promise<BackupPasswordError | null> {
  try {
    await promise;
    return null;
  } catch (e) {
    return e instanceof BackupPasswordError ? e : null;
  }
}

/** Minimal v2-shaped backup (schemaVersion 2, one record per shape the validator requires). */
const SYNTHETIC_V2 = JSON.stringify({
  schemaVersion: 2,
  appName: 'My Paisa',
  exportedAt: '2026-12-04T00:00:00.000Z',
  transactions: [
    {
      id: 'tx-1',
      title: 'Synthetic salary',
      amount: 1000,
      type: 'income',
      mainCategory: 'Salary',
      category: 'Salary',
      date: '2026-12-04T00:00:00.000Z',
    },
  ],
  budgets: [],
  goals: [],
  borrowLend: [],
  fixedObligations: [],
  memories: [],
  savedAccounts: [],
  trackedItems: [],
  financialAccounts: [{ id: 'acc-1', name: 'Synthetic Cash', balance: 1000, createdAt: '2026-12-04T00:00:00.000Z' }],
  categories: [],
  borrowLendPersons: [],
  borrowLendGroups: [],
  userProfile: { name: 'Synthetic', hasCompletedAccountSetup: true },
});

async function main(): Promise<void> {
  console.log('v4.1 restore checks (synthetic data only):');
  console.log(`  WebCrypto available: ${canEncryptBackups()}`);

  // 1. Plain backups still validate (legacy path, unchanged).
  const plain = validateBackupObject(JSON.parse(SYNTHETIC_V2));
  check('plain v2 backup validates', plain.ok === true);
  if (plain.ok) check('plain v2 backup restores 2 records', plain.restored === 2, `got ${plain.restored}`);

  // 2. Plain text passes through decode untouched.
  check('decode passes plain JSON through', (await decodeBackup(SYNTHETIC_V2)) === SYNTHETIC_V2);
  check('plain backup does not need a password', backupNeedsPassword(SYNTHETIC_V2) === false);
  check(
    'plain backup described as plain',
    describeBackupFile(SYNTHETIC_V2).toLowerCase().includes('plain')
  );

  if (!canEncryptBackups()) {
    console.log('  SKIP envelope checks: WebCrypto unavailable in this environment.');
  } else {
    // 3. App-key envelope round-trip (protected:false, like the v3.3 default export).
    const enveloped = await encodeBackup(SYNTHETIC_V2);
    check('app-key envelope is a JSON envelope', enveloped.includes('"mypaisa-backup"'));
    check('app-key envelope is not protected', backupNeedsPassword(enveloped) === false);
    const decoded = await decodeBackup(enveloped);
    check('app-key envelope decodes to the original JSON', decoded === SYNTHETIC_V2);
    const decodedValid = validateBackupObject(JSON.parse(decoded));
    check('decoded app-key backup validates', decodedValid.ok === true);

    // 4. Password-protected envelope round-trip + error paths.
    const protectedEnv = await encodeBackup(SYNTHETIC_V2, 'synthetic-test-password');
    check('password envelope is protected', backupNeedsPassword(protectedEnv) === true);
    check(
      'protected envelope described as password-protected',
      describeBackupFile(protectedEnv).includes('password-protected')
    );
    check(
      'password envelope decodes with the password',
      (await decodeBackup(protectedEnv, 'synthetic-test-password')) === SYNTHETIC_V2
    );
    const noPassword = await throwsPasswordError(decodeBackup(protectedEnv));
    check('protected envelope without password throws BackupPasswordError', noPassword !== null);
    check(
      'missing-password error reports needsPassword=true',
      noPassword?.needsPassword === true,
      `got ${String(noPassword?.needsPassword)}`
    );
    const wrongPassword = await throwsPasswordError(decodeBackup(protectedEnv, 'wrong-password'));
    check('wrong password throws BackupPasswordError', wrongPassword !== null);
    check(
      'wrong-password error reports needsPassword=false',
      wrongPassword?.needsPassword === false,
      `got ${String(wrongPassword?.needsPassword)}`
    );

    // 5. Tampered UNPROTECTED envelope fails authentication (v4.2 P0-2(ii):
    //    reported as a damaged/incomplete file, NOT a password error —
    //    BackupPasswordError is only for protected envelopes).
    const parsed = JSON.parse(enveloped) as { data: string };
    const tamperedData = `${parsed.data.slice(0, -4)}AAAA`;
    const tampered = JSON.stringify({ ...parsed, data: tamperedData });
    const tamperErr = await throwsPasswordError(decodeBackup(tampered));
    let tamperMsg = '';
    try {
      await decodeBackup(tampered);
    } catch (e) {
      tamperMsg = e instanceof Error ? e.message : String(e);
    }
    check('tampered unprotected envelope is NOT a password error', tamperErr === null);
    check('tampered unprotected envelope reports damaged/incomplete file', /damaged|incomplete/i.test(tamperMsg), tamperMsg);

    // 6. Non-backup garbage passes through decode and fails validation cleanly.
    const garbage = 'not a backup at all {{{';
    check('garbage passes through decode', (await decodeBackup(garbage)) === garbage);
    check('garbage does not validate as a backup', validateBackupObject(garbage).ok === false);
  }

  console.log(`\n${checks - failures}/${checks} restore checks passed.`);
  if (failures > 0) process.exitCode = 1;
}

void main();
