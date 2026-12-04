/**
 * P2 statement export (v3.2) — pure builders + download/print helpers.
 *
 * ONE export path for account statements. AnalyticsView and the Dashboard
 * link both use this module; there is no second CSV/PDF implementation
 * (the old fake-TSV ".xls" export and the unescaped `document.write` PDF
 * were deleted with it).
 *
 * WHAT A STATEMENT IS HERE
 *  A user-selected date range + wallet filter over the transaction
 *  history, sorted oldest-first (statement order). Pending records are
 *  NOT included — they have not moved any money yet — and the UI says so.
 *  Wallet-affected borrow/lend and group records appear ONCE, as the
 *  linked `excludeFromTotals` transactions that already live in history
 *  (labelled "· Memo"); person/group ledgers are never read a second
 *  time, so nothing is double-counted. Wallet-affected goal
 *  contributions have no transaction record, so they are synthesised
 *  once from `SavingsGoal.contributions` and labelled "Goal"; a
 *  ledger-only contribution (no wallet move) never appears.
 *
 * AMOUNT CONVENTION (shown in the UI header and in both exports):
 *  Amount is signed by money direction: + money in, − money out.
 *  Income +, expense −, borrow +, lend −, goal contribution − (money
 *  leaves the wallet), goal withdrawal +. A transfer shows the amount
 *  moved: for "All wallets" it is shown positive with From → To columns
 *  and contributes nothing to the net (its net across all wallets is
 *  zero); for one wallet it is + when it arrives in that wallet and −
 *  when it leaves it. Transfers NEVER enter income/expense totals.
 *
 * TOTALS (header of both exports — "Totals for selected period"):
 *  Income/expense totals count every non-pending, non-memo record in
 *  range (the same rule as the app's period totals). Net movement
 *  counts only wallet moves actually applied (transfers net, memo
 *  records, balance corrections, goal moves). The two can differ when
 *  a record has no wallet link — that is stated in the header, not
 *  papered over. NO opening balance is ever fabricated: current
 *  balances are shown separately, labelled as a snapshot "now", never
 *  as a period opening/closing balance.
 *
 * ESCAPING: every user-derived string passes through `escapeHtml`
 * before it reaches the PDF template and through `escapeCsvValue`
 * before it reaches the CSV. The PDF is opened with `window.print()` in
 * a new window exactly as before, but the template can no longer be
 * broken (or script-injected) by a title, note, category or wallet name.
 * When `window.open` is blocked (e.g. the APK WebView), the same HTML
 * is downloaded as a printable file instead of failing silently.
 *
 * HIDDEN RECORDS (v4.2): the "Add to history" flag is display-only. A
 * record hidden from History still appears in this statement/export —
 * hiding a record must never silently remove it from the user's own
 * records. Callers that list records for display filter separately.
 */

import { round2 } from './money';
import type { FinancialAccount, SavingsGoal, Transaction } from '../types';

export type StatementWalletFilter = 'all' | string;

export interface StatementRow {
  /** Calendar date of the record, YYYY-MM-DD. Used for sorting and display. */
  dateKey: string;
  /** Signed amount per the convention in the module header. */
  amount: number;
  category: string;
  subCategory: string;
  description: string;
  wallet: string;
  paymentMethod: string;
  /** Display label, e.g. "Income", "Lend · Memo", "Transfer", "Goal". */
  typeLabel: string;
  isMemo: boolean;
  isTransfer: boolean;
  transferFrom: string;
  transferTo: string;
}

export interface StatementBalance {
  name: string;
  balance: number;
}

export interface StatementTotals {
  income: number;
  expense: number;
  transfersIn: number;
  transfersOut: number;
  /** Wallet effect of memo records, balance corrections and goal moves. */
  otherWalletMovement: number;
  /** Sum of wallet effects of every row in scope (see module header). */
  netMovement: number;
  rowCount: number;
  /** Snapshot of balances NOW — never an opening/closing balance. */
  currentBalances: StatementBalance[];
  currentBalancesTotal: number;
}

export interface StatementResult {
  rows: StatementRow[];
  totals: StatementTotals;
  startKey: string;
  endKey: string;
  walletId: StatementWalletFilter;
  walletLabel: string;
  empty: boolean;
}

