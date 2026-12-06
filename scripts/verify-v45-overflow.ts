/**
 * v4.5 overflow + layout verification — run with:  npx tsx scripts/verify-v45-overflow.ts
 *
 * HONEST SCOPE: this VM has no browser/layout engine (no Chromium,
 * Playwright, or jsdom), so scrollWidth <= clientWidth cannot be
 * measured here. This suite proves the structural + SSR invariants
 * that prevent overflow instead, and the true visual/scrollWidth
 * check stays on the phone-pending list:
 *  1. index.css root guards (overflow-x clip, .mp-num wrap, scrollers).
 *  2. Static source invariants over every component at the 360px and
 *     320px thresholds: no fixed pixel width above the threshold
 *     (one allowlisted splash glow, clipped by its own root), no
 *     mp-num + truncate (digits must never be hidden), no bare p-7
 *     cards, no text-[8px], every Groups justify-between row has a
 *     gap, Groups choice cards are centred with a minimum height,
 *     typography floor present.
 *  3. SSR renders of every main screen + modals inside the real
 *     FinancialProvider (no throw; rendered HTML carries no
 *     over-threshold fixed width).
 *  4. Long-content stress renders (60-char names, 12-digit amounts,
 *     long notes/URLs) through the real aggregate + the detail
 *     modal + confirm dialog: they render, wrap, and keep the
 *     newest-first timeline with worded credit (never a bare
 *     negative).
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { register } from 'node:module';
import React from 'react';
import { renderToString } from 'react-dom/server';
// Image assets (logo.png via Logo.tsx) cannot load under tsx/Node ESM;
// stub them before any view module is imported (see asset-stub-loader.mjs).
register('./asset-stub-loader.mjs', import.meta.url);
import { FinancialProvider } from '../src/state/FinancialContext';
import { aggregatePersonRecords } from '../src/lib/persons';
import type { BorrowLendGroup, BorrowLendPerson, Transaction } from '../src/types';

async function loadViews() {
  const [
    { DashboardView },
    { TransactionsView },
    borrowLend,
    { GroupsView },
    { PersonsView },
    { SettingsView },
    { AiAssistantView },
    { AnalyticsView },
    { BudgetsView },
    { GoalsView },
    { MemoriesView },
    { AccountsView },
    { ItemTrackerView },
    { TransactionDetailModal },
    { AddTransactionModal },
    { ConfirmDialog },
  ] = await Promise.all([
    import('../src/components/DashboardView'),
    import('../src/components/TransactionsView'),
    import('../src/components/BorrowLendView'),
    import('../src/components/GroupsView'),
    import('../src/components/PersonsView'),
    import('../src/components/SettingsView'),
    import('../src/components/AiAssistantView'),
    import('../src/components/AnalyticsView'),
    import('../src/components/BudgetsView'),
    import('../src/components/GoalsView'),
    import('../src/components/MemoriesView'),
    import('../src/components/AccountsView'),
    import('../src/components/ItemTrackerView'),
    import('../src/components/TransactionDetailModal'),
    import('../src/components/AddTransactionModal'),
    import('../src/components/ConfirmDialog'),
  ]);
  return {
    DashboardView,
    TransactionsView,
    BorrowLendView: borrowLend.BorrowLendView,
    PersonAllRecords: borrowLend.PersonAllRecords,
    GroupsView,
    PersonsView,
    SettingsView,
    AiAssistantView,
    AnalyticsView,
    BudgetsView,
    GoalsView,
    MemoriesView,
    AccountsView,
    ItemTrackerView,
    TransactionDetailModal,
    AddTransactionModal,
    ConfirmDialog,
  };
}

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

function listFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...listFiles(full, []));
    else if (full.endsWith('.tsx') || full.endsWith('.ts')) out.push(full);
  }
  return out;
}

const css = readFileSync('src/index.css', 'utf8');
const componentFiles = listFiles('src/components');
const allSrc = listFiles('src').map((f) => ({ file: f, src: readFileSync(f, 'utf8') }));

/** Fixed pixel widths above `limit` in a source string, excluding the allowlisted splash glow. */
function overWidths(src: string, limit: number): string[] {
  const bad: string[] = [];
  const re = /(?<![\w-])(?:w|min-w|h)-\[(\d+)px\]/g; // max-w-[…] is a cap, not a fixed width
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    const v = Number(m[1]);
    if (v > limit && !(src.includes('SplashScreen') && v === 420)) bad.push(m[0]);
  }
  return bad;
}

