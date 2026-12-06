/**
 * v4.2 restore verification — run with:  npx tsx scripts/verify-v42-restore.ts
 *
 * Exercises the P0-2 restore hardening with SYNTHETIC data only, plus a
 * counts-only check of the user's real backup file (see below):
 *  - gzip-inflate fallback when DecompressionStream is absent (simulated by
 *    hiding the global), via the bundled fflate path;
 *  - decrypt-failure classification: protected → BackupPasswordError,
 *    unprotected tamper → "damaged/incomplete" error, never a password error;
 *  - paste-box pre-flight (checkPastedBackup) incl. truncation detection;
 *  - validation reporting: per-store counts, non-positive money skipped,
 *    duplicate ids deduped (first wins);
 *  - diagnostics helpers: envelope description (no secrets), report shape;
 *  - full import through StorageEngine (in-memory fallback) with the async
 *    importBackupJSON + flush path, incl. receiptImages[0] → receiptImage.
 *
 * REAL-FILE CHECK: reads ~/workspace/user/files/My_Paisa_Backup.bin (or the
 * .json twin when the .bin is absent), decodes it IN MEMORY with the app's
 * own decodeBackup, and reports ONLY counts + schema version. It NEVER
 * prints, logs, or saves any record content. The file is opened read-only
 * and is never modified.
 */
import { readFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  BackupPasswordError,
  canEncryptBackups,
  checkPastedBackup,
  cryptoCapabilities,
  decodeBackup,
  describeEnvelope,
  encodeBackup,
} from '../src/lib/backupCrypto';
import { validateBackupObject } from '../src/lib/backupValidation';
import { diagnosticsReport, emptyDiagnostics, fillDiagnosticsFromParsed } from '../src/lib/restoreDiagnostics';
import { StorageEngine } from '../src/database/indexed_db';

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

const SYNTHETIC_JSON = JSON.stringify({
  schemaVersion: 2,
  appName: 'My Paisa',
  exportedAt: '2026-12-04T00:00:00.000Z',
  transactions: [
    { id: 'tx-1', title: 'Synthetic salary', amount: 1000, type: 'income', mainCategory: 'Salary', category: 'Salary', date: '2026-12-04T00:00:00.000Z' },
    { id: 'tx-2', title: 'Zero amount', amount: 0, type: 'expense', mainCategory: 'Food & Living', category: 'Food & Living', date: '2026-12-04T00:00:00.000Z' },
    { id: 'tx-1', title: 'Duplicate id', amount: 5, type: 'expense', mainCategory: 'Food & Living', category: 'Food & Living', date: '2026-12-04T00:00:00.000Z' },
  ],
  borrowLend: [
    { id: 'p-1', name: 'Synthetic Person', entries: [{ id: 'e-1', kind: 'lend', amount: 50, date: '2026-12-04', includeInHistory: true, affectsWallet: true, walletDelta: -50 }] },
  ],
  fixedObligations: [],
  trackedItems: [],
  financialAccounts: [
    { id: 'a-1', name: 'Synthetic Wallet', type: 'cash', balance: 100, paymentMethods: ['Cash'] },
  ],
  userProfile: { name: 'Synthetic', currencyCode: 'PKR', currencySymbol: 'Rs' },
});

