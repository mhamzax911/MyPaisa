/**
 * Category store (P1) — the seed that used to be hard-coded inside
 * AddTransactionModal. The store in FinancialContext is seeded from these
 * constants exactly once (only when no stored definitions exist), and the
 * user can then rename/delete/add mains and subs in Settings. Presets
 * remain; old transactions keep working because they carry literal
 * mainCategory/subCategory strings that resolve by string match.
 */
import type { MainCategory } from '../types';
import type { CategoryDefinition } from '../types';
import { uid } from './id';

export const MAIN_CATEGORIES: MainCategory[] = [
  'Income',
  'Housing & Utilities',
  'Food & Living',
  'Transportation',
  'Health & Medical',
  'Shopping & Personal',
  'Entertainment & Travel',
  'Education & Work',
  'Donations & Charity',
  'Loans & Debts',
  'OTHERS',
];

export const SUB_CATEGORY_MAP: Record<MainCategory, string[]> = {
  Income: ['Salary', 'Freelance', 'Business', 'Investments', 'Bonus', 'Gift'],
  'Housing & Utilities': ['Rent', 'Mortgage', 'Electricity', 'Water', 'Fiber Internet', 'Maintenance'],
  'Food & Living': ['Groceries', 'Dining Out', 'Coffee', 'Supermarket', 'Household Items'],
  Transportation: ['Fuel & Gas', 'Public Transit', 'Ride Sharing', 'Car Insurance', 'Vehicle Service'],
  'Health & Medical': ['Doctor Visit', 'Medicines', 'Fitness & Gym', 'Health Insurance'],
  'Shopping & Personal': ['Clothing', 'Electronics', 'Personal Care', 'Gifts'],
  'Entertainment & Travel': ['Movies', 'Streaming Subscriptions', 'Vacation Hotel', 'Flight'],
  'Education & Work': ['Tuition & Course', 'Books & Stationaries', 'Software Tools'],
  'Donations & Charity': ['Zakat & Charity', 'Community Fund', 'Religious Donation', 'Disaster Relief'],
  'Loans & Debts': ['Credit Card Bill', 'Personal Loan Payback', 'Mortgage Payment'],
  OTHERS: ['Custom Entry'],
};

export function seedCategories(now = new Date().toISOString()): CategoryDefinition[] {
  const defs: CategoryDefinition[] = [];
  for (const main of MAIN_CATEGORIES) {
    defs.push({ id: uid('cat'), main, createdAt: now, isCustom: false });
    for (const sub of SUB_CATEGORY_MAP[main] ?? []) {
      defs.push({ id: uid('cat'), main, sub, createdAt: now, isCustom: false });
    }
  }
  return defs;
}

/** Distinct main-category names in the store, in first-seen order. */
export function mainNames(defs: CategoryDefinition[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const d of defs) {
    if (!seen.has(d.main)) {
      seen.add(d.main);
      out.push(d.main);
    }
  }
  return out;
}

/** Sub-category names under one main. */
export function subNames(defs: CategoryDefinition[], main: string): string[] {
  return defs.filter((d) => d.main === main && d.sub).map((d) => d.sub as string);
}

/** Find a definition by main (+ optional sub), case-insensitively. */
export function findDefinition(
  defs: CategoryDefinition[],
  main: string,
  sub?: string
): CategoryDefinition | undefined {
  const m = main.trim().toLowerCase();
  const s = sub?.trim().toLowerCase();
  return defs.find(
    (d) =>
      d.main.trim().toLowerCase() === m &&
      (s === undefined ? d.sub === undefined : (d.sub ?? '').trim().toLowerCase() === s)
  );
}
