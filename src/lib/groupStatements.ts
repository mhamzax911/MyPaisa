/**
 * Group statements (v4.3) — plain-text share for one person or the
 * whole group. Pure builders over the ledger (see lib/groupLedger.ts),
 * so the numbers in the text are the numbers on screen by construction.
 *
 * Every statement ends with a reconciliation line:
 *   total owed = total paid + total pending
 * (settlements net to zero across the group, so they never break it).
 * Pending < 0 is worded as credit ("paid extra"), never hidden.
 */
import type { BorrowLendGroup } from '../types';
import { round2 } from './money';
import { dailyAggregates, expensePresentIds } from './groups';
import { groupLedgerFor, paymentHistoryFor } from './groupLedger';

export function pendingLabel(pending: number, cur: string): string {
  if (Math.abs(pending) < 0.005) return 'Settled (pending 0)';
  if (pending > 0) return `Pending ${cur}${pending.toLocaleString()}`;
  return `Credit ${cur}${Math.abs(pending).toLocaleString()} (paid extra)`;
}

function fmtDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString();
}

function dailyLines(group: BorrowLendGroup, cur: string, nameOf: (id: string) => string, onlyPersonId?: string): string[] {
  const days = dailyAggregates(group.expenses);
  if (days.length === 0) return ['(no daily records yet)'];
  const lines: string[] = [];
  for (const d of days) {
    const dayExpenses = group.expenses.filter(
      (x) => x.mode === 'daily' && new Date(x.date).toISOString().split('T')[0] === d.date
    );
    const meals = d.meals.join(', ');
    const present = d.presentIds.map(nameOf).join(', ');
    const shares = d.perPerson
      .filter((pp) => !onlyPersonId || pp.id === onlyPersonId)
      .map((pp) => `${nameOf(pp.id)} ${cur}${pp.share.toLocaleString()}`)
      .join(', ');
    lines.push(
      `${fmtDate(new Date(`${d.date}T12:00:00`).toISOString())}${meals ? ` — ${meals}` : ''}: total ${cur}${d.total.toLocaleString()} — present: ${present || '—'} — shares: ${shares || '—'}`
    );
    for (const x of dayExpenses) {
      if (onlyPersonId && !x.splits.some((s) => s.personId === onlyPersonId) && x.payerPersonId !== onlyPersonId) continue;
      lines.push(`  • ${x.description}${x.notes ? ` (${x.notes})` : ''}: ${cur}${x.totalAmount.toLocaleString()}`);
    }
  }
  return lines;
}

export function groupPersonStatementText(
  group: BorrowLendGroup,
  personId: string,
  cur: string,
  nameOf: (id: string) => string
): string {
  const ledger = groupLedgerFor(group);
  const row = ledger.perPerson.find((r) => r.personId === personId);
  const name = nameOf(personId);
  const owed = row?.owed ?? 0;
  const paid = row?.paid ?? 0;
  const pending = row?.pending ?? 0;
  const history = paymentHistoryFor(group).filter((h) => h.personId === personId || (h.kind === 'settlement' && h.toPersonId === personId));
  const lines: string[] = [
    `My Paisa — Group statement: ${name} (${group.name})`,
    group.periodLabel ? `Period: ${group.periodLabel}` : '',
    `Shared ${new Date().toLocaleString()}`,
    '',
    `Owed (total share): ${cur}${owed.toLocaleString()}`,
    `Paid: ${cur}${paid.toLocaleString()}`,
    `${pendingLabel(pending, cur)}`,
    '',
    'Daily records (this person):',
    ...dailyLines(group, cur, nameOf, personId),
    '',
    'Payments by / to this person:',
    ...(history.length > 0
      ? history.map((h) =>
          h.kind === 'payment'
            ? `${fmtDate(h.date)} — ${name} paid ${cur}${h.amount.toLocaleString()} to the group pot${h.method ? ` (${h.method})` : ''}${h.notes ? ` — ${h.notes}` : ''}`
            : `${fmtDate(h.date)} — ${nameOf(h.personId)} paid ${nameOf(h.toPersonId)} ${cur}${h.amount.toLocaleString()}${h.notes ? ` — ${h.notes}` : ''}`
        )
      : ['(none)']),
    '',
    `Check: owed ${cur}${owed.toLocaleString()} = paid ${cur}${paid.toLocaleString()} + pending ${cur}${pending.toLocaleString()}${pending < 0 ? ' (credit)' : ''}.`,
  ];
  return lines.filter((l) => l !== '').join('\n').replace(/\n{3,}/g, '\n\n');
}