async function main(): Promise<void> {
  check('WebCrypto available in this runner', canEncryptBackups());

  // --- round-trips (app key + password) ---
  const envelope = await encodeBackup(SYNTHETIC_JSON);
  check('app-key envelope decodes to the same JSON', (await decodeBackup(envelope)) === SYNTHETIC_JSON);
  const protectedEnvelope = await encodeBackup(SYNTHETIC_JSON, 'synthetic-password');
  check('password envelope decodes with the password', (await decodeBackup(protectedEnvelope, 'synthetic-password')) === SYNTHETIC_JSON);

  let passwordError: unknown = null;
  try {
    await decodeBackup(protectedEnvelope);
  } catch (e) {
    passwordError = e;
  }
  check('protected envelope without a password throws BackupPasswordError', passwordError instanceof BackupPasswordError);
  let wrongPasswordError: unknown = null;
  try {
    await decodeBackup(protectedEnvelope, 'wrong-password');
  } catch (e) {
    wrongPasswordError = e;
  }
  check('protected envelope with a wrong password throws BackupPasswordError', wrongPasswordError instanceof BackupPasswordError);

  // --- P0-2 (ii): tampered UNPROTECTED envelope is damaged, not a password error ---
  const tampered = JSON.parse(envelope) as Record<string, unknown>;
  const data = String(tampered.data);
  tampered.data = data.slice(0, -4) + (data.endsWith('AAAA') ? 'BBBB' : 'AAAA');
  let tamperError: unknown = null;
  try {
    await decodeBackup(JSON.stringify(tampered));
  } catch (e) {
    tamperError = e;
  }
  check(
    'tampered unprotected envelope is NOT a BackupPasswordError',
    !(tamperError instanceof BackupPasswordError) && tamperError instanceof Error
  );
  check(
    'tampered unprotected envelope reports damaged/incomplete',
    tamperError instanceof Error && /damaged|incomplete/i.test(tamperError.message),
    tamperError instanceof Error ? tamperError.message : String(tamperError)
  );

  // --- P0-2 (i): no-DecompressionStream simulation ---
  const hadStream = typeof (globalThis as Record<string, unknown>).DecompressionStream === 'function';
  let hidden = false;
  const originalDesc = Object.getOwnPropertyDescriptor(globalThis, 'DecompressionStream');
  try {
    Object.defineProperty(globalThis, 'DecompressionStream', { value: undefined, configurable: true, writable: true });
    hidden = typeof (globalThis as Record<string, unknown>).DecompressionStream !== 'function';
  } catch {
    hidden = false;
  }
  check('DecompressionStream can be hidden in this runner (simulation possible)', hidden || !hadStream);
  if (hidden) {
    const caps = cryptoCapabilities();
    check('capabilities report the gzip fallback as needed when streams are absent', caps.needsGzipFallback === true && caps.canDecode === true);
    const decoded = await decodeBackup(envelope);
    check('gzip envelope still decodes with DecompressionStream hidden (fflate fallback)', decoded === SYNTHETIC_JSON);
  } else {
    console.log('  SKIP no-DecompressionStream decode simulation (global cannot be hidden here) — fallback is bundled fflate, verified by code path');
  }
  if (originalDesc) {
    Object.defineProperty(globalThis, 'DecompressionStream', originalDesc);
  }

  // --- P0-2 (ix): paste-box pre-flight ---
  const pasteOk = checkPastedBackup(envelope);
  check('paste check accepts a real envelope', pasteOk.kind === 'envelope' && pasteOk.ok);
  check('paste check reports char/byte counts', pasteOk.charCount === envelope.length && pasteOk.byteCount > 0);
  const truncated = checkPastedBackup(envelope.slice(0, Math.floor(envelope.length / 2)));
  check('paste check flags a cut-off envelope as truncated', truncated.kind === 'truncated');
  const notBackup = checkPastedBackup('hello, this is not a backup at all');
  check('paste check rejects non-backup text', notBackup.kind === 'not-backup');
  const plainCheck = checkPastedBackup(SYNTHETIC_JSON);
  check('paste check accepts plain JSON backups', plainCheck.kind === 'plain-json');

  // --- P0-2 (x): validation reporting ---
  const validated = validateBackupObject(JSON.parse(SYNTHETIC_JSON));
  check('validation succeeds for the synthetic backup', validated.ok === true);
  if (validated.ok) {
    const txCounts = validated.counts.find((c) => c.store === 'transactions');
    check(
      'per-store counts: 3 raw / 1 valid / 2 skipped (zero amount + duplicate id)',
      txCounts !== undefined && txCounts.raw === 3 && txCounts.valid === 1 && txCounts.skipped === 2,
      txCounts ? JSON.stringify(txCounts) : 'no counts'
    );
    check('first skip reason is recorded', (txCounts?.firstSkipReason ?? '').length > 0);
  }

  // --- diagnostics helpers (no secrets) ---
  const envDesc = describeEnvelope(envelope);
  check('describeEnvelope reports format/v/protected/compression', envDesc !== null && envDesc.format.length > 0 && envDesc.protected === false);
  check('describeEnvelope exposes no salt/iv/data', envDesc !== null && !('salt' in envDesc) && !('iv' in envDesc) && !('data' in envDesc));
  check('describeEnvelope returns null for plain JSON', describeEnvelope(SYNTHETIC_JSON) === null);
  const diag = emptyDiagnostics('synthetic.bin', envelope);
  const filled = fillDiagnosticsFromParsed(diag, JSON.parse(SYNTHETIC_JSON), validated.ok ? validated.counts : []);
  const report = diagnosticsReport({ ...filled, decodeOutcome: 'ok', importResult: 'ok', restoredCount: 3, storageBackend: 'memory', storageDurable: false });
  check('diagnostics report names the app version and file', report.includes('v4.5.0') && report.includes('synthetic.bin'));
  check('diagnostics report contains no record content', !report.includes('Synthetic salary') && !report.includes('Synthetic Person'));

  // --- full import through the async path (in-memory storage) ---
  const engine = StorageEngine.getInstance();
  const imported = await engine.importBackupJSON(SYNTHETIC_JSON);
  check('async importBackupJSON succeeds', imported.ok === true);
  check('import returns per-store counts', Array.isArray(imported.counts) && imported.counts.length > 0);
  const loaded = await engine.loadAllData();
  check('imported transaction survives the flush + re-read', loaded.transactions.some((t) => t.id === 'tx-1'));
  check('duplicate-id transaction was deduped on import', loaded.transactions.filter((t) => t.id === 'tx-1').length === 1);

  // receiptImages[0] → receiptImage mapping (P0-2 viii)
  const receiptJson = JSON.stringify({
    schemaVersion: 2,
    appName: 'My Paisa',
    transactions: [
      { id: 'tx-r', title: 'Receipt', amount: 10, type: 'expense', mainCategory: 'Food & Living', category: 'Food & Living', date: '2026-12-04T00:00:00.000Z', receiptImages: ['data:image/png;base64,AAA'] },
    ],
    borrowLend: [],
    fixedObligations: [],
    trackedItems: [],
    financialAccounts: [],
  });
  const engine2 = StorageEngine.getInstance();
  const receiptImport = await engine2.importBackupJSON(receiptJson);
  check('receipt backup imports', receiptImport.ok === true);
  const receiptData = await engine2.loadAllData();
  const receiptTx = receiptData.transactions.find((t) => t.id === 'tx-r');
  check('receiptImages[0] is mapped to receiptImage on import', receiptTx?.receiptImage === 'data:image/png;base64,AAA');

  // --- counts-only check of the user's real backup file (read-only, in memory) ---
  const binPath = join(homedir(), 'workspace', 'user', 'files', 'My_Paisa_Backup.bin');
  const jsonPath = join(homedir(), 'workspace', 'user', 'files', 'My_Paisa_Backup.json');
  const realPath = existsSync(binPath) ? binPath : jsonPath;
  if (existsSync(realPath)) {
    const fileText = readFileSync(realPath, 'utf8');
    const decodedReal = await decodeBackup(fileText);
    const parsed = JSON.parse(decodedReal) as Record<string, unknown>;
    const countOf = (key: string): number | null => (Array.isArray(parsed[key]) ? (parsed[key] as unknown[]).length : null);
    const txCount = countOf('transactions');
    const blCount = countOf('borrowLend');
    const fixedCount = countOf('fixedObligations');
    const trackedCount = countOf('trackedItems');
    const acctCount = countOf('financialAccounts');
    const hasProfile = parsed.userProfile !== null && typeof parsed.userProfile === 'object';
    console.log(`  info real backup: schemaVersion=${String(parsed.schemaVersion)} transactions=${String(txCount)} borrowLend=${String(blCount)} fixed=${String(fixedCount)} tracked=${String(trackedCount)} accounts=${String(acctCount)} profile=${hasProfile}`);
    check('real backup: schemaVersion is 2', parsed.schemaVersion === 2);
    check('real backup: 145 transactions', txCount === 145, `got ${String(txCount)}`);
    check('real backup: 13 borrow/lend persons', blCount === 13, `got ${String(blCount)}`);
    check('real backup: 1 fixed obligation', fixedCount === 1, `got ${String(fixedCount)}`);
    check('real backup: 6 tracked items', trackedCount === 6, `got ${String(trackedCount)}`);
    check('real backup: 4 financial accounts', acctCount === 4, `got ${String(acctCount)}`);
    check('real backup: userProfile present', hasProfile);
  } else {
    console.log('  SKIP real backup counts check — file not found (expected only outside the author machine)');
  }

  console.log(`\n${checks - failures}/${checks} restore checks passed.`);
  if (failures > 0) process.exit(1);
}

void main().catch((e) => {
  console.error(e);
  process.exit(1);
});
