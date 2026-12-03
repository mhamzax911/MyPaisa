/**
 * P2 verification (v3.2) — run with:  npm run verify:p2
 *
 * Exercises the PURE P2 pieces that can run outside a browser:
 *  - tab history stack (push dedupe + cap, pop, empty/single root),
 *  - per-tab scroll store,
 *  - modal back-stack ordering (topmost first, fall-through, unregister),
 *  - statement date-range filtering (inclusive bounds, custom/empty
 *    ranges), wallet filter, CSV escaping, PDF escaping, transfer
 *    inclusion + exclusion from income/expense totals, signed amounts,
 *    memo labelling, goal-contribution synthesis, date ordering, and
 *    the no-fabricated-opening-balance rule.
 *
 * It does NOT verify a real device: hardware Back, the Gboard
 * suggestion strip, the share sheet and the print window in the APK
 * WebView are listed as unverified in the P2 report and need Hamza's
 * phone. Rendered modal layout (pinned footer, keyboard-open reach of
 * Save/Cancel) is likewise a device/browser check, not a script check.
 */
import { createTabScrollStore, currentScrollY, popTab, pushTab, NAV_STACK_CAP } from '../src/lib/navigation';
import { handleModalBack, modalBackDepth, registerModalBack } from '../src/lib/modalStack';
import {
  buildStatement,
  buildStatementCsv,
  buildStatementPdfHtml,
  dateKeyOf,
  escapeCsvValue,
  escapeHtml,
  last3MonthsRange,
  lastMonthRange,
  recordMovedWallet,
  statementFilename,
  thisMonthRange,
} from '../src/lib/statement';
import type { FinancialAccount, SavingsGoal, Transaction } from '../src/types';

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

function tx(partial: Partial<Transaction> & { id: string }): Transaction {
  return {
    title: 'Record',
    amount: 100,
    type: 'expense',
    mainCategory: 'OTHERS',
    category: 'OTHERS',
    date: '2026-12-10T10:00:00.000Z',
    paymentMethod: 'Other',
    createdAt: '2026-12-10T10:00:00.000Z',
    updatedAt: '2026-12-10T10:00:00.000Z',
    ...partial,
  };
}

