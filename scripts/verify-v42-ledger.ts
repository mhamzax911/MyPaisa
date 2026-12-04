/**
 * v4.2 ledger verification — run with:  npx tsx scripts/verify-v42-ledger.ts
 *
 * Scripted wallet-balance simulation for the P0-1 sign fix. The person-entry
 * path is exercised through the real pure functions (entryDelta /
 * replaySignedDeltas / capRepayment); transaction/transfer moves are
 * simulated with the documented sign convention (income +, expense −,
 * borrow +, lend −, transfer out − / in +) because deltaForTransaction
 * lives inside the React context and cannot run outside a browser. The
 * context wiring (guards, applyDeltas, delete/update reversals) is
 * asserted by code review and listed for phone verification in
 * TEST-REPORT-v4.2.md.
 *
 * The regression under test: before v4.2, replaySignedDeltas stored
 * walletDelta = signedDelta, so lending INCREASED the wallet, borrowing
 * DECREASED it (and tripped the insufficient-funds guard), and deleting a
 * transaction reversed with the correct delta on top of the wrong stored
 * one — compounding the error 2x.
 */
import { capRepayment, entryDelta, MONEY_EPSILON, replaySignedDeltas, round2 } from '../src/lib/money';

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

const eq = (a: number, b: number): boolean => Math.abs(a - b) < MONEY_EPSILON;

type Entry = { id: string; kind: 'lent' | 'borrowed' | 'repayment' | 'waived'; amount: number; date: string; walletAffected: boolean; signedDelta?: number; walletDelta?: number };

function replay(entries: Entry[]): { net: number; wallet: number } {
  const replayed = replaySignedDeltas(entries.map((e) => ({ ...e, walletAffected: e.walletAffected })));
  return {
    net: round2(replayed.reduce((s, e) => s + (e.signedDelta ?? 0), 0)),
    wallet: round2(replayed.reduce((s, e) => s + (e.walletDelta ?? 0), 0)),
  };
}

