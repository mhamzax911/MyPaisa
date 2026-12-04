/**
 * My Paisa — Offline-First Storage Engine.
 *
 * ============================================================================
 *  WHY THIS FILE WAS REWRITTEN  (the "it starts from 0 every time" bug)
 * ============================================================================
 *  The previous version was named `indexed_db.ts` but never touched IndexedDB.
 *  It used localStorage only, and had three fatal flaws:
 *
 *  1. RE-SEED ON EMPTY.  `if (!txs || txs.length === 0) { ...seed... }`
 *     Any time the transaction list was empty, the engine overwrote EVERY
 *     store — budgets, goals, loans, memories, accounts AND the user profile —
 *     with hard-coded "Alex Rivers" demo data. Delete your last transaction,
 *     reopen the app, and your real data was gone.
 *
 *  2. SINGLE POINT OF FAILURE.  localStorage is evicted by Android WebView
 *     under storage pressure and is blocked entirely inside cross-origin
 *     iframes. It threw silently, the catch returned `null`, and that landed
 *     straight back on flaw #1.
 *
 *  3. NO FLUSH ON BACKGROUND.  Android kills backgrounded WebViews without
 *     warning. Writes issued in the final moments were lost.
 *
 *  This rewrite fixes all three:
 *    - IndexedDB is primary, localStorage is a mirror. A read falls through
 *      both, so losing one layer does not lose your data.
 *    - An explicit `seeded` flag in a meta record. Seeding happens exactly
 *      ONCE. An empty database is a legitimate state and is never refilled.
 *    - `flush()` is awaited on pagehide/visibilitychange (wired in context).
 *    - `navigator.storage.persist()` is requested so the OS will not evict us.
 * ============================================================================
 */

import {
  Transaction,
  Budget,
  SavingsGoal,
  BorrowLendItem,
  BorrowLendPerson,
  BorrowLendGroup,
  CategoryDefinition,
  UserProfile,
  FixedObligation,
  FinancialMemory,
  UserAccount,
  TrackedItem,
  FinancialAccount,
} from '../types';
import { seedCategories } from '../lib/categories';
import { defaultPaymentMethods, migrateBorrowLendItems, normalizePaymentMethods } from '../lib/money';
import { mergeDuplicatePersons, repointPersonIds } from '../lib/persons';
import { normalizeGroups } from '../lib/groups';
import {
  stripSecretsFromAccount,
  stripSecretsFromProfile,
  validateBackupObject,
  restoreSummary,
  type StoreCount,
} from '../lib/backupValidation';

const DB_NAME = 'MyPaisaDB';
const DB_VERSION = 2;
const STORE = 'kv';
const LS_PREFIX = 'mypaisa_';

/**
 * The app was renamed from MoneyPilot to My Paisa, which changed both the
 * IndexedDB database name and the localStorage key prefix. Without a migration
 * that rename would orphan every existing record — the exact failure mode this
 * storage layer was rewritten to prevent. These are the old names.
 */
const LEGACY_LS_PREFIX = 'moneypilot_';
const LEGACY_DB_NAME = 'MoneyPilotDB';
/** v3 (3.2.0 P0): hashed PINs, stripped backup secrets, validated imports. */
const SCHEMA_VERSION = 3;

export interface MyPaisaStoreSchema {
  transactions: Transaction[];
  budgets: Budget[];
  goals: SavingsGoal[];
  borrowLend: BorrowLendItem[];
  fixedObligations: FixedObligation[];
  memories: FinancialMemory[];
  savedAccounts: UserAccount[];
  trackedItems: TrackedItem[];
  financialAccounts: FinancialAccount[];
  userProfile: UserProfile;
  /** P1: user-managed category definitions (seeded from presets). */
  categories: CategoryDefinition[];
  /** P1: persistent borrow/lend persons (migrated from `borrowLend`). */
  borrowLendPersons: BorrowLendPerson[];
  /** P1: borrow/lend groups (separate ledger from person nets). */
  borrowLendGroups: BorrowLendGroup[];
}

interface MetaRecord {
  seeded: boolean;
  schemaVersion: number;
  createdAt: string;
  lastWriteAt: string;
}

export type StorageBackend = 'indexeddb' | 'localstorage' | 'memory';

/* -------------------------------------------------------------------------- */
/*  Defaults                                                                   */
/* -------------------------------------------------------------------------- */

export const DEFAULT_PROFILE: UserProfile = {
  name: 'My Paisa User',
  username: 'pilot',
  email: '',
  avatarUrl: '',
  currencySymbol: 'Rs',
  currencyCode: 'PKR',
  isPinProtected: false,
  themeMode: 'dark',
  firebaseSyncEnabled: false,
  savedCustomCategories: [],
  isLoggedIn: true,
};

const EMPTY_DATA: MyPaisaStoreSchema = {
  transactions: [],
  budgets: [],
  goals: [],
  borrowLend: [],
  fixedObligations: [],
  memories: [],
  savedAccounts: [],
  trackedItems: [],
  financialAccounts: [],
  categories: [],
  borrowLendPersons: [],
  borrowLendGroups: [],
  userProfile: DEFAULT_PROFILE,
};

/**
 * Demo data is now OPTIONAL, loaded on demand from Settings.
 * It is never force-written over real user records.
 */