async function main(): Promise<void> {
  const {
    DashboardView,
    TransactionsView,
    BorrowLendView,
    PersonAllRecords,
    GroupsView,
    PersonsView,
    SettingsView,
    AiAssistantView,
    AnalyticsView,
    BudgetsView,
    GoalsView,
    MemoriesView,
    AccountsView,
    ItemTrackerView,
    TransactionDetailModal,
    AddTransactionModal,
    ConfirmDialog,
  } = await loadViews();
  console.log('v4.5 overflow/layout — structural + SSR invariants (no layout engine on this VM; see header)');

  // --- 1. Root CSS guards ---
  check('index.css clips horizontal overflow on html/body/#root', /overflow-x:\s*clip/.test(css) && /html,\s*body/.test(css));
  check('index.css caps media at container width', /img,\s*video,\s*canvas,\s*svg\s*\{\s*max-width:\s*100%/.test(css));
  check('.mp-num never uses white-space: nowrap (large amounts must wrap)', !/\.mp-num\s*\{[^}]*white-space:\s*nowrap/.test(css));
  check('.mp-num wraps long numbers (overflow-wrap: anywhere)', /\.mp-num\s*\{[^}]*overflow-wrap:\s*anywhere/.test(css));
  check('.mp-scroll-x scroller utility exists', /\.mp-scroll-x\s*\{[^}]*overflow-x:\s*auto/.test(css));
  check('.mp-modal-wrap clips + uses border-box', /\.mp-modal-wrap\s*\{[^}]*overflow-x:\s*clip[^}]*box-sizing:\s*border-box/.test(css));
  check('.mp-modal has min-width 0 + border-box', /\.mp-modal\s*\{[^}]*min-width:\s*0[^}]*box-sizing:\s*border-box/.test(css));
  check('typography floor: .text-xs is at least 13px', /\.text-xs\s*\{[^}]*font-size:\s*13px/.test(css));
  check('typography floor: .text-sm is at least 14.5px', /\.text-sm\s*\{[^}]*font-size:\s*14\.5px/.test(css));
  check('typography floor: text-[9px] is raised to 11px', /text-\\\[9px\\\][^}]*11px/.test(css));

  // --- 2. Static source invariants (360px and 320px) ---
  const over360: string[] = [];
  const over320: string[] = [];
  const mpNumTruncate: string[] = [];
  const bareP7: string[] = [];
  const tinyText: string[] = [];
  for (const { file, src } of allSrc) {
    if (file.includes('SplashScreen')) continue; // handled separately below
    over360.push(...overWidths(src, 360).map((w) => `${file}:${w}`));
    over320.push(...overWidths(src, 320).map((w) => `${file}:${w}`));
    for (const line of src.split('\n')) {
      if (line.includes('mp-num') && line.includes('truncate')) mpNumTruncate.push(`${file}: ${line.trim().slice(0, 90)}`);
      const stripped = line.replace(/sm:p-7/g, '');
      if (/\bp-7\b/.test(stripped)) bareP7.push(`${file}: ${line.trim().slice(0, 90)}`);
      if (/text-\[8px\]/.test(line)) tinyText.push(`${file}: ${line.trim().slice(0, 90)}`);
    }
  }
  check('no fixed width above 360px in any source file (splash glow excluded)', over360.length === 0, over360.slice(0, 4).join(' | '));
  check('no fixed width above 320px in any source file (splash glow excluded)', over320.length === 0, over320.slice(0, 4).join(' | '));
  check('no mp-num + truncate combination anywhere (amounts must wrap, never hide digits)', mpNumTruncate.length === 0, mpNumTruncate.slice(0, 3).join(' | '));
  check('no bare p-7 card padding in components (p-5 on phones, sm:p-7 on desktop)', bareP7.length === 0, bareP7.slice(0, 3).join(' | '));
  check('no text-[8px] anywhere', tinyText.length === 0, tinyText.slice(0, 3).join(' | '));

  // Splash glow allowlist: 420px blob exists ONLY with overflow-hidden on its root.
  const splash = readFileSync('src/components/SplashScreen.tsx', 'utf8');
  check('splash 420px glow is clipped by overflow-hidden on the splash root', splash.includes('w-[420px]') && splash.includes('overflow-hidden'));
  check('splash glow is decorative (pointer-events-none, aria-hidden)', splash.includes('pointer-events-none') && splash.includes('aria-hidden'));

  // Groups layout invariants.
  const groups = readFileSync('src/components/GroupsView.tsx', 'utf8');
  const justifyRows = groups.split('\n').filter((l) => l.includes('justify-between'));
  check(
    `Groups: every justify-between row has a gap (${justifyRows.length} rows)`,
    justifyRows.length > 0 && justifyRows.every((l) => /gap-\d/.test(l)),
    justifyRows.filter((l) => !/gap-\d/.test(l)).slice(0, 2).join(' | ')
  );
  check('Groups: Equal/Custom choice cards are centred with a minimum height', groups.includes('min-h-[96px]') && groups.includes('items-center') && groups.includes('text-center'));
  check('Groups: totals hero wraps and shrinks on narrow screens', groups.includes('text-[1.7rem]') && groups.includes('leading-tight') && groups.includes('[overflow-wrap:anywhere]'));
  check('Groups: totals cells can shrink (min-w-0)', (groups.match(/min-w-0/g) ?? []).length >= 4, String((groups.match(/min-w-0/g) ?? []).length));
  check('Groups: Share / member / More-options buttons meet the 44px tap target', groups.includes('min-h-[44px]'));
  check('Groups: FIELD inputs can shrink (min-w-0)', groups.includes('min-w-0') && /FIELD =/.test(groups));

  // Persons page layout invariants.
  const personsView = readFileSync('src/components/PersonsView.tsx', 'utf8');
  check('Persons: list + detail use p-5 cards and 44px tap targets', personsView.includes('mp-card p-5') && personsView.includes('min-h-[44px]'));
  check('Persons: names clamp instead of pushing layout', personsView.includes('mp-clamp-1'));
  check('Persons: amounts wrap instead of overflowing', personsView.includes('[overflow-wrap:anywhere]'));

  // --- 3. SSR renders of every screen inside the real provider ---
  const screens: Array<[string, React.ReactElement]> = [
    ['Dashboard', React.createElement(DashboardView)],
    ['Transactions/History', React.createElement(TransactionsView)],
    ['Borrow & Lend', React.createElement(BorrowLendView)],
    ['Groups', React.createElement(GroupsView)],
    ['Persons', React.createElement(PersonsView)],
    ['Settings', React.createElement(SettingsView)],
    ['AI Assistant', React.createElement(AiAssistantView)],
    ['Analytics', React.createElement(AnalyticsView)],
    ['Budgets', React.createElement(BudgetsView)],
    ['Goals', React.createElement(GoalsView)],
    ['Memories', React.createElement(MemoriesView)],
    ['Accounts', React.createElement(AccountsView)],
    ['Item Tracker', React.createElement(ItemTrackerView)],
  ];
  for (const [name, el] of screens) {
    let html = '';
    let threw = '';
    try {
      html = renderToString(React.createElement(FinancialProvider, null, el));
    } catch (e) {
      threw = (e as Error).message;
    }
    check(`${name} renders inside the real provider without throwing`, threw === '', threw);
    check(`${name} SSR HTML has no fixed width above 360px`, overWidths(html, 360).length === 0, overWidths(html, 360).slice(0, 3).join(' | '));
  }

  // --- 4. Long-content stress renders ---
  const longName = 'Muhammad Abdul Rahman Qureshi Al-Hashmi Khan Sahib The Third';
  const longUrl = 'https://example.com/very/long/unbroken/path/that/should/wrap/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const baseTx = (over: Partial<Transaction>): Transaction =>
    ({
      id: 'stress-1',
      title: `${longName} — monthly grocery and household shopping`,
      notes: `${longUrl} ${'Very long note text. '.repeat(12)}`,
      amount: 999999999999.99,
      type: 'expense',
      mainCategory: 'Food & Living',
      category: 'Food & Dining',
      date: '2026-12-04T00:00:00.000Z',
      paymentMethod: 'Cash',
      personName: longName,
      createdAt: '2026-12-04T00:00:00.000Z',
      updatedAt: '2026-12-04T00:00:00.000Z',
      ...over,
    }) as Transaction;

  let threw = '';
  let modalHtml = '';
  try {
    modalHtml = renderToString(
      React.createElement(
        FinancialProvider,
        null,
        React.createElement(TransactionDetailModal, { transaction: baseTx({}), onClose: () => {} })
      )
    );
  } catch (e) {
    threw = (e as Error).message;
  }
  check('TransactionDetailModal renders a 60-char name + 12-digit amount + long URL note', threw === '' && modalHtml.length > 0, threw);
  check('TransactionDetailModal amount wraps (overflow-wrap:anywhere on the hero amount)', modalHtml.includes('[overflow-wrap:anywhere]') || modalHtml.includes('overflow-wrap:anywhere'));

  threw = '';
  let addHtml = '';
  try {
    addHtml = renderToString(
      React.createElement(
        FinancialProvider,
        null,
        React.createElement(AddTransactionModal, { isOpen: true, initialTx: baseTx({ id: 'stress-2' }), onClose: () => {} })
      )
    );
  } catch (e) {
    threw = (e as Error).message;
  }
  check('AddTransactionModal renders open with the long-content record', threw === '' && addHtml.length > 0, threw);

  threw = '';
  let confirmHtml = '';
  try {
    confirmHtml = renderToString(
      React.createElement(
        FinancialProvider,
        null,
        React.createElement(ConfirmDialog, {
          open: true,
          title: `Delete ${longName}?`,
          message: `This person will be removed from the people list. Their records will stay and show as "Removed member". ${longUrl}`,
          confirmLabel: 'Delete person',
          onConfirm: () => {},
          onCancel: () => {},
        })
      )
    );
  } catch (e) {
    threw = (e as Error).message;
  }
  check('ConfirmDialog renders a long title + long message without throwing', threw === '' && confirmHtml.includes('Removed member'), threw);

  // Person detail through the REAL aggregate with stress data: an
  // overpaying group member (credit must be worded, never a bare
  // negative), a pot payment, a settlement, a huge personal record.
  const stressPerson: BorrowLendPerson = {
    id: 'p-stress',
    name: longName,
    phone: '03001234567',
    createdAt: '2026-01-01T00:00:00.000Z',
    entries: [
      { id: 'e1', kind: 'lent', amount: 999999999999, date: '2026-12-01T00:00:00.000Z', notes: longUrl },
      { id: 'e2', kind: 'repayment', amount: 500, date: '2026-12-03T00:00:00.000Z' },
    ],
  };
  const other: BorrowLendPerson = {
    id: 'p-other',
    name: 'Second Person With A Very Long Name Indeed Here',
    createdAt: '2026-01-01T00:00:00.000Z',
    entries: [],
  };
  const stressGroup: BorrowLendGroup = {
    id: 'g-stress',
    name: 'Hostel Mess Group With A Very Long Name For December 2026',
    memberIds: ['p-stress', 'p-other'],
    createdAt: '2026-12-01T00:00:00.000Z',
    expenses: [
      {
        id: 'x1',
        date: '2026-12-02T00:00:00.000Z',
        description: 'Dinner record with a long description that should wrap nicely',
        payerPersonId: 'p-stress',
        totalAmount: 100000,
        mode: 'equal',
        splits: [
          { personId: 'p-stress', amount: 50000, paid: 100000 },
          { personId: 'p-other', amount: 50000, paid: 0 },
        ],
      },
    ],
    settlements: [
      { id: 's1', date: '2026-12-03T00:00:00.000Z', fromPersonId: 'p-other', toPersonId: 'p-stress', amount: 25000, createdAt: '2026-12-03T00:00:00.000Z' },
    ],
    payments: [
      { id: 'pay1', date: '2026-12-04T00:00:00.000Z', personId: 'p-stress', amount: 10000, method: 'Cash', createdAt: '2026-12-04T00:00:00.000Z' },
    ],
  };
  const stressTx: Transaction = baseTx({ id: 'stress-3', personId: 'p-stress', includeInHistory: true });
  const agg = aggregatePersonRecords(stressPerson, [stressTx], [stressGroup], (id) => (id === 'p-stress' ? longName : id === 'p-other' ? other.name : 'Removed member'));
  check('stress aggregate: group credit is positive and worded (overpaid, not a bare negative)', agg.groupCreditTotal > 0 && agg.perGroup[0]?.credit > 0, `credit=${agg.groupCreditTotal}`);
  check('stress aggregate: timeline is newest first', agg.timeline[0]?.date >= agg.timeline[agg.timeline.length - 1]?.date, `${agg.timeline[0]?.date} vs ${agg.timeline[agg.timeline.length - 1]?.date}`);
  check('stress aggregate: pot payment appears in the timeline', agg.timeline.some((r) => r.whereKind === 'payment' && r.amount === 10000));

  threw = '';
  let detailHtml = '';
  try {
    detailHtml = renderToString(
      React.createElement(PersonAllRecords, {
        personId: 'p-stress',
        personAggregateFor: () => agg,
        personNameOf: (id: string) => (id === 'p-stress' ? longName : id === 'p-other' ? other.name : 'Removed member'),
        cur: 'Rs',
        isDark: false,
        aiSummary: null,
        aiSource: null,
        aiBusy: false,
        onAiSummary: () => {},
        onOpenGroup: () => {},
      })
    );
  } catch (e) {
    threw = (e as Error).message;
  }
  check('PersonAllRecords renders the stress aggregate without throwing', threw === '' && detailHtml.length > 0, threw);
  check('Person detail shows the per-group breakdown', detailHtml.includes('Per group'));
  check('Person detail words the credit as paid extra, never a bare negative', detailHtml.includes('paid extra'));
  check('Person detail timeline amounts wrap', detailHtml.includes('[overflow-wrap:anywhere]'));
  check('Person detail offers the Payments filter', detailHtml.includes('Group payments'));

  console.log(`\nverify-v45-overflow: ${checks - failures}/${checks} checks passed.`);
  if (failures > 0) {
    console.log('NOTE: true scrollWidth/clientWidth measurement needs a browser or phone — see TEST-REPORT-v4.5.md.');
    process.exit(1);
  }
}

void main();
