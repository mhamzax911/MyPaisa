import React, {
  createContext,
  useContext,
  useState,
  useEffect,
  useMemo,
  useRef,
  useCallback,
  ReactNode,
} from 'react';
import {
  Transaction,
  Budget,
  SavingsGoal,
  GoalContribution,
  BorrowLendItem,
  BorrowLendEntry,
  BorrowLendPerson,
  BorrowLendPersonEntry,
  BorrowLendGroup,
  GroupExpense,
  CategoryDefinition,
  UserProfile,
  FixedObligation,
  FinancialMemory,
  UserAccount,
  TrackedItem,
  ItemLogType,
  AiInsight,
  ChatMessage,
  TransactionType,
  TransactionCategory,
  MainCategory,
  FinancialAccount,
  FinancialAccountType,
} from '../types';
import { FinancialRepository } from '../repositories';
import { DEFAULT_PROFILE, legacyPinCodeOf } from '../database/indexed_db';
import { uid } from '../lib/id';
import {
  MONEY_EPSILON,
  capRepayment,
  defaultPaymentMethods,
  entryDelta,
  isSettled,
  mapMethodToLegacy,
  moneyEqual,
  normalizePaymentMethods,
  normalizePersonName,
  personNet,
  replaySignedDeltas,
  round2,
  validateTransfer,
} from '../lib/money';
import { findDefinition, mainNames, seedCategories, subNames } from '../lib/categories';
import { createTabScrollStore, currentScrollY, popTab, pushTab } from '../lib/navigation';
import {
  clearPinLockState,
  clearStoredSalt,
  generateSalt,
  getPinLockState,
  getStoredSalt,
  hashPin,
  isPinLocked,
  recordPinFailure,
  resetPinFailures,
  storeSalt,
  verifyPin,
  type PinLockState,
} from '../lib/pinSecurity';

