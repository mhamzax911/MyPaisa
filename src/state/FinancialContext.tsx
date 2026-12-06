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
  GroupPayment,
  GroupSettlement,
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
  applySettlementsToBalances,
  capRepayment,
  defaultPaymentMethods,
  entryDelta,
  groupMemberBalances,
  isSettled,
  mapMethodToLegacy,
  moneyEqual,
  normalizeGroupName,
  normalizePaymentMethods,
  normalizePersonName,
  optimalSettlement,
  paidResidualWarning,
  personNet,
  replaySignedDeltas,
  round2,
  validateGroupSplits,
  validateTransfer,
} from '../lib/money';
import { normalizeGroups, isGroupArchived } from '../lib/groups';
import { buildGroupPayment, buildNextMonthGroup, groupPendingBalances, suggestNewMonthName } from '../lib/groupLedger';
import {
  aggregatePersonRecords,
  createOrSelectPerson,
  mergeDuplicatePersons,
  mergePersonInto as mergePersonIntoLib,
  removePersonPreservingRecords as removePersonPreservingRecordsLib,
  repointPersonIds,
  resolvePersonName,
  type PersonAggregate,
} from '../lib/persons';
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
  parseAiInsightJson,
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
  /** 'ai' is accepted as an alias for 'ai_assistant' (P0-4: the Dashboard button used 'ai'). */
  setActiveTab: (tab: string) => void;
  /** Person id a view asked to open (TransactionsView → person detail). PersonsView consumes it (v4.5: every entry point lands on the same enriched detail). */
  requestedPersonId: string | null;
  openPersonDetail: (personId: string) => void;
  clearRequestedPerson: () => void;
  /** Group id a view asked to open (person detail → Groups page). GroupsView consumes it. v4.4: group detail moved out of BorrowLendView, so group deep links land on the Groups tab. */
  requestedGroupId: string | null;
  openGroupDetail: (groupId: string) => void;
  clearRequestedGroup: () => void;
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
  /** Returns ok:false with a message when blocked (e.g. insufficient funds) — callers must not close the form on failure. */
  addTransaction: (tx: Omit<Transaction, 'id' | 'createdAt' | 'updatedAt'>) => { ok: boolean; message: string };
  addQuickPendingTransaction: (
    title: string,
    amount: number,
    type: 'income' | 'expense',
    category?: MainCategory | string,
    notes?: string,
    opts?: { accountId?: string; paymentMethodDetail?: string; includeInHistory?: boolean; affectsWallet?: boolean; personId?: string }
  ) => void;
  /** False when approval was blocked (e.g. insufficient funds) — the record stays pending. */
  approvePendingTransaction: (id: string, updatedFields?: Partial<Transaction>) => boolean;
  rejectPendingTransaction: (id: string) => void;
  deleteTransaction: (id: string) => void;
  /** Returns ok:false with a message when the edit was blocked (e.g. insufficient funds) — the record is left unchanged. */
  updateTransaction: (tx: Transaction) => { ok: boolean; message: string };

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
  /** Mark a bill paid AND record the payment as an expense + wallet move (P1-16). The bare toggle stays a reminder-only action and says so in the UI. */
  recordFixedObligationPayment: (id: string, opts: { accountId?: string; date?: string; affectsWallet: boolean }) => { ok: boolean; message: string };
  deleteFixedObligation: (id: string) => void;

  // Actions - Budgets
  /** Period defaults to the existing budget's period on update, 'monthly' on create (P1-6). */
  setBudget: (category: MainCategory | string, limitAmount: number, alertThresholdPercent?: number, period?: Budget['period']) => void;
  deleteBudget: (id: string) => void;

  // Actions - Savings Goals
  addGoal: (goal: Omit<SavingsGoal, 'id'>, walletOpts?: { affectsWallet?: boolean; accountId?: string; notes?: string }) => { ok: boolean; message: string };
  /** Returns a warning when the new target is below the amount already saved (P1-11). */
  updateGoal: (goal: SavingsGoal) => { ok: boolean; message: string; warning?: string };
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
  /** Deleting a goal never silently loses wallet money: wallet-affected contributions are reversed and a compensating history record is written (P1-11). */
  deleteGoal: (id: string, opts?: { returnToAccountId?: string }) => { ok: boolean; message: string; returned: number };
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
  /** Deleting a person with a non-zero group balance is blocked; with a zero balance, group membership is cleaned (no permanent "Removed member" ghosts) and splits can be re-linked to another person (D9). */
  deleteBorrowLendPerson: (personId: string, opts?: { relinkToPersonId?: string }) => { ok: boolean; message: string };
  /** Registry: find by normalised name or create (duplicate-name guard selects the existing person). Used by every "Add New Person" picker. */
  ensurePerson: (name: string, phone?: string) => { personId: string; created: boolean };
  /** Merge any duplicate-named persons now (also runs automatically on load/import). */
  mergeDuplicatePersonsNow: () => number;
  /** All records for one person across every module (person detail view + export + AI summary). */
  personAggregateFor: (personId: string) => PersonAggregate | null;
  updateBorrowLendPerson: (personId: string, patch: { name?: string; phone?: string; notes?: string }) => { ok: boolean; message: string };
  /**
   * v4.5 Persons page rename: a free name renames in place; a name
   * that already belongs to another person does NOT rename and does
   * NOT create a duplicate — it returns action 'merge-needed' so the
   * UI can offer merging into the existing person instead.
   */
  renamePersonWithMerge: (personId: string, name: string) => { ok: boolean; message: string; action: 'renamed' | 'merge-needed'; existingPersonId?: string; existingName?: string };
  /** Merge one person into another (entries joined, references re-pointed, source removed). No record is dropped. */
  mergePersonInto: (sourceId: string, targetId: string) => { ok: boolean; message: string };
  /**
   * v4.5 Persons page delete (preserving delete): with records, the
   * registry entry is removed and records stay as "Removed member"
   * with totals unchanged; without records, removed fully. Never
   * deletes transactions/group records and never reverses wallet
   * moves. (Borrow & Lend's own delete keeps its separate,
   * history-deleting behaviour.)
   */
  deletePersonPreservingRecords: (personId: string) => { ok: boolean; message: string; removed: 'full' | 'preserved' | 'not-found'; recordCount: number };
  personNetOf: (person: BorrowLendPerson) => number;

  // Actions - Borrow & Lend groups (P1)
  /** Requires ≥ 2 distinct members after normalisation/dedupe (D22); names are normalised (D20). Double-submit guarded. */
  createGroup: (name: string, memberNames?: string[]) => { ok: boolean; message: string; groupId?: string };
  renameGroup: (groupId: string, name: string) => { ok: boolean; message: string };
  deleteGroup: (groupId: string) => void;
  addGroupMember: (groupId: string, name: string, personIdArg?: string) => { ok: boolean; message: string; personId?: string };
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
  }) => { ok: boolean; message: string; expenseId?: string; warning?: string };
  updateGroupExpense: (
    groupId: string,
    expenseId: string,
    patch: { description?: string; totalAmount?: number; payerPersonId?: string; mode?: 'equal' | 'daily'; splits?: { personId: string; amount: number; paid: number }[]; date?: string; affectsWallet?: boolean; walletId?: string; includeInHistory?: boolean; notes?: string }
  ) => { ok: boolean; message: string; warning?: string };
  deleteGroupExpense: (groupId: string, expenseId: string) => void;
  /** Record a settlement payment (D11): wallet-neutral, history-visible, applied in balances, excluded from expense totals. Returns a warning when the payment exceeds the payer's balance. */
  recordGroupSettlement: (groupId: string, input: { fromPersonId: string; toPersonId: string; amount: number; date?: string; notes?: string; includeInHistory?: boolean }) => { ok: boolean; message: string; settlementId?: string };
  deleteGroupSettlement: (groupId: string, settlementId: string) => void;
  /** v4.3 pot payment: one member pays into the group pot (month-end / 15-day). Wallet-neutral, reduces only that member's pending; overpayment shows as credit. */
  recordGroupPayment: (groupId: string, input: { personId: string; amount: number; date?: string; method?: string; notes?: string; includeInHistory?: boolean }) => { ok: boolean; message: string; paymentId?: string };
  updateGroupPayment: (groupId: string, paymentId: string, patch: { personId?: string; amount?: number; date?: string; method?: string; notes?: string }) => { ok: boolean; message: string };
  deleteGroupPayment: (groupId: string, paymentId: string) => void;
  /** v4.3 month cycle: archive this group (read-only, totals frozen) and create a new group with the same members. `name`/`memberIds` may be edited by the caller; defaults are the suggested next-month name + current members. */
  closeGroupForNewMonth: (groupId: string, input?: { name?: string; memberIds?: string[] }) => { ok: boolean; message: string; newGroupId?: string; newName?: string };
  suggestNewMonthNameFor: (groupId: string) => string;
  /** Per-person balances for a group (ALL expenses + settlements + pot payments applied). Positive = pending/owes; negative = credit. */
  groupBalancesFor: (group: BorrowLendGroup) => { personId: string; balance: number }[];
  /** Payment-minimal who-pays-whom for a group, after recorded settlements are applied (D16). */
  groupSettlementsFor: (group: BorrowLendGroup) => { fromId: string; toId: string; amount: number }[];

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
  ) => Promise<{ ok: boolean; message: string; restored: number; counts?: { store: string; raw: number; valid: number; skipped: number; firstSkipReason: string | null }[] }>;

  // AI Assistant Integration
  aiInsight: AiInsight | null;
  /** Last live-provider failure, in plain words (P1-6): the insight panel shows this instead of a bare "offline" label when a provider was tried and failed. Null when the offline engine was chosen / no key is configured. */
  aiInsightError: string | null;
  aiChatMessages: ChatMessage[];
  isAiThinking: boolean;
  requestAiAnalysis: () => Promise<void>;
  sendAiChatMessage: (messageText: string) => Promise<void>;
  /** Person-aware AI summary (P2-13): real aggregates + that person's records as provider context; plain record summary + "no key configured" when no provider is usable. Never invents data. */
  requestPersonAiSummary: (personId: string) => Promise<{ ok: boolean; text: string; source: 'live' | 'offline' }>;
  /** Last auto-sync failure (visible in Settings), or null. Auto-sync failures are never silent (P2). */
  autoSyncError: string | null;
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
      // P0-4: 'ai' is an alias for the AI Assistant tab — callers that
      // set 'ai' (e.g. the Dashboard button) must land on the assistant.
      if (tab === 'ai') tab = 'ai_assistant';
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
    if (!popped) {
      // P2: a Back press with an empty stack but a non-dashboard tab
      // (e.g. after a deep link) must still land somewhere useful
      // instead of doing nothing while a Back button is shown.
      if (activeTab !== 'dashboard') {
        setNavStack(['dashboard']);
        return true;
      }
      return false;
    }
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

  // Person detail requested from another view (TransactionsView filter row).
  const [requestedPersonId, setRequestedPersonId] = useState<string | null>(null);
  const openPersonDetail = useCallback((personId: string) => {
    setRequestedPersonId(personId);
    navigateTo('persons');
  }, [navigateTo]);
  const clearRequestedPerson = useCallback(() => setRequestedPersonId(null), []);
  // Group detail requested from another view (person detail → Groups page, v4.4).
  const [requestedGroupId, setRequestedGroupId] = useState<string | null>(null);
  const openGroupDetail = useCallback((groupId: string) => {
    setRequestedGroupId(groupId);
    navigateTo('groups');
  }, [navigateTo]);
  const clearRequestedGroup = useCallback(() => setRequestedGroupId(null), []);

  // AI State
  const [aiInsight, setAiInsight] = useState<AiInsight | null>(null);
  const [aiInsightError, setAiInsightError] = useState<string | null>(null);
  const [autoSyncError, setAutoSyncError] = useState<string | null>(null);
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
        // P0-1: stored person entries may carry pre-v4.2 walletDelta
        // values computed with the inverted sign (lending increased
        // the wallet). Recompute them from the entry deltas so every
        // stored delta matches deltaForTransaction — stored balances
        // are never rewritten here, only the replayed deltas.
        const healedPersons = (data.borrowLendPersons ?? []).map((person) => ({
          ...person,
          entries: replaySignedDeltas(person.entries),
        }));
        const { persons: mergedPersons, repoint } = mergeDuplicatePersons(healedPersons);
        const healedGroups0 = normalizeGroups(data.borrowLendGroups ?? []);
        const repointed = repointPersonIds(healedGroups0, data.transactions, repoint);
        setBorrowLendPersons(mergedPersons);
        setBorrowLendGroups(repointed.groups);
        setTransactions(repointed.transactions);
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
          // P0-3(i): check remote FIRST and never silently overwrite
          // remote changes; the in-flight lock stops manual + auto
          // sync racing. Failures surface in Settings (autoSyncError)
          // instead of failing silently.
          await mod.withSyncLock(async () => {
            const remote = await mod.downloadSnapshot(profile);
            const json = await repo.exportBackup();
            const dirty = mod.isLocalDirty(json);
            const action = mod.decideSyncAction({
              hasRemote: !!remote.remote,
              remoteUpdatedAtMs: remote.remote ? new Date(remote.remote.updatedAt).getTime() : 0,
              lastSyncAtMs: profile.lastSupabaseSyncAt ? new Date(profile.lastSupabaseSyncAt).getTime() : null,
              localDirty: dirty,
            });
            if (action === 'upload') {
              const result = await mod.uploadSnapshot(profile, json);
              if (result.ok) {
                setAutoSyncError(null);
                setUserProfile((prev) => ({ ...prev, lastSupabaseSyncAt: new Date().toISOString() }));
              } else {
                setAutoSyncError(result.message);
              }
            } else if (action === 'download' || action === 'conflict') {
              setAutoSyncError('Newer data is on the server. Open Settings → Sync now to review it — auto-sync never overwrites remote changes.');
            }
          });
        } catch (e) {
          setAutoSyncError(e instanceof Error ? e.message : 'Auto-sync failed.');
        }
      })();
    }, 30000);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [transactions, budgets, goals, borrowLendPersons, borrowLendGroups, fixedObligations, memories, trackedItems, accounts, categories, userProfile]);

  // P1-4: push the runtime Google OAuth client id into googleSync
  // whenever the profile loads/changes (Settings stores it on-device).
  useEffect(() => {
    if (!hydratedRef.current) return;
    void import('../lib/googleSync').then((mod) => {
      mod.setGoogleClientId(userProfile.googleClientId);
    });
  }, [userProfile.googleClientId, userProfile.googleEmail]);

  // P1-3: Supabase auth listener — sign-out/expiry on another tab or a
  // refreshed session updates the UI without a reload.
  useEffect(() => {
    if (!hydratedRef.current) return;
    let unsubscribe: (() => void) | undefined;
    let cancelled = false;
    void import('../lib/supabaseSync').then(async (mod) => {
      const unsub = await mod.subscribeSupabaseAuth(userProfile, () => setAutoSyncError(null));
      if (cancelled) unsub();
      else unsubscribe = unsub;
    });
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userProfile.supabaseUrl, userProfile.supabaseAnonKey]);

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

  /** P1-1: would these signed moves overdraw any wallet? Returns the user-facing message, or null. */
  const insufficientFundsMessage = (deltas: { accountId: string; signedAmount: number }[]): string | null => {
    for (const d of deltas) {
      if (d.signedAmount >= 0) continue;
      const wallet = walletOf(d.accountId);
      if (wallet && -d.signedAmount - wallet.balance > MONEY_EPSILON) {
        return `Insufficient funds in ${wallet.name}: available ${round2(wallet.balance).toLocaleString()}.`;
      }
    }
    return null;
  };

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
    // Ledger-only records (affectsWallet explicitly off) move no money.
    if (tx.affectsWallet === false) return [];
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
  const addTransaction = (txData: Omit<Transaction, 'id' | 'createdAt' | 'updatedAt'>): { ok: boolean; message: string } => {
    const amount = round2(txData.amount);
    if (!Number.isFinite(amount) || amount <= 0) return { ok: false, message: 'Enter an amount greater than zero.' };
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
        // P1-1: plain expense add is guarded like every sibling path.
        const blocked = insufficientFundsMessage(deltas);
        if (blocked) return { ok: false, message: blocked };
        if (deltas.length > 0) {
          applyDeltas(deltas);
          newTx.walletDeltaApplied = true;
        }
      }
    }
    appendTransactionRecord(newTx);
    return { ok: true, message: 'Record added.' };
  };

  const addQuickPendingTransaction = (
    title: string,
    amount: number,
    type: 'income' | 'expense',
    category?: MainCategory | string,
    notes?: string,
    opts?: { accountId?: string; paymentMethodDetail?: string; includeInHistory?: boolean; affectsWallet?: boolean; personId?: string }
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
      includeInHistory: opts?.includeInHistory,
      affectsWallet: opts?.affectsWallet,
      personId: opts?.personId,
      walletDeltaApplied: false,
      isPending: true,
      pendingNote: notes || 'Quick capture entry pending review & verification',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    setTransactions((prev) => [newTx, ...prev]);
  };

  const approvePendingTransaction = (id: string, updatedFields?: Partial<Transaction>): boolean => {
    const base = transactions.find((t) => t.id === id);
    // P1 fix: a record that is no longer pending must never apply its
    // delta again (the known approve-pending double-apply bug). The
    // op-key also guards a rapid double-tap before state settles.
    if (!base || !base.isPending) return false;
    const opKey = `approve:${id}`;
    if (appliedOpsRef.current.has(opKey)) return false;
    const merged: Transaction = { ...base, ...updatedFields, isPending: false };
    const deltas = deltaForTransaction(merged, 1);
    // P1-1: approval is guarded — a blocked approval leaves the record
    // pending (the caller shows the message) instead of overdrawing.
    if (insufficientFundsMessage(deltas)) return false;
    appliedOpsRef.current.add(opKey);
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
    return true;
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
          // P1-3/P1-5: survivors are replayed in DATE order through the
          // single replay helper, recomputing signed + wallet deltas.
          const remaining = p.entries.filter((e) => e.id !== tx.linkedEntryId);
          return { ...p, entries: replaySignedDeltas(remaining) };
        })
      );
    }
    if (tx.relatedId) {
      // P1-2: ANY group-linked record (expense history records are
      // type 'expense' with relatedId = group id) clears the group link
      // and wallet fields — previously only 'transfer' did, so deleting
      // a group-expense history record left a stale link that could
      // reverse the wallet move a second time on expense delete.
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

  const updateTransaction = (updatedTx: Transaction): { ok: boolean; message: string } => {
    const oldTx = transactions.find((t) => t.id === updatedTx.id);
    if (!oldTx) return { ok: false, message: 'Record not found.' };
    const next: Transaction = { ...updatedTx, amount: round2(updatedTx.amount) };
    if (!Number.isFinite(next.amount) || next.amount <= 0) return { ok: false, message: 'Enter an amount greater than zero.' };
    const opKey = `update-tx:${next.id}:${JSON.stringify(next)}`;
    if (appliedOpsRef.current.has(opKey)) return { ok: false, message: 'This edit is already being saved.' };
    appliedOpsRef.current.add(opKey);
    // Transfer edits must not overdraw: the reversal of the old transfer
    // returns its amount to the source first.
    if (next.type === 'transfer' && next.fromAccountId) {
      const source = accounts.find((a) => a.id === next.fromAccountId);
      const returned = oldTx.type === 'transfer' && oldTx.fromAccountId === next.fromAccountId ? oldTx.amount : 0;
      if (source && next.amount - (source.balance + returned) > MONEY_EPSILON) return { ok: false, message: `Insufficient funds in ${source.name}: available ${round2(source.balance + returned).toLocaleString()}.` };
    }
    // P1-1: non-transfer edits are guarded on the NET move (old reversal
    // returns money first, so check the net delta against the balance).
    if (next.type !== 'transfer' && !next.isPending && txDeltaWasApplied(oldTx)) {
      // Net per wallet: the old reversal returns money first, so the
      // guard must see the NET move (checking each delta alone would
      // block affordable edits whose old record was large).
      const netByWallet = new Map<string, number>();
      for (const d of [...deltaForTransaction(oldTx, -1), ...deltaForTransaction(next, 1)]) {
        netByWallet.set(d.accountId, round2((netByWallet.get(d.accountId) ?? 0) + d.signedAmount));
      }
      const blocked = insufficientFundsMessage([...netByWallet.entries()].map(([accountId, signedAmount]) => ({ accountId, signedAmount })));
      if (blocked) return { ok: false, message: blocked };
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
    // P1-2/D21: editing a group-expense history record syncs the
    // expense (total/date/notes/history flag) — the linked tx is the
    // record the user edited, the expense must follow it.
    if (next.relatedId && !next.linkedEntryId) {
      setBorrowLendGroups((prev) =>
        prev.map((g) =>
          g.id === next.relatedId
            ? {
                ...g,
                expenses: g.expenses.map((x) =>
                  x.linkedTransactionId === next.id
                    ? { ...x, totalAmount: next.amount, date: next.date, notes: next.notes, includeInHistory: next.includeInHistory, walletDelta: x.walletAffected ? -next.amount : 0 }
                    : x
                ),
              }
            : g
        )
      );
    }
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
    return { ok: true, message: 'Record updated.' };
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

  /**
   * P1-16: mark a bill paid AND record the payment (expense + wallet
   * move). The bare toggle stays a reminder-only action — the view
   * offers this explicitly, and its copy says the toggle alone does
   * not record a payment.
   */
  const recordFixedObligationPayment = (
    id: string,
    opts: { accountId?: string; date?: string; affectsWallet: boolean }
  ): { ok: boolean; message: string } => {
    const obl = fixedObligations.find((o) => o.id === id);
    if (!obl) return { ok: false, message: 'Bill not found.' };
    const amount = round2(obl.amount);
    if (!Number.isFinite(amount) || amount <= 0) return { ok: false, message: 'This bill has no valid amount to record.' };
    const wallet = walletOf(opts.accountId);
    if (opts.affectsWallet && !wallet) return { ok: false, message: 'Pick the wallet the payment comes from.' };
    if (opts.affectsWallet && wallet && amount - wallet.balance > MONEY_EPSILON) {
      return { ok: false, message: `Insufficient funds in ${wallet.name}: available ${round2(wallet.balance).toLocaleString()}.` };
    }
    const now = new Date().toISOString();
    const result = addTransaction({
      title: obl.title,
      amount,
      type: 'expense',
      mainCategory: obl.category as MainCategory,
      category: obl.category,
      date: opts.date ? new Date(opts.date).toISOString() : now,
      paymentMethod: wallet ? mapMethodToLegacy(wallet.paymentMethods?.[0] ?? defaultPaymentMethods(wallet.name, wallet.type)[0]) : 'cash',
      paymentMethodDetail: wallet ? wallet.paymentMethods?.[0] ?? defaultPaymentMethods(wallet.name, wallet.type)[0] : undefined,
      accountId: opts.affectsWallet ? wallet?.id : undefined,
      affectsWallet: opts.affectsWallet,
      notes: `Fixed bill payment: ${obl.title}`,
      createdAt: now,
      updatedAt: now,
    } as Omit<Transaction, 'id' | 'createdAt' | 'updatedAt'>);
    if (!result.ok) return result;
    setFixedObligations((prev) =>
      prev.map((o) => (o.id === id ? { ...o, isPaid: true, lastPaidDate: now } : o))
    );
    return { ok: true, message: `Payment of ${amount.toLocaleString()} recorded for ${obl.title}.` };
  };

  const setBudget = (category: MainCategory | string, limitAmount: number, alertThresholdPercent = 80, period?: Budget['period']) => {
    setBudgets((prev) => {
      const existing = prev.find((b) => b.category === category);
      if (existing) {
        // P1-6: an explicit period replaces it; otherwise the existing
        // period is preserved (an edit must not silently reset it).
        return prev.map((b) =>
          b.category === category ? { ...b, limitAmount, alertThresholdPercent, period: period ?? b.period } : b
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
        period: period ?? 'monthly',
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

  const updateGoal = (goal: SavingsGoal): { ok: boolean; message: string; warning?: string } => {
    const existing = goals.find((g) => g.id === goal.id);
    const warning =
      existing && round2(goal.targetAmount) < existing.currentAmount
        ? `The new target (${round2(goal.targetAmount).toLocaleString()}) is below the amount already saved (${existing.currentAmount.toLocaleString()}). The saved money stays in the goal.`
        : undefined;
    setGoals((prev) => prev.map((g) => (g.id === goal.id ? goal : g)));
    return { ok: true, message: 'Goal updated.', warning };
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

  const deleteGoal = (id: string, opts?: { returnToAccountId?: string }): { ok: boolean; message: string; returned: number } => {
    const goal = goals.find((g) => g.id === id);
    if (!goal) return { ok: false, message: 'Goal not found.', returned: 0 };
    // P1-11: deleting a goal never silently loses wallet money. Every
    // wallet-affected contribution is reversed to its own wallet; if
    // the caller chose a single return wallet, the net return goes
    // there instead and a compensating history record is written so
    // the ledger explains the money coming back.
    const walletReturns = new Map<string, number>();
    for (const c of goal.contributions ?? []) {
      if (c.walletDeltaApplied && c.accountId && c.walletDelta) {
        walletReturns.set(c.accountId, round2((walletReturns.get(c.accountId) ?? 0) - c.walletDelta));
      }
    }
    let returned = 0;
    const targetWallet = opts?.returnToAccountId ? walletOf(opts.returnToAccountId) : undefined;
    if (targetWallet) {
      returned = round2([...walletReturns.values()].reduce((a, b) => a + b, 0));
      if (returned !== 0) applyDeltas([{ accountId: targetWallet.id, signedAmount: returned }]);
    } else if (walletReturns.size > 0) {
      returned = round2([...walletReturns.values()].reduce((a, b) => a + b, 0));
      applyDeltas([...walletReturns.entries()].map(([accountId, signedAmount]) => ({ accountId, signedAmount })));
    }
    if (returned !== 0) {
      const now = new Date().toISOString();
      appendTransactionRecord({
        id: uid('tx'),
        title: `Goal deleted: ${goal.title} — saved money returned`,
        amount: Math.abs(returned),
        type: returned > 0 ? 'income' : 'expense',
        mainCategory: 'OTHERS',
        category: 'Savings • Goal deleted',
        date: now,
        paymentMethod: 'Cash',
        accountId: targetWallet?.id,
        walletDeltaApplied: true,
        excludeFromTotals: true,
        notes: `The goal "${goal.title}" was deleted; ${Math.abs(returned).toLocaleString()} was returned to ${targetWallet ? targetWallet.name : 'the original wallets'}.`,
        createdAt: now,
        updatedAt: now,
      });
    }
    setGoals((prev) => prev.filter((g) => g.id !== id));
    return {
      ok: true,
      message: returned !== 0 ? `Goal deleted. ${Math.abs(returned).toLocaleString()} was returned to the wallet.` : 'Goal deleted.',
      returned,
    };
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
    // P0-1: the wallet moves OPPOSITE to the person's signed delta —
    // lending money OUT drops the wallet, borrowing brings money IN.
    // (replaySignedDeltas applies the same rule, so stored deltas and
    // replayed deltas now agree; the old code used +signedDelta and
    // lending inflated the wallet.)
    const walletDelta = affectsWallet ? -signedDelta : 0;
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
    // P1-4: repayments/waivers are capped at the outstanding balance
    // exactly like the add path — an edit must not over-repay.
    let cappedNote = '';
    let finalAmount = newAmount;
    if (newKind === 'repayment' || newKind === 'waived') {
      const chronological = [...person.entries]
        .filter((e) => e.id !== entryId)
        .sort((a, b) => a.date.localeCompare(b.date));
      let netBefore = 0;
      for (const e of chronological) {
        if (e.date.localeCompare(entry.date) >= 0) break;
        netBefore = round2(netBefore + (e.signedDelta ?? entryDelta(e.kind, e.amount, netBefore)));
      }
      const { applied: capped, excess } = capRepayment(newAmount, netBefore);
      if (capped <= 0) return { ok: false, message: 'This person is settled — there is nothing to repay or waive.' };
      finalAmount = capped;
      if (excess > MONEY_EPSILON) {
        cappedNote = ` Capped at the outstanding ${finalAmount.toLocaleString()} — the extra ${excess.toLocaleString()} was not absorbed.`;
      }
    }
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
      amount: finalAmount,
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
            ? { ...t, amount: finalAmount, date: newEntry.date, notes: newEntry.notes, accountId: newWalletId ?? t.accountId, includeInHistory: newEntry.includeInHistory, updatedAt: new Date().toISOString() }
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
          amount: finalAmount,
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
    return { ok: true, message: `Entry updated.${cappedNote}` };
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

  const deleteBorrowLendPerson = (personId: string, opts?: { relinkToPersonId?: string }): { ok: boolean; message: string } => {
    const person = borrowLendPersons.find((p) => p.id === personId);
    if (!person) return { ok: false, message: 'Person not found.' };
    // D9: a person with a non-zero balance in ANY group cannot be
    // deleted — deleting them would strand the balance as a permanent
    // "Removed member" ghost. Settle (or record a settlement) first.
    for (const g of borrowLendGroups) {
      if (!g.memberIds.includes(personId)) continue;
      const balance = groupBalancesFor(g).find((b) => b.personId === personId)?.balance ?? 0;
      if (Math.abs(balance) >= MONEY_EPSILON) {
        return { ok: false, message: `${person.name} still has a group balance of ${Math.abs(balance).toLocaleString()} in "${g.name}" — settle it first (Record payment) before deleting.` };
      }
    }
    const relinkId = opts?.relinkToPersonId && borrowLendPersons.some((x) => x.id === opts.relinkToPersonId) ? opts.relinkToPersonId : undefined;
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
    // Clean removal from every group (no "Removed member" ghosts), or
    // re-link their group history to the chosen same-name person.
    setBorrowLendGroups((prev) =>
      prev.map((g) => {
        if (!g.memberIds.includes(personId) && !g.expenses.some((x) => x.splits.some((sp) => sp.personId === personId))) return g;
        const memberIds = relinkId
          ? g.memberIds.map((id) => (id === personId ? relinkId : id)).filter((id, i, arr) => arr.indexOf(id) === i)
          : g.memberIds.filter((id) => id !== personId);
        return {
          ...g,
          memberIds,
          removedMemberIds: (g.removedMemberIds ?? []).filter((id) => id !== personId),
          settlements: (g.settlements ?? []).map((st) => ({
            ...st,
            fromPersonId: st.fromPersonId === personId && relinkId ? relinkId : st.fromPersonId,
            toPersonId: st.toPersonId === personId && relinkId ? relinkId : st.toPersonId,
          })).filter((st) => relinkId || (st.fromPersonId !== personId && st.toPersonId !== personId)),
          expenses: g.expenses.map((x) => ({
            ...x,
            payerPersonId: x.payerPersonId === personId && relinkId ? relinkId : x.payerPersonId,
            splits: x.splits.map((sp) => (sp.personId === personId && relinkId ? { ...sp, personId: relinkId } : sp)),
          })),
        };
      })
    );
    if (relinkId) {
      // History person fields pointing at the deleted person follow the re-link.
      setTransactions((prev) => prev.map((t) => (t.personId === personId ? { ...t, personId: relinkId } : t)));
    }
    setBorrowLendPersons((prev) => prev.filter((p) => p.id !== personId));
    return { ok: true, message: relinkId ? `${person.name} deleted; group history re-linked.` : `${person.name} deleted.` };
  };

  /** Registry entry point for every "Add New Person" picker (see PersonPicker). */
  const ensurePerson = (name: string, phone?: string): { personId: string; created: boolean } => {
    const { person, created } = createOrSelectPerson(borrowLendPersons, name, phone);
    if (created) setBorrowLendPersons((prev) => [person, ...prev]);
    return { personId: person.id, created };
  };

  /** Merge duplicate-named persons now; returns how many records were merged away. */
  const mergeDuplicatePersonsNow = (): number => {
    const { persons: merged, repoint, mergedCount } = mergeDuplicatePersons(borrowLendPersons);
    if (mergedCount === 0) return 0;
    const healed = repointPersonIds(borrowLendGroups, transactions, repoint);
    setBorrowLendPersons(merged);
    setBorrowLendGroups(healed.groups);
    setTransactions(healed.transactions);
    return mergedCount;
  };

  /** Person detail aggregation across all modules. */
  const personAggregateFor = (personId: string): PersonAggregate | null => {
    const person = borrowLendPersons.find((p) => p.id === personId);
    if (!person) return null;
    return aggregatePersonRecords(person, transactions, borrowLendGroups, (id) => resolvePersonName(borrowLendPersons, id));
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

  /** v4.5 Persons page rename with the merge offer (see interface docs). */
  const renamePersonWithMerge = (
    personId: string,
    name: string
  ): { ok: boolean; message: string; action: 'renamed' | 'merge-needed'; existingPersonId?: string; existingName?: string } => {
    const person = borrowLendPersons.find((p) => p.id === personId);
    if (!person) return { ok: false, message: 'Person not found.', action: 'renamed' };
    const clean = name.trim().replace(/\s+/g, ' ');
    if (!clean) return { ok: false, message: 'Enter a name.', action: 'renamed' };
    if (normalizePersonName(clean) === normalizePersonName(person.name)) {
      // Same name, different spelling/case only: normalise in place.
      setBorrowLendPersons((prev) => prev.map((x) => (x.id === personId ? { ...x, name: clean } : x)));
      return { ok: true, message: 'Person updated.', action: 'renamed' };
    }
    const clash = borrowLendPersons.find(
      (x) => x.id !== personId && normalizePersonName(x.name) === normalizePersonName(clean)
    );
    if (clash) {
      return {
        ok: false,
        message: `A person named "${clash.name}" already exists.`,
        action: 'merge-needed',
        existingPersonId: clash.id,
        existingName: clash.name,
      };
    }
    setBorrowLendPersons((prev) => prev.map((x) => (x.id === personId ? { ...x, name: clean } : x)));
    return { ok: true, message: 'Person updated.', action: 'renamed' };
  };

  /** v4.5 merge: source into target, via the pure helper in lib/persons. */
  const mergePersonInto = (sourceId: string, targetId: string): { ok: boolean; message: string } => {
    const source = borrowLendPersons.find((x) => x.id === sourceId);
    const target = borrowLendPersons.find((x) => x.id === targetId);
    if (!source || !target) return { ok: false, message: 'Person not found.' };
    const merged = mergePersonIntoLib(sourceId, targetId, borrowLendPersons, borrowLendGroups, transactions);
    if (!merged.merged) return { ok: false, message: 'Those two people could not be merged.' };
    setBorrowLendPersons(merged.persons);
    setBorrowLendGroups(merged.groups);
    setTransactions(merged.transactions);
    return { ok: true, message: `${source.name} merged into ${target.name}. Their records are now combined under one person.` };
  };

  /** v4.5 preserving delete: removes the registry entry, keeps every record (see lib/persons). */
  const deletePersonPreservingRecords = (
    personId: string
  ): { ok: boolean; message: string; removed: 'full' | 'preserved' | 'not-found'; recordCount: number } => {
    const person = borrowLendPersons.find((x) => x.id === personId);
    if (!person) return { ok: false, message: 'Person not found.', removed: 'not-found', recordCount: 0 };
    const result = removePersonPreservingRecordsLib(personId, borrowLendPersons, borrowLendGroups, transactions);
    setBorrowLendPersons(result.persons);
    setBorrowLendGroups(result.groups);
    // Transactions are returned unchanged on purpose: their person
    // links stay, so History keeps showing them as "Removed member".
    if (result.removed === 'preserved') {
      return {
        ok: true,
        message: `${person.name} removed from the people list. ${result.recordCount} record(s) stay and now show as "Removed member".`,
        removed: 'preserved',
        recordCount: result.recordCount,
      };
    }
    return { ok: true, message: `${person.name} removed.`, removed: 'full', recordCount: 0 };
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

  const lastGroupCreateRef = useRef<{ key: string; at: number } | null>(null);
  const createGroup = (name: string, memberNames?: string[]): { ok: boolean; message: string; groupId?: string } => {
    const clean = normalizeGroupName(name);
    if (!clean) return { ok: false, message: 'Enter a group name.' };
    if (clean.length > 60) return { ok: false, message: 'Group names are limited to 60 characters.' };
    if (borrowLendGroups.some((g) => normalizeGroupName(g.name) === normalizeGroupName(clean))) {
      return { ok: false, message: `A group named "${clean}" already exists. Group names must be unique.` };
    }
    // D10/D22: member names deduped by normalised name; a group needs
    // at least two distinct members.
    const seen = new Set<string>();
    const memberIds: string[] = [];
    for (const m of memberNames ?? []) {
      const key = normalizePersonName(m);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      memberIds.push(resolvePersonId(m));
    }
    if (memberIds.length < 2) return { ok: false, message: 'A group needs at least 2 different members.' };
    // D23: double-submit guard — an identical create within 1.5s is a
    // double-tap, not a second group.
    const guardKey = `${normalizeGroupName(clean)}|${memberIds.join(',')}`;
    const last = lastGroupCreateRef.current;
    if (last && last.key === guardKey && Date.now() - last.at < 1500) {
      return { ok: false, message: 'Group is already being created.' };
    }
    lastGroupCreateRef.current = { key: guardKey, at: Date.now() };
    const groupId = uid('grp');
    const group: BorrowLendGroup = { id: groupId, name: clean, memberIds, expenses: [], settlements: [], status: 'active', createdAt: new Date().toISOString() };
    setBorrowLendGroups((prev) => [group, ...prev]);
    return { ok: true, message: 'Group created.', groupId };
  };

  const renameGroup = (groupId: string, name: string): { ok: boolean; message: string } => {
    const group = borrowLendGroups.find((g) => g.id === groupId);
    if (!group) return { ok: false, message: 'Group not found.' };
    if (isGroupArchived(group)) return { ok: false, message: 'This group is archived (read-only). Start a new month to use a new name.' };
    const clean = normalizeGroupName(name);
    if (!clean) return { ok: false, message: 'Enter a group name.' };
    if (clean.length > 60) return { ok: false, message: 'Group names are limited to 60 characters.' };
    if (borrowLendGroups.some((g) => g.id !== groupId && normalizeGroupName(g.name) === normalizeGroupName(clean))) {
      return { ok: false, message: `A group named "${clean}" already exists. Group names must be unique.` };
    }
    const oldName = group.name;
    setBorrowLendGroups((prev) => prev.map((g) => (g.id === groupId ? { ...g, name: clean } : g)));
    // D13: linked history records follow the rename (title + category).
    setTransactions((prev) =>
      prev.map((t) =>
        t.relatedId === groupId
          ? { ...t, title: t.title.replace(`(${oldName})`, `(${clean})`), category: t.category === `Group • ${oldName}` ? `Group • ${clean}` : t.category }
          : t
      )
    );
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

  const addGroupMember = (groupId: string, name: string, personIdArg?: string): { ok: boolean; message: string; personId?: string } => {
    const clean = name.trim();
    if (!clean && !personIdArg) return { ok: false, message: 'Enter a name.' };
    const personId = personIdArg ?? resolvePersonId(clean);
    const group = borrowLendGroups.find((g) => g.id === groupId);
    if (!group) return { ok: false, message: 'Group not found.' };
    if (isGroupArchived(group)) return { ok: false, message: 'This group is archived (read-only).' };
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
    // v4.3: balances ARE the pending ledger — ALL expenses (hidden-record
    // contract), settlements AND pot payments applied. Positive = pending
    // (owes), negative = credit (paid extra). See lib/groupLedger.ts.
    return groupPendingBalances(group);
  };

  /** Payment-minimal who-pays-whom for a group (D16), after settlements. */
  const groupSettlementsFor = (group: BorrowLendGroup): { fromId: string; toId: string; amount: number }[] => {
    // optimalSettlement's convention is debtor-positive (balance > 0
    // = owes), which is exactly what groupBalancesFor returns.
    return optimalSettlement(groupBalancesFor(group));
  };

  /** Record a settlement payment (D11). Wallet-neutral, history-visible, applied in balances. */
  const recordGroupSettlement = (
    groupId: string,
    input: { fromPersonId: string; toPersonId: string; amount: number; date?: string; notes?: string; includeInHistory?: boolean }
  ): { ok: boolean; message: string; settlementId?: string } => {
    const group = borrowLendGroups.find((g) => g.id === groupId);
    if (!group) return { ok: false, message: 'Group not found.' };
    if (isGroupArchived(group)) return { ok: false, message: 'This group is archived (read-only). Start a new month to record payments.' };
    if (!group.memberIds.includes(input.fromPersonId) || !group.memberIds.includes(input.toPersonId)) {
      return { ok: false, message: 'Both people must be group members.' };
    }
    if (input.fromPersonId === input.toPersonId) return { ok: false, message: 'A person cannot settle with themselves.' };
    const amount = round2(input.amount);
    if (!Number.isFinite(amount) || amount <= 0) return { ok: false, message: 'Enter an amount greater than zero.' };
    const fromBalance = groupBalancesFor(group).find((b) => b.personId === input.fromPersonId)?.balance ?? 0;
    const now = new Date().toISOString();
    const settlement: GroupSettlement = {
      id: uid('gst'),
      date: input.date ? new Date(input.date).toISOString() : now,
      fromPersonId: input.fromPersonId,
      toPersonId: input.toPersonId,
      amount,
      notes: input.notes?.trim() || undefined,
      includeInHistory: input.includeInHistory ?? true,
      createdAt: now,
    };
    setBorrowLendGroups((prev) =>
      prev.map((g) => (g.id === groupId ? { ...g, settlements: [...(g.settlements ?? []), settlement] } : g))
    );
    const warning = amount - fromBalance > MONEY_EPSILON
      ? ` Note: this payment (${amount.toLocaleString()}) is more than ${borrowLendPersons.find((p) => p.id === input.fromPersonId)?.name ?? 'this person'} currently owes (${fromBalance.toLocaleString()}).`
      : '';
    return { ok: true, message: `Payment recorded.${warning}`, settlementId: settlement.id };
  };

  const deleteGroupSettlement = (groupId: string, settlementId: string) => {
    if (isGroupArchived(borrowLendGroups.find((g) => g.id === groupId) ?? ({} as BorrowLendGroup))) return;
    setBorrowLendGroups((prev) =>
      prev.map((g) => (g.id === groupId ? { ...g, settlements: (g.settlements ?? []).filter((st) => st.id !== settlementId) } : g))
    );
  };

  /* v4.3 pot payments + month cycle (see lib/groupLedger.ts for the pure logic). */
  const recordGroupPayment = (
    groupId: string,
    input: { personId: string; amount: number; date?: string; method?: string; notes?: string; includeInHistory?: boolean }
  ): { ok: boolean; message: string; paymentId?: string } => {
    const group = borrowLendGroups.find((g) => g.id === groupId);
    if (!group) return { ok: false, message: 'Group not found.' };
    const built = buildGroupPayment({ group, ...input });
    if (!built.ok) return { ok: false, message: built.message };
    setBorrowLendGroups((prev) =>
      prev.map((g) => (g.id === groupId ? { ...g, payments: [...(g.payments ?? []), built.payment] } : g))
    );
    return { ok: true, message: `Payment recorded.${built.warning ?? ''}`, paymentId: built.payment.id };
  };

  const updateGroupPayment = (
    groupId: string,
    paymentId: string,
    patch: { personId?: string; amount?: number; date?: string; method?: string; notes?: string }
  ): { ok: boolean; message: string } => {
    const group = borrowLendGroups.find((g) => g.id === groupId);
    const payment = group?.payments?.find((p) => p.id === paymentId);
    if (!group || !payment) return { ok: false, message: 'Payment not found.' };
    if (isGroupArchived(group)) return { ok: false, message: 'This group is archived (read-only).' };
    const memberIds = new Set([...group.memberIds, ...(group.removedMemberIds ?? [])]);
    const personId = patch.personId ?? payment.personId;
    if (!memberIds.has(personId)) return { ok: false, message: 'The person who paid must be a group member.' };
    const amount = patch.amount !== undefined ? round2(patch.amount) : payment.amount;
    if (!Number.isFinite(amount) || amount <= 0) return { ok: false, message: 'Enter an amount greater than zero.' };
    const date = patch.date ? new Date(patch.date) : new Date(payment.date);
    if (Number.isNaN(date.getTime())) return { ok: false, message: 'Pick a valid date.' };
    setBorrowLendGroups((prev) =>
      prev.map((g) =>
        g.id === groupId
          ? {
              ...g,
              payments: (g.payments ?? []).map((p) =>
                p.id === paymentId
                  ? {
                      ...p,
                      personId,
                      amount,
                      date: date.toISOString(),
                      method: patch.method !== undefined ? patch.method.trim().slice(0, 40) || undefined : p.method,
                      notes: patch.notes !== undefined ? patch.notes.trim() || undefined : p.notes,
                    }
                  : p
              ),
            }
          : g
      )
    );
    return { ok: true, message: 'Payment updated. Totals recomputed.' };
  };

  const deleteGroupPayment = (groupId: string, paymentId: string) => {
    if (isGroupArchived(borrowLendGroups.find((g) => g.id === groupId) ?? ({} as BorrowLendGroup))) return;
    setBorrowLendGroups((prev) =>
      prev.map((g) => (g.id === groupId ? { ...g, payments: (g.payments ?? []).filter((p) => p.id !== paymentId) } : g))
    );
  };

  const suggestNewMonthNameFor = (groupId: string): string => {
    const group = borrowLendGroups.find((g) => g.id === groupId);
    return group ? suggestNewMonthName(group.name) : '';
  };

  const closeGroupForNewMonth = (
    groupId: string,
    input?: { name?: string; memberIds?: string[] }
  ): { ok: boolean; message: string; newGroupId?: string; newName?: string } => {
    const group = borrowLendGroups.find((g) => g.id === groupId);
    if (!group) return { ok: false, message: 'Group not found.' };
    let name = input?.name?.trim() ? input.name.trim().replace(/\s+/g, ' ') : suggestNewMonthName(group.name);
    // Group names must stay unique: if the suggested name is taken (e.g. the
    // month was closed twice), append a counter instead of failing.
    const taken = new Set(borrowLendGroups.filter((g) => g.id !== groupId).map((g) => g.name.trim().toLowerCase()));
    if (taken.has(name.toLowerCase())) {
      let n = 2;
      while (taken.has(`${name} (${n})`.toLowerCase())) n++;
      name = `${name} (${n})`;
    }
    const built = buildNextMonthGroup(group, name, input?.memberIds ?? group.memberIds);
    if (!built.ok) return { ok: false, message: built.message };
    setBorrowLendGroups((prev) => [built.next, ...prev.map((g) => (g.id === groupId ? built.archived : g))]);
    return { ok: true, message: `New month started: "${built.next.name}". The old group is archived and unchanged.`, newGroupId: built.next.id, newName: built.next.name };
  };

  const removeGroupMember = (groupId: string, personId: string): { ok: boolean; message: string } => {
    const group = borrowLendGroups.find((g) => g.id === groupId);
    if (!group) return { ok: false, message: 'Group not found.' };
    if (isGroupArchived(group)) return { ok: false, message: 'This group is archived (read-only).' };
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
  }): { ok: boolean; message: string; expenseId?: string; warning?: string } => {
    const group = borrowLendGroups.find((g) => g.id === input.groupId);
    if (!group) return { ok: false, message: 'Group not found.' };
    if (isGroupArchived(group)) return { ok: false, message: 'This group is archived (read-only). Start a new month to add records.' };
    const total = round2(input.totalAmount);
    if (!Number.isFinite(total) || total <= 0) return { ok: false, message: 'Enter an amount greater than zero.' };
    if (!input.description.trim()) return { ok: false, message: 'Enter a description.' };
    if (!group.memberIds.includes(input.payerPersonId)) return { ok: false, message: 'The payer must be a group member.' };
    const splitError = validateGroupSplits(input.splits, total, group.memberIds, input.payerPersonId);
    if (splitError) return { ok: false, message: splitError };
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
    const residual = paidResidualWarning(input.splits, total);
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
    return { ok: true, message: 'Expense added.', expenseId, warning: residual ?? undefined };
  };

  const updateGroupExpense = (
    groupId: string,
    expenseId: string,
    patch: { description?: string; totalAmount?: number; payerPersonId?: string; mode?: 'equal' | 'daily'; splits?: { personId: string; amount: number; paid: number }[]; date?: string; affectsWallet?: boolean; walletId?: string; includeInHistory?: boolean; notes?: string }
  ): { ok: boolean; message: string; warning?: string } => {
    const group = borrowLendGroups.find((g) => g.id === groupId);
    const expense = group?.expenses.find((x) => x.id === expenseId);
    if (!group || !expense) return { ok: false, message: 'Expense not found.' };
    if (isGroupArchived(group)) return { ok: false, message: 'This group is archived (read-only).' };
    const total = patch.totalAmount !== undefined ? round2(patch.totalAmount) : expense.totalAmount;
    if (!Number.isFinite(total) || total <= 0) return { ok: false, message: 'Enter an amount greater than zero.' };
    const splits = (patch.splits ?? expense.splits).map((s) => ({ personId: s.personId, amount: round2(s.amount), paid: round2(s.paid) }));
    const payerId = patch.payerPersonId ?? expense.payerPersonId;
    const splitError = validateGroupSplits(splits, total, group.memberIds, payerId);
    if (splitError) return { ok: false, message: splitError };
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
    const newNotes = patch.notes !== undefined ? patch.notes.trim() || undefined : expense.notes;
    const residual = paidResidualWarning(splits, total);
    let linkedTransactionId = expense.linkedTransactionId;
    // Linked record: delta already handled above — only sync / create /
    // remove in place, never re-apply.
    if (newWalletAffected && expense.linkedTransactionId) {
      setTransactions((prev) =>
        prev.map((t) =>
          t.id === expense.linkedTransactionId
            ? { ...t, title: `Group expense: ${newDescription} (${group.name})`, amount: total, date: newDate, accountId: newWalletId ?? t.accountId, includeInHistory: newIncludeInHistory, notes: newNotes, category: `Group • ${group.name}`, updatedAt: new Date().toISOString() }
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
        notes: newNotes,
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
                      notes: newNotes,
                    }
                  : x
              ),
            }
          : g
      )
    );
    return { ok: true, message: 'Expense updated.', warning: residual ?? undefined };
  };

  const deleteGroupExpense = (groupId: string, expenseId: string) => {
    const group = borrowLendGroups.find((g) => g.id === groupId);
    const expense = group?.expenses.find((x) => x.id === expenseId);
    if (!group || !expense) return;
    if (isGroupArchived(group)) return;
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
  const importBackup = async (
    jsonStr: string,
    opts?: { preserveLocalSecrets?: boolean }
  ): Promise<{ ok: boolean; message: string; restored: number; counts?: { store: string; raw: number; valid: number; skipped: number; firstSkipReason: string | null }[] }> => {
    const preserveLocalSecrets = opts?.preserveLocalSecrets !== false;
    // P0-2(v): awaited end-to-end — import writes + flush complete
    // before the reload below reads, and failures are returned, never
    // swallowed by an un-awaited promise.
    const result = await repo.importBackup(jsonStr, { preserveLocalSecrets });
    if (result.ok) {
      if (!preserveLocalSecrets) {
        // Forgot-PIN restore: the old PIN/salt must not survive.
        clearStoredSalt();
        repo.savePinSalt(null);
        resetPinFailures();
        setPinLock(getPinLockState());
        setPinNeedsReset(false);
      }
      const data = await repo.getInitialData();
      // Same healing as first load: corrected wallet deltas, merged
      // registry, healed groups — a restore must never reintroduce
      // inverted deltas or duplicate persons.
      const healedPersons = (data.borrowLendPersons ?? []).map((person) => ({
        ...person,
        entries: replaySignedDeltas(person.entries),
      }));
      const { persons: mergedPersons, repoint } = mergeDuplicatePersons(healedPersons);
      const repointed = repointPersonIds(normalizeGroups(data.borrowLendGroups ?? []), data.transactions, repoint);
      setTransactions(repointed.transactions);
      setBudgets(data.budgets);
      setGoals(data.goals);
      setBorrowLendPersons(mergedPersons);
      setBorrowLendGroups(repointed.groups);
      setCategories(data.categories && data.categories.length > 0 ? data.categories : seedCategories());
      setFixedObligations(data.fixedObligations ?? []);
      setMemories(data.memories ?? []);
      setSavedAccounts(data.savedAccounts ?? []);
      setAccounts(data.financialAccounts ?? []);
      setTrackedItems(data.trackedItems ?? []);
      setUserProfile(data.userProfile);
      if (!preserveLocalSecrets) setIsUnlocked(true);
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
          // P1-7: validate the live JSON shape before showing it — a
          // malformed answer falls back to the offline engine instead
          // of rendering invented or partial figures.
          const parsed = parseAiInsightJson(text);
          if (!parsed) throw new Error('The AI service returned an insight in an unexpected shape.');
          setAiInsight(parsed);
          setAiInsightError(null);
          return;
        } catch (providerError) {
          // P1-6: the failure reason is kept in state so the insight
          // panel can say the provider failed (and why) instead of
          // silently labelling a live attempt as "offline".
          const classified = classifyAiError(providerError);
          setAiInsightError(classified.message);
          console.info('[My Paisa] AI provider failed; trying server/offline fallback.', providerError);
          if (await serverAvailable()) {
            try {
              // P1-8: server fallback sends NUMBERS ONLY (never raw
              // records) and a bearer token when one is configured.
              const supabaseMod = await import('../lib/supabaseSync');
              const token = await supabaseMod.getSupabaseAccessToken(userProfile);
              const res = await fetchWithTimeout('/api/ai/analyze', {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  ...(token ? { Authorization: `Bearer ${token}` } : {}),
                },
                body: JSON.stringify({
                  balance: netWorth,
                  monthlyIncome: totalIncome,
                  monthlyExpenses: totalExpense,
                  totalLent,
                  totalBorrowed,
                  fixedBillsTotal: totalFixedObligationsAmount,
                  fixedBillsPaid: paidFixedObligationsAmount,
                  unpaidBillCount: fixedObligations.filter((o) => !o.isPaid).length,
                  budgetCount: budgets.length,
                  overBudgetCount: budgets.filter((b) => b.spentAmount > b.limitAmount).length,
                  goalCount: goals.length,
                  transactionCount: transactions.length,
                  healthScore: financialHealthScore,
                }),
              });
              if (res.ok) {
                const data = await res.json();
                const serverInsight = parseAiInsightJson(typeof data.analysis === 'string' ? data.analysis : JSON.stringify(data.analysis ?? null));
                if (serverInsight) {
                  setAiInsight(serverInsight);
                  setAiInsightError(null);
                  return;
                }
              }
            } catch {
              /* server fallback failed — offline engine below */
            }
          }
          setAiInsight(offlineInsight());
          return;
        }
      }

      // Offline-only, or no key/model configured: answer immediately
      // from on-device records. Never probe a server that is not there.
      // No provider was tried, so there is no failure to report.
      setAiInsightError(null);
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

  /** Append a chat message, keeping the stored history windowed (greeting + last 12) so it cannot grow unboundedly (P2). */
  const appendChatMessage = (msg: ChatMessage) =>
    setAiChatMessages((prev) => [...prev, msg].slice(-13));

  const sendAiChatMessage = async (messageText: string) => {
    if (!messageText.trim()) return;

    const userMsg: ChatMessage = {
      id: uid('user'),
      sender: 'user',
      text: messageText,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    };

    appendChatMessage(userMsg);
    setIsAiThinking(true);

    // First check if user query can be fulfilled offline instantly
    const offlineReply = processOfflineQuery(messageText);

    if (offlineReply && !navigator.onLine) {
      setTimeout(() => {
        appendChatMessage({
          id: uid('ai-off'),
          sender: 'assistant',
          text: `Offline — from your on-device records.\n\n${offlineReply}`,
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          isOfflineResponse: true,
        });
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

        // P2: only the last 12 messages go to the provider, so long
        // chats stay inside token/context limits.
        const conversation = [...aiChatMessages, userMsg]
          .slice(-12)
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
          appendChatMessage(aiMsg);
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
              const supabaseMod = await import('../lib/supabaseSync');
              const token = await supabaseMod.getSupabaseAccessToken(userProfile);
              const res = await fetchWithTimeout('/api/ai/chat', {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  ...(token ? { Authorization: `Bearer ${token}` } : {}),
                },
                body: JSON.stringify({
                  messages: [...aiChatMessages, userMsg].slice(-12).map((m) => ({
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
                  appendChatMessage(aiMsg);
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
          appendChatMessage(errorMsg);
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
      appendChatMessage(offlineMsg);
    } catch (e) {
      console.info('[My Paisa] AI unavailable; using on-device engine.', e);
      const errorMsg: ChatMessage = {
        id: uid('err'),
        sender: 'assistant',
        text: offlineReply ?? genericOfflineReply(),
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        isOfflineResponse: true,
      };
      appendChatMessage(errorMsg);
    } finally {
      setIsAiThinking(false);
    }
  };

  /**
   * Person-aware AI summary (P2-13). Aggregates + that person's records
   * go to the provider through the existing flow; with no usable key
   * the plain record summary is returned and the caller says so
   * plainly. Nothing is invented: every figure comes from the local
   * aggregate, and the live answer is clearly marked as AI-generated.
   */
  const requestPersonAiSummary = async (personId: string): Promise<{ ok: boolean; text: string; source: 'live' | 'offline' }> => {
    const aggregate = personAggregateFor(personId);
    if (!aggregate) return { ok: false, text: 'Person not found.', source: 'offline' };
    const { person, net, entries, entryTotals, transactionTotals, groupRecords, groupTotals, settlements, settlementTotals } = aggregate;
    const plain = [
      `${person.name} — record summary (from your on-device records):`,
      `Borrow/lend net: ${userProfile.currencySymbol}${net.toLocaleString()} (${entries.length} entries: lent ${userProfile.currencySymbol}${entryTotals.lent.toLocaleString()}, borrowed ${userProfile.currencySymbol}${entryTotals.borrowed.toLocaleString()}, repayments ${userProfile.currencySymbol}${entryTotals.repayment.toLocaleString()}, waived ${userProfile.currencySymbol}${entryTotals.waived.toLocaleString()}).`,
      `Personal transactions: ${transactionTotals.count} (income ${userProfile.currencySymbol}${transactionTotals.income.toLocaleString()}, expense ${userProfile.currencySymbol}${transactionTotals.expense.toLocaleString()}).`,
      `Group records: ${groupRecords.length} (share ${userProfile.currencySymbol}${groupTotals.share.toLocaleString()}, paid ${userProfile.currencySymbol}${groupTotals.paid.toLocaleString()}).`,
      `Settlements: ${settlements.length} (paid ${userProfile.currencySymbol}${settlementTotals.paidOut.toLocaleString()}, received ${userProfile.currencySymbol}${settlementTotals.received.toLocaleString()}).`,
    ].join('\n');
    const config = resolveAiConfig(userProfile);
    if (!aiConfigUsable(config)) {
      return { ok: true, text: `No AI provider is configured, so this is the plain record summary (no AI was used):\n\n${plain}`, source: 'offline' };
    }
    try {
      const text = await callAiProvider(
        config,
        'You are My Paisa, a personal finance assistant. Summarise this person\'s money history from the real figures given. Do not invent any figure, date, or record. Keep it short, plain, and specific.',
        `Person: ${person.name}\n${plain}`,
        { json: false }
      );
      return { ok: true, text, source: 'live' };
    } catch (e) {
      const classified = classifyAiError(e);
      return { ok: true, text: `${classified.message}\n\nPlain record summary instead:\n\n${plain}`, source: 'offline' };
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
        recordFixedObligationPayment,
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
        renamePersonWithMerge,
        mergePersonInto,
        deletePersonPreservingRecords,
        ensurePerson,
        mergeDuplicatePersonsNow,
        personAggregateFor,
        personNetOf,
        createGroup,
        renameGroup,
        deleteGroup,
        addGroupMember,
        removeGroupMember,
        groupBalancesFor,
        groupSettlementsFor,
        recordGroupSettlement,
        deleteGroupSettlement,
        recordGroupPayment,
        updateGroupPayment,
        deleteGroupPayment,
        closeGroupForNewMonth,
        suggestNewMonthNameFor,
        addGroupExpense,
        updateGroupExpense,
        deleteGroupExpense,
        updateProfile,
        exportBackup,
        importBackup,
        aiInsight,
        aiInsightError,
        aiChatMessages,
        isAiThinking,
        requestAiAnalysis,
        sendAiChatMessage,
        requestPersonAiSummary,
        autoSyncError,
        requestedPersonId,
        openPersonDetail,
        clearRequestedPerson,
        requestedGroupId,
        openGroupDetail,
        clearRequestedGroup,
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