export function groupFullStatementText(
  group: BorrowLendGroup,
  cur: string,
  nameOf: (id: string) => string
): string {
  const ledger = groupLedgerFor(group);
  const lines: string[] = [
    `My Paisa — Group statement: ${group.name}`,
    group.periodLabel ? `Period: ${group.periodLabel}` : '',
    group.status === 'archived' ? 'Status: Archived (read-only, totals frozen)' : 'Status: Active',
    `Shared ${new Date().toLocaleString()}`,
    '',
    `Group total (all daily records): ${cur}${ledger.groupTotal.toLocaleString()}`,
    `Group paid: ${cur}${ledger.groupPaid.toLocaleString()}`,
    `Group pending: ${cur}${ledger.groupPending.toLocaleString()}`,
    '',
    'Per person (Owed / Paid / Pending):',
    ...ledger.perPerson.map(
      (r) => `${nameOf(r.personId)}: Owed ${cur}${r.owed.toLocaleString()}, Paid ${cur}${r.paid.toLocaleString()}, ${pendingLabel(r.pending, cur)}`
    ),
    '',
    'Daily records:',
    ...dailyLines(group, cur, nameOf),
    '',
    'Other records (not daily):',
    ...(group.expenses.filter((x) => x.mode !== 'daily').length > 0
      ? group.expenses
          .filter((x) => x.mode !== 'daily')
          .map(
            (x) =>
              `${fmtDate(x.date)} — ${x.description}: ${cur}${x.totalAmount.toLocaleString()} — ${x.splits
                .map((s) => `${nameOf(s.personId)} ${cur}${s.amount.toLocaleString()}`)
                .join(', ')} (present: ${expensePresentIds(x).map(nameOf).join(', ')})`
          )
      : ['(none)']),
    '',
    'Payment history:',
    ...(paymentHistoryFor(group).length > 0
      ? paymentHistoryFor(group).map((h) =>
          h.kind === 'payment'
            ? `${fmtDate(h.date)} — ${nameOf(h.personId)} paid ${cur}${h.amount.toLocaleString()} to the group pot${h.method ? ` (${h.method})` : ''}${h.notes ? ` — ${h.notes}` : ''}`
            : `${fmtDate(h.date)} — ${nameOf(h.personId)} paid ${nameOf(h.toPersonId)} ${cur}${h.amount.toLocaleString()}${h.notes ? ` — ${h.notes}` : ''}`
        )
      : ['(none)']),
    '',
    'Who pays whom (from pending balances):',
    ...(ledger.settlements.length > 0
      ? ledger.settlements.map((s) => `${nameOf(s.fromId)} pays ${nameOf(s.toId)} ${cur}${s.amount.toLocaleString()}`)
      : ['Everyone is settled.']),
    '',
    `Check: group total ${cur}${ledger.groupTotal.toLocaleString()} = group paid ${cur}${ledger.groupPaid.toLocaleString()} + group pending ${cur}${ledger.groupPending.toLocaleString()}.`,
  ];
  return lines.filter((l) => l !== '').join('\n').replace(/\n{3,}/g, '\n\n');
}

/** Numeric reconciliation used by tests: sum of pendings must equal total - paid. */
export function ledgerReconciles(group: BorrowLendGroup): boolean {
  const ledger = groupLedgerFor(group);
  return Math.abs(round2(ledger.perPerson.reduce((s, r) => s + r.pending, 0)) - round2(ledger.groupTotal - ledger.groupPaid)) < 0.01;
}