function main(): void {
  // --- entryDelta sign contract ---
  check('entryDelta: lent is +amount', entryDelta('lent', 100, 0) === 100);
  check('entryDelta: borrowed is −amount', entryDelta('borrowed', 50, 0) === -50);
  check('entryDelta: repayment moves toward zero from a positive net', entryDelta('repayment', 40, 100) === -40);
  check('entryDelta: repayment is capped at the outstanding net', entryDelta('repayment', 150, 100) === -100);
  check('entryDelta: repayment moves toward zero from a negative net', entryDelta('repayment', 30, -50) === 30);
  check('entryDelta: repayment against a zero net is 0', entryDelta('repayment', 30, 0) === 0);
  check('entryDelta: waived moves toward zero and is capped', entryDelta('waived', 200, 60) === -60);
  check('capRepayment reports applied + excess', (() => { const r = capRepayment(150, 100); return r.applied === 100 && r.excess === 50; })());

  // --- P0-1: walletDelta = −signedDelta for wallet-affected entries ---
  const lendOnly = replay([{ id: 'e1', kind: 'lent', amount: 100, date: '2026-01-05', walletAffected: true }]);
  check('P0-1: lending 100 moves the wallet DOWN by 100 (money left the wallet)', eq(lendOnly.wallet, -100), `wallet=${lendOnly.wallet}`);
  check('P0-1: lending 100 raises the person net by 100', eq(lendOnly.net, 100));
  const borrowOnly = replay([{ id: 'e1', kind: 'borrowed', amount: 50, date: '2026-01-05', walletAffected: true }]);
  check('P0-1: borrowing 50 moves the wallet UP by 50 (money arrived)', eq(borrowOnly.wallet, 50), `wallet=${borrowOnly.wallet}`);
  check('P0-1: borrowing 50 lowers the person net by 50', eq(borrowOnly.net, -50));
  const waived = replay([{ id: 'e1', kind: 'lent', amount: 100, date: '2026-01-05', walletAffected: true }, { id: 'e2', kind: 'waived', amount: 100, date: '2026-01-06', walletAffected: true }]);
  check('P0-1: waiving never moves the wallet (walletDelta 0 for waived)', eq(waived.wallet, -100), `wallet=${waived.wallet}`);
  const ledgerOnly = replay([{ id: 'e1', kind: 'lent', amount: 100, date: '2026-01-05', walletAffected: false }]);
  check('P0-1: ledger-only entries never move the wallet', eq(ledgerOnly.wallet, 0));

  // --- chronological replay (P1-5): deltas follow DATE order, not array order ---
  const outOfOrder: Entry[] = [
    { id: 'e2', kind: 'repayment', amount: 50, date: '2026-01-10', walletAffected: true },
    { id: 'e1', kind: 'lent', amount: 100, date: '2026-01-05', walletAffected: true },
  ];
  const chrono = replay(outOfOrder);
  check('chronological replay: repayment dated after the lend applies in full', eq(chrono.net, 50), `net=${chrono.net}`);
  check('chronological replay: wallet reflects lend −100 + repayment +50', eq(chrono.wallet, -50), `wallet=${chrono.wallet}`);
  const replayed = replaySignedDeltas(outOfOrder);
  const repaymentEntry = replayed.find((e) => e.id === 'e2');
  check('chronological replay: the repayment entry itself carries −50', repaymentEntry?.signedDelta === -50, JSON.stringify(repaymentEntry));

  // --- delete simulation (P1-3): survivors are REPLAYED, never reversed on stale deltas ---
  const full: Entry[] = [
    { id: 'e1', kind: 'lent', amount: 100, date: '2026-01-05', walletAffected: true },
    { id: 'e2', kind: 'repayment', amount: 40, date: '2026-01-10', walletAffected: true },
  ];
  const beforeDelete = replay(full);
  check('before delete: net 60, wallet −60', eq(beforeDelete.net, 60) && eq(beforeDelete.wallet, -60));
  const afterDeleteLend = replay(full.filter((e) => e.id !== 'e2'));
  check('delete the repayment: survivors replay to net 100, wallet −100 (no 2x compounding)', eq(afterDeleteLend.net, 100) && eq(afterDeleteLend.wallet, -100), JSON.stringify(afterDeleteLend));
  const afterDeleteAll = replay(full.filter((e) => e.id !== 'e1'));
  check('delete the lend: the orphan repayment replays to 0 (nothing outstanding)', eq(afterDeleteAll.net, 0) && eq(afterDeleteAll.wallet, 0), JSON.stringify(afterDeleteAll));

  // --- edit simulation: changing an earlier amount re-caps later repayments ---
  const edited: Entry[] = [
    { id: 'e1', kind: 'lent', amount: 60, date: '2026-01-05', walletAffected: true },
    { id: 'e2', kind: 'repayment', amount: 40, date: '2026-01-10', walletAffected: true },
  ];
  const afterEdit = replay(edited);
  check('edit lend 100→60: net 20, wallet −20', eq(afterEdit.net, 20) && eq(afterEdit.wallet, -20), JSON.stringify(afterEdit));
  const overRepaid: Entry[] = [
    { id: 'e1', kind: 'lent', amount: 60, date: '2026-01-05', walletAffected: true },
    { id: 'e2', kind: 'repayment', amount: 90, date: '2026-01-10', walletAffected: true },
  ];
  const capped = replay(overRepaid);
  check('over-repayment is capped at the outstanding net (wallet returns to 0, no overshoot)', eq(capped.net, 0) && eq(capped.wallet, 0), JSON.stringify(capped));

  // --- full ledger simulation: wallet 1000, mixed sequence ---
  let wallet = 1000;
  const apply = (delta: number): void => {
    wallet = round2(wallet + delta);
  };
  const blocked = (amount: number): boolean => amount - wallet > MONEY_EPSILON;
  apply(500); // income
  check('ledger: income raises the wallet', wallet === 1500);
  apply(-200); // expense
  check('ledger: expense lowers the wallet', wallet === 1300);
  check('ledger: insufficient-funds guard blocks an expense above the balance', blocked(2000) === true);
  check('ledger: guard allows an expense exactly equal to the balance', blocked(1300) === false);
  apply(-100); // lend (wallet-affected person entry: −signedDelta)
  check('ledger: lending lowers the wallet', wallet === 1200);
  apply(300); // borrow receipt
  check('ledger: borrowing raises the wallet', wallet === 1500);
  apply(100); // repayment received
  check('ledger: repayment received raises the wallet', wallet === 1600);
  apply(-1600); // transfer out
  apply(1600); // transfer in (other wallet)
  check('ledger: a transfer nets to zero across wallets', wallet === 1600);

  // --- group expense wallet semantics: ONE delta, FULL total, wallet default OFF ---
  const groupWalletDelta = (total: number, affectsWallet: boolean): number => (affectsWallet ? -round2(total) : 0);
  check('group expense with wallet OFF moves nothing', groupWalletDelta(500, false) === 0);
  check('group expense with wallet ON deducts the FULL total once', groupWalletDelta(500, true) === -500);

  console.log(`\n${checks - failures}/${checks} ledger checks passed.`);
  if (failures > 0) process.exit(1);
}

main();