export function buildDemoData(): MyPaisaStoreSchema {
  const day = 86400000;
  const iso = (offset: number) => new Date(Date.now() - offset * day).toISOString();

  const transactions: Transaction[] = [
    {
      id: 'demo-tx-1',
      title: 'Monthly Salary',
      amount: 120000,
      type: 'income',
      mainCategory: 'Income',
      subCategory: 'Salary',
      category: 'Income - Salary',
      date: iso(2),
      paymentMethod: 'Bank Transfer',
      notes: 'Direct deposit for the current month',
      tags: ['salary'],
      createdAt: iso(2),
      updatedAt: iso(2),
    },
    {
      id: 'demo-tx-2',
      title: 'Grocery Shopping',
      amount: 8450,
      type: 'expense',
      mainCategory: 'Food & Living',
      subCategory: 'Groceries',
      category: 'Food & Living - Groceries',
      date: iso(1),
      paymentMethod: 'Cash',
      notes: 'Weekly kitchen supplies',
      tags: ['groceries'],
      createdAt: iso(1),
      updatedAt: iso(1),
    },
    {
      id: 'demo-tx-3',
      title: 'Freelance Project',
      amount: 35000,
      type: 'income',
      mainCategory: 'Income',
      subCategory: 'Freelance',
      category: 'Income - Freelance',
      date: iso(0),
      paymentMethod: 'Digital Wallet',
      notes: 'Client milestone payment',
      tags: ['freelance'],
      createdAt: iso(0),
      updatedAt: iso(0),
    },
    {
      id: 'demo-tx-4',
      title: 'Electricity Bill',
      amount: 6200,
      type: 'expense',
      mainCategory: 'Housing & Utilities',
      subCategory: 'Electricity',
      category: 'Housing & Utilities - Electricity',
      date: iso(4),
      paymentMethod: 'Bank Transfer',
      notes: 'Monthly utility bill',
      tags: ['utilities'],
      createdAt: iso(4),
      updatedAt: iso(4),
    },
    {
      id: 'demo-tx-5',
      title: 'Charity Donation',
      amount: 5000,
      type: 'expense',
      mainCategory: 'Donations & Charity',
      subCategory: 'Sadaqah',
      category: 'Donations & Charity - Sadaqah',
      date: iso(3),
      paymentMethod: 'Cash',
      notes: 'Monthly donation',
      tags: ['charity'],
      createdAt: iso(3),
      updatedAt: iso(3),
    },
  ];

  const budgets: Budget[] = [
    { id: 'demo-b-1', category: 'Food & Living', limitAmount: 30000, spentAmount: 0, period: 'monthly', alertThresholdPercent: 80 },
    { id: 'demo-b-2', category: 'Housing & Utilities', limitAmount: 25000, spentAmount: 0, period: 'monthly', alertThresholdPercent: 90 },
    { id: 'demo-b-3', category: 'Transportation', limitAmount: 12000, spentAmount: 0, period: 'monthly', alertThresholdPercent: 80 },
    { id: 'demo-b-4', category: 'Donations & Charity', limitAmount: 10000, spentAmount: 0, period: 'monthly', alertThresholdPercent: 80 },
  ];

  const goals: SavingsGoal[] = [
    {
      id: 'demo-g-1',
      title: 'Emergency Fund',
      targetAmount: 300000,
      currentAmount: 85000,
      deadline: '2026-12-31',
      category: 'Safety',
      icon: 'Shield',
      color: '#10B981',
      notes: 'Six months of running costs kept liquid.',
    },
    {
      id: 'demo-g-2',
      title: 'New Laptop',
      targetAmount: 250000,
      currentAmount: 60000,
      deadline: '2026-11-15',
      category: 'Tech',
      icon: 'Laptop',
      color: '#3B82F6',
      notes: 'Development machine upgrade.',
    },
  ];

  const fixedObligations: FixedObligation[] = [
    { id: 'demo-obl-1', title: 'House Rent', amount: 45000, dueDateDay: 1, category: 'Housing & Utilities', isPaid: true, lastPaidDate: iso(20), notes: 'Fixed monthly rent' },
    { id: 'demo-obl-2', title: 'Internet Package', amount: 3500, dueDateDay: 10, category: 'Housing & Utilities', isPaid: true, lastPaidDate: iso(12), notes: 'Fiber connection' },
    { id: 'demo-obl-3', title: 'Mobile Package', amount: 1500, dueDateDay: 18, category: 'Housing & Utilities', isPaid: false, notes: 'Monthly bundle' },
  ];

  const borrowLend: BorrowLendItem[] = [
    {
      id: 'demo-bl-1',
      personName: 'Ali',
      type: 'lent',
      totalAmount: 15000,
      repaidAmount: 5000,
      waivedAmount: 0,
      dueDate: '2026-09-15',
      contactPhone: '',
      notes: 'Short-term help',
      status: 'active',
      createdAt: iso(10),
      entries: [
        { id: 'demo-e-1', date: iso(10), type: 'lent', amount: 15000, notes: 'Initial amount lent' },
        { id: 'demo-e-2', date: iso(3), type: 'repaid', amount: 5000, notes: 'First instalment received' },
      ],
    },
  ];

  const memories: FinancialMemory[] = [
    {
      id: 'demo-mem-1',
      title: 'First Emergency Fund Milestone',
      date: new Date(Date.now() - 180 * day).toISOString().split('T')[0],
      type: 'milestone',
      amount: 50000,
      category: 'Safety Net',
      effortDays: 180,
      effortNote: 'Set aside a fixed share of every payment for six months.',
      createdAt: iso(180),
    },
  ];

  const financialAccounts: FinancialAccount[] = [
    { id: 'demo-acc-1', name: 'Meezan Bank', type: 'bank', balance: 145000, paymentMethods: ['Card', 'Online'], createdAt: iso(300) },
    { id: 'demo-acc-2', name: 'NayaPay', type: 'wallet', balance: 12500, paymentMethods: ['Card', 'Online'], createdAt: iso(300) },
    { id: 'demo-acc-3', name: 'JazzCash', type: 'wallet', balance: 4300, paymentMethods: ['Online'], createdAt: iso(300) },
    { id: 'demo-acc-4', name: 'Cash in Hand', type: 'cash', balance: 3000, paymentMethods: ['Cash'], createdAt: iso(300) },
  ];

  const trackedItems: TrackedItem[] = [
    {
      id: 'demo-item-1',
      name: 'Lays Chips',
      unit: 'packs',
      currentQuantity: 3,
      createdAt: iso(20),
      logs: [
        { id: 'demo-il-2', type: 'consume', quantity: 3, date: iso(5) },
        { id: 'demo-il-1', type: 'restock', quantity: 6, date: iso(20), cost: 600, notes: 'Bought a box' },
      ],
    },
    {
      id: 'demo-item-2',
      name: 'Digestive Biscuits',
      unit: 'packs',
      currentQuantity: 1,
      createdAt: iso(15),
      logs: [
        { id: 'demo-il-4', type: 'consume', quantity: 1, date: iso(2) },
        { id: 'demo-il-3', type: 'restock', quantity: 2, date: iso(15), cost: 280 },
      ],
    },
  ];

  return {
    ...EMPTY_DATA,
    transactions,
    budgets,
    goals,
    borrowLend,
    fixedObligations,
    memories,
    trackedItems,
    savedAccounts: [],
    financialAccounts,
    categories: seedCategories(),
    borrowLendPersons: migrateBorrowLendItems(borrowLend),
    borrowLendGroups: [],
    userProfile: { ...DEFAULT_PROFILE, hasCompletedAccountSetup: true },
  };
}