async function main(): Promise<void> {
  console.log('P2 checks: tab history stack');
  check('pushing the top tab again is a no-op', JSON.stringify(pushTab(['dashboard', 'transactions'], 'transactions')) === '["dashboard","transactions"]');
  check('push appends', JSON.stringify(pushTab(['dashboard'], 'accounts')) === '["dashboard","accounts"]');
  const many = Array.from({ length: 25 }, (_, i) => `tab${i}`);
  const capped = many.reduce((s, t) => pushTab(s, t), [] as string[]);
  check(`stack caps at ${NAV_STACK_CAP}`, capped.length === NAV_STACK_CAP && capped[0] === 'tab5' && capped[capped.length - 1] === 'tab24');
  const popped = popTab(['dashboard', 'transactions', 'accounts']);
  check('pop returns the previous tab and the shortened stack', popped?.tab === 'transactions' && JSON.stringify(popped?.stack) === '["dashboard","transactions"]');
  check('pop of a single-entry stack is null (root)', popTab(['dashboard']) === null);
  check('pop of an empty stack is null', popTab([]) === null);

  console.log('P2 checks: per-tab scroll store');
  const store = createTabScrollStore();
  check('unknown tab has no saved position', store.get('dashboard') === undefined);
  store.save('dashboard', 512.6);
  check('saved position is returned rounded', store.get('dashboard') === 513);
  store.save('dashboard', 0);
  check('saving again overwrites', store.get('dashboard') === 0);
  check('currentScrollY is 0 without a window (node)', currentScrollY() === 0);

  console.log('P2 checks: modal back-stack');
  check('no handler registered -> back unhandled', handleModalBack() === false && modalBackDepth() === 0);
  let aCalls = 0;
  let bCalls = 0;
  const unA = registerModalBack(() => { aCalls += 1; return false; });
  const unB = registerModalBack(() => { bCalls += 1; return true; });
  check('topmost handler runs first and stops the chain', handleModalBack() === true && bCalls === 1 && aCalls === 0);
  unB();
  check('after unregister, the next handler runs', handleModalBack() === false && aCalls === 1);
  const unThrow = registerModalBack(() => { throw new Error('boom'); });
  check('a throwing handler falls through instead of swallowing Back', handleModalBack() === false);
  unThrow();
  unA();
  check('stack is empty again after all unregisters', modalBackDepth() === 0);

  console.log('P2 checks: statement ranges and filters');
  check('dateKeyOf keeps the ISO calendar day', dateKeyOf('2026-12-05T23:30:00.000Z') === '2026-12-05');
  check('dateKeyOf rejects garbage', dateKeyOf('not a date') === '');
  check('this-month range for 15 Dec', JSON.stringify(thisMonthRange(new Date(2026, 11, 15))) === JSON.stringify({ startKey: '2026-12-01', endKey: '2026-12-31' }));
  check('last-month range for 15 Dec', JSON.stringify(lastMonthRange(new Date(2026, 11, 15))) === JSON.stringify({ startKey: '2026-11-01', endKey: '2026-11-30' }));
  check('last-3-months range for 15 Dec', JSON.stringify(last3MonthsRange(new Date(2026, 11, 15))) === JSON.stringify({ startKey: '2026-10-01', endKey: '2026-12-31' }));

  const accounts: FinancialAccount[] = [
    { id: 'a1', name: 'Bank', type: 'bank', balance: 9000, paymentMethods: ['Card'], createdAt: '2026-01-01' },
    { id: 'a2', name: 'Cash', type: 'cash', balance: 1500, paymentMethods: ['Cash'], createdAt: '2026-01-01' },
  ];
  const goal: SavingsGoal = {
    id: 'g1', title: 'New Bike', targetAmount: 50000, currentAmount: 600, deadline: '2027-06-01',
    category: 'Savings', icon: 'bike', color: 'green',
    contributions: [
      { id: 'c1', date: '2026-12-11T10:00:00.000Z', amount: 600, direction: 'in', accountId: 'a1', walletDeltaApplied: true, walletDelta: -600 },
      { id: 'c2', date: '2026-12-12T10:00:00.000Z', amount: 100, direction: 'out', walletDeltaApplied: false },
      { id: 'c3', date: '2026-12-13T10:00:00.000Z', amount: 50, direction: 'in', walletDeltaApplied: true },
    ],
  };
  const transactions: Transaction[] = [
    tx({ id: 't0', title: 'November salary', amount: 8000, type: 'income', date: '2026-11-30T10:00:00.000Z', accountId: 'a1', walletDeltaApplied: true }),
    tx({ id: 't1', title: 'Salary', amount: 5000, type: 'income', mainCategory: 'Income', category: 'Income', date: '2026-12-01T09:00:00.000Z', accountId: 'a1', walletDeltaApplied: true }),
    tx({ id: 't2', title: 'Lent to Ahmed', amount: 4000, type: 'borrow', mainCategory: 'Loans & Debts', category: 'Loans & Debts', date: '2026-12-05T09:00:00.000Z', accountId: 'a1', affectsWallet: true, excludeFromTotals: true, walletDeltaApplied: true, relatedId: 'p1' }),
    tx({ id: 't3', title: 'Cash given', amount: 1500, type: 'lend', mainCategory: 'Loans & Debts', category: 'Loans & Debts', date: '2026-12-06T09:00:00.000Z', walletDeltaApplied: false }),
    tx({ id: 't4', title: 'Balance correction — Cash', amount: 250, type: 'income', date: '2026-12-07T09:00:00.000Z', accountId: 'a2', excludeFromTotals: true, walletDeltaApplied: true }),
    tx({ id: 't5', title: 'Group expense: Mess', amount: 900, type: 'expense', date: '2026-12-08T09:00:00.000Z', accountId: 'a1', excludeFromTotals: true, walletDeltaApplied: true, relatedId: 'g1' }),
    tx({ id: 't6', title: 'Freelance (old record)', amount: 700, type: 'income', mainCategory: 'Income', category: 'Income', date: '2026-12-09T09:00:00.000Z', accountId: 'a1' }),
    tx({ id: 't7', title: 'Transfer: Bank → Cash', amount: 2000, type: 'transfer', date: '2026-12-10T09:00:00.000Z', fromAccountId: 'a1', toAccountId: 'a2', excludeFromTotals: true, walletDeltaApplied: true }),
    tx({ id: 't8', title: 'Groceries', amount: 1200, type: 'expense', mainCategory: 'Food & Living', category: 'Food & Living', date: '2026-12-15T09:00:00.000Z', accountId: 'a1', walletDeltaApplied: true }),
    tx({ id: 't9', title: 'Fuel', amount: 300, type: 'expense', mainCategory: 'Transportation', category: 'Transportation', date: '2026-12-31T09:00:00.000Z', walletDeltaApplied: true }),
    tx({ id: 't10', title: 'January rent', amount: 100, type: 'expense', date: '2027-01-01T09:00:00.000Z', accountId: 'a1', walletDeltaApplied: true }),
    tx({ id: 't11', title: 'Pending bonus', amount: 9999, type: 'income', date: '2026-12-20T09:00:00.000Z', accountId: 'a1', isPending: true, walletDeltaApplied: false }),
  ];

  const all = buildStatement({ transactions, accounts, goals: [goal], startKey: '2026-12-01', endKey: '2026-12-31', walletId: 'all' });
  check('inclusive bounds keep start/end days, drop outside days', all.rows.length === 10 && all.rows[0].dateKey === '2026-12-01' && all.rows[all.rows.length - 1].dateKey === '2026-12-31');
  check('rows are sorted oldest-first', all.rows.every((r, i, a) => i === 0 || a[i - 1].dateKey <= r.dateKey));
  check('pending records are excluded', !all.rows.some((r) => r.description.includes('Pending')));
  check('income total counts counted income only (memo correction + pending excluded)', all.totals.income === 5700, `got ${all.totals.income}`);
  check('expense total counts counted expense only (memo group expense excluded)', all.totals.expense === 1500, `got ${all.totals.expense}`);
  check('transfer is included as a row but excluded from income/expense totals', all.rows.some((r) => r.isTransfer) && all.totals.transfersIn === 2000 && all.totals.transfersOut === 2000);
  check('other wallet movement = memo + correction + goal (4000 + 250 - 900 - 600)', all.totals.otherWalletMovement === 2750, `got ${all.totals.otherWalletMovement}`);
  check('net movement counts wallet moves only (5700 - 1500 + 2750)', all.totals.netMovement === 6950, `got ${all.totals.netMovement}`);
  const borrowRow = all.rows.find((r) => r.description === 'Lent to Ahmed');
  check('borrow memo row is signed + and labelled Memo', borrowRow?.amount === 4000 && borrowRow?.typeLabel === 'Borrow · Memo');
  const lendRow = all.rows.find((r) => r.description === 'Cash given');
  check('ledger-only lend row is signed - and NOT labelled Memo', lendRow?.amount === -1500 && lendRow?.typeLabel === 'Lend');
  const transferRow = all.rows.find((r) => r.isTransfer);
  check('transfer row keeps both endpoints and is not Memo', transferRow?.transferFrom === 'Bank' && transferRow?.transferTo === 'Cash' && transferRow?.typeLabel === 'Transfer' && transferRow?.amount === 2000);
  const goalRow = all.rows.find((r) => r.typeLabel === 'Goal');
  check('exactly one goal row (wallet-affected only), signed -', all.rows.filter((r) => r.typeLabel === 'Goal').length === 1 && goalRow?.amount === -600);
  check('no fabricated opening balance on the totals', !('openingBalance' in all.totals) && all.totals.currentBalancesTotal === 10500);
  check('statement filename carries the range', statementFilename(all, 'csv') === 'MyPaisa-Statement-2026-12-01_to_2026-12-31-all-wallets.csv');

  const onlyCash = buildStatement({ transactions, accounts, goals: [goal], startKey: '2026-12-01', endKey: '2026-12-31', walletId: 'a2' });
  check('single-wallet filter keeps only touching rows (transfer + correction)', onlyCash.rows.length === 2, `got ${onlyCash.rows.length}`);
  check('single-wallet transfer in is signed + and counted as in only', onlyCash.totals.transfersIn === 2000 && onlyCash.totals.transfersOut === 0 && onlyCash.rows.find((r) => r.isTransfer)?.amount === 2000);
  check('single-wallet net movement is transfer + correction', onlyCash.totals.netMovement === 2250, `got ${onlyCash.totals.netMovement}`);
  const onlyBank = buildStatement({ transactions, accounts, goals: [goal], startKey: '2026-12-01', endKey: '2026-12-31', walletId: 'a1' });
  check('single-wallet transfer out is signed -', onlyBank.rows.find((r) => r.isTransfer)?.amount === -2000 && onlyBank.totals.transfersOut === 2000);

  const custom = buildStatement({ transactions, accounts, goals: [], startKey: '2026-12-05', endKey: '2026-12-09', walletId: 'all' });
  check('custom range filters inclusively (5th..9th)', custom.rows.length === 5 && custom.rows[0].dateKey === '2026-12-05' && custom.rows[4].dateKey === '2026-12-09');

  const empty = buildStatement({ transactions, accounts, goals: [], startKey: '2026-02-01', endKey: '2026-02-28', walletId: 'all' });
  check('empty range: no rows, zero totals, empty flag', empty.empty && empty.rows.length === 0 && empty.totals.income === 0 && empty.totals.expense === 0 && empty.totals.netMovement === 0);
  const emptyCsv = buildStatementCsv(empty);
  check('empty CSV still has headers, zero totals and the no-transactions note', emptyCsv.includes('Date,Amount,Category') && emptyCsv.includes('No transactions in this period') && emptyCsv.includes('Income,0.00'));

  console.log('P2 checks: CSV / PDF escaping');
  const nasty = buildStatement({
    transactions: [tx({ id: 'n1', title: 'Lunch, "special"\nmeal <script>alert(1)</script>', amount: 450, type: 'expense', date: '2026-12-03T09:00:00.000Z', notes: 'a,b "quoted"', accountId: 'a1', walletDeltaApplied: true })],
    accounts, goals: [], startKey: '2026-12-01', endKey: '2026-12-31', walletId: 'all',
  });
  const nastyCsv = buildStatementCsv(nasty);
  check('CSV starts with a UTF-8 BOM', nastyCsv.charCodeAt(0) === 0xfeff);
  check('CSV doubles internal quotes and quotes comma/newline fields', nastyCsv.includes('""special""') && nastyCsv.includes('a,b ""quoted"""'));
  check('CSV header is the exact statement column set', nastyCsv.split('\r\n')[0].replace(/^\uFEFF/, '') === 'Date,Amount,Category,Sub-category,Description,Wallet,Payment Method,Type,Transfer From,Transfer To');
  check('escapeCsvValue leaves plain values alone', escapeCsvValue('Groceries') === 'Groceries');
  check('escapeHtml escapes all five HTML-significant characters', escapeHtml(`<a href="x">'&`) === '&lt;a href=&quot;x&quot;&gt;&#39;&amp;');
  const nastyPdf = buildStatementPdfHtml(nasty, { currencySymbol: 'Rs', generatedAt: '2026-12-03' });
  check('PDF escapes a script tag in a title (no raw injection)', nastyPdf.includes('&lt;script&gt;alert(1)&lt;/script&gt;') && !nastyPdf.includes('<script>alert'));
  const ampPdf = buildStatementPdfHtml(
    buildStatement({ transactions: [tx({ id: 'a1x', title: 'T', amount: 10, type: 'income', date: '2026-12-03T09:00:00.000Z', accountId: 'a1', walletDeltaApplied: true })], accounts: [{ id: 'a1', name: 'Bank & Sons <Ltd>', type: 'bank', balance: 1, createdAt: '2026-01-01' }], goals: [], startKey: '2026-12-01', endKey: '2026-12-31', walletId: 'all' }),
    { currencySymbol: 'Rs', generatedAt: '2026-12-03' }
  );
  check('PDF escapes wallet names', ampPdf.includes('Bank &amp; Sons &lt;Ltd&gt;') && !ampPdf.includes('Bank & Sons'));
  check('PDF header states the totals rule and the no-opening-balance rule', nastyPdf.includes('Totals for selected period') && nastyPdf.includes('no opening balance'));

  console.log('P2 checks: wallet-move inference (mirrors P1 delta rule)');
  check('explicit walletDeltaApplied=true moves', recordMovedWallet(tx({ id: 'w1', type: 'expense', walletDeltaApplied: true })) === true);
  check('legacy income with a wallet link is inferred as moved', recordMovedWallet(tx({ id: 'w2', type: 'income', accountId: 'a1' })) === true);
  check('legacy borrow with a wallet link is inferred as NOT moved', recordMovedWallet(tx({ id: 'w3', type: 'borrow', accountId: 'a1' })) === false);
  check('record with no wallet link never moves', recordMovedWallet(tx({ id: 'w4', type: 'expense' })) === false);

  if (failures > 0) {
    console.log(`\n${failures}/${checks} checks FAILED.`);
    process.exit(1);
  }
  console.log(`\n${checks}/${checks} checks passed.`);
}

void main();