/* ------------------------------------------------------------------ */
/*  Dates — calendar-day keys, compared lexicographically (ISO order)  */
/* ------------------------------------------------------------------ */

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** Local calendar key for a Date (no UTC shift: a 23:00 local record stays on its local day). */
export function localDateKey(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function todayKey(ref: Date = new Date()): string {
  return localDateKey(ref);
}

/** First 10 chars when the value already looks ISO; otherwise parse and re-key. '' = unparseable. */
export function dateKeyOf(iso: string): string {
  if (/^\d{4}-\d{2}-\d{2}/.test(iso)) return iso.slice(0, 10);
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return localDateKey(d);
}

function firstOfMonth(year: number, monthZeroBased: number): string {
  return localDateKey(new Date(year, monthZeroBased, 1));
}

function lastOfMonth(year: number, monthZeroBased: number): string {
  return localDateKey(new Date(year, monthZeroBased + 1, 0));
}

/** Current calendar month, inclusive. */
export function thisMonthRange(ref: Date = new Date()): { startKey: string; endKey: string } {
  return { startKey: firstOfMonth(ref.getFullYear(), ref.getMonth()), endKey: lastOfMonth(ref.getFullYear(), ref.getMonth()) };
}

/** Previous calendar month, inclusive. */
export function lastMonthRange(ref: Date = new Date()): { startKey: string; endKey: string } {
  const prev = new Date(ref.getFullYear(), ref.getMonth() - 1, 1);
  return { startKey: firstOfMonth(prev.getFullYear(), prev.getMonth()), endKey: lastOfMonth(prev.getFullYear(), prev.getMonth()) };
}

/** Last 3 calendar months including the current one, inclusive. */
export function last3MonthsRange(ref: Date = new Date()): { startKey: string; endKey: string } {
  const first = new Date(ref.getFullYear(), ref.getMonth() - 2, 1);
  return { startKey: firstOfMonth(first.getFullYear(), first.getMonth()), endKey: lastOfMonth(ref.getFullYear(), ref.getMonth()) };
}

/* ------------------------------------------------------------------ */
/*  Escaping                                                           */
/* ------------------------------------------------------------------ */

/** Escape ALL HTML-significant characters in user text before interpolation into the PDF template. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Quote a CSV field when it contains a comma, quote or newline; double internal quotes (RFC 4180). */
export function escapeCsvValue(value: string): string {
  if (/[",\n\r]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

function money2(n: number): string {
  return round2(n).toFixed(2);
}

/* ------------------------------------------------------------------ */
/*  Row building                                                       */
/* ------------------------------------------------------------------ */

/**
 * Did this record actually move a wallet balance? Mirrors the P1 rule in
 * FinancialContext (`txDeltaWasApplied`): an explicit flag wins; legacy
 * income/expense records with a wallet link are inferred as applied, but
 * legacy borrow/lend records are inferred as NOT applied (they never
 * moved a balance before v3.2).
 */
export function recordMovedWallet(tx: Transaction): boolean {
  if (typeof tx.walletDeltaApplied === 'boolean') return tx.walletDeltaApplied;
  return !tx.isPending && !!tx.accountId && (tx.type === 'income' || tx.type === 'expense');
}

const TYPE_LABEL: Record<Transaction['type'], string> = {
  income: 'Income',
  expense: 'Expense',
  borrow: 'Borrow',
  lend: 'Lend',
  transfer: 'Transfer',
};

export function buildStatement(input: {
  transactions: Transaction[];
  accounts: FinancialAccount[];
  goals: SavingsGoal[];
  startKey: string;
  endKey: string;
  walletId: StatementWalletFilter;
}): StatementResult {
  const { transactions, accounts, goals, startKey, endKey, walletId } = input;
  const names = new Map(accounts.map((a) => [a.id, a.name]));
  const walletName = (id?: string): string => (id ? names.get(id) ?? 'No wallet' : 'No wallet');
  const inRange = (key: string): boolean => key !== '' && key >= startKey && key <= endKey;
  const inScope = (accountId?: string): boolean => walletId === 'all' || accountId === walletId;

  interface ScoredRow extends StatementRow {
    seq: number;
    walletEffect: number;
    countsAsIncome: boolean;
    countsAsExpense: boolean;
    isGoalRow: boolean;
  }
  const scored: ScoredRow[] = [];
  let seq = 0;

  for (const tx of transactions) {
    if (tx.isPending) continue;
    const key = dateKeyOf(tx.date);
    if (!inRange(key)) continue;

    const isTransfer = tx.type === 'transfer';
    if (isTransfer) {
      if (walletId !== 'all' && tx.fromAccountId !== walletId && tx.toAccountId !== walletId) continue;
    } else if (!inScope(tx.accountId)) {
      continue;
    }

    const fromName = walletName(tx.fromAccountId);
    const toName = walletName(tx.toAccountId);
    const isMemo = !!tx.excludeFromTotals && !isTransfer;
    const moved = recordMovedWallet(tx);
    const amt = round2(tx.amount);

    let amount: number;
    let walletEffect: number;
    if (isTransfer) {
      amount = walletId === 'all' ? amt : tx.toAccountId === walletId ? amt : -amt;
      walletEffect = walletId === 'all' ? 0 : tx.toAccountId === walletId ? amt : -amt;
    } else {
      amount = tx.type === 'income' || tx.type === 'borrow' ? amt : -amt;
      walletEffect = moved ? amount : 0;
    }

    const description = tx.notes?.trim() ? `${tx.title} — ${tx.notes.trim()}` : tx.title;
    scored.push({
      seq: seq++,
      dateKey: key,
      amount,
      category: tx.mainCategory,
      subCategory: tx.subCategory ?? tx.customCategoryTitle ?? '',
      description,
      wallet: isTransfer ? `${fromName} → ${toName}` : walletName(tx.accountId),
      paymentMethod: tx.paymentMethodDetail ?? tx.paymentMethod,
      typeLabel: TYPE_LABEL[tx.type] + (isMemo ? ' · Memo' : ''),
      isMemo,
      isTransfer,
      transferFrom: isTransfer ? fromName : '',
      transferTo: isTransfer ? toName : '',
      walletEffect,
      countsAsIncome: tx.type === 'income' && !tx.excludeFromTotals,
      countsAsExpense: tx.type === 'expense' && !tx.excludeFromTotals,
      isGoalRow: false,
    });
  }

  // Goal contributions: no transaction record exists for these, so they
  // are synthesised once here — wallet-affected only, labelled "Goal".
  for (const goal of goals) {
    for (const c of goal.contributions ?? []) {
      if (!c.walletDeltaApplied || !c.accountId) continue;
      const key = dateKeyOf(c.date);
      if (!inRange(key)) continue;
      if (!inScope(c.accountId)) continue;
      const amt = round2(c.amount);
      const effect = typeof c.walletDelta === 'number' ? round2(c.walletDelta) : c.direction === 'in' ? -amt : amt;
      scored.push({
        seq: seq++,
        dateKey: key,
        amount: effect,
        category: 'Savings Goals',
        subCategory: goal.title,
        description: c.direction === 'in' ? `Goal contribution: ${goal.title}` : `Goal withdrawal: ${goal.title}`,
        wallet: walletName(c.accountId),
        paymentMethod: '—',
        typeLabel: 'Goal',
        isMemo: false,
        isTransfer: false,
        transferFrom: '',
        transferTo: '',
        walletEffect: effect,
        countsAsIncome: false,
        countsAsExpense: false,
        isGoalRow: true,
      });
    }
  }

  // Statement order: oldest first; input order breaks same-day ties.
  scored.sort((a, b) => (a.dateKey === b.dateKey ? a.seq - b.seq : a.dateKey < b.dateKey ? -1 : 1));

  let income = 0;
  let expense = 0;
  let transfersIn = 0;
  let transfersOut = 0;
  let otherWalletMovement = 0;
  let netMovement = 0;
  for (const r of scored) {
    const raw = Math.abs(r.amount);
    if (r.countsAsIncome) income = round2(income + raw);
    if (r.countsAsExpense) expense = round2(expense + raw);
    if (r.isTransfer) {
      if (walletId === 'all') {
        transfersIn = round2(transfersIn + raw);
        transfersOut = round2(transfersOut + raw);
      } else if (r.walletEffect > 0) {
        transfersIn = round2(transfersIn + r.walletEffect);
      } else if (r.walletEffect < 0) {
        transfersOut = round2(transfersOut + -r.walletEffect);
      }
    } else if (r.isMemo || r.isGoalRow) {
      otherWalletMovement = round2(otherWalletMovement + r.walletEffect);
    }
    netMovement = round2(netMovement + r.walletEffect);
  }

  const currentBalances: StatementBalance[] = accounts.map((a) => ({ name: a.name, balance: round2(a.balance) }));
  const rows: StatementRow[] = scored.map(({ seq: _seq, walletEffect: _w, countsAsIncome: _i, countsAsExpense: _e, isGoalRow: _g, ...row }) => row);

  return {
    rows,
    totals: {
      income,
      expense,
      transfersIn,
      transfersOut,
      otherWalletMovement,
      netMovement,
      rowCount: rows.length,
      currentBalances,
      currentBalancesTotal: round2(currentBalances.reduce((s, b) => s + b.balance, 0)),
    },
    startKey,
    endKey,
    walletId,
    walletLabel: walletId === 'all' ? 'All wallets' : walletName(walletId),
    empty: rows.length === 0,
  };
}

/* ------------------------------------------------------------------ */
/*  CSV                                                                */
/* ------------------------------------------------------------------ */

export const STATEMENT_CSV_COLUMNS = [
  'Date',
  'Amount',
  'Category',
  'Sub-category',
  'Description',
  'Wallet',
  'Payment Method',
  'Type',
  'Transfer From',
  'Transfer To',
] as const;

export function buildStatementCsv(result: StatementResult): string {
  const lines: string[] = [];
  lines.push(STATEMENT_CSV_COLUMNS.map(escapeCsvValue).join(','));
  for (const r of result.rows) {
    lines.push(
      [
        r.dateKey,
        money2(r.amount),
        r.category,
        r.subCategory,
        r.description,
        r.wallet,
        r.paymentMethod,
        r.typeLabel,
        r.transferFrom,
        r.transferTo,
      ]
        .map(escapeCsvValue)
        .join(',')
    );
  }
  lines.push('');
  lines.push('Totals for selected period');
  lines.push(`Period,${escapeCsvValue(`${result.startKey} to ${result.endKey}`)}`);
  lines.push(`Wallet,${escapeCsvValue(result.walletLabel)}`);
  lines.push(`Income,${money2(result.totals.income)}`);
  lines.push(`Expense,${money2(result.totals.expense)}`);
  lines.push(`Transfers in,${money2(result.totals.transfersIn)}`);
  lines.push(`Transfers out,${money2(result.totals.transfersOut)}`);
  lines.push(`Other wallet movement,${money2(result.totals.otherWalletMovement)}`);
  lines.push(`Net wallet movement,${money2(result.totals.netMovement)}`);
  lines.push(`Current balances total (snapshot, not a period balance),${money2(result.totals.currentBalancesTotal)}`);
  if (result.empty) lines.push('No transactions in this period');
  // UTF-8 BOM so spreadsheet apps open non-ASCII names correctly.
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

export function statementFilename(result: StatementResult, ext: 'csv' | 'html'): string {
  const scope = result.walletId === 'all' ? 'all-wallets' : 'wallet';
  return `MyPaisa-Statement-${result.startKey}_to_${result.endKey}-${scope}.${ext}`;
}

/* ------------------------------------------------------------------ */
/*  Printable PDF (escaped HTML, printed via window.print)             */
/* ------------------------------------------------------------------ */

export function buildStatementPdfHtml(
  result: StatementResult,
  opts: { currencySymbol: string; generatedAt: string }
): string {
  const esc = escapeHtml;
  const cur = esc(opts.currencySymbol);
  const t = result.totals;
  // Amounts are rendered as signed currency figures; keep the formatting
  // in one place so CSV and PDF can never drift apart.
  const fmt = (n: number): string => `${n < 0 ? '-' : n > 0 ? '+' : ''}${cur}${money2(Math.abs(n))}`;
  const rowHtml = result.rows
    .map(
      (r) => `<tr>
        <td>${esc(r.dateKey)}</td>
        <td class="num ${r.amount < 0 ? 'neg' : r.amount > 0 ? 'pos' : ''}">${esc(fmt(r.amount))}</td>
        <td>${esc(r.category)}</td>
        <td>${esc(r.subCategory)}</td>
        <td>${esc(r.description)}</td>
        <td>${esc(r.wallet)}</td>
        <td>${esc(r.paymentMethod)}</td>
        <td>${esc(r.typeLabel)}</td>
        <td>${esc(r.transferFrom)}</td>
        <td>${esc(r.transferTo)}</td>
      </tr>`
    )
    .join('\n');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>My Paisa — Account Statement ${esc(result.startKey)} to ${esc(result.endKey)}</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; padding: 28px; color: #1e293b; font-size: 13px; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  .meta { font-size: 12px; color: #64748b; margin-bottom: 16px; }
  .note { font-size: 12px; color: #475569; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 10px 12px; margin-bottom: 16px; }
  table { width: 100%; border-collapse: collapse; font-size: 12px; }
  th, td { border: 1px solid #e2e8f0; padding: 7px 9px; text-align: left; vertical-align: top; }
  th { background: #f1f5f9; }
  .num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .pos { color: #15803d; } .neg { color: #be123c; }
  .totals { max-width: 420px; margin-bottom: 16px; }
  .totals td:last-child { text-align: right; }
  .footer { margin-top: 24px; font-size: 11px; color: #94a3b8; text-align: center; }
  @media print { body { padding: 0; } }
</style>
</head>
<body>
  <h1>My Paisa — Account Statement</h1>
  <p class="meta">Period: ${esc(result.startKey)} to ${esc(result.endKey)} &nbsp;•&nbsp; Wallet: ${esc(result.walletLabel)} &nbsp;•&nbsp; Generated: ${esc(opts.generatedAt)}</p>
  <p class="note">Amounts are signed: + money in, − money out. Transfers show the amount moved and never enter income/expense totals (for one wallet: + arriving, − leaving). Rows marked “· Memo” are wallet-linked records shown once for the audit trail. Pending items are not included. Totals below are for the selected period only — no opening balance is shown because one cannot be reconstructed from the history; current balances are a separate snapshot taken now.</p>
  <h2 style="font-size:14px;">Totals for selected period</h2>
  <table class="totals">
    <tr><td>Income</td><td class="num">${esc(fmt(t.income))}</td></tr>
    <tr><td>Expense</td><td class="num">${esc(fmt(t.expense))}</td></tr>
    <tr><td>Transfers in</td><td class="num">${esc(fmt(t.transfersIn))}</td></tr>
    <tr><td>Transfers out</td><td class="num">${esc(fmt(t.transfersOut))}</td></tr>
    <tr><td>Other wallet movement (memo records, corrections, goals)</td><td class="num">${esc(fmt(t.otherWalletMovement))}</td></tr>
    <tr><td><strong>Net wallet movement</strong></td><td class="num"><strong>${esc(fmt(t.netMovement))}</strong></td></tr>
  </table>
  <h2 style="font-size:14px;">Current balances (snapshot, separate from the period totals)</h2>
  <table class="totals">
    ${t.currentBalances.map((b) => `<tr><td>${esc(b.name)}</td><td class="num">${esc(fmt(b.balance))}</td></tr>`).join('\n')}
    <tr><td><strong>Total</strong></td><td class="num"><strong>${esc(fmt(t.currentBalancesTotal))}</strong></td></tr>
  </table>
  <h2 style="font-size:14px;">Transactions (${result.rows.length})</h2>
  ${result.empty ? '<p>No transactions in this period.</p>' : `<table>
    <thead><tr><th>Date</th><th>Amount</th><th>Category</th><th>Sub-category</th><th>Description</th><th>Wallet</th><th>Payment Method</th><th>Type</th><th>Transfer From</th><th>Transfer To</th></tr></thead>
    <tbody>${rowHtml}</tbody>
  </table>`}
  <p class="footer">My Paisa • Your Personal AI Financial Assistant • SIHFZ</p>
  <script>window.onload = function () { window.print(); };</script>
</body>
</html>`;
}

/* ------------------------------------------------------------------ */
/*  Download / print delivery (same Blob + deferred-revoke pattern     */
/*  as the backup download in src/lib/backup.ts)                       */
/* ------------------------------------------------------------------ */

/** Download a text file via a DOM-attached anchor; revoke is deferred so Android WebViews don't cancel the download. */
export function downloadTextFile(filename: string, content: string, mime: string): boolean {
  try {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    return true;
  } catch {
    return false;
  }
}

export type PrintResult = { method: 'print' | 'download'; message: string };

/**
 * Open the statement in a new window and print it. When the window is
 * blocked (pop-up blocker / APK WebView), download the same HTML as a
 * printable file instead of failing silently.
 */
export function openStatementPrintWindow(html: string, filename: string): PrintResult {
  try {
    const w = window.open('', '_blank');
    if (w) {
      w.document.write(html);
      w.document.close();
      return { method: 'print', message: 'Statement opened — use your browser print dialog to save it as PDF.' };
    }
  } catch {
    /* fall through to download */
  }
  const ok = downloadTextFile(filename, html, 'text/html;charset=utf-8');
  return ok
    ? { method: 'download', message: 'Pop-ups are blocked, so the statement was downloaded as an HTML file instead — open it and print it to PDF.' }
    : { method: 'download', message: 'Could not open or download the statement on this device.' };
}