/* -------------------------------------------------------------------------- */
/*  P0 helpers: PIN storage hygiene + fixed-bill monthly reset               */
/* -------------------------------------------------------------------------- */

/**
 * A stored profile/account may still carry a legacy plain `pinCode`
 * (v3.1.0 shape) until its first v3.2 unlock/switch migrates it to a hash.
 * Once a hash exists the plain value must never be written again; before
 * migration the plain value is preserved on disk ONLY so that migration
 * can still happen after a restart. Export/import strip it unconditionally.
 */
type LegacyPinCarrier = Record<string, unknown> & { pinHash?: string };

function sanitizePinCarrier<T extends LegacyPinCarrier>(value: T): T {
  if (value.pinHash) {
    const { pinCode: _dropped, ...rest } = value;
    return rest as T;
  }
  return value;
}

/** Shape of a profile/account as it may arrive from a pre-v3.2 store or file. */
export type LegacyPinFields = { pinCode?: string; pinHash?: string };

/** Read a legacy plain PIN off a stored object without widening the public types. */
export function legacyPinCodeOf(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const pin = (value as LegacyPinFields).pinCode;
  return typeof pin === 'string' && pin.length > 0 ? pin : undefined;
}

/**
 * Fixed bills auto-reset (P0): a bill paid in an EARLIER calendar month
 * than the current one becomes unpaid again, keeping its lastPaidDate.
 * Bills paid this month are untouched, as are bills with no/invalid
 * lastPaidDate (the month cannot be determined — leave them alone).
 */
export function resetStaleFixedBills(
  obligations: FixedObligation[],
  now = new Date()
): FixedObligation[] {
  const currentKey = `${now.getFullYear()}-${now.getMonth()}`;
  return obligations.map((o) => {
    if (!o.isPaid) return o;
    // v4.2 (P1-16): a bill marked paid with NO lastPaidDate (or an
    // unparseable one) cannot be proven paid this month — it used to
    // stay "paid" forever. Reset it to unpaid so the reminder reappears;
    // the user re-marks it (and can record the payment) in the UI.
    if (!o.lastPaidDate) return { ...o, isPaid: false };
    const paid = new Date(o.lastPaidDate);
    if (Number.isNaN(paid.getTime())) return { ...o, isPaid: false };
    const paidKey = `${paid.getFullYear()}-${paid.getMonth()}`;
    if (paidKey === currentKey) return o;
    // Earlier month (a later-month date can only come from a clock change;
    // treat it as "not this month" only when it is strictly earlier).
    const paidMonthIndex = paid.getFullYear() * 12 + paid.getMonth();
    const currentMonthIndex = now.getFullYear() * 12 + now.getMonth();
    if (paidMonthIndex >= currentMonthIndex) return o;
    return { ...o, isPaid: false };
  });
}

/* -------------------------------------------------------------------------- */
/*  P1 normalisation: payment methods, categories, persons (idempotent)      */
/* -------------------------------------------------------------------------- */