/** Inclusive start of the current calendar month. */
function startOfMonth(d = new Date()): Date {
  return new Date(d.getFullYear(), d.getMonth(), 1);
}
/** Inclusive start of the previous calendar month. */
function startOfPrevMonth(d = new Date()): Date {
  return new Date(d.getFullYear(), d.getMonth() - 1, 1);
}
/** fetch() with a hard timeout, so the UI never hangs on a dead endpoint. */
async function fetchWithTimeout(url: string, init: RequestInit, ms = 12000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function inRange(iso: string, from: Date, to: Date): boolean {
  const t = new Date(iso).getTime();
  return !Number.isNaN(t) && t >= from.getTime() && t < to.getTime();
}

import {
  aiConfigUsable,
  buildOfflineInsight,
  callAiProvider,
  classifyAiError,
  resolveAiConfig,
  type OfflineInsightInput,
} from '../lib/aiClient';

/** One-shot scroll instruction produced by tab navigation (see consumePendingScroll). */
export interface PendingTabScroll {
  kind: 'top' | 'restore';
  tab?: string;
  y?: number;
}

interface FinancialContextType {
  // State
  transactions: Transaction[];
  pendingTransactions: Transaction[];
  budgets: Budget[];
  goals: SavingsGoal[];
  borrowLend: BorrowLendItem[];
  fixedObligations: FixedObligation[];
  memories: FinancialMemory[];
  savedAccounts: UserAccount[];
  accounts: FinancialAccount[];
  userProfile: UserProfile;
  activeTab: string;
  isLoading: boolean;
  /** Resolved light/dark: `themeMode: 'system'` follows the OS via matchMedia. */
  isDark: boolean;

  // Storage diagnostics (surfaced as a warning banner when not durable)
  storageBackend: string;
  storageDurable: boolean;

  // App lock (PIN is a local device lock, not encryption)
  isUnlocked: boolean;
  unlockApp: (pin: string) => Promise<boolean>;
  lockApp: () => void;
  /** Hash + store a new PIN (also updates the saved account for this username). False when secure crypto is unavailable. */
  setPin: (pin: string) => Promise<boolean>;
  /** Remove the PIN entirely (profile + saved account + salt + lock state). */
  clearPin: () => void;
  /** Wipe every record and the PIN (lock-screen "forgot PIN" last resort). */
  eraseAllData: () => Promise<void>;
  /** Persisted brute-force state: attempts + lock expiry. */
  pinLock: PinLockState;
  /** True when a PIN hash exists but its salt is missing/unusable — only restore/erase can recover. */
  pinNeedsReset: boolean;

  // Modals & UI States
  isAuthModalOpen: boolean;
  setIsAuthModalOpen: (open: boolean) => void;
  isQuickAddModalOpen: boolean;
  setIsQuickAddModalOpen: (open: boolean) => void;
  isPendingReviewOpen: boolean;
  setIsPendingReviewOpen: (open: boolean) => void;
  isMobileMenuOpen: boolean;
  setIsMobileMenuOpen: (open: boolean) => void;

  // Derived Financial Metrics
  totalIncome: number;
  totalExpense: number;
  netWorth: number;
  totalLent: number;
  totalBorrowed: number;
  borrowLendNet: number;
  financialHealthScore: number;
  lastMonthHealthScore: number;
  aiScoreDiff: number;
  totalFixedObligationsAmount: number;
  paidFixedObligationsAmount: number;
  totalAccountsBalance: number;
  /** Dashboard net: totalAccountsBalance + lent outstanding − borrowed outstanding (labelled on the dashboard). */
  dashboardNet: number;
  needsAccountSetup: boolean;

  // P1 stores
  /** Persistent borrow/lend persons (the UI store; `borrowLend` below is a legacy-compatible view). */
  borrowLendPersons: BorrowLendPerson[];
  borrowLendGroups: BorrowLendGroup[];
  categories: CategoryDefinition[];
  /** Main-category names from the store, in order. */
  categoryMainNames: string[];
  subCategoriesFor: (main: string) => string[];

  // Current-calendar-month figures (what the dashboard labels "monthly")
  monthlyIncome: number;
  monthlyExpense: number;
  monthlyNet: number;

  // Item Tracker (consumable stock — snacks, supplies, anything used up over time)
  trackedItems: TrackedItem[];
  addTrackedItem: (data: { name: string; unit: string; initialQuantity: number }) => void;
  restockItem: (itemId: string, quantity: number, cost?: number, notes?: string) => void;
  consumeItem: (itemId: string, quantity: number, notes?: string) => void;
  deleteTrackedItem: (id: string) => void;

  // Actions
  resetToCleanData: () => Promise<void>;
  loadDemoData: () => void;
  flushNow: () => Promise<void>;

  // Actions - Tab Navigation
  setActiveTab: (tab: string) => void;
  /** Pop the tab stack to the previous tab. False when already at the root (Dashboard). */
  goBack: () => boolean;
  /** True when the tab stack has somewhere to go back to. */
  canGoBack: boolean;
  /** Depth of the tab history stack (1 = Dashboard root). */
  navDepth: number;
  /**
   * One-shot scroll instruction for the last navigation, consumed by App
   * after the new tab renders: 'top' for forward navigation, 'restore'
   * (with the saved position) for Back. Null when no navigation happened
   * since the last consume.
   */
  consumePendingScroll: () => PendingTabScroll | null;

  // Actions - Transactions & Pending Actions
  addTransaction: (tx: Omit<Transaction, 'id' | 'createdAt' | 'updatedAt'>) => void;
  addQuickPendingTransaction: (
    title: string,
    amount: number,
    type: 'income' | 'expense',
    category?: MainCategory | string,
    notes?: string,
    opts?: { accountId?: string; paymentMethodDetail?: string }
  ) => void;
  approvePendingTransaction: (id: string, updatedFields?: Partial<Transaction>) => void;
  rejectPendingTransaction: (id: string) => void;
  deleteTransaction: (id: string) => void;
  updateTransaction: (tx: Transaction) => void;

  // Actions - Accounts & Sync
  signUpAccount: (account: { name: string; username: string; email: string; avatarUrl: string }) => void;
  /**
   * Switch to a saved profile. When that profile has a PIN set, `pin`
   * must be supplied and must verify — username-only switching is gone.
   * Returns false for "not found", "PIN required", and "wrong PIN" alike
   * at the call site the modal distinguishes them via accountRequiresPin.
   */
  signInAccount: (username: string, pin?: string) => Promise<boolean>;
  /** True when switching to this profile requires its PIN. */
  accountRequiresPin: (username: string) => boolean;
  signOutAccount: () => void;

  // Actions - Financial Accounts (banks, digital wallets, cash)
  addAccount: (data: { name: string; type: FinancialAccountType; balance: number; paymentMethods?: string[] }) => void;
  renameAccount: (id: string, name: string) => void;
  updateAccount: (id: string, patch: { name?: string; paymentMethods?: string[] }) => { ok: boolean; message: string };
  /**
   * Balance correction: never silent. The difference is applied through
   * the single delta path and recorded as an excluded-from-totals
   * "Balance correction" history record, so the change is auditable.
   */
  setAccountBalance: (id: string, balance: number) => void;
  /** Delete a wallet. Linked records are reassigned to `reassignToId` or unlinked ("No wallet") — never orphaned silently. */
  deleteAccount: (id: string, reassignToId?: string) => void;
  /** Moves money between two of the user's own accounts (e.g. bank -> cash). Does not touch income/expense totals. */
  transferFunds: (fromAccountId: string, toAccountId: string, amount: number, note?: string, date?: string, includeInHistory?: boolean) => { ok: boolean; message: string };
  completeAccountSetup: (input: {
    banks: { name: string; balance: number; paymentMethods?: string[] }[];
    wallets: { name: string; balance: number; paymentMethods?: string[] }[];
    cash: number;
  }) => void;
  skipAccountSetup: () => void;

  // Actions - Financial Memories
  addMemory: (mem: Omit<FinancialMemory, 'id' | 'createdAt'>) => void;
  updateMemory: (mem: FinancialMemory) => void;
  deleteMemory: (id: string) => void;

  // Actions - Categories & Custom Categories
  saveCustomCategory: (categoryName: string) => void;
  /** Save a main/sub definition (dedupes case-insensitively). Returns the definition id. */
  saveCategoryDefinition: (main: string, sub?: string) => string;
  renameCategory: (id: string, main: string, sub?: string) => { ok: boolean; message: string };
  /** Delete a definition; when in use, `reassignTo` (a main name) is required and affected transactions are reassigned to it. */
  deleteCategory: (id: string, reassignTo?: string) => { ok: boolean; message: string; affected: number };
  countCategoryUsage: (main: string, sub?: string) => number;

  // Actions - Fixed Monthly Spending Obligations
  addFixedObligation: (obl: Omit<FixedObligation, 'id' | 'isPaid'>) => void;
  updateFixedObligation: (obl: FixedObligation) => void;
  toggleFixedObligationPaid: (id: string) => void;
  deleteFixedObligation: (id: string) => void;

  // Actions - Budgets
  setBudget: (category: MainCategory | string, limitAmount: number, alertThresholdPercent?: number) => void;
  deleteBudget: (id: string) => void;

  // Actions - Savings Goals
  addGoal: (goal: Omit<SavingsGoal, 'id'>, walletOpts?: { affectsWallet?: boolean; accountId?: string; notes?: string }) => { ok: boolean; message: string };
  updateGoal: (goal: SavingsGoal) => void;
  contributeToGoal: (
    goalId: string,
    amount: number,
    opts?: { affectsWallet?: boolean; accountId?: string; notes?: string }
  ) => { ok: boolean; message: string; applied: number };
  withdrawFromGoal: (
    goalId: string,
    amount: number,
    opts?: { affectsWallet?: boolean; accountId?: string; notes?: string }
  ) => { ok: boolean; message: string; applied: number };
  deleteGoal: (id: string) => void;
  deleteGoalContribution: (goalId: string, contributionId: string) => void;

  // Actions - Borrow & Lend (legacy item API — delegates to persons; prefer the person API)
  addBorrowLendItem: (item: Omit<BorrowLendItem, 'id' | 'createdAt' | 'repaidAmount' | 'status'>) => void;
  recordRepayment: (id: string, amount: number) => void;
  addBorrowLendEntry: (personId: string, type: 'lent' | 'borrowed' | 'repaid' | 'waived', amount: number, notes?: string) => void;
  waiveOffAmount: (personId: string, amount: number, notes?: string) => void;
  deleteBorrowLendItem: (id: string) => void;

  // Actions - Borrow & Lend persons (P1 primary store)
  addPersonEntry: (input: {
    personName?: string;
    personId?: string;
    kind: 'lent' | 'borrowed' | 'repayment' | 'waived';
    amount: number;
    notes?: string;
    date?: string;
    phone?: string;
    affectsWallet?: boolean;
    walletId?: string;
    includeInHistory?: boolean;
  }) => { ok: boolean; message: string; personId?: string; applied: number };
  updatePersonEntry: (
    personId: string,
    entryId: string,
    patch: { amount?: number; date?: string; notes?: string; kind?: 'lent' | 'borrowed' | 'repayment' | 'waived'; affectsWallet?: boolean; walletId?: string; includeInHistory?: boolean }
  ) => { ok: boolean; message: string };
  deletePersonEntry: (personId: string, entryId: string) => void;
  deleteBorrowLendPerson: (personId: string) => void;
  updateBorrowLendPerson: (personId: string, patch: { name?: string; phone?: string; notes?: string }) => { ok: boolean; message: string };
  personNetOf: (person: BorrowLendPerson) => number;

  // Actions - Borrow & Lend groups (P1)
  createGroup: (name: string, memberNames?: string[]) => { ok: boolean; message: string; groupId?: string };
  renameGroup: (groupId: string, name: string) => { ok: boolean; message: string };
  deleteGroup: (groupId: string) => void;
  addGroupMember: (groupId: string, name: string) => { ok: boolean; message: string; personId?: string };
  removeGroupMember: (groupId: string, personId: string) => { ok: boolean; message: string };
  addGroupExpense: (input: {
    groupId: string;
    description: string;
    totalAmount: number;
    payerPersonId: string;
    mode: 'equal' | 'daily';
    splits: { personId: string; amount: number; paid: number }[];
    date?: string;
    affectsWallet?: boolean;
    walletId?: string;
    notes?: string;
    includeInHistory?: boolean;
  }) => { ok: boolean; message: string; expenseId?: string };
  updateGroupExpense: (
    groupId: string,
    expenseId: string,
    patch: { description?: string; totalAmount?: number; payerPersonId?: string; mode?: 'equal' | 'daily'; splits?: { personId: string; amount: number; paid: number }[]; date?: string; affectsWallet?: boolean; walletId?: string; includeInHistory?: boolean }
  ) => { ok: boolean; message: string };
  deleteGroupExpense: (groupId: string, expenseId: string) => void;

  // Actions - Item Tracker extras
  updateTrackedItem: (id: string, patch: { name?: string; unit?: string }) => void;
  deleteItemLog: (itemId: string, logId: string) => void;

  // Actions - User Profile & Settings
  updateProfile: (updated: Partial<UserProfile>) => void;
  exportBackup: () => Promise<string>;
  /**
   * Restore a backup. `preserveLocalSecrets: false` is the lock-screen
   * forgot-PIN path: the local PIN is cleared and no PIN is taken from
   * the file. The caller must download a pre-restore backup first
   * (Settings does this; see handleImportFile).
   */
  importBackup: (
    jsonStr: string,
    opts?: { preserveLocalSecrets?: boolean }
  ) => { ok: boolean; message: string; restored: number };

  // AI Assistant Integration
  aiInsight: AiInsight | null;
  aiChatMessages: ChatMessage[];
  isAiThinking: boolean;
  requestAiAnalysis: () => Promise<void>;
  sendAiChatMessage: (messageText: string) => Promise<void>;
}

const FinancialContext = createContext<FinancialContextType | undefined>(undefined);

const repo = new FinancialRepository();

export const FinancialProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [budgets, setBudgets] = useState<Budget[]>([]);
  const [goals, setGoals] = useState<SavingsGoal[]>([]);
  const [borrowLendPersons, setBorrowLendPersons] = useState<BorrowLendPerson[]>([]);
  const [borrowLendGroups, setBorrowLendGroups] = useState<BorrowLendGroup[]>([]);
  const [categories, setCategories] = useState<CategoryDefinition[]>(() => seedCategories());
  const [fixedObligations, setFixedObligations] = useState<FixedObligation[]>([]);
  const [memories, setMemories] = useState<FinancialMemory[]>([]);
  const [savedAccounts, setSavedAccounts] = useState<UserAccount[]>([]);
  const [accounts, setAccounts] = useState<FinancialAccount[]>([]);
  const [trackedItems, setTrackedItems] = useState<TrackedItem[]>([]);
  const [userProfile, setUserProfile] = useState<UserProfile>({ ...DEFAULT_PROFILE });
  /**
   * P2 tab history (Hamza's bug: Back jumped straight to the Dashboard).
   * `activeTab` is the top of `navStack`; forward navigation pushes,
   * Back pops. Consecutive duplicates are dropped and the stack is
   * capped (see src/lib/navigation.ts). There is no URL routing, so
   * the stack is session-only and a fresh launch starts on Dashboard.
   */
  const [navStack, setNavStack] = useState<string[]>(['dashboard']);
  const activeTab = navStack[navStack.length - 1] ?? 'dashboard';
  const tabScrollRef = useRef(createTabScrollStore());
  const pendingScrollRef = useRef<PendingTabScroll | null>(null);

  const navigateTo = useCallback(
    (tab: string) => {
      if (navStack[navStack.length - 1] === tab) return;
      // Record where the user was on the tab being left, BEFORE the
      // switch (window.scrollY still belongs to the old tab here).
      tabScrollRef.current.save(navStack[navStack.length - 1], currentScrollY());
      pendingScrollRef.current = { kind: 'top' };
      setNavStack((prev) => pushTab(prev, tab));
    },
    [navStack]
  );

  const goBack = useCallback((): boolean => {
    const popped = popTab(navStack);
    if (!popped) return false;
    tabScrollRef.current.save(navStack[navStack.length - 1], currentScrollY());
    pendingScrollRef.current = {
      kind: 'restore',
      tab: popped.tab,
      y: tabScrollRef.current.get(popped.tab) ?? 0,
    };
    setNavStack(popped.stack);
    return true;
  }, [navStack]);

  const consumePendingScroll = useCallback((): PendingTabScroll | null => {
    const pending = pendingScrollRef.current;
    pendingScrollRef.current = null;
    return pending;
  }, []);

  const canGoBack = navStack.length > 1;
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [pinLock, setPinLock] = useState<PinLockState>(() => getPinLockState());
  const [pinNeedsReset, setPinNeedsReset] = useState<boolean>(false);

  /** OS colour-scheme, tracked live so `themeMode: 'system'` follows it. */
  const [prefersDark, setPrefersDark] = useState<boolean>(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : true
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e: MediaQueryListEvent) => setPrefersDark(e.matches);
    setPrefersDark(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const isDark = userProfile.themeMode === 'dark' || (userProfile.themeMode === 'system' && prefersDark);
  const [storageBackend, setStorageBackend] = useState<string>('memory');
  const [storageDurable, setStorageDurable] = useState<boolean>(true);
  const [isUnlocked, setIsUnlocked] = useState<boolean>(false);

  /**
   * BUGFIX (data loss): the save effects used to be gated on `isLoading`.
   * Because every effect also runs on the very first render, a slow or failed
   * load could let an EMPTY state array be written over real stored data.
   * `hydratedRef` is set exactly once, after the initial load resolves, and no
   * write is allowed before that. This is the guard that stops the app
   * "starting from 0".
   */
  const hydratedRef = useRef(false);

  // Modals & UI States
  const [isAuthModalOpen, setIsAuthModalOpen] = useState<boolean>(false);
  const [isQuickAddModalOpen, setIsQuickAddModalOpen] = useState<boolean>(false);
  const [isPendingReviewOpen, setIsPendingReviewOpen] = useState<boolean>(false);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState<boolean>(false);

  // AI State
  const [aiInsight, setAiInsight] = useState<AiInsight | null>(null);
  const [aiChatMessages, setAiChatMessages] = useState<ChatMessage[]>([
    {
      id: uid('msg'),
      sender: 'assistant',
      text: 'Hello! I am My Paisa AI. I operate both offline and online to track your balance, monthly bills, borrow/lend records, and savings goals. How can I assist you today?',
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    },
  ]);
  const [isAiThinking, setIsAiThinking] = useState<boolean>(false);

  // Initialize data from Repository
  useEffect(() => {
    let cancelled = false;

    async function init() {
      setIsLoading(true);
      try {
        const data = await repo.getInitialData();
        if (cancelled) return;

        setTransactions(data.transactions);
        setBudgets(data.budgets);
        setGoals(data.goals);
        setBorrowLendPersons(data.borrowLendPersons ?? []);
        setBorrowLendGroups(data.borrowLendGroups ?? []);
        setCategories(data.categories && data.categories.length > 0 ? data.categories : seedCategories());
        setFixedObligations(data.fixedObligations ?? []);
        setMemories(data.memories ?? []);
        setSavedAccounts(data.savedAccounts ?? []);
        setAccounts(data.financialAccounts ?? []);
        setTrackedItems(data.trackedItems ?? []);
        setUserProfile(data.userProfile);

        // PIN salt heal: the salt lives outside the profile. If the
        // IndexedDB copy survived but the localStorage copy did not (or
        // vice versa), restore the missing side so a hashed PIN stays
        // verifiable. A hash with no salt anywhere cannot be verified —
        // the lock screen then offers restore/erase only.
        try {
          const idbSalt = await repo.loadPinSalt();
          const localSalt = getStoredSalt();
          if (idbSalt && !localSalt) storeSalt(idbSalt);
          if (localSalt && !idbSalt) repo.savePinSalt(localSalt);
          const salt = idbSalt ?? localSalt;
          const hasHash = !!data.userProfile.pinHash;
          const hasLegacyPin = !!legacyPinCodeOf(data.userProfile);
          if (hasHash && !salt) setPinNeedsReset(true);
          // Only unlock straight away when no PIN is configured at all.
          setIsUnlocked(!data.userProfile.isPinProtected || (!hasHash && !hasLegacyPin));
        } catch {
          setIsUnlocked(!data.userProfile.isPinProtected);
        }

        const health = repo.health;
        setStorageBackend(health.backend);
        setStorageDurable(health.durable || health.backend !== 'memory');
      } catch (e) {
        console.error('[My Paisa] init failed:', e);
        setStorageDurable(false);
      } finally {
        if (!cancelled) {
          // Order matters: mark hydrated BEFORE clearing the loading flag so
          // no save effect can fire against pre-load state.
          hydratedRef.current = true;
          setIsLoading(false);
        }
      }
    }

    init();
    return () => {
      cancelled = true;
    };
  }, []);

  /**
   * Android kills backgrounded WebViews without warning. Flush every queued
   * write when the app loses focus, is hidden, or is being torn down.
   */
  useEffect(() => {
    const flush = () => {
      if (hydratedRef.current) void repo.flush();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', flush);
    window.addEventListener('blur', flush);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('blur', flush);
    };
  }, []);

  /**
   * P3 Supabase auto-sync (debounced). Only when Supabase is configured
   * in Settings, the device is online, and a session exists; otherwise
   * this does nothing and never reports a fake "synced" state. Uploads
   * the stripped snapshot (exportBackup) at most once per 30s of quiet,
   * and only when local data actually changed since the last sync.
   * Manual "Sync now" in Settings uses the same upload path.
   */
  useEffect(() => {
    if (!hydratedRef.current) return;
    const profile = userProfile;
    if (!profile.supabaseUrl?.trim() || !profile.supabaseAnonKey?.trim()) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const mod = await import('../lib/supabaseSync');
          if (mod.supabaseConfigError(profile) !== null) return;
          const sessionUser = await mod.getSupabaseSessionUser(profile);
          if (!sessionUser) return;
          const json = await repo.exportBackup();
          if (!mod.isLocalDirty(json)) return;
          const result = await mod.uploadSnapshot(profile, json);
          if (result.ok) {
            setUserProfile((prev) => ({ ...prev, lastSupabaseSyncAt: new Date().toISOString() }));
          }
        } catch {
          /* Auto-sync failures are silent by design — Settings shows the
             last-sync state and the user can retry with "Sync now". */
        }
      })();
    }, 30000);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [transactions, budgets, goals, borrowLendPersons, borrowLendGroups, fixedObligations, memories, trackedItems, accounts, categories, userProfile]);

  // Persist state changes. Every effect is gated on `hydratedRef` so that the
  // initial (empty) render can never overwrite what is on disk.
  useEffect(() => {
    if (hydratedRef.current) repo.saveTransactions(transactions);
  }, [transactions]);

  useEffect(() => {
    if (hydratedRef.current) repo.saveTrackedItems(trackedItems);
  }, [trackedItems]);

  useEffect(() => {
    if (hydratedRef.current) repo.saveBudgets(budgets);
  }, [budgets]);

  useEffect(() => {
    if (hydratedRef.current) repo.saveGoals(goals);
  }, [goals]);

  useEffect(() => {
    if (hydratedRef.current) repo.saveBorrowLendPersons(borrowLendPersons);
  }, [borrowLendPersons]);

  useEffect(() => {
    if (hydratedRef.current) repo.saveBorrowLendGroups(borrowLendGroups);
  }, [borrowLendGroups]);

  useEffect(() => {
    if (hydratedRef.current) repo.saveCategories(categories);
  }, [categories]);

  useEffect(() => {
    if (hydratedRef.current) repo.saveFixedObligations(fixedObligations);
  }, [fixedObligations]);

  useEffect(() => {
    if (hydratedRef.current) repo.saveMemories(memories);
  }, [memories]);

  useEffect(() => {
    if (hydratedRef.current) repo.saveAccounts(savedAccounts);
  }, [savedAccounts]);

  useEffect(() => {
    if (hydratedRef.current) repo.saveFinancialAccounts(accounts);
  }, [accounts]);

  useEffect(() => {
    if (hydratedRef.current) repo.saveProfile(userProfile);
  }, [userProfile]);

  // Derived Pending Transactions
  const pendingTransactions = useMemo(() => {
    return transactions.filter((t) => t.isPending);
  }, [transactions]);

  // Derived Financial Metrics (Only calculate from non-pending approved transactions)
  // P1: transfers and excludeFromTotals records never enter income/expense,
  // monthly figures, budgets or health-score figures — they stay visible in
  // history only.
  const countsInTotals = (t: Transaction) => !t.isPending && !t.excludeFromTotals;

  const totalIncome = useMemo(() => {
    return transactions
      .filter((t) => countsInTotals(t) && t.type === 'income')
      .reduce((sum, t) => sum + t.amount, 0);
  }, [transactions]);

  const totalExpense = useMemo(() => {
    return transactions
      .filter((t) => countsInTotals(t) && t.type === 'expense')
      .reduce((sum, t) => sum + t.amount, 0);
  }, [transactions]);

  // P1: lent/borrowed outstanding come from persistent person nets.
  // Positive net = person owes the user (lent); negative = user owes them.
  const personNets = useMemo(
    () => borrowLendPersons.map((p) => ({ person: p, net: personNet(p.entries) })),
    [borrowLendPersons]
  );

  const totalLent = useMemo(
    () => personNets.reduce((sum, { net }) => sum + Math.max(0, net), 0),
    [personNets]
  );

  const totalBorrowed = useMemo(
    () => personNets.reduce((sum, { net }) => sum + Math.max(0, -net), 0),
    [personNets]
  );

  /**
   * Legacy-compatible view of `borrowLend` for Navigation badges and any
   * code still reading items. The persons store is the source of truth;
   * this is derived, never written. Kept so old backups/UI keep working
   * while the Borrow & Lend UI reads persons directly.
   */
  const borrowLend = useMemo<BorrowLendItem[]>(
    () =>
      personNets.map(({ person, net }) => {
        const principal = person.entries
          .filter((e) => e.kind === 'lent' || e.kind === 'borrowed')
          .reduce((s, e) => s + e.amount, 0);
        const settledAmt = person.entries
          .filter((e) => e.kind === 'repayment' || e.kind === 'waived')
          .reduce((s, e) => s + e.amount, 0);
        const lastPrincipal = [...person.entries].reverse().find((e) => e.kind === 'lent' || e.kind === 'borrowed');
        return {
          id: person.id,
          personName: person.name,
          type: net < -MONEY_EPSILON ? 'borrowed' : lastPrincipal?.kind === 'borrowed' ? 'borrowed' : 'lent',
          totalAmount: round2(principal),
          repaidAmount: round2(settledAmt),
          waivedAmount: 0,
          dueDate: person.entries[person.entries.length - 1]?.date ?? person.createdAt,
          contactPhone: person.phone,
          notes: person.notes,
          status: isSettled(net) ? 'settled' : 'active',
          createdAt: person.createdAt,
          entries: person.entries.map(
            (e): BorrowLendEntry => ({
              id: e.id,
              date: e.date,
              type: e.kind === 'lent' ? 'lent' : e.kind === 'borrowed' ? 'borrowed' : e.kind === 'repayment' ? 'repaid' : 'waived',
              amount: e.amount,
              notes: e.notes,
            })
          ),
        };
      }),
    [personNets]
  );

  // Current-calendar-month figures. The dashboard labels several tiles
  // "Monthly", but the old code summed EVERY transaction ever recorded, so the
  // number only grew and never reset. These are the correct month-scoped ones.
  const monthBounds = useMemo(() => {
    const from = startOfMonth();
    const to = new Date(from.getFullYear(), from.getMonth() + 1, 1);
    return { from, to };
  }, []);

  const monthlyIncome = useMemo(
    () =>
      transactions
        .filter((t) => countsInTotals(t) && t.type === 'income' && inRange(t.date, monthBounds.from, monthBounds.to))
        .reduce((sum, t) => sum + t.amount, 0),
    [transactions, monthBounds]
  );

  const monthlyExpense = useMemo(
    () =>
      transactions
        .filter((t) => countsInTotals(t) && t.type === 'expense' && inRange(t.date, monthBounds.from, monthBounds.to))
        .reduce((sum, t) => sum + t.amount, 0),
    [transactions, monthBounds]
  );

  const monthlyNet = monthlyIncome - monthlyExpense;

  const borrowLendNet = totalLent - totalBorrowed;

  const netWorth = totalIncome - totalExpense + totalLent - totalBorrowed;

  const totalAccountsBalance = useMemo(
    () => accounts.reduce((sum, a) => sum + a.balance, 0),
    [accounts]
  );

  /** Dashboard net (Hamza's formula): wallet balances + what people owe you − what you owe. */
  const dashboardNet = totalAccountsBalance + totalLent - totalBorrowed;

  const needsAccountSetup = !userProfile.hasCompletedAccountSetup;

  const totalFixedObligationsAmount = useMemo(() => {
    return fixedObligations.reduce((sum, o) => sum + o.amount, 0);
  }, [fixedObligations]);

  const paidFixedObligationsAmount = useMemo(() => {
    return fixedObligations
      .filter((o) => o.isPaid)
      .reduce((sum, o) => sum + o.amount, 0);
  }, [fixedObligations]);

  /**
   * Recalculate `spentAmount` per budget.
   *
   * BUGFIX: the old version summed every matching expense ever recorded, so a
   * budget labelled "monthly" was permanently over its limit after a few
   * months. Spend is now scoped to the budget's own period, pending entries are
   * excluded (they are not confirmed yet), and the state is only replaced when
   * a figure actually changed — the old unconditional `setBudgets` created a
   * new array on every render, which triggered a disk write each time.
   */
  useEffect(() => {
    const now = new Date();
    const periodStart = (period: Budget['period']): Date => {
      if (period === 'weekly') {
        const d = new Date(now);
        const dayOfWeek = d.getDay();
        d.setDate(d.getDate() - dayOfWeek);
        d.setHours(0, 0, 0, 0);
        return d;
      }
      if (period === 'yearly') return new Date(now.getFullYear(), 0, 1);
      return startOfMonth(now);
    };

    setBudgets((prevBudgets) => {
      let changed = false;
      const next = prevBudgets.map((b) => {
        const from = periodStart(b.period);
        const to = new Date(now.getTime() + 86400000);
        const catSpent = transactions
          .filter(
            (t) =>
              !t.isPending &&
              !t.excludeFromTotals &&
              t.type === 'expense' &&
              (t.mainCategory === b.category || t.category === b.category) &&
              inRange(t.date, from, to)
          )
          .reduce((sum, t) => sum + t.amount, 0);

        if (Math.abs(catSpent - b.spentAmount) < 0.005) return b;
        changed = true;
        return { ...b, spentAmount: catSpent };
      });
      return changed ? next : prevBudgets;
    });
  }, [transactions]);

  // Financial Health Score calculation (0 - 100)
  const financialHealthScore = useMemo(() => {
    let score = 50; // base score
    if (totalIncome > 0) {
      const savingsRatio = (totalIncome - totalExpense) / totalIncome;
      if (savingsRatio >= 0.3) score += 30;
      else if (savingsRatio >= 0.15) score += 20;
      else if (savingsRatio > 0) score += 10;
      else score -= 15;
    }
    // Budget discipline
    const overBudgets = budgets.filter((b) => b.spentAmount > b.limitAmount).length;
    score -= overBudgets * 8;

    // Debt safety
    if (totalBorrowed > totalIncome * 0.5) score -= 15;

    return Math.max(10, Math.min(100, Math.round(score)));
  }, [totalIncome, totalExpense, budgets, totalBorrowed]);

  /**
   * Last month's health score.
   *
   * BUGFIX: this used to `return 74;` — a hard-coded constant. The dashboard
   * then showed a completely fictional "vs last month" delta. It is now
   * computed from the previous calendar month's actual income and spending,
   * using the same scoring rules. With no history the delta is 0 rather than
   * an invented improvement.
   */
  const lastMonthHealthScore = useMemo(() => {
    const from = startOfPrevMonth();
    const to = startOfMonth();

    const prev = transactions.filter((t) => !t.isPending && !t.excludeFromTotals && inRange(t.date, from, to));
    if (prev.length === 0) return financialHealthScore;

    const income = prev.filter((t) => t.type === 'income').reduce((s, t) => s + t.amount, 0);
    const expense = prev.filter((t) => t.type === 'expense').reduce((s, t) => s + t.amount, 0);

    let score = 50;
    if (income > 0) {
      const savingsRatio = (income - expense) / income;
      if (savingsRatio >= 0.3) score += 30;
      else if (savingsRatio >= 0.15) score += 20;
      else if (savingsRatio > 0) score += 10;
      else score -= 15;
    }
    if (totalBorrowed > income * 0.5 && income > 0) score -= 15;

    return Math.max(10, Math.min(100, Math.round(score)));
  }, [transactions, financialHealthScore, totalBorrowed]);

  const aiScoreDiff = financialHealthScore - lastMonthHealthScore;

  /**
   * Wipe every record but keep the user's profile and settings.
   * Awaits the flush so the wipe is on disk before the UI reports success.
   */
  const resetToCleanData = async () => {
    setTransactions([]);
    setBudgets([]);
    setGoals([]);
    setBorrowLendPersons([]);
    setBorrowLendGroups([]);
    setCategories(seedCategories());
    setFixedObligations([]);
    setMemories([]);
    setTrackedItems([]);
    setAccounts([]);
    const keptProfile = { ...userProfile, hasCompletedAccountSetup: false };
    setUserProfile(keptProfile);
    await repo.wipeAll(keptProfile);
  };

  /** Load the optional sample dataset (Settings -> Load Sample Data). */
  const loadDemoData = () => {
    const demo = repo.loadDemoData();
    setTransactions(demo.transactions);
    setBudgets(demo.budgets);
    setGoals(demo.goals);
    setBorrowLendPersons(demo.borrowLendPersons ?? []);
    setBorrowLendGroups(demo.borrowLendGroups ?? []);
    setCategories(demo.categories && demo.categories.length > 0 ? demo.categories : seedCategories());
    setFixedObligations(demo.fixedObligations);
    setMemories(demo.memories);
    setTrackedItems(demo.trackedItems);
    setAccounts(demo.financialAccounts);
    setUserProfile((prev) => ({ ...prev, hasCompletedAccountSetup: true }));
  };

  const flushNow = useCallback(() => repo.flush(), []);

  /* ------------------------------- App lock ------------------------------- */

  /**
   * Hash + persist a PIN for the current profile (and its saved account).
   * Returns false when WebCrypto is unavailable — the PIN is then left
   * unchanged and nothing plain is stored.
   */
  const applyPinHash = useCallback(
    async (pin: string, username: string): Promise<string | null> => {
      const salt = getStoredSalt() ?? generateSalt();
      const hash = await hashPin(pin, salt);
      if (!hash) return null;
      storeSalt(salt);
      repo.savePinSalt(salt);
      setSavedAccounts((prev) =>
        prev.map((a) => {
          if (a.username.toLowerCase() !== username.toLowerCase()) return a;
          const { pinHash: _old, pinCode: _legacy, ...rest } = a as unknown as Record<string, unknown>;
          return { ...rest, pinHash: hash } as unknown as UserAccount;
        })
      );
      return hash;
    },
    []
  );

  const setPin = useCallback(
    async (pin: string): Promise<boolean> => {
      if (!/^\d{4}$/.test(pin)) return false;
      const hash = await applyPinHash(pin, userProfile.username);
      if (!hash) return false;
      setUserProfile((prev) => {
        const { pinCode: _dropped, ...rest } = prev as unknown as Record<string, unknown>;
        return { ...rest, pinHash: hash, isPinProtected: true } as unknown as UserProfile;
      });
      resetPinFailures();
      setPinLock(getPinLockState());
      setPinNeedsReset(false);
      return true;
    },
    [applyPinHash, userProfile.username]
  );

  const clearPin = useCallback(() => {
    clearStoredSalt();
    repo.savePinSalt(null);
    resetPinFailures();
    setPinLock(getPinLockState());
    setPinNeedsReset(false);
    setUserProfile((prev) => {
      const { pinCode: _dropped, pinHash: _hash, ...rest } = prev as unknown as Record<string, unknown>;
      return { ...rest, isPinProtected: false } as unknown as UserProfile;
    });
    setSavedAccounts((prev) =>
      prev.map((a) => {
        if (a.username.toLowerCase() !== userProfile.username.toLowerCase()) return a;
        const { pinHash: _hash, pinCode: _pin, ...rest } = a as unknown as Record<string, unknown>;
        return rest as unknown as UserAccount;
      })
    );
  }, [userProfile.username]);

  const unlockApp = useCallback(
    async (pin: string): Promise<boolean> => {
      if (!userProfile.isPinProtected) {
        setIsUnlocked(true);
        return true;
      }
      if (isPinLocked()) {
        setPinLock(getPinLockState());
        return false;
      }

      const legacyPin = legacyPinCodeOf(userProfile);
      if (legacyPin && !userProfile.pinHash) {
        // First v3.2 unlock for a v3.1.0 plain PIN: verify it ONCE,
        // then replace it with its hash + salt and clear the plain value.
        if (pin !== legacyPin) {
          setPinLock(recordPinFailure());
          return false;
        }
        const hash = await applyPinHash(pin, userProfile.username);
        if (!hash) {
          // Cannot hash safely on this device: do not unlock on a plain
          // comparison loop, and do not keep the plain value usable.
          setPinNeedsReset(true);
          return false;
        }
        setUserProfile((prev) => {
          const { pinCode: _dropped, ...rest } = prev as unknown as Record<string, unknown>;
          return { ...rest, pinHash: hash, isPinProtected: true } as unknown as UserProfile;
        });
        resetPinFailures();
        setPinLock(getPinLockState());
        setIsUnlocked(true);
        return true;
      }

      if (userProfile.pinHash) {
        const salt = getStoredSalt();
        if (!salt) {
          setPinNeedsReset(true);
          return false;
        }
        const ok = await verifyPin(pin, userProfile.pinHash, salt);
        if (!ok) {
          setPinLock(recordPinFailure());
          return false;
        }
        resetPinFailures();
        setPinLock(getPinLockState());
        setIsUnlocked(true);
        return true;
      }

      // PIN flag set but no hash/plain value exists (e.g. a restore that
      // stripped secrets without clearing the flag). Nothing verifiable
      // exists, so self-heal: unlock and clear the flag.
      setUserProfile((prev) => ({ ...prev, isPinProtected: false }));
      setIsUnlocked(true);
      return true;
    },
    [applyPinHash, userProfile]
  );

  const lockApp = () => {
    if (userProfile.isPinProtected) setIsUnlocked(false);
  };

  /** Lock-screen last resort: erase everything, including the PIN/salt. */
  const eraseAllData = useCallback(async () => {
    clearStoredSalt();
    repo.savePinSalt(null);
    resetPinFailures();
    setPinLock(getPinLockState());
    setPinNeedsReset(false);
    setTransactions([]);
    setBudgets([]);
    setGoals([]);
    setBorrowLendPersons([]);
    setBorrowLendGroups([]);
    setCategories(seedCategories());
    setFixedObligations([]);
    setMemories([]);
    setTrackedItems([]);
    setAccounts([]);
    setSavedAccounts([]);
    const blank = { ...DEFAULT_PROFILE };
    setUserProfile(blank);
    await repo.wipeAll(blank);
    setIsUnlocked(true);
  }, []);

  /** Item Tracker: create a new stock item, optionally seeded with a starting quantity. */
  const addTrackedItem = (data: { name: string; unit: string; initialQuantity: number }) => {
    const now = new Date().toISOString();
    const qty = Math.max(0, data.initialQuantity || 0);
    const newItem: TrackedItem = {
      id: uid('item'),
      name: data.name.trim() || 'Item',
      unit: data.unit.trim() || 'pcs',
      currentQuantity: qty,
      createdAt: now,
      logs: qty > 0 ? [{ id: uid('il'), type: 'restock', quantity: qty, date: now }] : [],
    };
    setTrackedItems((prev) => [...prev, newItem]);
  };

  const addItemLog = (itemId: string, type: ItemLogType, quantity: number, cost?: number, notes?: string) => {
    if (!Number.isFinite(quantity) || quantity <= 0) return;
    setTrackedItems((prev) =>
      prev.map((it) => {
        if (it.id !== itemId) return it;
        const entry = { id: uid('il'), type, quantity, date: new Date().toISOString(), cost, notes };
        const nextQuantity = type === 'restock' ? it.currentQuantity + quantity : Math.max(0, it.currentQuantity - quantity);
        return { ...it, currentQuantity: nextQuantity, logs: [entry, ...it.logs] };
      })
    );
  };

  const restockItem = (itemId: string, quantity: number, cost?: number, notes?: string) =>
    addItemLog(itemId, 'restock', quantity, cost, notes);

  const consumeItem = (itemId: string, quantity: number, notes?: string) =>
    addItemLog(itemId, 'consume', quantity, undefined, notes);

  const deleteTrackedItem = (id: string) => {
    setTrackedItems((prev) => prev.filter((it) => it.id !== id));
  };

  const updateTrackedItem = (id: string, patch: { name?: string; unit?: string }) => {
    setTrackedItems((prev) =>
      prev.map((it) =>
        it.id === id
          ? {
              ...it,
              name: patch.name?.trim() ? patch.name.trim() : it.name,
              unit: patch.unit?.trim() ? patch.unit.trim() : it.unit,
            }
          : it
      )
    );
  };

  /** Delete one log entry and undo its quantity effect (restock −qty, consume +qty, clamped ≥ 0). */
  const deleteItemLog = (itemId: string, logId: string) => {
    setTrackedItems((prev) =>
      prev.map((it) => {
        if (it.id !== itemId) return it;
        const log = it.logs.find((l) => l.id === logId);
        if (!log) return it;
        const nextQuantity =
          log.type === 'restock' ? Math.max(0, it.currentQuantity - log.quantity) : it.currentQuantity + log.quantity;
        return { ...it, currentQuantity: nextQuantity, logs: it.logs.filter((l) => l.id !== logId) };
      })
    );
  };

  /**
   * SINGLE WALLET-DELTA PATH (P1). Every money move in the app goes through
   * `applyDeltas` with an explicit list of {accountId, signedAmount} moves,
   * applied in ONE setAccounts call (so a transfer moves both sides
   * atomically and can never half-apply). `deltaForTransaction` is the only
   * place that decides what a record does to wallets:
   *   income +amount, expense −amount, borrow +amount (only when
   *   affectsWallet), lend −amount (only when affectsWallet),
   *   transfer −from/+to. Anything else moves nothing.
   * A record's delta is applied at most once: creators set
   * walletDeltaApplied=true, and delete/edit/approve reverse ONLY records
   * whose flag says a delta was applied (legacy income/expense records
   * with an accountId are inferred as applied — borrow/lend records from
   * before v3.2 never moved a balance, so they are inferred as NOT applied).
   * `appliedOpsRef` additionally guards approve/delete/update against a
   * double-tap / double-invocation applying the same transition twice.
   */
  const appliedOpsRef = useRef<Set<string>>(new Set());

  const applyDeltas = (deltas: { accountId: string; signedAmount: number }[]) => {
    const byId = new Map<string, number>();
    for (const d of deltas) {
      if (!d.accountId || !Number.isFinite(d.signedAmount) || d.signedAmount === 0) continue;
      byId.set(d.accountId, round2((byId.get(d.accountId) ?? 0) + d.signedAmount));
    }
    if (byId.size === 0) return;
    setAccounts((prev) =>
      prev.map((a) => {
        const move = byId.get(a.id);
        return move === undefined ? a : { ...a, balance: round2(a.balance + move) };
      })
    );
  };

  const walletOf = (id: string | undefined): FinancialAccount | undefined =>
    id ? accounts.find((a) => a.id === id) : undefined;

  /** Signed wallet moves a record represents, at direction 1 (apply) or -1 (reverse). */
  const deltaForTransaction = (tx: Transaction, direction: 1 | -1): { accountId: string; signedAmount: number }[] => {
    const amt = round2(tx.amount) * direction;
    if (tx.type === 'transfer') {
      const out: { accountId: string; signedAmount: number }[] = [];
      if (tx.fromAccountId) out.push({ accountId: tx.fromAccountId, signedAmount: -amt });
      if (tx.toAccountId) out.push({ accountId: tx.toAccountId, signedAmount: amt });
      return out;
    }
    if (!tx.accountId) return [];
    if (tx.type === 'income') return [{ accountId: tx.accountId, signedAmount: amt }];
    if (tx.type === 'expense') return [{ accountId: tx.accountId, signedAmount: -amt }];
    if ((tx.type === 'borrow' || tx.type === 'lend') && tx.affectsWallet) {
      return [{ accountId: tx.accountId, signedAmount: tx.type === 'borrow' ? amt : -amt }];
    }
    return [];
  };

  /** Did this record already apply a wallet delta that a reversal must undo? */
  const txDeltaWasApplied = (tx: Transaction): boolean => {
    if (typeof tx.walletDeltaApplied === 'boolean') return tx.walletDeltaApplied;
    return !tx.isPending && !!tx.accountId && (tx.type === 'income' || tx.type === 'expense');
  };

  /** Append a record without applying any delta (caller applied it, or none is due). */
  const appendTransactionRecord = (tx: Transaction) => {
    setTransactions((prev) => [tx, ...prev]);
  };

  // Action Implementations
  const addTransaction = (txData: Omit<Transaction, 'id' | 'createdAt' | 'updatedAt'>) => {
    const amount = round2(txData.amount);
    if (!Number.isFinite(amount) || amount <= 0) return;
    const now = new Date().toISOString();
    const newTx: Transaction = {
      ...txData,
      amount,
      id: uid('tx'),
      createdAt: now,
      updatedAt: now,
      walletDeltaApplied: false,
    };
    if (!newTx.isPending) {
      // A record created with walletDeltaApplied already true had its delta
      // applied by its caller (person/group wallet flow) — never re-apply.
      if (txData.walletDeltaApplied) {
        newTx.walletDeltaApplied = true;
      } else {
        const deltas = deltaForTransaction(newTx, 1);
        if (deltas.length > 0) {
          applyDeltas(deltas);
          newTx.walletDeltaApplied = true;
        }
      }
    }
    appendTransactionRecord(newTx);
  };

  const addQuickPendingTransaction = (
    title: string,
    amount: number,
    type: 'income' | 'expense',
    category?: MainCategory | string,
    notes?: string,
    opts?: { accountId?: string; paymentMethodDetail?: string }
  ) => {
    const mainCat: MainCategory = (category as MainCategory) || (type === 'income' ? 'Income' : 'Food & Living');
    const wallet = walletOf(opts?.accountId);
    const methodDetail =
      opts?.paymentMethodDetail ??
      (wallet ? wallet.paymentMethods?.[0] ?? defaultPaymentMethods(wallet.name, wallet.type)[0] : 'Cash');
    const newTx: Transaction = {
      id: uid('txp'),
      title: title.trim() || (type === 'income' ? 'Quick Income Entry' : 'Quick Expense Entry'),
      amount: Math.max(0.01, round2(amount)),
      type,
      mainCategory: mainCat,
      category: `${mainCat} • Quick Capture`,
      date: new Date().toISOString(),
      paymentMethod: mapMethodToLegacy(methodDetail),
      paymentMethodDetail: methodDetail,
      accountId: opts?.accountId,
      walletDeltaApplied: false,
      isPending: true,
      pendingNote: notes || 'Quick capture entry pending review & verification',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    setTransactions((prev) => [newTx, ...prev]);
  };

  const approvePendingTransaction = (id: string, updatedFields?: Partial<Transaction>) => {
    const base = transactions.find((t) => t.id === id);
    // P1 fix: a record that is no longer pending must never apply its
    // delta again (the known approve-pending double-apply bug). The
    // op-key also guards a rapid double-tap before state settles.
    if (!base || !base.isPending) return;
    const opKey = `approve:${id}`;
    if (appliedOpsRef.current.has(opKey)) return;
    appliedOpsRef.current.add(opKey);
    const merged: Transaction = { ...base, ...updatedFields, isPending: false };
    const deltas = deltaForTransaction(merged, 1);
    if (deltas.length > 0) applyDeltas(deltas);
    setTransactions((prev) =>
      prev.map((t) => {
        if (t.id === id) {
          return {
            ...t,
            ...updatedFields,
            isPending: false,
            walletDeltaApplied: deltas.length > 0 ? true : t.walletDeltaApplied ?? false,
            updatedAt: new Date().toISOString(),
          };
        }
        return t;
      })
    );
  };

  const rejectPendingTransaction = (id: string) => {
    setTransactions((prev) => prev.filter((t) => t.id !== id));
  };

  const signUpAccount = (accountData: { name: string; username: string; email: string; avatarUrl: string }) => {
    const cleanUsername = accountData.username.toLowerCase().replace(/[^a-z0-9_]/g, '');
    const newAcc: UserAccount = {
      id: uid('acc'),
      username: cleanUsername || `user_${Date.now().toString().slice(-4)}`,
      name: accountData.name.trim() || 'Valued Pilot',
      email: accountData.email.trim() || 'user@mypaisa.app',
      avatarUrl: accountData.avatarUrl || 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=150&auto=format&fit=crop&q=80',
      createdAt: new Date().toISOString(),
    };
    setSavedAccounts((prev) => [...prev.filter((a) => a.username !== newAcc.username), newAcc]);
    setUserProfile((prev) => {
      const { pinCode: _dropped, pinHash: _hash, ...rest } = prev as unknown as Record<string, unknown>;
      return {
        ...rest,
        name: newAcc.name,
        username: newAcc.username,
        email: newAcc.email,
        avatarUrl: newAcc.avatarUrl,
        isPinProtected: false,
        isLoggedIn: true,
        lastSyncTimestamp: new Date().toISOString(),
      } as unknown as UserProfile;
    });
  };

  const accountRequiresPin = (username: string): boolean => {
    const clean = username.toLowerCase().replace(/[^a-z0-9_]/g, '');
    const target = savedAccounts.find((a) => a.username.toLowerCase() === clean);
    if (!target) return false;
    return !!target.pinHash || !!legacyPinCodeOf(target);
  };

  const signInAccount = async (username: string, pin?: string): Promise<boolean> => {
    const clean = username.toLowerCase().replace(/[^a-z0-9_]/g, '');
    const target = savedAccounts.find((a) => a.username.toLowerCase() === clean);
    if (!target) return false;

    let switchedPinHash: string | undefined = target.pinHash;
    const legacyPin = legacyPinCodeOf(target);

    if (target.pinHash) {
      // A PIN is set for this profile: the switch only completes on a
      // verified PIN. No PIN (or a wrong one) = no switch.
      if (!pin) return false;
      const salt = getStoredSalt();
      if (!salt) return false;
      if (!(await verifyPin(pin, target.pinHash, salt))) return false;
    } else if (legacyPin) {
      // Legacy plain PIN (v3.1.0): verify once, migrate to a hash.
      if (!pin || pin !== legacyPin) return false;
      const hash = await applyPinHash(pin, target.username);
      if (!hash) return false;
      switchedPinHash = hash;
    }

    setUserProfile((prev) => {
      const { pinCode: _dropped, pinHash: _oldHash, ...rest } = prev as unknown as Record<string, unknown>;
      return {
        ...rest,
        name: target.name,
        username: target.username,
        email: target.email,
        avatarUrl: target.avatarUrl,
        isPinProtected: !!switchedPinHash,
        ...(switchedPinHash ? { pinHash: switchedPinHash } : {}),
        isLoggedIn: true,
        lastSyncTimestamp: new Date().toISOString(),
      } as unknown as UserProfile;
    });
    return true;
  };

  // Financial Accounts (banks, digital wallets, cash on hand)
  const addAccount = (data: { name: string; type: FinancialAccountType; balance: number; paymentMethods?: string[] }) => {
    const name = data.name.trim() || 'Account';
    const newAccount: FinancialAccount = {
      id: uid('fa'),
      name,
      type: data.type,
      balance: Number.isFinite(data.balance) ? round2(data.balance) : 0,
      paymentMethods: normalizePaymentMethods(data.paymentMethods, name, data.type),
      createdAt: new Date().toISOString(),
    };
    setAccounts((prev) => [...prev, newAccount]);
  };

  const renameAccount = (id: string, name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    setAccounts((prev) => prev.map((a) => (a.id === id ? { ...a, name: trimmed } : a)));
  };

  const updateAccount = (id: string, patch: { name?: string; paymentMethods?: string[] }): { ok: boolean; message: string } => {
    const target = accounts.find((a) => a.id === id);
    if (!target) return { ok: false, message: 'Account not found.' };
    const name = patch.name?.trim() ? patch.name.trim() : target.name;
    const methods =
      patch.paymentMethods !== undefined
        ? normalizePaymentMethods(patch.paymentMethods, name, target.type)
        : target.paymentMethods;
    setAccounts((prev) =>
      prev.map((a) => (a.id === id ? { ...a, name, paymentMethods: methods } : a))
    );
    return { ok: true, message: 'Account updated.' };
  };

  /**
   * Balance correction (P1): the difference between the stored balance and
   * the typed balance is applied through the single delta path and recorded
   * as an excluded-from-totals history record — never a silent edit.
   */
  const setAccountBalance = (id: string, balance: number) => {
    const target = accounts.find((a) => a.id === id);
    if (!target || !Number.isFinite(balance)) return;
    const newBalance = round2(balance);
    const diff = round2(newBalance - target.balance);
    if (moneyEqual(diff, 0)) return;
    const now = new Date().toISOString();
    const correction: Transaction = {
      id: uid('tx'),
      title: `Balance correction — ${target.name}`,
      amount: Math.abs(diff),
      type: diff > 0 ? 'income' : 'expense',
      mainCategory: 'OTHERS',
      category: 'OTHERS • Balance correction',
      date: now,
      paymentMethod: 'Other',
      accountId: id,
      excludeFromTotals: true,
      walletDeltaApplied: true,
      notes: `Balance corrected from ${target.balance.toLocaleString()} to ${newBalance.toLocaleString()}.`,
      createdAt: now,
      updatedAt: now,
    };
    applyDeltas([{ accountId: id, signedAmount: diff }]);
    appendTransactionRecord(correction);
  };

  const deleteAccount = (id: string, reassignToId?: string) => {
    // Reassign linked records so nothing is orphaned silently. A record
    // pointing at the deleted wallet keeps its method label and history;
    // only its wallet link moves (or clears to "No wallet").
    const reassign = (tx: Transaction): Transaction => {
      let next = tx;
      if (tx.accountId === id) next = { ...next, accountId: reassignToId };
      if (tx.fromAccountId === id) next = { ...next, fromAccountId: reassignToId };
      if (tx.toAccountId === id) next = { ...next, toAccountId: reassignToId };
      return next;
    };
    setTransactions((prev) => prev.map(reassign));
    setBorrowLendPersons((prev) =>
      prev.map((p) => ({
        ...p,
        entries: p.entries.map((e) =>
          e.walletId === id ? { ...e, walletId: reassignToId, walletAffected: !!reassignToId && !!e.walletAffected } : e
        ),
      }))
    );
    setBorrowLendGroups((prev) =>
      prev.map((g) => ({
        ...g,
        expenses: g.expenses.map((x) =>
          x.walletId === id ? { ...x, walletId: reassignToId, walletAffected: !!reassignToId && !!x.walletAffected } : x
        ),
      }))
    );
    setGoals((prev) =>
      prev.map((g) => ({
        ...g,
        contributions: (g.contributions ?? []).map((c) =>
          c.accountId === id ? { ...c, accountId: reassignToId } : c
        ),
      }))
    );
    setAccounts((prev) => prev.filter((a) => a.id !== id));
  };

  /**
   * P1 transfer: ONE record, ONE atomic delta (both sides, one setAccounts
   * call), blocked on insufficient funds with the available balance shown.
   * Excluded from income/expense totals, budgets and health figures, but
   * visible in Transactions history and per-account history.
   */
  const transferFunds = (
    fromAccountId: string,
    toAccountId: string,
    amount: number,
    note?: string,
    date?: string,
    includeInHistory?: boolean
  ): { ok: boolean; message: string } => {
    const rounded = round2(amount);
    const problem = validateTransfer(accounts, fromAccountId, toAccountId, rounded);
    if (problem) return { ok: false, message: problem };
    const from = accounts.find((a) => a.id === fromAccountId);
    const to = accounts.find((a) => a.id === toAccountId);
    if (!from || !to) return { ok: false, message: 'Account not found.' };

    const now = date ? new Date(date).toISOString() : new Date().toISOString();
    const methodDetail = from.paymentMethods?.[0] ?? defaultPaymentMethods(from.name, from.type)[0];
    const txId = uid('tx');
    const record: Transaction = {
      id: txId,
      title: `Transfer: ${from.name} → ${to.name}`,
      amount: rounded,
      type: 'transfer',
      mainCategory: 'OTHERS',
      category: `Transfer • ${from.name} → ${to.name}`,
      date: now,
      paymentMethod: mapMethodToLegacy(methodDetail),
      paymentMethodDetail: methodDetail,
      fromAccountId,
      toAccountId,
      transferId: txId,
      excludeFromTotals: true,
      walletDeltaApplied: true,
      includeInHistory,
      notes: note?.trim() || undefined,
      createdAt: now,
      updatedAt: now,
    };
    applyDeltas([
      { accountId: fromAccountId, signedAmount: -rounded },
      { accountId: toAccountId, signedAmount: rounded },
    ]);
    appendTransactionRecord(record);
    return {
      ok: true,
      message: `Moved ${rounded.toLocaleString()} from ${from.name} to ${to.name}${note ? ` (${note})` : ''}.`,
    };
  };

  /** New-user wizard: bulk-create every bank/wallet/cash entry in one go. */
  const completeAccountSetup = (input: {
    banks: { name: string; balance: number; paymentMethods?: string[] }[];
    wallets: { name: string; balance: number; paymentMethods?: string[] }[];
    cash: number;
  }) => {
    const now = new Date().toISOString();
    const mk = (name: string, balance: number, type: FinancialAccountType, methods?: string[]): FinancialAccount => {
      const clean = name.trim();
      return {
        id: uid('fa'),
        name: clean,
        type,
        balance: round2(balance || 0),
        paymentMethods: normalizePaymentMethods(methods, clean, type),
        createdAt: now,
      };
    };
    const newAccounts: FinancialAccount[] = [
      ...input.banks.filter((b) => b.name.trim()).map((b) => mk(b.name, b.balance, 'bank', b.paymentMethods)),
      ...input.wallets.filter((w) => w.name.trim()).map((w) => mk(w.name, w.balance, 'wallet', w.paymentMethods)),
    ];
    if (input.cash > 0 || newAccounts.length === 0) {
      newAccounts.push(mk('Cash', input.cash || 0, 'cash', ['Cash']));
    }
    setAccounts((prev) => [...prev, ...newAccounts]);
    setUserProfile((prev) => ({ ...prev, hasCompletedAccountSetup: true }));
  };

  const skipAccountSetup = () => {
    setUserProfile((prev) => ({ ...prev, hasCompletedAccountSetup: true }));
  };

  const signOutAccount = () => {
    setUserProfile((prev) => ({
      ...prev,
      isLoggedIn: false,
    }));
  };

  const addMemory = (memData: Omit<FinancialMemory, 'id' | 'createdAt'>) => {
    const newMem: FinancialMemory = {
      ...memData,
      id: uid('mem'),
      createdAt: new Date().toISOString(),
    };
    setMemories((prev) => [newMem, ...prev]);
  };

  const updateMemory = (mem: FinancialMemory) => {
    setMemories((prev) => prev.map((m) => (m.id === mem.id ? mem : m)));
  };

  const deleteMemory = (id: string) => {
    setMemories((prev) => prev.filter((m) => m.id !== id));
  };

  const deleteTransaction = (id: string) => {
    const tx = transactions.find((t) => t.id === id);
    if (!tx) return;
    const opKey = `delete-tx:${id}`;
    if (appliedOpsRef.current.has(opKey)) return;
    appliedOpsRef.current.add(opKey);
    // Reverse the wallet delta exactly once, when one was applied.
    if (!tx.isPending && txDeltaWasApplied(tx)) {
      applyDeltas(deltaForTransaction(tx, -1));
    }
    // A wallet-linked person entry / group expense was the ledger side of
    // this record: remove its link without reversing again (the reversal
    // above already undid the wallet move), so the ledger and wallet agree.
    if (tx.linkedEntryId && tx.relatedId) {
      setBorrowLendPersons((prev) =>
        prev.map((p) => {
          if (p.id !== tx.relatedId) return p;
          const remaining = p.entries.filter((e) => e.id !== tx.linkedEntryId);
          let net = 0;
          const replayed = remaining.map((e) => {
            const d = entryDelta(e.kind, e.amount, net);
            net = round2(net + d);
            return { ...e, signedDelta: d };
          });
          return { ...p, entries: replayed };
        })
      );
    }
    if (tx.type === 'transfer' && tx.relatedId) {
      // Group-expense linked transfers (relatedId = group id) clear the link.
      setBorrowLendGroups((prev) =>
        prev.map((g) => ({
          ...g,
          expenses: g.expenses.map((x) =>
            x.linkedTransactionId === id ? { ...x, linkedTransactionId: undefined, walletAffected: false, walletDelta: 0 } : x
          ),
        }))
      );
    }
    setTransactions((prev) => prev.filter((t) => t.id !== id));
  };

  const updateTransaction = (updatedTx: Transaction) => {
    const oldTx = transactions.find((t) => t.id === updatedTx.id);
    if (!oldTx) return;
    const next: Transaction = { ...updatedTx, amount: round2(updatedTx.amount) };
    if (!Number.isFinite(next.amount) || next.amount <= 0) return;
    const opKey = `update-tx:${next.id}:${JSON.stringify(next)}`;
    if (appliedOpsRef.current.has(opKey)) return;
    appliedOpsRef.current.add(opKey);
    // Transfer edits must not overdraw: the reversal of the old transfer
    // returns its amount to the source first.
    if (next.type === 'transfer' && next.fromAccountId) {
      const source = accounts.find((a) => a.id === next.fromAccountId);
      const returned = oldTx.type === 'transfer' && oldTx.fromAccountId === next.fromAccountId ? oldTx.amount : 0;
      if (source && next.amount - (source.balance + returned) > MONEY_EPSILON) return;
    }
    if (!oldTx.isPending && txDeltaWasApplied(oldTx)) {
      applyDeltas(deltaForTransaction(oldTx, -1));
    }
    let applied = false;
    if (!next.isPending) {
      const deltas = deltaForTransaction(next, 1);
      if (deltas.length > 0) {
        applyDeltas(deltas);
        applied = true;
      }
    }
    next.walletDeltaApplied = applied;
    // Keep a linked person entry in sync with its wallet record.
    if (next.linkedEntryId && next.relatedId) {
      setBorrowLendPersons((prev) =>
        prev.map((p) => {
          if (p.id !== next.relatedId) return p;
          const withEdit = p.entries.map((e) =>
            e.id === next.linkedEntryId
              ? { ...e, amount: next.amount, date: next.date, notes: next.notes, includeInHistory: next.includeInHistory }
              : e
          );
          return { ...p, entries: replaySignedDeltas(withEdit) };
        })
      );
    }
    setTransactions((prev) =>
      prev.map((t) => (t.id === next.id ? { ...next, updatedAt: new Date().toISOString() } : t))
    );
  };

  const saveCustomCategory = (categoryName: string) => {
    const trimmed = categoryName.trim();
    if (!trimmed) return;
    saveCategoryDefinition('OTHERS', trimmed);
    setUserProfile((prev) => {
      const existing = prev.savedCustomCategories || [];
      if (existing.includes(trimmed)) return prev;
      return { ...prev, savedCustomCategories: [...existing, trimmed] };
    });
  };

  /** Category store: dedupes case-insensitively; returns the definition id. */
  const saveCategoryDefinition = (main: string, sub?: string): string => {
    const cleanMain = main.trim();
    const cleanSub = sub?.trim() || undefined;
    if (!cleanMain) return '';
    const existing = findDefinition(categories, cleanMain, cleanSub);
    if (existing) return existing.id;
    const def: CategoryDefinition = {
      id: uid('cat'),
      main: cleanMain,
      sub: cleanSub,
      isCustom: true,
      createdAt: new Date().toISOString(),
    };
    setCategories((prev) => {
      if (findDefinition(prev, cleanMain, cleanSub)) return prev;
      return [...prev, def];
    });
    return def.id;
  };

  const countCategoryUsage = (main: string, sub?: string): number =>
    transactions.filter((t) =>
      sub
        ? t.mainCategory === main && (t.subCategory === sub || t.customCategoryTitle === sub)
        : t.mainCategory === main
    ).length;

  const renameCategory = (id: string, main: string, sub?: string): { ok: boolean; message: string } => {
    const def = categories.find((d) => d.id === id);
    if (!def) return { ok: false, message: 'Category not found.' };
    const cleanMain = main.trim();
    const cleanSub = sub?.trim() || undefined;
    if (!cleanMain) return { ok: false, message: 'Enter a category name.' };
    const clash = findDefinition(categories, cleanMain, cleanSub);
    if (clash && clash.id !== id) return { ok: false, message: 'A category with that name already exists.' };
    const oldMain = def.main;
    const oldSub = def.sub;
    setCategories((prev) => prev.map((d) => (d.id === id ? { ...d, main: cleanMain, sub: cleanSub } : d)));
    // Existing transactions keep working: rename their literal strings too.
    setTransactions((prev) =>
      prev.map((t) => {
        if (t.mainCategory !== oldMain) return t;
        if (oldSub === undefined) {
          return { ...t, mainCategory: cleanMain as MainCategory, category: t.category.replace(oldMain, cleanMain) };
        }
        if (t.subCategory !== oldSub && t.customCategoryTitle !== oldSub) return t;
        return {
          ...t,
          mainCategory: cleanMain as MainCategory,
          subCategory: cleanSub,
          customCategoryTitle: t.customCategoryTitle ? cleanSub : undefined,
          category: cleanSub ? `${cleanMain} • ${cleanSub}` : t.category,
        };
      })
    );
    return { ok: true, message: 'Category renamed.' };
  };

  const deleteCategory = (id: string, reassignTo?: string): { ok: boolean; message: string; affected: number } => {
    const def = categories.find((d) => d.id === id);
    if (!def) return { ok: false, message: 'Category not found.', affected: 0 };
    const affected = countCategoryUsage(def.main, def.sub);
    if (affected > 0 && !reassignTo?.trim()) {
      return { ok: false, message: `${affected} transaction(s) use this category. Pick a category to reassign them to.`, affected };
    }
    const target = reassignTo?.trim();
    if (affected > 0 && target) {
      setTransactions((prev) =>
        prev.map((t) => {
          if (t.mainCategory !== def.main) return t;
          if (def.sub !== undefined && t.subCategory !== def.sub && t.customCategoryTitle !== def.sub) return t;
          return {
            ...t,
            mainCategory: target as MainCategory,
            subCategory: undefined,
            customCategoryTitle: undefined,
            category: target,
          };
        })
      );
    }
    setCategories((prev) => prev.filter((d) => d.id !== id));
    return { ok: true, message: affected > 0 ? `Category deleted. ${affected} transaction(s) reassigned to ${target}.` : 'Category deleted.', affected };
  };

  // Fixed Obligations Actions
  const addFixedObligation = (oblData: Omit<FixedObligation, 'id' | 'isPaid'>) => {
    const newObl: FixedObligation = {
      ...oblData,
      id: uid('obl'),
      isPaid: false,
    };
    setFixedObligations((prev) => [...prev, newObl]);
  };

  const updateFixedObligation = (obl: FixedObligation) => {
    setFixedObligations((prev) => prev.map((o) => (o.id === obl.id ? obl : o)));
  };

  const toggleFixedObligationPaid = (id: string) => {
    setFixedObligations((prev) =>
      prev.map((o) => {
        if (o.id === id) {
          const nextState = !o.isPaid;
          return {
            ...o,
            isPaid: nextState,
            lastPaidDate: nextState ? new Date().toISOString() : o.lastPaidDate,
          };
        }
        return o;
      })
    );
  };

  const deleteFixedObligation = (id: string) => {
    setFixedObligations((prev) => prev.filter((o) => o.id !== id));
  };

  const setBudget = (category: MainCategory | string, limitAmount: number, alertThresholdPercent = 80) => {
    setBudgets((prev) => {
      const existing = prev.find((b) => b.category === category);
      if (existing) {
        return prev.map((b) =>
          b.category === category ? { ...b, limitAmount, alertThresholdPercent } : b
        );
      }
      const catSpent = transactions
        .filter(
          (t) =>
            !t.isPending &&
            !t.excludeFromTotals &&
            t.type === 'expense' &&
            (t.mainCategory === category || t.category === category)
        )
        .reduce((sum, t) => sum + t.amount, 0);

      const newB: Budget = {
        id: uid('b'),
        category,
        limitAmount,
        spentAmount: catSpent,
        period: 'monthly',
        alertThresholdPercent,
      };
      return [...prev, newB];
    });
  };

  const deleteBudget = (id: string) => {
    setBudgets((prev) => prev.filter((b) => b.id !== id));
  };

  /**
   * Goal money movement (P1 wallet-affect model). The checkbox defaults
   * OFF (ledger-only). When ON, the user confirms the wallet, the wallet
   * moves exactly once through the single delta path, and a contribution
   * record is mandatory — that record IS the history. Insufficient wallet
   * funds block a deposit. Amounts are capped at the target / current
   * balance and the applied amount is reported (never silently absorbed).
   */
  type GoalWalletOpts = { affectsWallet?: boolean; accountId?: string; notes?: string };

  const applyGoalMove = (
    goalId: string,
    amount: number,
    direction: 'in' | 'out',
    opts: GoalWalletOpts = {}
  ): { ok: boolean; message: string; applied: number } => {
    const goal = goals.find((g) => g.id === goalId);
    if (!goal) return { ok: false, message: 'Goal not found.', applied: 0 };
    const amt = round2(amount);
    if (!Number.isFinite(amt) || amt <= 0) return { ok: false, message: 'Enter an amount greater than zero.', applied: 0 };
    const applied =
      direction === 'in' ? Math.min(amt, Math.max(0, round2(goal.targetAmount - goal.currentAmount))) : Math.min(amt, goal.currentAmount);
    if (applied <= 0) {
      return {
        ok: false,
        message: direction === 'in' ? 'This goal is already fully funded.' : 'There is nothing saved in this goal to withdraw.',
        applied: 0,
      };
    }
    const affectsWallet = opts.affectsWallet === true;
    const walletId = affectsWallet ? opts.accountId : undefined;
    if (affectsWallet && !walletId) return { ok: false, message: 'Pick the wallet this amount comes from / goes to.', applied: 0 };
    const wallet = walletOf(walletId);
    if (affectsWallet && !wallet) return { ok: false, message: 'Wallet not found.', applied: 0 };
    // Deposit takes money OUT of the wallet; withdrawal puts it back.
    const walletDelta = direction === 'in' ? -applied : applied;
    if (affectsWallet && wallet && walletDelta < 0 && applied - wallet.balance > MONEY_EPSILON) {
      return {
        ok: false,
        message: `Insufficient funds in ${wallet.name}: available ${round2(wallet.balance).toLocaleString()}.`,
        applied: 0,
      };
    }
    const contribution: GoalContribution = {
      id: uid('gc'),
      date: new Date().toISOString(),
      amount: applied,
      direction,
      accountId: walletId,
      walletDeltaApplied: affectsWallet,
      walletDelta: affectsWallet ? walletDelta : 0,
      notes: opts.notes?.trim() || undefined,
    };
    if (affectsWallet) applyDeltas([{ accountId: walletId as string, signedAmount: walletDelta }]);
    setGoals((prev) =>
      prev.map((g) =>
        g.id === goalId
          ? {
              ...g,
              currentAmount: round2(direction === 'in' ? g.currentAmount + applied : g.currentAmount - applied),
              contributions: [...(g.contributions ?? []), contribution],
            }
          : g
      )
    );
    const capped = applied < amt;
    return {
      ok: true,
      message: capped
        ? `Saved ${applied.toLocaleString()} (capped — only that much ${direction === 'in' ? 'was needed to reach the target' : 'was saved'}).`
        : direction === 'in'
        ? `Deposited ${applied.toLocaleString()}${affectsWallet ? ` from ${wallet?.name}` : ''}.`
        : `Withdrew ${applied.toLocaleString()}${affectsWallet ? ` to ${wallet?.name}` : ''}.`,
      applied,
    };
  };

  const addGoal = (
    goalData: Omit<SavingsGoal, 'id'>,
    walletOpts?: GoalWalletOpts
  ): { ok: boolean; message: string } => {
    const target = round2(goalData.targetAmount);
    if (!Number.isFinite(target) || target <= 0) return { ok: false, message: 'Enter a target amount greater than zero.' };
    const initial = Math.min(Math.max(0, round2(goalData.currentAmount || 0)), target);
    const affectsWallet = walletOpts?.affectsWallet === true && initial > 0;
    const walletId = affectsWallet ? walletOpts?.accountId : undefined;
    if (affectsWallet && !walletId) return { ok: false, message: 'Pick the wallet the initial deposit comes from.' };
    const wallet = walletOf(walletId);
    if (affectsWallet && !wallet) return { ok: false, message: 'Wallet not found.' };
    if (affectsWallet && wallet && initial - wallet.balance > MONEY_EPSILON) {
      return { ok: false, message: `Insufficient funds in ${wallet.name}: available ${round2(wallet.balance).toLocaleString()}.` };
    }
    const contribution: GoalContribution | undefined =
      initial > 0
        ? {
            id: uid('gc'),
            date: new Date().toISOString(),
            amount: initial,
            direction: 'in',
            accountId: walletId,
            walletDeltaApplied: affectsWallet,
            walletDelta: affectsWallet ? -initial : 0,
            notes: walletOpts?.notes?.trim() || 'Initial deposit',
          }
        : undefined;
    if (affectsWallet && walletId && contribution) {
      applyDeltas([{ accountId: walletId, signedAmount: -initial }]);
    }
    const newGoal: SavingsGoal = {
      ...goalData,
      id: uid('g'),
      targetAmount: target,
      currentAmount: initial,
      contributions: contribution ? [contribution] : [],
    };
    setGoals((prev) => [...prev, newGoal]);
    return { ok: true, message: 'Goal created.' };
  };

  const updateGoal = (goal: SavingsGoal) => {
    setGoals((prev) => prev.map((g) => (g.id === goal.id ? goal : g)));
  };

  const contributeToGoal = (goalId: string, amount: number, opts?: GoalWalletOpts) =>
    applyGoalMove(goalId, amount, 'in', opts);

  const withdrawFromGoal = (goalId: string, amount: number, opts?: GoalWalletOpts) =>
    applyGoalMove(goalId, amount, 'out', opts);

  const deleteGoalContribution = (goalId: string, contributionId: string) => {
    const goal = goals.find((g) => g.id === goalId);
    const c = goal?.contributions?.find((x) => x.id === contributionId);
    if (!goal || !c) return;
    // Reverse the wallet move exactly once, only when one was applied.
    if (c.walletDeltaApplied && c.accountId && c.walletDelta) {
      applyDeltas([{ accountId: c.accountId, signedAmount: -c.walletDelta }]);
    }
    setGoals((prev) =>
      prev.map((g) =>
        g.id === goalId
          ? {
              ...g,
              currentAmount: round2(
                Math.min(g.targetAmount, Math.max(0, g.currentAmount + (c.direction === 'in' ? -c.amount : c.amount)))
              ),
              contributions: (g.contributions ?? []).filter((x) => x.id !== contributionId),
            }
          : g
      )
    );
  };

  const deleteGoal = (id: string) => {
    setGoals((prev) => prev.filter((g) => g.id !== id));
  };

  /* ---------------------------------------------------------------- */
  /*  Borrow/lend persons (P1 primary store)                             */
  /* ---------------------------------------------------------------- */

  const personNetOf = (person: BorrowLendPerson): number => personNet(person.entries);

  /** Sum of stored wallet deltas per wallet — used to keep balances exact when a replay recomputes several entries. */
  const walletDeltaSums = (entries: BorrowLendPersonEntry[]): Map<string, number> => {
    const sums = new Map<string, number>();
    for (const e of entries) {
      if (e.walletId && e.walletDelta) sums.set(e.walletId, round2((sums.get(e.walletId) ?? 0) + e.walletDelta));
    }
    return sums;
  };

  /** Apply (after − before) wallet-delta diffs per wallet, with an insufficient-funds guard on outflows. Returns false when blocked. */
  const applyWalletDeltaDiff = (before: Map<string, number>, after: Map<string, number>): boolean => {
    const diffs: { accountId: string; signedAmount: number }[] = [];
    const ids = new Set([...before.keys(), ...after.keys()]);
    for (const id of ids) {
      const diff = round2((after.get(id) ?? 0) - (before.get(id) ?? 0));
      if (diff !== 0) diffs.push({ accountId: id, signedAmount: diff });
    }
    for (const d of diffs) {
      if (d.signedAmount < 0) {
        const wallet = walletOf(d.accountId);
        if (wallet && -d.signedAmount - wallet.balance > MONEY_EPSILON) return false;
      }
    }
    if (diffs.length > 0) applyDeltas(diffs);
    return true;
  };

  /** Find an existing person by normalised name, or create one. Returns the person id. */
  const resolvePersonId = (name: string, phone?: string): string => {
    const key = normalizePersonName(name);
    const existing = borrowLendPersons.find((p) => normalizePersonName(p.name) === key);
    if (existing) return existing.id;
    const id = uid('person');
    const person: BorrowLendPerson = {
      id,
      name: name.trim().replace(/\s+/g, ' '),
      phone: phone?.trim() || undefined,
      createdAt: new Date().toISOString(),
      entries: [],
    };
    setBorrowLendPersons((prev) => [person, ...prev]);
    return id;
  };

  /**
   * Add one entry to a person (creating the person when needed).
   * Wallet rules (default OFF, ledger-only):
   *  - lent → wallet down, borrowed → wallet up,
   *    repayment received → up, repayment paid → down, waived → no move.
   *  - Overpayment is CAPPED at the outstanding amount with a warning;
   *    the excess must be entered as a new lent/borrowed entry, never
   *    silently absorbed.
   *  - When wallet-affected, ONE linked transaction record is created and
   *    the wallet moves exactly once through the single delta path.
   */
  const addPersonEntry = (input: {
    personName?: string;
    personId?: string;
    kind: 'lent' | 'borrowed' | 'repayment' | 'waived';
    amount: number;
    notes?: string;
    date?: string;
    phone?: string;
    affectsWallet?: boolean;
    walletId?: string;
    includeInHistory?: boolean;
  }): { ok: boolean; message: string; personId?: string; applied: number } => {
    const amt = round2(input.amount);
    if (!Number.isFinite(amt) || amt <= 0) return { ok: false, message: 'Enter an amount greater than zero.', applied: 0 };
    const name = (input.personName ?? '').trim();
    const personId = input.personId ?? (name ? resolvePersonId(name, input.phone) : undefined);
    if (!personId) return { ok: false, message: "Enter the person's name.", applied: 0 };
    const person = borrowLendPersons.find((p) => p.id === personId) ?? {
      id: personId,
      name: name || 'Person',
      createdAt: new Date().toISOString(),
      entries: [] as BorrowLendPersonEntry[],
    };
    const netBefore = personNet(person.entries);

    let applied = amt;
    let cappedNote = '';
    if (input.kind === 'repayment' || input.kind === 'waived') {
      const { applied: capped, excess } = capRepayment(amt, netBefore);
      if (capped <= 0) {
        return {
          ok: false,
          message:
            input.kind === 'repayment'
              ? 'This person is settled — there is nothing to repay. Add a new lent/borrowed entry instead.'
              : 'This person is settled — there is nothing to waive.',
          personId,
          applied: 0,
        };
      }
      applied = capped;
      if (excess > MONEY_EPSILON) {
        cappedNote = ` Capped at the outstanding ${applied.toLocaleString()} — the extra ${excess.toLocaleString()} was not absorbed; enter it as a new lent/borrowed entry if it is a new loan.`;
      }
    }

    const affectsWallet = input.affectsWallet === true && input.kind !== 'waived';
    const walletId = affectsWallet ? input.walletId : undefined;
    if (input.affectsWallet === true && input.kind !== 'waived' && !walletId) {
      return { ok: false, message: 'Pick the wallet this amount is added to / removed from.', personId, applied: 0 };
    }
    const wallet = walletOf(walletId);
    if (affectsWallet && !wallet) return { ok: false, message: 'Wallet not found.', personId, applied: 0 };
    const signedDelta = entryDelta(input.kind, applied, netBefore);
    const walletDelta = affectsWallet ? signedDelta : 0;
    if (wallet && walletDelta < 0 && applied - wallet.balance > MONEY_EPSILON) {
      return {
        ok: false,
        message: `Insufficient funds in ${wallet.name}: available ${round2(wallet.balance).toLocaleString()}, you need ${applied.toLocaleString()}.`,
        personId,
        applied: 0,
      };
    }

    const entryId = uid('e');
    const dateIso = input.date ? new Date(input.date).toISOString() : new Date().toISOString();
    const now = new Date().toISOString();
    let linkedTransactionId: string | undefined;
    if (affectsWallet && wallet && walletDelta !== 0) {
      const methodDetail = wallet.paymentMethods?.[0] ?? defaultPaymentMethods(wallet.name, wallet.type)[0];
      const txId = uid('tx');
      linkedTransactionId = txId;
      const tx: Transaction = {
        id: txId,
        title:
          input.kind === 'lent'
            ? `Lent to ${person.name}`
            : input.kind === 'borrowed'
            ? `Borrowed from ${person.name}`
            : netBefore > 0
            ? `Repayment received from ${person.name}`
            : `Repayment paid to ${person.name}`,
        amount: applied,
        type: input.kind === 'lent' ? 'lend' : input.kind === 'borrowed' ? 'borrow' : input.kind === 'repayment' && netBefore < 0 ? 'lend' : 'borrow',
        mainCategory: 'Loans & Debts',
        category: 'Loans & Debts',
        date: dateIso,
        paymentMethod: mapMethodToLegacy(methodDetail),
        paymentMethodDetail: methodDetail,
        accountId: wallet.id,
        affectsWallet: true,
        excludeFromTotals: true,
        walletDeltaApplied: true,
        includeInHistory: input.includeInHistory,
        relatedId: personId,
        linkedEntryId: entryId,
        notes: input.notes?.trim() || undefined,
        createdAt: now,
        updatedAt: now,
      };
      applyDeltas([{ accountId: wallet.id, signedAmount: walletDelta }]);
      appendTransactionRecord(tx);
    }

    const entry: BorrowLendPersonEntry = {
      id: entryId,
      date: dateIso,
      kind: input.kind,
      amount: applied,
      notes: input.notes?.trim() || undefined,
      signedDelta,
      walletAffected: affectsWallet,
      walletId: wallet?.id,
      walletDelta,
      linkedTransactionId,
      includeInHistory: input.includeInHistory,
    };
    setBorrowLendPersons((prev) => {
      const found = prev.find((p) => p.id === personId);
      if (!found) {
        return [{ ...person, entries: [entry] }, ...prev];
      }
      return prev.map((p) => (p.id === personId ? { ...p, entries: [...p.entries, entry] } : p));
    });
    const direction =
      input.kind === 'lent' ? 'lent' : input.kind === 'borrowed' ? 'borrowed' : input.kind === 'waived' ? 'waived off' : 'repayment';
    return { ok: true, message: `Recorded ${direction} of ${applied.toLocaleString()} for ${person.name}.${cappedNote}`, personId, applied };
  };

  const updatePersonEntry = (
    personId: string,
    entryId: string,
    patch: { amount?: number; date?: string; notes?: string; kind?: 'lent' | 'borrowed' | 'repayment' | 'waived'; affectsWallet?: boolean; walletId?: string; includeInHistory?: boolean }
  ): { ok: boolean; message: string } => {
    const person = borrowLendPersons.find((p) => p.id === personId);
    const entry = person?.entries.find((e) => e.id === entryId);
    if (!person || !entry) return { ok: false, message: 'Entry not found.' };
    const newAmount = patch.amount !== undefined ? round2(patch.amount) : entry.amount;
    if (!Number.isFinite(newAmount) || newAmount <= 0) return { ok: false, message: 'Enter an amount greater than zero.' };
    const newKind = patch.kind ?? entry.kind;
    // v4.1: the edit form may toggle the wallet flag. The OLD effect is
    // respected by the whole-list wallet diff below: replay recomputes
    // walletDelta from the NEW flag, the diff (after − before) reverses
    // the old move and applies the new one exactly once.
    const newWalletAffected = newKind === 'waived' ? false : patch.affectsWallet ?? entry.walletAffected ?? false;
    const newWalletId = newWalletAffected ? patch.walletId ?? entry.walletId : undefined;
    if (newWalletAffected && !newWalletId) {
      return { ok: false, message: 'Pick the wallet this amount is added to / removed from.', };
    }
    if (newWalletAffected && newWalletId && !walletOf(newWalletId)) {
      return { ok: false, message: 'Wallet not found.' };
    }
    const edited: BorrowLendPersonEntry = {
      ...entry,
      kind: newKind,
      amount: newAmount,
      date: patch.date ? new Date(patch.date).toISOString() : entry.date,
      notes: patch.notes !== undefined ? patch.notes : entry.notes,
      walletAffected: newWalletAffected,
      walletId: newWalletId,
      includeInHistory: patch.includeInHistory ?? entry.includeInHistory,
    };
    const replayed = replaySignedDeltas(person.entries.map((e) => (e.id === entryId ? edited : e)));
    const newEntry = replayed.find((e) => e.id === entryId);
    if (!newEntry) return { ok: false, message: 'Entry not found.' };
    // The replay can recompute later entries too (repayment caps), so the
    // wallet diff is taken over the WHOLE entry list, not just this entry.
    const beforeSums = walletDeltaSums(person.entries);
    const afterSums = walletDeltaSums(replayed);
    if (!applyWalletDeltaDiff(beforeSums, afterSums)) {
      return { ok: false, message: 'Insufficient funds in the affected wallet for this change.' };
    }
    let finalEntries = replayed;
    // Linked wallet record: its delta was already handled by the diff
    // above, so it is only synced / created / removed in place — never
    // re-applied. Creating it here (wallet toggled ON) records the move
    // the diff just made; removing it (toggled OFF) drops the record
    // whose move the diff just reversed.
    if (newWalletAffected && entry.linkedTransactionId) {
      setTransactions((prev) =>
        prev.map((t) =>
          t.id === entry.linkedTransactionId
            ? { ...t, amount: newAmount, date: newEntry.date, notes: newEntry.notes, accountId: newWalletId ?? t.accountId, includeInHistory: newEntry.includeInHistory, updatedAt: new Date().toISOString() }
            : t
        )
      );
    } else if (newWalletAffected && !entry.linkedTransactionId && newEntry.walletDelta) {
      const wallet = walletOf(newWalletId);
      if (wallet) {
        const netBefore = round2(
          replayed.slice(0, replayed.findIndex((e) => e.id === entryId)).reduce((s, e) => s + (e.signedDelta ?? 0), 0)
        );
        const methodDetail = wallet.paymentMethods?.[0] ?? defaultPaymentMethods(wallet.name, wallet.type)[0];
        const txId = uid('tx');
        const now = new Date().toISOString();
        appendTransactionRecord({
          id: txId,
          title:
            newKind === 'lent'
              ? `Lent to ${person.name}`
              : newKind === 'borrowed'
              ? `Borrowed from ${person.name}`
              : netBefore > 0
              ? `Repayment received from ${person.name}`
              : `Repayment paid to ${person.name}`,
          amount: newAmount,
          type: newKind === 'lent' ? 'lend' : newKind === 'borrowed' ? 'borrow' : newKind === 'repayment' && netBefore < 0 ? 'lend' : 'borrow',
          mainCategory: 'Loans & Debts',
          category: 'Loans & Debts',
          date: newEntry.date,
          paymentMethod: mapMethodToLegacy(methodDetail),
          paymentMethodDetail: methodDetail,
          accountId: wallet.id,
          affectsWallet: true,
          excludeFromTotals: true,
          walletDeltaApplied: true,
          includeInHistory: newEntry.includeInHistory,
          relatedId: personId,
          linkedEntryId: entryId,
          notes: newEntry.notes,
          createdAt: now,
          updatedAt: now,
        });
        finalEntries = replayed.map((e) => (e.id === entryId ? { ...e, linkedTransactionId: txId } : e));
      }
    } else if (!newWalletAffected && entry.linkedTransactionId) {
      const linkedId = entry.linkedTransactionId;
      setTransactions((prev) => prev.filter((t) => t.id !== linkedId));
      finalEntries = replayed.map((e) => (e.id === entryId ? { ...e, linkedTransactionId: undefined } : e));
    }
    setBorrowLendPersons((prev) =>
      prev.map((p) => (p.id === personId ? { ...p, entries: finalEntries } : p))
    );
    return { ok: true, message: 'Entry updated.' };
  };

  const deletePersonEntry = (personId: string, entryId: string) => {
    const person = borrowLendPersons.find((p) => p.id === personId);
    const entry = person?.entries.find((e) => e.id === entryId);
    if (!person || !entry) return;
    // Reverse this entry's wallet move exactly once; remove its linked
    // record without reversing again. The replay of the remaining entries
    // can change their wallet deltas too — apply that diff as well so the
    // stored deltas and the balances stay in agreement.
    const remaining = person.entries.filter((e) => e.id !== entryId);
    const replayed = replaySignedDeltas(remaining);
    const beforeSums = walletDeltaSums(remaining);
    const afterSums = walletDeltaSums(replayed);
    const diffs = new Map<string, number>();
    for (const [id, v] of beforeSums) diffs.set(id, round2((afterSums.get(id) ?? 0) - v));
    for (const [id, v] of afterSums) if (!beforeSums.has(id)) diffs.set(id, v);
    const allDeltas: { accountId: string; signedAmount: number }[] = [];
    if (entry.walletDelta && entry.walletId) {
      allDeltas.push({ accountId: entry.walletId, signedAmount: -entry.walletDelta });
    }
    for (const [accountId, signedAmount] of diffs) {
      if (signedAmount !== 0) allDeltas.push({ accountId, signedAmount });
    }
    if (allDeltas.length > 0) applyDeltas(allDeltas);
    if (entry.linkedTransactionId) {
      setTransactions((prev) => prev.filter((t) => t.id !== entry.linkedTransactionId));
    }
    setBorrowLendPersons((prev) =>
      prev.map((p) => (p.id === personId ? { ...p, entries: replayed } : p))
    );
  };

  const deleteBorrowLendPerson = (personId: string) => {
    const person = borrowLendPersons.find((p) => p.id === personId);
    if (!person) return;
    // Reverse every wallet-affected entry once (grouped per wallet), and
    // drop their linked records without a second reversal.
    const byWallet = new Map<string, number>();
    const linkedIds = new Set<string>();
    for (const e of person.entries) {
      if (e.walletDelta && e.walletId) {
        byWallet.set(e.walletId, round2((byWallet.get(e.walletId) ?? 0) - e.walletDelta));
      }
      if (e.linkedTransactionId) linkedIds.add(e.linkedTransactionId);
    }
    if (byWallet.size > 0) {
      applyDeltas([...byWallet.entries()].map(([accountId, signedAmount]) => ({ accountId, signedAmount })));
    }
    if (linkedIds.size > 0) {
      setTransactions((prev) => prev.filter((t) => !linkedIds.has(t.id)));
    }
    setBorrowLendPersons((prev) => prev.filter((p) => p.id !== personId));
  };

  const updateBorrowLendPerson = (
    personId: string,
    patch: { name?: string; phone?: string; notes?: string }
  ): { ok: boolean; message: string } => {
    const name = patch.name?.trim();
    if (name) {
      const clash = borrowLendPersons.find(
        (p) => p.id !== personId && normalizePersonName(p.name) === normalizePersonName(name)
      );
      if (clash) return { ok: false, message: `A person named "${clash.name}" already exists.` };
    }
    setBorrowLendPersons((prev) =>
      prev.map((p) =>
        p.id === personId
          ? {
              ...p,
              name: name || p.name,
              phone: patch.phone !== undefined ? patch.phone.trim() || undefined : p.phone,
              notes: patch.notes !== undefined ? patch.notes : p.notes,
            }
          : p
      )
    );
    return { ok: true, message: 'Person updated.' };
  };

  /* ----------------------- legacy item API (delegates) ----------------------- */
  const addBorrowLendItem = (
    itemData: Omit<BorrowLendItem, 'id' | 'createdAt' | 'repaidAmount' | 'status'>
  ) => {
    addPersonEntry({
      personName: itemData.personName,
      kind: itemData.type === 'borrowed' ? 'borrowed' : 'lent',
      amount: itemData.totalAmount,
      notes: itemData.notes,
      date: itemData.dueDate,
      phone: itemData.contactPhone,
    });
  };

  const recordRepayment = (id: string, amount: number) => {
    addPersonEntry({ personId: id, kind: 'repayment', amount, notes: 'Repayment received/paid' });
  };

  const addBorrowLendEntry = (
    personId: string,
    entryType: 'lent' | 'borrowed' | 'repaid' | 'waived',
    amount: number,
    notes?: string
  ) => {
    addPersonEntry({
      personId,
      kind: entryType === 'repaid' ? 'repayment' : entryType,
      amount,
      notes,
    });
  };

  const waiveOffAmount = (personId: string, amount: number, notes = 'Amount waived off') => {
    addPersonEntry({ personId, kind: 'waived', amount, notes });
  };

  const deleteBorrowLendItem = (id: string) => {
    deleteBorrowLendPerson(id);
  };

  /* ---------------------------------------------------------------- */
  /*  Borrow/lend groups (P1) — separate ledger from person nets      */
  /* ---------------------------------------------------------------- */

  const createGroup = (name: string, memberNames?: string[]): { ok: boolean; message: string; groupId?: string } => {
    const clean = name.trim();
    if (!clean) return { ok: false, message: 'Enter a group name.' };
    if (borrowLendGroups.some((g) => g.name.trim().toLowerCase() === clean.toLowerCase())) {
      return { ok: false, message: `A group named "${clean}" already exists. Group names must be unique.` };
    }
    const groupId = uid('grp');
    const memberIds: string[] = [];
    for (const m of memberNames ?? []) {
      if (m.trim()) memberIds.push(resolvePersonId(m));
    }
    const group: BorrowLendGroup = { id: groupId, name: clean, memberIds, expenses: [], createdAt: new Date().toISOString() };
    setBorrowLendGroups((prev) => [group, ...prev]);
    return { ok: true, message: 'Group created.', groupId };
  };

  const renameGroup = (groupId: string, name: string): { ok: boolean; message: string } => {
    const clean = name.trim();
    if (!clean) return { ok: false, message: 'Enter a group name.' };
    if (borrowLendGroups.some((g) => g.id !== groupId && g.name.trim().toLowerCase() === clean.toLowerCase())) {
      return { ok: false, message: `A group named "${clean}" already exists. Group names must be unique.` };
    }
    setBorrowLendGroups((prev) => prev.map((g) => (g.id === groupId ? { ...g, name: clean } : g)));
    return { ok: true, message: 'Group renamed.' };
  };

  const deleteGroup = (groupId: string) => {
    const group = borrowLendGroups.find((g) => g.id === groupId);
    if (group) {
      // Reverse any wallet-affected group expenses once; drop linked records.
      const byWallet = new Map<string, number>();
      const linked = new Set<string>();
      for (const x of group.expenses) {
        if (x.walletDelta && x.walletId) byWallet.set(x.walletId, round2((byWallet.get(x.walletId) ?? 0) - x.walletDelta));
        if (x.linkedTransactionId) linked.add(x.linkedTransactionId);
      }
      if (byWallet.size > 0) applyDeltas([...byWallet.entries()].map(([accountId, signedAmount]) => ({ accountId, signedAmount })));
      if (linked.size > 0) setTransactions((prev) => prev.filter((t) => !linked.has(t.id)));
    }
    setBorrowLendGroups((prev) => prev.filter((g) => g.id !== groupId));
  };

  const addGroupMember = (groupId: string, name: string): { ok: boolean; message: string; personId?: string } => {
    const clean = name.trim();
    if (!clean) return { ok: false, message: 'Enter a name.' };
    const personId = resolvePersonId(clean);
    const group = borrowLendGroups.find((g) => g.id === groupId);
    if (!group) return { ok: false, message: 'Group not found.' };
    if (group.memberIds.includes(personId)) return { ok: false, message: 'That person is already a member.' };
    setBorrowLendGroups((prev) =>
      prev.map((g) =>
        g.id === groupId
          ? { ...g, memberIds: [...g.memberIds, personId], removedMemberIds: (g.removedMemberIds ?? []).filter((id) => id !== personId) }
          : g
      )
    );
    return { ok: true, message: 'Member added.', personId };
  };

  const groupBalancesFor = (group: BorrowLendGroup): { personId: string; balance: number }[] => {
    const byId = new Map<string, number>();
    for (const x of group.expenses) {
      for (const s of x.splits) {
        byId.set(s.personId, round2((byId.get(s.personId) ?? 0) + s.amount - s.paid));
      }
    }
    return [...byId.entries()].map(([personId, balance]) => ({ personId, balance }));
  };

  const removeGroupMember = (groupId: string, personId: string): { ok: boolean; message: string } => {
    const group = borrowLendGroups.find((g) => g.id === groupId);
    if (!group) return { ok: false, message: 'Group not found.' };
    const balance = groupBalancesFor(group).find((b) => b.personId === personId)?.balance ?? 0;
    if (Math.abs(balance) >= MONEY_EPSILON) {
      return {
        ok: false,
        message: `This member still has a group balance of ${Math.abs(balance).toLocaleString()} — settle it first before removing them.`,
      };
    }
    setBorrowLendGroups((prev) =>
      prev.map((g) =>
        g.id === groupId
          ? {
              ...g,
              memberIds: g.memberIds.filter((id) => id !== personId),
              removedMemberIds: [...(g.removedMemberIds ?? []), personId],
            }
          : g
      )
    );
    return { ok: true, message: 'Member removed. Their history is kept.' };
  };

  const addGroupExpense = (input: {
    groupId: string;
    description: string;
    totalAmount: number;
    payerPersonId: string;
    mode: 'equal' | 'daily';
    splits: { personId: string; amount: number; paid: number }[];
    date?: string;
    affectsWallet?: boolean;
    walletId?: string;
    notes?: string;
    includeInHistory?: boolean;
  }): { ok: boolean; message: string; expenseId?: string } => {
    const group = borrowLendGroups.find((g) => g.id === input.groupId);
    if (!group) return { ok: false, message: 'Group not found.' };
    const total = round2(input.totalAmount);
    if (!Number.isFinite(total) || total <= 0) return { ok: false, message: 'Enter an amount greater than zero.' };
    if (!input.description.trim()) return { ok: false, message: 'Enter a description.' };
    if (!group.memberIds.includes(input.payerPersonId)) return { ok: false, message: 'The payer must be a group member.' };
    const splits: GroupExpense['splits'] = input.splits.map((s) => ({
      personId: s.personId,
      amount: round2(s.amount),
      paid: round2(s.paid),
    }));
    if (splits.length === 0) return { ok: false, message: 'Add at least one member to split with.' };
    const splitSum = round2(splits.reduce((s, x) => s + x.amount, 0));
    if (Math.abs(splitSum - total) > 0.01) {
      return { ok: false, message: `Splits add up to ${splitSum.toLocaleString()}, but the total is ${total.toLocaleString()}. Adjust the per-person amounts so they match.` };
    }
    const affectsWallet = input.affectsWallet === true;
    const walletId = affectsWallet ? input.walletId : undefined;
    if (affectsWallet && !walletId) return { ok: false, message: 'Pick the wallet this expense was paid from.' };
    const wallet = walletOf(walletId);
    if (affectsWallet && !wallet) return { ok: false, message: 'Wallet not found.' };
    const walletDelta = affectsWallet ? -total : 0;
    if (wallet && walletDelta < 0 && total - wallet.balance > MONEY_EPSILON) {
      return { ok: false, message: `Insufficient funds in ${wallet.name}: available ${round2(wallet.balance).toLocaleString()}.` };
    }
    const expenseId = uid('gex');
    const now = new Date().toISOString();
    let linkedTransactionId: string | undefined;
    if (affectsWallet && wallet) {
      const methodDetail = wallet.paymentMethods?.[0] ?? defaultPaymentMethods(wallet.name, wallet.type)[0];
      const txId = uid('tx');
      linkedTransactionId = txId;
      appendTransactionRecord({
        id: txId,
        title: `Group expense: ${input.description.trim()} (${group.name})`,
        amount: total,
        type: 'expense',
        mainCategory: 'OTHERS',
        category: `Group • ${group.name}`,
        date: input.date ? new Date(input.date).toISOString() : now,
        paymentMethod: mapMethodToLegacy(methodDetail),
        paymentMethodDetail: methodDetail,
        accountId: wallet.id,
        excludeFromTotals: true,
        walletDeltaApplied: true,
        includeInHistory: input.includeInHistory,
        relatedId: group.id,
        notes: input.notes?.trim() || undefined,
        createdAt: now,
        updatedAt: now,
      });
      applyDeltas([{ accountId: wallet.id, signedAmount: walletDelta }]);
    }
    const expense: GroupExpense = {
      id: expenseId,
      date: input.date ? new Date(input.date).toISOString() : now,
      description: input.description.trim(),
      payerPersonId: input.payerPersonId,
      totalAmount: total,
      mode: input.mode,
      splits,
      walletAffected: affectsWallet,
      walletId: wallet?.id,
      walletDelta,
      linkedTransactionId,
      notes: input.notes?.trim() || undefined,
      includeInHistory: input.includeInHistory,
    };
    setBorrowLendGroups((prev) =>
      prev.map((g) => (g.id === input.groupId ? { ...g, expenses: [expense, ...g.expenses] } : g))
    );
    return { ok: true, message: 'Expense added.', expenseId };
  };

  const updateGroupExpense = (
    groupId: string,
    expenseId: string,
    patch: { description?: string; totalAmount?: number; payerPersonId?: string; mode?: 'equal' | 'daily'; splits?: { personId: string; amount: number; paid: number }[]; date?: string; affectsWallet?: boolean; walletId?: string; includeInHistory?: boolean }
  ): { ok: boolean; message: string } => {
    const group = borrowLendGroups.find((g) => g.id === groupId);
    const expense = group?.expenses.find((x) => x.id === expenseId);
    if (!group || !expense) return { ok: false, message: 'Expense not found.' };
    const total = patch.totalAmount !== undefined ? round2(patch.totalAmount) : expense.totalAmount;
    if (!Number.isFinite(total) || total <= 0) return { ok: false, message: 'Enter an amount greater than zero.' };
    const splits = (patch.splits ?? expense.splits).map((s) => ({ personId: s.personId, amount: round2(s.amount), paid: round2(s.paid) }));
    const splitSum = round2(splits.reduce((s, x) => s + x.amount, 0));
    if (Math.abs(splitSum - total) > 0.01) {
      return { ok: false, message: `Splits add up to ${splitSum.toLocaleString()}, but the total is ${total.toLocaleString()}.` };
    }
    // v4.1: the edit form may toggle the wallet flag / wallet. The OLD
    // move is reversed on the OLD wallet and the NEW move applied on
    // the NEW wallet, exactly once, netted per wallet. The old code
    // only diffed on expense.walletId, so toggling ON from ledger-only
    // moved nothing at all.
    const newWalletAffected = patch.affectsWallet ?? expense.walletAffected ?? false;
    const newWalletId = newWalletAffected ? patch.walletId ?? expense.walletId : undefined;
    if (newWalletAffected && !newWalletId) return { ok: false, message: 'Pick the wallet this expense was paid from.' };
    const newWallet = newWalletId ? walletOf(newWalletId) : undefined;
    if (newWalletAffected && !newWallet) return { ok: false, message: 'Wallet not found.' };
    const oldWalletDelta = expense.walletDelta ?? 0;
    const oldWalletId = expense.walletId;
    const newWalletDelta = newWalletAffected ? -total : 0;
    const netByWallet = new Map<string, number>();
    if (oldWalletId && oldWalletDelta !== 0) {
      netByWallet.set(oldWalletId, round2((netByWallet.get(oldWalletId) ?? 0) - oldWalletDelta));
    }
    if (newWalletId && newWalletDelta !== 0) {
      netByWallet.set(newWalletId, round2((netByWallet.get(newWalletId) ?? 0) + newWalletDelta));
    }
    for (const [accountId, signedAmount] of netByWallet) {
      if (signedAmount < 0) {
        const wallet = walletOf(accountId);
        if (wallet && -signedAmount - wallet.balance > MONEY_EPSILON) {
          return { ok: false, message: `Insufficient funds in ${wallet.name}: available ${round2(wallet.balance).toLocaleString()}.` };
        }
      }
    }
    if (netByWallet.size > 0) {
      applyDeltas([...netByWallet.entries()].map(([accountId, signedAmount]) => ({ accountId, signedAmount })));
    }
    const newDescription = patch.description?.trim() || expense.description;
    const newDate = patch.date ? new Date(patch.date).toISOString() : expense.date;
    const newIncludeInHistory = patch.includeInHistory ?? expense.includeInHistory;
    let linkedTransactionId = expense.linkedTransactionId;
    // Linked record: delta already handled above — only sync / create /
    // remove in place, never re-apply.
    if (newWalletAffected && expense.linkedTransactionId) {
      setTransactions((prev) =>
        prev.map((t) =>
          t.id === expense.linkedTransactionId
            ? { ...t, title: `Group expense: ${newDescription} (${group.name})`, amount: total, date: newDate, accountId: newWalletId ?? t.accountId, includeInHistory: newIncludeInHistory, updatedAt: new Date().toISOString() }
            : t
        )
      );
    } else if (newWalletAffected && !expense.linkedTransactionId && newWallet) {
      const methodDetail = newWallet.paymentMethods?.[0] ?? defaultPaymentMethods(newWallet.name, newWallet.type)[0];
      const txId = uid('tx');
      const now = new Date().toISOString();
      appendTransactionRecord({
        id: txId,
        title: `Group expense: ${newDescription} (${group.name})`,
        amount: total,
        type: 'expense',
        mainCategory: 'OTHERS',
        category: `Group • ${group.name}`,
        date: newDate,
        paymentMethod: mapMethodToLegacy(methodDetail),
        paymentMethodDetail: methodDetail,
        accountId: newWallet.id,
        excludeFromTotals: true,
        walletDeltaApplied: true,
        includeInHistory: newIncludeInHistory,
        relatedId: group.id,
        notes: expense.notes,
        createdAt: now,
        updatedAt: now,
      });
      linkedTransactionId = txId;
    } else if (!newWalletAffected && expense.linkedTransactionId) {
      const linkedId = expense.linkedTransactionId;
      setTransactions((prev) => prev.filter((t) => t.id !== linkedId));
      linkedTransactionId = undefined;
    }
    setBorrowLendGroups((prev) =>
      prev.map((g) =>
        g.id === groupId
          ? {
              ...g,
              expenses: g.expenses.map((x) =>
                x.id === expenseId
                  ? {
                      ...x,
                      description: newDescription,
                      totalAmount: total,
                      payerPersonId: patch.payerPersonId ?? x.payerPersonId,
                      mode: patch.mode ?? x.mode,
                      splits,
                      date: newDate,
                      walletAffected: newWalletAffected,
                      walletId: newWalletId,
                      walletDelta: newWalletDelta,
                      linkedTransactionId,
                      includeInHistory: newIncludeInHistory,
                    }
                  : x
              ),
            }
          : g
      )
    );
    return { ok: true, message: 'Expense updated.' };
  };

  const deleteGroupExpense = (groupId: string, expenseId: string) => {
    const group = borrowLendGroups.find((g) => g.id === groupId);
    const expense = group?.expenses.find((x) => x.id === expenseId);
    if (!group || !expense) return;
    if (expense.walletDelta && expense.walletId) {
      applyDeltas([{ accountId: expense.walletId, signedAmount: -expense.walletDelta }]);
    }
    if (expense.linkedTransactionId) {
      setTransactions((prev) => prev.filter((t) => t.id !== expense.linkedTransactionId));
    }
    setBorrowLendGroups((prev) =>
      prev.map((g) => (g.id === groupId ? { ...g, expenses: g.expenses.filter((x) => x.id !== expenseId) } : g))
    );
  };

  const updateProfile = (updated: Partial<UserProfile>) => {
    // Defence in depth: a PIN (plain or hashed) can never be set through
    // the generic profile updater. Use setPin()/clearPin() instead, which
    // hash with the device salt and update the saved account too.
    const { pinCode: _pin, pinHash: _hash, ...safe } = updated as unknown as Record<string, unknown>;
    setUserProfile((prev) => ({ ...prev, ...(safe as Partial<UserProfile>) }));
  };

  const exportBackup = () => repo.exportBackup();

  /**
   * BUGFIX: the old import restored only 5 of the 9 stores — hostel entries,
   * memories and saved accounts were silently dropped — and returned a bare
   * boolean, so the UI could not say why a restore failed.
   *
   * The caller must download a pre-restore backup BEFORE calling this
   * (Settings does). Validation happens inside the storage engine
   * (validate-then-write); nothing is written for an invalid file.
   */
  const importBackup = (
    jsonStr: string,
    opts?: { preserveLocalSecrets?: boolean }
  ) => {
    const preserveLocalSecrets = opts?.preserveLocalSecrets !== false;
    const result = repo.importBackup(jsonStr, { preserveLocalSecrets });
    if (result.ok) {
      if (!preserveLocalSecrets) {
        // Forgot-PIN restore: the old PIN/salt must not survive.
        clearStoredSalt();
        repo.savePinSalt(null);
        resetPinFailures();
        setPinLock(getPinLockState());
        setPinNeedsReset(false);
      }
      repo.getInitialData().then((data) => {
        setTransactions(data.transactions);
        setBudgets(data.budgets);
        setGoals(data.goals);
        setBorrowLendPersons(data.borrowLendPersons ?? []);
        setBorrowLendGroups(data.borrowLendGroups ?? []);
        setCategories(data.categories && data.categories.length > 0 ? data.categories : seedCategories());
        setFixedObligations(data.fixedObligations ?? []);
        setMemories(data.memories ?? []);
        setSavedAccounts(data.savedAccounts ?? []);
        setAccounts(data.financialAccounts ?? []);
        setTrackedItems(data.trackedItems ?? []);
        setUserProfile(data.userProfile);
        if (!preserveLocalSecrets) setIsUnlocked(true);
      });
    }
    return result;
  };

  // AI Service Integrations (P3) & Local Offline Rule-Engine.
  // Direct device calls to the SELECTED provider (Gemini / Groq /
  // OpenAI / Custom) are primary; the server /api/ai/* path is only a
  // fallback when a server is actually reachable (probed first), and
  // the offline engine — built from real local numbers only — is the
  // final fallback. No dummy answers anywhere.
  const offlineInsightInput = (): OfflineInsightInput => {
    // Real top spending category, computed from recorded expenses
    // (the old code named budgets[0] as the "highest" category, which
    // was fabricated whenever budgets existed in a different order).
    const expenseByCategory = new Map<string, number>();
    for (const t of transactions) {
      if (t.type !== 'expense' || t.excludeFromTotals) continue;
      expenseByCategory.set(t.mainCategory, (expenseByCategory.get(t.mainCategory) ?? 0) + t.amount);
    }
    let topCategory: string | null = null;
    let topCategoryAmount = 0;
    for (const [cat, amt] of expenseByCategory) {
      if (amt > topCategoryAmount) {
        topCategory = cat;
        topCategoryAmount = amt;
      }
    }
    return {
      currencySymbol: userProfile.currencySymbol,
      healthScore: financialHealthScore,
      netWorth,
      totalIncome,
      totalExpense,
      totalLent,
      totalBorrowed,
      totalFixedObligationsAmount,
      paidFixedObligationsAmount,
      unpaidBillCount: fixedObligations.filter((o) => !o.isPaid).length,
      transactionCount: transactions.length,
      topCategory,
      topCategoryAmount,
      budgetOverCount: budgets.filter((b) => b.spentAmount > b.limitAmount).length,
      goalCount: goals.length,
    };
  };

  const offlineInsight = () => buildOfflineInsight(offlineInsightInput());

  /** Probe whether a self-hosted server actually answers (P0 token rules
   *  apply server-side). In the APK there is no server, so this fails
   *  fast and the caller goes straight to the offline engine instead of
   *  hanging on a dead /api/ai/* endpoint. */
  const serverAvailable = async (): Promise<boolean> => {
    try {
      const res = await fetchWithTimeout('/api/health', { method: 'GET' }, 5000);
      return res.ok;
    } catch {
      return false;
    }
  };

  const requestAiAnalysis = async () => {
    setIsAiThinking(true);
    try {
      const config = resolveAiConfig(userProfile);

      if (aiConfigUsable(config)) {
        const prompt = `Analyze this person's personal finances and return ONLY JSON matching this structure (no markdown fences):
{
  "healthScore": number (0 to 100),
  "summary": string,
  "highlights": string[],
  "suggestions": string[],
  "spendingHabitRisk": "low" | "medium" | "high",
  "predictedNextMonthExpense": number
}

Current balance: ${userProfile.currencySymbol}${netWorth}
Monthly income: ${userProfile.currencySymbol}${totalIncome}
Monthly expenses: ${userProfile.currencySymbol}${totalExpense}
Money lent out (to receive): ${userProfile.currencySymbol}${totalLent}
Money borrowed (to pay): ${userProfile.currencySymbol}${totalBorrowed}
Fixed monthly bills: ${userProfile.currencySymbol}${totalFixedObligationsAmount} total, ${userProfile.currencySymbol}${paidFixedObligationsAmount} already paid
Recent transactions (up to 30): ${JSON.stringify(transactions.slice(0, 30).map((t) => ({ title: t.title, amount: t.amount, type: t.type, category: t.mainCategory, date: t.date })))}
Active budgets: ${JSON.stringify(budgets.map((b) => ({ category: b.category, limit: b.limitAmount, spent: b.spentAmount })))}`;

        try {
          const text = await callAiProvider(
            config,
            'You are My Paisa, an expert personal finance analyst. Respond with strict JSON only, no prose outside the JSON object.',
            prompt,
            { json: true }
          );
          const parsed = JSON.parse(text) as AiInsight;
          setAiInsight({ ...parsed, source: 'live' });
          return;
        } catch (providerError) {
          // Fall through to the server fallback (only when a server is
          // reachable), then to the offline engine. The failure is
          // reported in the offline summary's wording via the chat path;
          // the insight panel itself stays clearly labelled offline.
          console.info('[My Paisa] AI provider failed; trying server/offline fallback.', providerError);
          if (await serverAvailable()) {
            const res = await fetchWithTimeout('/api/ai/analyze', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ transactions, budgets, fixedObligations, borrowLend }),
            });
            if (res.ok) {
              const data = await res.json();
              if (data.analysis) {
                setAiInsight({ ...(data.analysis as AiInsight), source: 'live' });
                return;
              }
            }
          }
          setAiInsight(offlineInsight());
          return;
        }
      }

      // Offline-only, or no key/model configured: answer immediately
      // from on-device records. Never probe a server that is not there.
      setAiInsight(offlineInsight());
    } catch (e) {
      console.info('[My Paisa] AI analysis unavailable; using on-device engine.', e);
      setAiInsight(offlineInsight());
    } finally {
      setIsAiThinking(false);
    }
  };

  // Local Offline Financial Bot Helper function
  const processOfflineQuery = (text: string): string | null => {
    const lower = text.toLowerCase();

    if (lower.includes('balance') || lower.includes('net worth') || lower.includes('money i have')) {
      return `📊 **Offline Quick Stat**: Your current net balance is **${userProfile.currencySymbol}${netWorth.toLocaleString(
        undefined,
        { minimumFractionDigits: 2 }
      )}**.\n\n- Monthly Income: ${userProfile.currencySymbol}${totalIncome.toLocaleString()}\n- Monthly Spending: ${
        userProfile.currencySymbol
      }${totalExpense.toLocaleString()}\n- Outstanding Debt Net: ${userProfile.currencySymbol}${borrowLendNet.toLocaleString()}`;
    }

    if (lower.includes('income') || lower.includes('earned') || lower.includes('salary')) {
      return `💰 **Offline Income Stat**: You have recorded **${userProfile.currencySymbol}${totalIncome.toLocaleString(
        undefined,
        { minimumFractionDigits: 2 }
      )}** in total income this period across ${transactions.filter((t) => t.type === 'income').length} entries.`;
    }

    if (lower.includes('expense') || lower.includes('spending') || lower.includes('spent')) {
      // Real top category from recorded expenses — the old code named
      // budgets[0] as the "highest" category, which was fabricated
      // whenever budgets were in a different order (or empty, when it
      // fell back to a hardcoded 'Food & Living').
      const top = offlineInsightInput();
      const topLine = top.topCategory
        ? `\n\nYour largest spending category is **${top.topCategory}** (${userProfile.currencySymbol}${top.topCategoryAmount.toLocaleString()}).`
        : '';
      return `💸 **Offline Expense Stat**: You have spent **${userProfile.currencySymbol}${totalExpense.toLocaleString(
        undefined,
        { minimumFractionDigits: 2 }
      )}** this period.${topLine}`;
    }

    if (lower.includes('rent') || lower.includes('bill') || lower.includes('obligation') || lower.includes('fixed')) {
      const unpaid = fixedObligations.filter((o) => !o.isPaid);
      return `📑 **Fixed Bills Overview**:\n- Total Monthly Bills: **${
        userProfile.currencySymbol
      }${totalFixedObligationsAmount.toLocaleString()}**\n- Paid So Far: **${
        userProfile.currencySymbol
      }${paidFixedObligationsAmount.toLocaleString()}**\n- Pending Unpaid Bills: **${
        unpaid.length
      }** (${unpaid.map((u) => u.title).join(', ') || 'None'})`;
    }

    if (lower.includes('borrow') || lower.includes('lend') || lower.includes('debt') || lower.includes('owe')) {
      return `🤝 **Borrow & Lend Overview**:\n- Total Lent (Money owed to you): **${
        userProfile.currencySymbol
      }${totalLent.toLocaleString()}**\n- Total Borrowed (Money you owe): **${
        userProfile.currencySymbol
      }${totalBorrowed.toLocaleString()}**\n- Net Debt Balance: **${
        userProfile.currencySymbol
      }${borrowLendNet.toLocaleString()}**`;
    }

    if (lower.includes('score') || lower.includes('health') || lower.includes('audit')) {
      // The verdict follows the score — the old code called every score
      // "stable", including a failing one.
      const verdict =
        financialHealthScore > 70
          ? 'Your finances are in good shape on the measures this score uses.'
          : financialHealthScore > 50
            ? 'Your finances are mixed — spending is close to income or bills are pending.'
            : 'Your finances are under strain on the measures this score uses — spending is high against income or bills are unpaid.';
      return `🛡️ **Financial Health Score**: **${financialHealthScore}/100**\n\n${verdict} Keep spending below your income threshold and ensure monthly bills are completed on time.`;
    }

    if (lower.includes('goal') || lower.includes('saving')) {
      if (goals.length === 0) {
        return `🎯 **Savings Goals Summary**:\nYou have no savings goals yet. Create one from the Goals tab to start tracking.`;
      }
      return `🎯 **Savings Goals Summary**:\nYou have **${goals.length} active savings goals**.\n${goals
        .map(
          (g) =>
            `• ${g.title}: ${userProfile.currencySymbol}${g.currentAmount.toLocaleString()} / ${
              userProfile.currencySymbol
            }${g.targetAmount.toLocaleString()}${
              g.targetAmount > 0 ? ` (${Math.round((g.currentAmount / g.targetAmount) * 100)}%)` : ' (no target set)'
            }`
        )
        .join('\n')}`;
    }

    return null;
  };

  const sendAiChatMessage = async (messageText: string) => {
    if (!messageText.trim()) return;

    const userMsg: ChatMessage = {
      id: uid('user'),
      sender: 'user',
      text: messageText,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    };

    setAiChatMessages((prev) => [...prev, userMsg]);
    setIsAiThinking(true);

    // First check if user query can be fulfilled offline instantly
    const offlineReply = processOfflineQuery(messageText);

    if (offlineReply && !navigator.onLine) {
      setTimeout(() => {
        setAiChatMessages((prev) => [
          ...prev,
          {
            id: uid('ai-off'),
            sender: 'assistant',
            text: `Offline — from your on-device records.\n\n${offlineReply}`,
            timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
            isOfflineResponse: true,
          },
        ]);
        setIsAiThinking(false);
      }, 300);
      return;
    }

    /** Generic on-device answer for questions the rule engine cannot match — real figures only, clearly labelled. */
    const genericOfflineReply = (): string => {
      if (transactions.length === 0) {
        return '**Offline — from your on-device records.**\n\nNo transactions have been recorded yet, so I cannot answer from your records. Add a transaction first, or set up an AI provider in Settings for open-ended questions.';
      }
      return `**Offline — from your on-device records.**\n\n- Current Balance: **${userProfile.currencySymbol}${netWorth.toLocaleString()}**\n- Monthly Income: **${userProfile.currencySymbol}${totalIncome.toLocaleString()}**\n- Monthly Expenses: **${userProfile.currencySymbol}${totalExpense.toLocaleString()}**\n- Financial Score: **${financialHealthScore}/100**\n\nThese figures come straight from your device. For open-ended questions, set up an AI provider in Settings (Gemini, Groq, OpenAI or Custom).`;
    };

    try {
      const config = resolveAiConfig(userProfile);

      if (aiConfigUsable(config)) {
        // Direct device call to the SELECTED provider — real-time, no
        // server, works inside the APK within the provider's free quota.
        const userContext = {
          balance: netWorth,
          currentAccountsBalance: totalAccountsBalance,
          accounts: accounts.map((a) => ({ name: a.name, type: a.type, balance: a.balance })),
          monthlyIncome: totalIncome,
          monthlyExpenses: totalExpense,
          fixedBillsTotal: totalFixedObligationsAmount,
          fixedBillsPaid: paidFixedObligationsAmount,
          unpaidFixedBills: fixedObligations.filter((o) => !o.isPaid).map((o) => ({ title: o.title, amount: o.amount, dueDay: o.dueDateDay })),
          budgetCount: budgets.length,
          goalCount: goals.length,
          borrowLendNet,
          totalLent,
          totalBorrowed,
          healthScore: financialHealthScore,
        };

        const systemInstruction = `You are My Paisa, an expert AI Personal Financial Assistant developed by SIHFZ.
You answer the user's question directly, using their real financial context below. Be specific with numbers, not generic advice.
User's Financial Context (currency: ${userProfile.currencySymbol}):
${JSON.stringify(userContext, null, 2)}

Rules:
1. Answer the actual question asked, referencing the real numbers above.
2. Be concise, professional, and encouraging.
3. Format with light Markdown (bullet points, bold) where it helps readability.
4. If the numbers suggest a risk (spending near/over income, big unpaid bills, heavy debt), say so plainly.`;

        const conversation = [...aiChatMessages, userMsg]
          .map((m) => `${m.sender === 'user' ? 'User' : 'Assistant'}: ${m.text}`)
          .join('\n');

        try {
          const text = await callAiProvider(config, systemInstruction, conversation);
          const aiMsg: ChatMessage = {
            id: uid('ai'),
            sender: 'assistant',
            text,
            timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          };
          setAiChatMessages((prev) => [...prev, aiMsg]);
          setIsAiThinking(false);
          return;
        } catch (providerError) {
          // Provider failed: try the self-hosted server ONLY when one is
          // actually reachable (health probe), then fall to offline.
          // The classified error is surfaced in the offline reply so the
          // user knows whether it was the key, the quota, or the network.
          console.info('[My Paisa] AI provider failed; trying server/offline fallback.', providerError);
          const classified = classifyAiError(providerError);
          if (await serverAvailable()) {
            try {
              const res = await fetchWithTimeout('/api/ai/chat', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  messages: [...aiChatMessages, userMsg].map((m) => ({
                    role: m.sender === 'user' ? 'user' : 'model',
                    content: m.text,
                  })),
                  // P0: the server accepts NUMBERS ONLY in userContext (it builds
                  // its system instruction from numeric fields server-side).
                  // Account names and bill titles never leave the device here;
                  // the direct-provider path above is the only one that sees them.
                  userContext: {
                    balance: netWorth,
                    currentAccountsBalance: totalAccountsBalance,
                    monthlyIncome: totalIncome,
                    monthlyExpenses: totalExpense,
                    fixedBillsTotal: totalFixedObligationsAmount,
                    fixedBillsPaid: paidFixedObligationsAmount,
                    unpaidFixedBillsCount: fixedObligations.filter((o) => !o.isPaid).length,
                    budgetCount: budgets.length,
                    goalCount: goals.length,
                    borrowLendNet,
                    totalLent,
                    totalBorrowed,
                    healthScore: financialHealthScore,
                  },
                }),
              });
              if (res.ok) {
                const data = await res.json();
                if (typeof data.reply === 'string' && data.reply.trim()) {
                  const aiMsg: ChatMessage = {
                    id: uid('ai'),
                    sender: 'assistant',
                    text: data.reply,
                    timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
                  };
                  setAiChatMessages((prev) => [...prev, aiMsg]);
                  setIsAiThinking(false);
                  return;
                }
              }
            } catch {
              /* server fallback failed — offline engine below */
            }
          }
          const fallbackText = `_${classified.message}_\n\n${offlineReply ?? genericOfflineReply()}`;
          const errorMsg: ChatMessage = {
            id: uid('err'),
            sender: 'assistant',
            text: fallbackText,
            timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
            isOfflineResponse: true,
          };
          setAiChatMessages((prev) => [...prev, errorMsg]);
          return;
        }
      }

      // Offline-only, or no key/model configured: answer immediately
      // from on-device records. Never probe a server that is not there,
      // and never pretend a live answer is coming.
      const offlineMsg: ChatMessage = {
        id: uid('ai-off'),
        sender: 'assistant',
        text: offlineReply ?? genericOfflineReply(),
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        isOfflineResponse: true,
      };
      setAiChatMessages((prev) => [...prev, offlineMsg]);
    } catch (e) {
      console.info('[My Paisa] AI unavailable; using on-device engine.', e);
      const errorMsg: ChatMessage = {
        id: uid('err'),
        sender: 'assistant',
        text: offlineReply ?? genericOfflineReply(),
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        isOfflineResponse: true,
      };
      setAiChatMessages((prev) => [...prev, errorMsg]);
    } finally {
      setIsAiThinking(false);
    }
  };

  return (
    <FinancialContext.Provider
      value={{
        transactions,
        pendingTransactions,
        budgets,
        goals,
        borrowLend,
        fixedObligations,
        memories,
        savedAccounts,
        accounts,
        trackedItems,
        userProfile,
        activeTab,
        isDark,
        isLoading,
        storageBackend,
        storageDurable,
        isUnlocked,
        unlockApp,
        lockApp,
        setPin,
        clearPin,
        eraseAllData,
        pinLock,
        pinNeedsReset,
        isAuthModalOpen,
        setIsAuthModalOpen,
        isQuickAddModalOpen,
        setIsQuickAddModalOpen,
        isPendingReviewOpen,
        setIsPendingReviewOpen,
        isMobileMenuOpen,
        setIsMobileMenuOpen,
        totalIncome,
        totalExpense,
        netWorth,
        totalLent,
        totalBorrowed,
        borrowLendNet,
        financialHealthScore,
        lastMonthHealthScore,
        aiScoreDiff,
        totalFixedObligationsAmount,
        paidFixedObligationsAmount,
        totalAccountsBalance,
        dashboardNet,
        needsAccountSetup,
        borrowLendPersons,
        borrowLendGroups,
        categories,
        categoryMainNames: mainNames(categories),
        subCategoriesFor: (main: string) => subNames(categories, main),
        monthlyIncome,
        monthlyExpense,
        monthlyNet,
        resetToCleanData,
        loadDemoData,
        flushNow,
        setActiveTab: navigateTo,
        goBack,
        canGoBack,
        navDepth: navStack.length,
        consumePendingScroll,
        addTransaction,
        addQuickPendingTransaction,
        approvePendingTransaction,
        rejectPendingTransaction,
        deleteTransaction,
        updateTransaction,
        signUpAccount,
        signInAccount,
        accountRequiresPin,
        signOutAccount,
        addAccount,
        renameAccount,
        updateAccount,
        setAccountBalance,
        deleteAccount,
        transferFunds,
        completeAccountSetup,
        skipAccountSetup,
        addMemory,
        updateMemory,
        deleteMemory,
        addTrackedItem,
        restockItem,
        consumeItem,
        deleteTrackedItem,
        updateTrackedItem,
        deleteItemLog,
        saveCustomCategory,
        saveCategoryDefinition,
        renameCategory,
        deleteCategory,
        countCategoryUsage,
        addFixedObligation,
        updateFixedObligation,
        toggleFixedObligationPaid,
        deleteFixedObligation,
        setBudget,
        deleteBudget,
        addGoal,
        updateGoal,
        contributeToGoal,
        withdrawFromGoal,
        deleteGoal,
        deleteGoalContribution,
        addBorrowLendItem,
        recordRepayment,
        addBorrowLendEntry,
        waiveOffAmount,
        deleteBorrowLendItem,
        addPersonEntry,
        updatePersonEntry,
        deletePersonEntry,
        deleteBorrowLendPerson,
        updateBorrowLendPerson,
        personNetOf,
        createGroup,
        renameGroup,
        deleteGroup,
        addGroupMember,
        removeGroupMember,
        addGroupExpense,
        updateGroupExpense,
        deleteGroupExpense,
        updateProfile,
        exportBackup,
        importBackup,
        aiInsight,
        aiChatMessages,
        isAiThinking,
        requestAiAnalysis,
        sendAiChatMessage,
      }}
    >
      {children}
    </FinancialContext.Provider>
  );
};

export const useFinancials = () => {
  const context = useContext(FinancialContext);
  if (!context) {
    throw new Error('useFinancials must be used within a FinancialProvider');
  }
  return context;
};
