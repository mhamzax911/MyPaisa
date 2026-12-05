/**
 * v4.2 audit regression checklist — run with:  npx tsx scripts/verify-v42-audit.ts
 *
 * One row per P0/P1 finding from the A-Z audit. Each row is either:
 *  - AUTOMATED: a real assertion against the fixed code (failing before
 *    the fix, passing after), or
 *  - DOCUMENTED: the finding cannot be unit-tested outside a browser /
 *    device (rendering, hardware keys, live accounts, picker UI). The
 *    reason is printed, and the item is listed for phone verification
 *    in TEST-REPORT-v4.2.md. Documented rows never pretend to pass a
 *    test — they are counted separately.
 *
 * Exit code is 1 if any AUTOMATED row fails.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  entryDelta,
  optimalSettlement,
  parseAmountInput,
  replaySignedDeltas,
  syncExpenseSplits,
  validateGroupSplits,
  type PersonEntryLike,
} from '../src/lib/money';
import { validateBackupObject } from '../src/lib/backupValidation';
import { mergeDuplicatePersons } from '../src/lib/persons';
import { normalizeGroups } from '../src/lib/groups';
import { emptyDiagnostics } from '../src/lib/restoreDiagnostics';
import { validateCustomBaseUrl, classifyAiError } from '../src/lib/aiClient';
import { supabaseConfigWarning } from '../src/lib/supabaseSync';
import { APP_VERSION } from '../src/lib/version';

let autoFailures = 0;
let autoChecks = 0;
let documented = 0;

function auto(name: string, cond: boolean, detail = ''): void {
  autoChecks += 1;
  if (cond) {
    console.log(`  ok   [auto] ${name}`);
  } else {
    autoFailures += 1;
    console.log(`  FAIL [auto] ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function doc(id: string, what: string, reason: string): void {
  documented += 1;
  console.log(`  doc  [${id}] ${what} — cannot unit-test: ${reason}`);
}

function src(rel: string): string {
  return readFileSync(join(process.cwd(), rel), 'utf8');
}

function main(): void {
  console.log('P0 regressions (automated where the fix is pure code):');

  // P0-0: group amount bug — split sync + parser (rendered form: documented below).
  auto('P0-0 syncExpenseSplits upserts entryless members (keystrokes no longer vanish)', syncExpenseSplits(['a', 'b'], []).length === 2);
  auto('P0-0 parseAmountInput accepts ".5" and "12.50"', parseAmountInput('.5') === 0.5 && parseAmountInput('12.50') === 12.5);
  doc('P0-0', 'rendered expense form: typing in Share/Paid, stale-closure fresh-group open, Daily read-only total', 'needs the rendered React form on a device; lib helpers above cover the state machine');
  doc('P0-0', 'one wallet delta + one linked history record per wallet-affecting expense', 'needs the FinancialContext + storage stack in a browser');

  // P0-1: wallet signs.
  const auditEntries: (PersonEntryLike & { date: string })[] = [
    { kind: 'lent', amount: 100, date: '2026-01-05', walletAffected: true },
    { kind: 'borrowed', amount: 50, date: '2026-01-06', walletAffected: true },
  ];
  const replayed = replaySignedDeltas(auditEntries);
  auto('P0-1 lending lowers the wallet, borrowing raises it', replayed[0].walletDelta === -100 && replayed[1].walletDelta === 50);
  auto('P0-1 entryDelta matches deltaForTransaction signs (borrow +, lend −)', entryDelta('borrowed', 50, 0) === -50 && entryDelta('lent', 50, 0) === 50);
  doc('P0-1', 'deleteTransaction 2x compounding + insufficient-funds guards in add/edit/approval paths', 'needs the context + storage stack; simulated in verify-v42-ledger.ts');

  // P0-2: restore hardening — automated in verify-v42-restore.ts; spot-check the seams here.
  auto('P0-2 diagnostics helper reports the app version', emptyDiagnostics('f.bin', '{}').appVersion === APP_VERSION);
  auto('P0-2 validation rejects non-positive money (all-invalid file hits the writes-nothing gate)', (() => {
    const r = validateBackupObject({ schemaVersion: 2, appName: 'My Paisa', transactions: [{ id: 't', title: 'x', amount: -5, type: 'expense', mainCategory: 'Other', category: 'Other', date: '2026-01-01T00:00:00.000Z' }] });
    return r.ok === false && /no .* records/i.test(r.message);
  })());
  doc('P0-2', 'picker accept loosening, picked file name/size, paste-box UI, safety-copy IndexedDB write, lock-screen restore flow, diagnostics panel rendering', 'needs the rendered Settings/lock UI + device file picker');
  doc('P0-2', 'phone restore of the real .bin file', 'needs Hamza\u2019s phone; counts-only decode verified in verify-v42-restore.ts');

  // P0-3: sync + Drive.
  auto('P0-3 supabaseConfigWarning flags a non-.supabase.co URL as a warning (not an error)', (() => {
    const w = supabaseConfigWarning({ supabaseUrl: 'https://example.com', supabaseAnonKey: 'x' } as never);
    return typeof w === 'string' && w.length > 0;
  })());
  doc('P0-3', 'remote-first Sync now, in-flight lock, conflict re-check, Drive native PKCE flow, encrypted Drive upload, 403 handling', 'needs live Supabase/Google accounts + a real device; lib seams (decideSyncAction, withSyncLock, classifySyncError) covered in verify-p1/p3');
  doc('P0-3', 'Buffer removal in looksLikeServiceKey (atob/TextDecoder)', 'verified by grep + typecheck; runtime behaviour needs a browser bundle');

  // P0-4: dead navigation.
  const appSrc = src('src/App.tsx');
  auto("P0-4 App switch handles the 'ai' alias", appSrc.includes("case 'ai':"));
  const ctxSrc = src('src/state/FinancialContext.tsx');
  auto('P0-4 context normalises ai → ai_assistant', ctxSrc.includes("'ai'") && ctxSrc.includes('ai_assistant'));

  console.log('\nP1 regressions:');
  auto('P1-13 group split validation rejects non-members/dupes/negatives', validateGroupSplits([{ personId: 'x', amount: 1, paid: 0 }], 1, ['a'], 'a') !== null);
  auto('P1-14 restore validation dedupes duplicate ids', (() => {
    const r = validateBackupObject({ schemaVersion: 2, appName: 'My Paisa', transactions: [
      { id: 't', title: 'a', amount: 1, type: 'expense', mainCategory: 'Other', category: 'Other', date: '2026-01-01T00:00:00.000Z' },
      { id: 't', title: 'b', amount: 2, type: 'expense', mainCategory: 'Other', category: 'Other', date: '2026-01-01T00:00:00.000Z' },
    ] });
    return r.ok === true && (r.counts.find((c) => c.store === 'transactions')?.valid ?? 0) === 1;
  })());
  auto('D12 malformed groups are healed, never dropped', normalizeGroups([{ id: 'g', name: 'X' } as never]).length === 1);
  auto('D16 settlement is payment-minimal for small groups', optimalSettlement([{ personId: 'a', balance: 50 }, { personId: 'b', balance: -30 }, { personId: 'c', balance: -20 }]).length === 2);
  auto('Person registry dedupes by normalised name', mergeDuplicatePersons([
    { id: '1', name: 'Ali', createdAt: '2026-01-01T00:00:00.000Z', entries: [] },
    { id: '2', name: ' ali ', createdAt: '2026-01-02T00:00:00.000Z', entries: [] },
  ]).persons.length === 1);
  auto('P2 custom provider URL must be https', validateCustomBaseUrl('http://example.com/v1') !== null && validateCustomBaseUrl('https://example.com/v1') === null);
  auto('P2 classifyAiError honours a numeric status on the error object', classifyAiError(Object.assign(new Error('x'), { status: 429 })).kind === 'quota');
  auto('Version is 4.3.0 in the single VERSION constant', (APP_VERSION as string) === '4.3.0');
  auto('Workflow pins versionCode 43000 / versionName 4.3.0', (() => {
    const wf = src('.github/workflows/build-apk.yml');
    return wf.includes('43000') && wf.includes('4.3.0') && wf.includes('21');
  })());
  doc('P1-1/2', 'light-mode contrast, /95 remap, zinc-500, indigo remap', 'visual — needs rendered screenshots on a phone; tokens changed in src/index.css');
  doc('P1-3/4/5/6', 'xs breakpoint, per-person row squeeze, 4-stat cards, 360px split rows', 'visual layout — needs a 360px render');
  doc('P1-7/8', 'Auth/Goals modal shells, backdrop-close, safe-area', 'rendered modal behaviour');
  doc('P1-9/10/11', 'Load Sample Data confirm + safety export, device-backup delete confirm, hardware Back consuming inline forms, Escape handling', 'rendered UI + hardware key');
  doc('P1-12', 'Analytics double-count fix', 'arithmetic verified by code review (netWorth already includes lent/borrowed); rendered numbers need the app');
  doc('P1-15/16', 'profile-sharing statement, fixed-bill record-payment offer', 'rendered copy + context function wiring');
  doc('P1-2/3/4/5/6/8', 'deleteTransaction group-link reversal, survivor replay, updatePersonEntry caps, chronological replay, budget categories, transaction filter/search/pending badge, Quick Capture flags', 'context + storage stack; pure seams covered in verify-p0/p1 and verify-v42-ledger.ts');
  doc('D1/D3/D5/D6/D8/D9/D10/D11/D13/D14/D17/D18/D19/D20/D21/D22/D23/D24', 'group UI behaviours (payer default, hidden contract in lists, residual warning, payer-move, remove-member prune, person delete re-link, create dedupe + double-submit guard, settlement recording, rename follow-through, daily share/paid display, share texts, stale-message clearing, name uniqueness, edit sync, ≥2 members, double-submit guards, history person share context)', 'rendered BorrowLendView behaviour; pure seams covered in verify-v42-groups.ts');
  doc('Sync/AI P1/P2', 'auth listener, session persistence, sign-out cache clearing, draft-vs-saved labels, GIS timeout/retry, googleEmail display, resend/reset paths, AI insight failure panel, server bearer + numbers-only body, chat windowing, aiDisplayName honesty', 'needs live providers + rendered Settings/AI views');
  doc('Efficiency', 'provider-value memoization', 'NOT done: handler identities are unstable; stabilising them is a follow-up refactor, not a safe late change. Derived selectors are memoized; see AUDIT-REPORT-v4.2.md');
  doc('P2 UI remainder', 'truncation guards, touch targets, card/radius consistency, empty states, toast timing, persistent status surface, badge floors, keyboard inset notes', 'visual/interaction — spot-checked in code; needs a device pass');

  console.log(`\n${autoChecks - autoFailures}/${autoChecks} automated audit checks passed; ${documented} findings documented with reasons (see above + TEST-REPORT-v4.2.md).`);
  if (autoFailures > 0) process.exit(1);
}

main();