/** Accounts stored before v3.2 have no paymentMethods — seed them by name/type. */
export function normalizeAccounts(accounts: FinancialAccount[]): FinancialAccount[] {
  return accounts.map((a) => ({
    ...a,
    paymentMethods: normalizePaymentMethods(a.paymentMethods, a.name, a.type),
  }));
}

/** Category definitions are seeded from the presets only when none exist. */
export function ensureCategories(categories: CategoryDefinition[] | null): CategoryDefinition[] {
  if (Array.isArray(categories) && categories.length > 0) return categories;
  return seedCategories();
}

/**
 * Persons are migrated from legacy BorrowLendItems only when the person
 * store is empty and legacy items exist. Never retro-applies balances.
 */
/**
 * Persons are migrated from legacy BorrowLendItems only when the person
 * store is empty and legacy items exist. Never retro-applies balances.
 * v4.2: duplicate names in the stored registry are MERGED (one record
 * per normalised name, all entries kept) so the registry is globally
 * unique even for files written before the registry existed.
 */
export function ensurePersons(
  persons: BorrowLendPerson[] | null,
  borrowLend: BorrowLendItem[]
): BorrowLendPerson[] {
  if (Array.isArray(persons) && persons.length > 0) {
    return mergeDuplicatePersons(persons).persons;
  }
  if (borrowLend.length > 0) return migrateBorrowLendItems(borrowLend);
  return [];
}

/** Legacy transactions gain explicit wallet flags without changing behaviour. v4.2: receiptImages[0] is mapped to receiptImage (the shape v3.3 wrote) so the receipt shows whichever shape a file used. */
export function normalizeTransactions(transactions: Transaction[]): Transaction[] {
  return transactions.map((t) => {
    const receiptImage =
      t.receiptImage ?? (Array.isArray(t.receiptImages) && t.receiptImages.length > 0 ? t.receiptImages[0] : undefined);
    if (t.walletDeltaApplied !== undefined) {
      return receiptImage !== t.receiptImage ? { ...t, receiptImage } : t;
    }
    const applied =
      !t.isPending && !!t.accountId && (t.type === 'income' || t.type === 'expense');
    return {
      ...t,
      walletDeltaApplied: applied,
      excludeFromTotals: t.excludeFromTotals ?? t.type === 'transfer',
      receiptImage,
    };
  });
}

/** Fall back when an account has no configured methods (defensive; storage should already normalise). */
export function accountMethods(account: FinancialAccount | undefined): string[] {
  if (!account) return ['Cash'];
  return account.paymentMethods && account.paymentMethods.length > 0
    ? account.paymentMethods
    : defaultPaymentMethods(account.name, account.type);
}

/* -------------------------------------------------------------------------- */
/*  Engine                                                                     */
/* -------------------------------------------------------------------------- */

export class StorageEngine {
  private static instance: StorageEngine;

  private db: IDBDatabase | null = null;
  private dbReady: Promise<IDBDatabase | null> | null = null;
  private memory = new Map<string, unknown>();
  private pending = new Set<Promise<unknown>>();

  /** Which backend accepted the last write. Surfaced in the UI. */
  public backend: StorageBackend = 'memory';
  /** True once a durable backend is confirmed working. */
  public durable = false;
  public lastError: string | null = null;

  private constructor() {}

  public static getInstance(): StorageEngine {
    if (!StorageEngine.instance) StorageEngine.instance = new StorageEngine();
    return StorageEngine.instance;
  }

  /* ---------------------------- IndexedDB core ---------------------------- */

  private openDb(): Promise<IDBDatabase | null> {
    if (this.dbReady) return this.dbReady;

    this.dbReady = new Promise((resolve) => {
      if (typeof indexedDB === 'undefined') {
        resolve(null);
        return;
      }
      let settled = false;
      // Some Android WebViews hang on open(); never block the UI on it.
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          resolve(null);
        }
      }, 4000);

      const finish = (value: IDBDatabase | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      };

      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);

        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
        };
        req.onsuccess = () => {
          this.db = req.result;
          this.db.onversionchange = () => {
            this.db?.close();
            this.db = null;
            this.dbReady = null;
          };
          finish(this.db);
        };
        req.onerror = () => {
          this.lastError = req.error?.message ?? 'IndexedDB open failed';
          finish(null);
        };
        req.onblocked = () => finish(null);
      } catch (e) {
        this.lastError = String(e);
        finish(null);
      }
    });

    return this.dbReady;
  }

  private async idbGet<T>(key: string): Promise<T | null> {
    const db = await this.openDb();
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE, 'readonly');
        const req = tx.objectStore(STORE).get(key);
        req.onsuccess = () => resolve((req.result as T) ?? null);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  private async idbSet(key: string, value: unknown): Promise<boolean> {
    const db = await this.openDb();
    if (!db) return false;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).put(value, key);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
  }

  /* --------------------------- localStorage mirror ------------------------ */

  private lsGet<T>(key: string): T | null {
    try {
      const raw = localStorage.getItem(LS_PREFIX + key);
      if (raw) return JSON.parse(raw) as T;
      // Fall back to the pre-rename key so upgrading users keep their history.
      const legacy = localStorage.getItem(LEGACY_LS_PREFIX + key);
      return legacy ? (JSON.parse(legacy) as T) : null;
    } catch {
      return null;
    }
  }

  /** Reads a key out of the pre-rename IndexedDB database, if one exists. */
  private legacyIdbGet<T>(key: string): Promise<T | null> {
    return new Promise((resolve) => {
      if (typeof indexedDB === 'undefined') return resolve(null);
      let settled = false;
      const done = (v: T | null) => { if (!settled) { settled = true; resolve(v); } };
      const timer = setTimeout(() => done(null), 3000);

      try {
        const req = indexedDB.open(LEGACY_DB_NAME);
        req.onsuccess = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE)) { clearTimeout(timer); db.close(); return done(null); }
          try {
            const tx = db.transaction(STORE, 'readonly');
            const get = tx.objectStore(STORE).get(key);
            get.onsuccess = () => { clearTimeout(timer); db.close(); done((get.result as T) ?? null); };
            get.onerror = () => { clearTimeout(timer); db.close(); done(null); };
          } catch { clearTimeout(timer); db.close(); done(null); }
        };
        req.onerror = () => { clearTimeout(timer); done(null); };
        req.onblocked = () => { clearTimeout(timer); done(null); };
      } catch { clearTimeout(timer); done(null); }
    });
  }

  private lsSet(key: string, value: unknown): boolean {
    try {
      localStorage.setItem(LS_PREFIX + key, JSON.stringify(value));
      return true;
    } catch (e) {
      // QuotaExceededError, or storage blocked in a partitioned iframe.
      this.lastError = String(e);
      return false;
    }
  }

  /* ------------------------------ read / write ---------------------------- */

  /** Read a key: IndexedDB -> localStorage -> in-memory. */
  private async read<T>(key: string): Promise<T | null> {
    const fromIdb = await this.idbGet<T>(key);
    if (fromIdb !== null && fromIdb !== undefined) {
      this.memory.set(key, fromIdb);
      return fromIdb;
    }
    const fromLs = this.lsGet<T>(key);
    if (fromLs !== null && fromLs !== undefined) {
      this.memory.set(key, fromLs);
      void this.idbSet(key, fromLs); // heal IndexedDB from the mirror
      return fromLs;
    }

    // Last resort: the pre-rename IndexedDB database. Anything found is copied
    // forward into the new store so this path is only ever taken once.
    const fromLegacy = await this.legacyIdbGet<T>(key);
    if (fromLegacy !== null && fromLegacy !== undefined) {
      this.memory.set(key, fromLegacy);
      this.write(key, fromLegacy);
      return fromLegacy;
    }

    return (this.memory.get(key) as T) ?? null;
  }

  /** Write to BOTH durable layers; tracked so `flush()` can await it. */
  private write(key: string, value: unknown): void {
    this.memory.set(key, value);

    const lsOk = this.lsSet(key, value);
    if (lsOk) {
      this.durable = true;
      if (this.backend === 'memory') this.backend = 'localstorage';
    }

    const job = this.idbSet(key, value).then((ok) => {
      if (ok) {
        this.durable = true;
        this.backend = 'indexeddb';
      } else if (!lsOk) {
        this.backend = 'memory';
        this.durable = false;
      }
      return ok;
    });

    this.pending.add(job);
    void job.finally(() => this.pending.delete(job));
  }

  /** Await every in-flight write. Call before the app is backgrounded. */
  public async flush(): Promise<void> {
    await Promise.all([...this.pending]);
  }

  /** Ask the OS not to evict our data under storage pressure. */
  public async requestPersistence(): Promise<boolean> {
    try {
      if (navigator.storage?.persist) {
        if (await navigator.storage.persisted()) return true;
        return await navigator.storage.persist();
      }
    } catch {
      /* ignore */
    }
    return false;
  }

  private async readMeta(): Promise<MetaRecord | null> {
    return this.read<MetaRecord>('__meta');
  }

  private writeMeta(seeded: boolean): void {
    const meta: MetaRecord = {
      seeded,
      schemaVersion: SCHEMA_VERSION,
      createdAt: new Date().toISOString(),
      lastWriteAt: new Date().toISOString(),
    };
    this.write('__meta', meta);
  }

  /**
   * Load everything.
   *
   * KEY BEHAVIOUR CHANGE: seeding is driven by the `seeded` meta flag, never by
   * "is the transactions array empty". An empty app is a valid app.
   */
  public async loadAllData(): Promise<MyPaisaStoreSchema> {
    try {
      await this.openDb();
      void this.requestPersistence();

      const meta = await this.readMeta();

      const [
        transactions,
        budgets,
        goals,
        borrowLend,
        fixedObligations,
        memories,
        savedAccounts,
        trackedItems,
        financialAccounts,
        userProfile,
        categories,
        borrowLendPersons,
        borrowLendGroups,
      ] = await Promise.all([
        this.read<Transaction[]>('transactions'),
        this.read<Budget[]>('budgets'),
        this.read<SavingsGoal[]>('goals'),
        this.read<BorrowLendItem[]>('borrowLend'),
        this.read<FixedObligation[]>('fixedObligations'),
        this.read<FinancialMemory[]>('memories'),
        this.read<UserAccount[]>('savedAccounts'),
        this.read<TrackedItem[]>('trackedItems'),
        this.read<FinancialAccount[]>('financialAccounts'),
        this.read<UserProfile>('profile'),
        this.read<CategoryDefinition[]>('categories'),
        this.read<BorrowLendPerson[]>('borrowLendPersons'),
        this.read<BorrowLendGroup[]>('borrowLendGroups'),
      ]);

      const hasAnything =
        (transactions && transactions.length > 0) ||
        (budgets && budgets.length > 0) ||
        (goals && goals.length > 0) ||
        (borrowLend && borrowLend.length > 0) ||
        (fixedObligations && fixedObligations.length > 0) ||
        (memories && memories.length > 0) ||
        (trackedItems && trackedItems.length > 0) ||
        (financialAccounts && financialAccounts.length > 0) ||
        !!userProfile;

      // Genuine first launch: nothing on disk, no meta record.
      if (!meta && !hasAnything) {
        this.writeMeta(true);
        const blank: MyPaisaStoreSchema = { ...EMPTY_DATA, userProfile: { ...DEFAULT_PROFILE } };
        this.saveAll(blank);
        return blank;
      }

      // Returning user (or a v1 install being upgraded).
      if (!meta) this.writeMeta(true);

      const normTransactions = normalizeTransactions(this.asArray(transactions));
      const normAccounts = normalizeAccounts(this.asArray(financialAccounts));
      const normCategories = ensureCategories(categories);
      const legacyItems = this.asArray(borrowLend);
      const normPersons = ensurePersons(borrowLendPersons, legacyItems);
      // v4.2: heal malformed groups on every load (D12) and re-point
      // group/transaction ids after a registry merge, so a merged
      // duplicate never leaves a group pointing at a dropped id.
      const { persons: mergedPersons, repoint } = mergeDuplicatePersons(normPersons);
      const normGroupsRaw = normalizeGroups(this.asArray(borrowLendGroups));
      const repointedLoad = repointPersonIds(normGroupsRaw, normTransactions, repoint);
      const normGroups = repointedLoad.groups;
      // Heal the stored copies once, so later loads see the migrated shape.
      const healedTransactions = repointedLoad.transactions;
      if (JSON.stringify(healedTransactions) !== JSON.stringify(this.asArray(transactions))) {
        this.saveTransactions(healedTransactions);
      }
      if (JSON.stringify(mergedPersons) !== JSON.stringify(this.asArray(borrowLendPersons))) {
        this.saveBorrowLendPersons(mergedPersons);
      }
      if (JSON.stringify(normGroups) !== JSON.stringify(this.asArray(borrowLendGroups))) {
        this.saveBorrowLendGroups(normGroups);
      }
      if (JSON.stringify(normAccounts) !== JSON.stringify(this.asArray(financialAccounts))) {
        this.saveFinancialAccounts(normAccounts);
      }
      if (!Array.isArray(categories) || categories.length === 0) this.saveCategories(normCategories);
      if (normPersons.length > 0 && (!Array.isArray(borrowLendPersons) || borrowLendPersons.length === 0)) {
        this.saveBorrowLendPersons(normPersons);
      }

      return {
        transactions: healedTransactions,
        budgets: this.asArray(budgets),
        goals: this.asArray(goals),
        borrowLend: legacyItems,
        // P0: bills paid in an earlier calendar month reset to unpaid here,
        // on every hydration, so the reset also runs after a restore.
        fixedObligations: resetStaleFixedBills(this.asArray(fixedObligations)),
        memories: this.asArray(memories),
        savedAccounts: this.asArray(savedAccounts),
        trackedItems: this.asArray(trackedItems),
        financialAccounts: normAccounts,
        categories: normCategories,
        borrowLendPersons: mergedPersons,
        borrowLendGroups: normGroups,
        userProfile: { ...DEFAULT_PROFILE, ...(userProfile ?? {}) },
      };
    } catch (e) {
      // Never seed on error — that is exactly what destroyed data before.
      this.lastError = String(e);
      console.error('[My Paisa] Storage load error:', e);
      return { ...EMPTY_DATA, userProfile: { ...DEFAULT_PROFILE } };
    }
  }

  /** Defensive: a corrupted record must not crash the app. */
  private asArray<T>(value: T[] | null): T[] {
    return Array.isArray(value) ? value : [];
  }

  public saveAll(data: MyPaisaStoreSchema): void {
    this.saveTransactions(data.transactions);
    this.saveBudgets(data.budgets);
    this.saveGoals(data.goals);
    this.saveBorrowLend(data.borrowLend);
    this.saveFixedObligations(data.fixedObligations);
    this.saveMemories(data.memories);
    this.saveAccounts(data.savedAccounts);
    this.saveTrackedItems(data.trackedItems);
    this.saveFinancialAccounts(data.financialAccounts);
    this.saveCategories(data.categories ?? []);
    this.saveBorrowLendPersons(data.borrowLendPersons ?? []);
    this.saveBorrowLendGroups(data.borrowLendGroups ?? []);
    this.saveUserProfile(data.userProfile);
  }

  public saveTransactions(v: Transaction[]) { this.write('transactions', v); }
  public saveBudgets(v: Budget[]) { this.write('budgets', v); }
  public saveGoals(v: SavingsGoal[]) { this.write('goals', v); }
  public saveBorrowLend(v: BorrowLendItem[]) { this.write('borrowLend', v); }
  public saveFixedObligations(v: FixedObligation[]) { this.write('fixedObligations', v); }
  public saveMemories(v: FinancialMemory[]) { this.write('memories', v); }
  public saveAccounts(v: UserAccount[]) { this.write('savedAccounts', v.map((a) => sanitizePinCarrier(a as unknown as LegacyPinCarrier) as unknown as UserAccount)); }
  public saveTrackedItems(v: TrackedItem[]) { this.write('trackedItems', v); }
  public saveFinancialAccounts(v: FinancialAccount[]) { this.write('financialAccounts', v); }
  public saveCategories(v: CategoryDefinition[]) { this.write('categories', v); }
  public saveBorrowLendPersons(v: BorrowLendPerson[]) { this.write('borrowLendPersons', v); }
  public saveBorrowLendGroups(v: BorrowLendGroup[]) { this.write('borrowLendGroups', v); }
  public saveUserProfile(v: UserProfile) { this.write('profile', sanitizePinCarrier(v as unknown as LegacyPinCarrier) as unknown as UserProfile); }

  /* ------------------------- PIN salt (separate) ------------------------ */
  /**
   * The per-device PIN salt. Stored under its own key (`__pinSalt`) —
   * never inside the profile and never in a backup. The salt is mirrored
   * by the same IndexedDB/localStorage layers as everything else, while
   * the fast synchronous copy lives in localStorage via pinSecurity.ts.
   */
  public async loadPinSalt(): Promise<string | null> {
    const salt = await this.read<string>('__pinSalt');
    return typeof salt === 'string' && salt.length > 0 ? salt : null;
  }

  public savePinSalt(salt: string | null): void {
    this.write('__pinSalt', salt);
  }

  /* ------------------------------- backup -------------------------------- */

  /**
   * Export a backup file. Secrets are STRIPPED before serialising: no PIN
   * hash, no legacy plain PIN, no AI keys, no Supabase/sync credentials,
   * no Google tokens. After restoring on a device the user must set a
   * new PIN and re-enter their keys there. The PIN salt is stored under
   * a separate key and is never part of this object.
   */
  public async exportBackupJSON(): Promise<string> {
    const data = await this.loadAllData();
    const safeProfile = stripSecretsFromProfile(data.userProfile as unknown as Record<string, unknown>);
    const safeAccounts = data.savedAccounts.map(
      (a) => stripSecretsFromAccount(a as unknown as Record<string, unknown>)
    );
    return JSON.stringify(
      {
        appName: 'My Paisa',
        brand: 'SIHFZ',
        schemaVersion: SCHEMA_VERSION,
        exportedAt: new Date().toISOString(),
        ...data,
        userProfile: safeProfile,
        savedAccounts: safeAccounts,
      },
      null,
      2
    );
  }

  /**
   * Restore a backup. Returns a result object rather than a bare boolean so
   * the UI can explain WHY an import failed.
   *
   * Safety order (P0):
   *  1. Parse + validate EVERYTHING first (schema version, per-record
   *     shapes, finite amounts, parseable dates). Invalid records are
   *     dropped and reported; a wholly invalid file writes NOTHING.
   *  2. Only then write, in one saveAll pass.
   *  3. The caller (Settings / lock screen) is responsible for the
   *     pre-restore auto-backup download before calling this.
   *
   * Secrets: the file's PIN/keys are always stripped. By default
   * (`preserveLocalSecrets: true`) the device's CURRENT PIN hash, AI
   * keys and Supabase config are kept, so a normal restore does not
   * lock the user out or lose their keys. The lock-screen "forgot PIN" restore passes
   * `preserveLocalSecrets: false`, which clears the local PIN so the
   * user can set a new one afterwards — a PIN is never restored from
   * a file.
   */
  public async importBackupJSON(
    jsonStr: string,
    opts: { preserveLocalSecrets?: boolean } = {}
  ): Promise<{ ok: boolean; message: string; restored: number; counts?: StoreCount[] }> {
    const preserveLocalSecrets = opts.preserveLocalSecrets !== false;

    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonStr);
    } catch {
      return { ok: false, message: 'That file is not valid JSON. No data was changed.', restored: 0, counts: [] };
    }

    const validation = validateBackupObject(parsed);
    if (!validation.ok) {
      return { ok: false, message: validation.message, restored: 0, counts: validation.counts };
    }

    const { data, skipped, restored } = validation;

    // Preserve the device's current PIN/keys across a normal restore.
    let profileToSave: UserProfile | undefined = data.userProfile;
    if (profileToSave) {
      if (preserveLocalSecrets) {
        const current = this.currentProfileSync();
        if (current) {
          const kept: Record<string, unknown> = { ...profileToSave };
          if (typeof current.pinHash === 'string' && current.pinHash) kept.pinHash = current.pinHash;
          if (typeof current.isPinProtected === 'boolean') kept.isPinProtected = current.isPinProtected;
          const legacyPin = legacyPinCodeOf(current);
          if (!current.pinHash && legacyPin) kept.pinCode = legacyPin;
          if (typeof current.geminiApiKey === 'string' && current.geminiApiKey) {
            kept.geminiApiKey = current.geminiApiKey;
          }
          // P3: preserve ALL local-only credentials across a normal
          // restore (AI keys + Supabase config), exactly like the
          // Gemini key above. A restore must never silently lose the
          // keys the user entered on this device, and must never take
          // credentials from the file (stripping already removed them).
          const LOCAL_ONLY_KEYS = [
            'groqApiKey',
            'openaiApiKey',
            'customApiKey',
            'customBaseUrl',
            'supabaseUrl',
            'supabaseAnonKey',
            'supabaseEmail',
            // v4.2: the Drive OAuth Client ID is per-device runtime config,
            // stripped from the file — keep the device's own value.
            'googleClientId',
            'googleEmail',
          ] as const;
          for (const k of LOCAL_ONLY_KEYS) {
            const v = current[k];
            if (typeof v === 'string' && v) kept[k] = v;
          }
          profileToSave = kept as unknown as UserProfile;
        }
      } else {
        // Lock-screen restore: no PIN at all afterwards.
        const { pinHash: _h, pinCode: _p, ...rest } = profileToSave as unknown as Record<string, unknown>;
        profileToSave = { ...rest, isPinProtected: false } as unknown as UserProfile;
      }
    }

    let accountsToSave = data.savedAccounts;
    if (preserveLocalSecrets) {
      const currentAccounts = this.currentAccountsSync();
      if (currentAccounts.length > 0) {
        accountsToSave = accountsToSave.map((acc) => {
          const current = currentAccounts.find((c) => c.username.toLowerCase() === acc.username.toLowerCase());
          if (!current) return acc;
          const kept: Record<string, unknown> = { ...acc };
          if (current.pinHash) kept.pinHash = current.pinHash;
          const legacyPin = legacyPinCodeOf(current);
          if (!current.pinHash && legacyPin) kept.pinCode = legacyPin;
          return kept as unknown as UserAccount;
        });
      }
    }

    // A profile that claims PIN protection but carries no hash (and no
    // legacy plain PIN pending migration) cannot be unlocked by any PIN —
    // clear the flag so the app self-heals instead of locking the user out.
    if (profileToSave) {
      const rec = profileToSave as unknown as Record<string, unknown>;
      if (!rec.pinHash && !legacyPinCodeOf(profileToSave)) rec.isPinProtected = false;
    }

    // Validate-first, write-second: a single saveAll after all checks.
    // P1 migration on import: a v2 file has no persons/categories/methods,
    // so seed categories, default payment methods, and migrate legacy
    // borrow/lend items into persons — with NO balance change (migration
    // entries are ledger-only) and no secrets (already stripped above).
    // v4.1: restoring real records (or a profile) means account setup is
    // done — never reopen the first-run account wizard over restored
    // accounts. Fresh setup without a PIN is unaffected: this only runs
    // on import.
    const restoredProfile = profileToSave
      ? { ...DEFAULT_PROFILE, ...profileToSave }
      : preserveLocalSecrets
      ? { ...DEFAULT_PROFILE, ...(this.currentProfileSync() ?? {}) }
      : { ...DEFAULT_PROFILE };
    if (restored > 0 || data.userProfile) restoredProfile.hasCompletedAccountSetup = true;
    // v4.2: the registry is merged on import (duplicate names → one
    // record, all entries kept) and groups/transactions are re-pointed
    // at the surviving ids; malformed groups are healed, never dropped.
    const mergedPersons = ensurePersons(data.borrowLendPersons, data.borrowLend);
    const { persons: merged, repoint } = mergeDuplicatePersons(mergedPersons);
    const healedGroups = normalizeGroups(data.borrowLendGroups);
    const repointed = repointPersonIds(healedGroups, data.transactions, repoint);
    const toSave = {
      transactions: normalizeTransactions(repointed.transactions),
      budgets: data.budgets,
      goals: data.goals,
      borrowLend: data.borrowLend,
      fixedObligations: data.fixedObligations,
      memories: data.memories,
      savedAccounts: accountsToSave,
      trackedItems: data.trackedItems,
      financialAccounts: normalizeAccounts(data.financialAccounts),
      categories: data.categories.length > 0 ? data.categories : seedCategories(),
      borrowLendPersons: merged,
      borrowLendGroups: repointed.groups,
      userProfile: restoredProfile,
    };
    this.saveAll(toSave);
    this.writeMeta(true);
    // P0-2(v): flush BEFORE any caller re-reads, so a restore can
    // never be followed by a read of the pre-restore data.
    await this.flush();
    return { ok: true, message: restoreSummary(restored, skipped), restored, counts: validation.counts };
  }

  /** Synchronous read of the currently stored profile (memory/LS mirror). */
  private currentProfileSync(): UserProfile | null {
    const fromMemory = this.memory.get('profile') as UserProfile | undefined;
    if (fromMemory && typeof fromMemory === 'object') return fromMemory;
    return this.lsGet<UserProfile>('profile');
  }

  /** Synchronous read of the currently stored saved accounts. */
  private currentAccountsSync(): UserAccount[] {
    const fromMemory = this.memory.get('savedAccounts') as UserAccount[] | undefined;
    if (Array.isArray(fromMemory)) return fromMemory;
    const fromLs = this.lsGet<UserAccount[]>('savedAccounts');
    return Array.isArray(fromLs) ? fromLs : [];
  }

  /** Load the optional demo dataset on request (Settings screen). */
  public loadDemoData(): MyPaisaStoreSchema {
    const demo = buildDemoData();
    this.saveAll(demo);
    this.writeMeta(true);
    return demo;
  }

  /** Wipe everything, keeping the profile. */
  public async wipeAll(keepProfile: UserProfile): Promise<void> {
    const blank: MyPaisaStoreSchema = { ...EMPTY_DATA, userProfile: keepProfile };
    this.saveAll(blank);
    this.writeMeta(true);
    await this.flush();
  }
}
