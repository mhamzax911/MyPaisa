export type TransactionType = 'income' | 'expense' | 'borrow' | 'lend' | 'transfer';

export type MainCategory =
  | 'Income'
  | 'Housing & Utilities'
  | 'Food & Living'
  | 'Transportation'
  | 'Health & Medical'
  | 'Shopping & Personal'
  | 'Entertainment & Travel'
  | 'Education & Work'
  | 'Donations & Charity'
  | 'Loans & Debts'
  | 'OTHERS';

export type TransactionCategory =
  | MainCategory
  | 'Salary'
  | 'Business'
  | 'Investments'
  | 'Freelance'
  | 'Food & Dining'
  | 'Shopping'
  | 'Housing & Rent'
  | 'Utilities'
  | 'Healthcare'
  | 'Entertainment'
  | 'Education'
  | 'Travel'
  | 'Subscriptions'
  | 'Donations'
  | 'Zakat'
  | 'Sadaqah'
  | 'Charity Drive'
  | 'Religious Offering'
  | 'Community Relief'
  | 'Other';

export interface Transaction {
  id: string;
  title: string;
  amount: number;
  type: TransactionType;
  mainCategory: MainCategory;
  subCategory?: string;
  customCategoryTitle?: string;
  category: string; // Display fallback string
  date: string; // ISO String
  notes?: string;
  paymentMethod: 'Cash' | 'Credit Card' | 'Bank Transfer' | 'Digital Wallet' | 'Other';
  /** Which bank/wallet/cash account this moved money into or out of, if any. */
  accountId?: string;
  /** The wallet-specific method label chosen for this record (e.g. "Online", "Card") — user-typed per wallet, not the global list. */
  paymentMethodDetail?: string;
  /** Transfer endpoints. Only set on type 'transfer'; `accountId` is unused for transfers. */
  fromAccountId?: string;
  toAccountId?: string;
  /** Shared id of the one logical transfer — equals this record's own id for the single transfer record. */
  transferId?: string;
  /**
   * When true, this record is excluded from income/expense totals, budgets
   * and health-score figures (transfers, balance corrections, and
   * wallet-linked borrow/lend memo records). It stays visible in history.
   */
  excludeFromTotals?: boolean;
  /**
   * True when this record's wallet delta has already been applied exactly
   * once (at creation/approval). Delete/edit reverse ONLY when true, so a
   * record can never apply or reverse the same delta twice.
   */
  walletDeltaApplied?: boolean;
  /** True when the user ticked "affect wallet" for a borrow/lend/savings record. */
  affectsWallet?: boolean;
  /**
   * v4.1: false hides this record from History/Transactions lists (and,
   * via its linked entry/expense, from timelines) WITHOUT changing totals
   * or reversing any wallet move. Undefined = shown (all pre-v4.1 records).
   */
  includeInHistory?: boolean;
  /** Goal id / person id / group id this record is linked to, if any. */
  relatedId?: string;
  /** Person-entry id this record was created for (wallet-linked borrow/lend). */
  linkedEntryId?: string;
  /** Base price before tax/fee — `amount` stays the actual total charged. */
  baseAmount?: number;
  /** Tax, delivery fee, service charge etc. included in `amount`. */
  taxFeeAmount?: number;
  /** Optional photo of the bill/receipt, stored as a compressed data URL. */
  receiptImage?: string;
  /** Newer receipt shape (v3.3): receiptImages[0] is the same photo. Readers must accept both (v4.2 P0-2 viii). */
  receiptImages?: string[];
  /**
   * v4.2 History person field: the global registry person this record is
   * about. Distinct from relatedId/linkedEntryId (wallet links) — this is
   * the person the user picked in the History/transaction form.
   */
  personId?: string;
  tags?: string[];
  isPending?: boolean;
  pendingNote?: string;
  createdAt: string;
  updatedAt: string;
}

export interface FinancialMemory {
  id: string;
  title: string;
  date: string; // YYYY-MM-DD
  type: 'goal_completed' | 'major_purchase' | 'milestone' | 'effort';
  amount: number;
  category: string;
  effortDays?: number;
  effortNote?: string;
  createdAt: string;
}

export interface UserAccount {
  id: string;
  username: string;
  name: string;
  email: string;
  avatarUrl: string;
  /**
   * SHA-256 hash of the account PIN (salt stored separately on the device,
   * never in a backup). v3.1.0 stored a plain `pinCode` here instead;
   * that field is gone in v3.2 — legacy files are handled (stripped /
   * migrated) in the storage layer, never read as plain text elsewhere.
   */
  pinHash?: string;
  createdAt: string;
}

/** A place money physically lives — a bank account, a digital wallet, or cash. */
export type FinancialAccountType = 'bank' | 'wallet' | 'cash';

export interface FinancialAccount {
  id: string;
  name: string; // e.g. "Meezan Bank", "NayaPay", "JazzCash", "Cash in Hand"
  type: FinancialAccountType;
  balance: number;
  /** User-typed payment methods for this wallet (1..5). Seeded by name/type on migration; editable at setup and later. */
  paymentMethods?: string[];
  createdAt: string;
}

/** One category definition in the P1 categories store. `sub` absent = a main category. */
export interface CategoryDefinition {
  id: string;
  main: string;
  sub?: string;
  isCustom: boolean;
  createdAt: string;
}

export interface FixedObligation {

  id: string;
  title: string; // e.g. "Monthly Rent", "Wifi Bill", "Electricity"
  amount: number;
  dueDateDay: number; // Day of month 1..31
  category: MainCategory;
  isPaid: boolean;
  lastPaidDate?: string;
  notes?: string;
}

export interface Budget {
  id: string;
  category: MainCategory | string;
  limitAmount: number;
  spentAmount: number;
  period: 'monthly' | 'weekly' | 'yearly';
  alertThresholdPercent: number; // e.g. 80 for 80%
}

export interface SavingsGoal {
  id: string;
  title: string;
  targetAmount: number;
  currentAmount: number;
  deadline: string; // YYYY-MM-DD
  category: string;
  icon: string;
  color: string;
  notes?: string;
  /** Auditable contribution history. `currentAmount` is the cache; contributions are the record. */
  contributions?: GoalContribution[];
}

/** One deposit/withdrawal against a goal. walletDelta is the signed wallet move (0 when ledger-only). */
export interface GoalContribution {
  id: string;
  date: string; // ISO string
  amount: number;
  direction: 'in' | 'out';
  accountId?: string;
  walletDeltaApplied?: boolean;
  walletDelta?: number;
  notes?: string;
}

export interface BorrowLendEntry {
  id: string;
  date: string;
  type: 'lent' | 'borrowed' | 'repaid' | 'waived';
  amount: number;
  notes?: string;
}

/**
 * P1 persistent person (borrow/lend). One person, one timeline: the
 * balance can flip between "owes you" and "you owe", settled entries stay
 * in history, and the next loan reopens the SAME person.
 * Net (user's point of view) = sum of entry signedDeltas: lent +, borrowed
 * −, repayment/waived toward zero. See src/lib/money.ts.
 */
export interface BorrowLendPersonEntry {
  id: string;
  date: string; // ISO string
  kind: 'lent' | 'borrowed' | 'repayment' | 'waived';
  amount: number;
  notes?: string;
  /** Signed contribution to the person's net, computed at write time (see money.ts). */
  signedDelta?: number;
  /** True when this entry moved a wallet balance. Default false (ledger-only). */
  walletAffected?: boolean;
  walletId?: string;
  /** Signed wallet move actually applied (0 when ledger-only / waived). */
  walletDelta?: number;
  /** Transaction id of the linked wallet record, when wallet-affected. */
  linkedTransactionId?: string;
  /**
   * v4.1: false hides this entry from the person's timeline (and hides
   * its linked history record). Totals and person net are unchanged.
   * Undefined = shown (all pre-v4.1 entries).
   */
  includeInHistory?: boolean;
}

export interface BorrowLendPerson {
  id: string;
  name: string;
  phone?: string;
  notes?: string;
  createdAt: string;
  entries: BorrowLendPersonEntry[];
}

/** One member's share of a group expense. `paid` = amount that member actually paid toward this expense. */
export interface GroupExpenseSplit {
  personId: string;
  amount: number;
  paid: number;
}

export interface GroupExpense {
  id: string;
  date: string; // ISO string
  description: string;
  payerPersonId: string;
  totalAmount: number;
  mode: 'equal' | 'daily';
  splits: GroupExpenseSplit[];
  walletAffected?: boolean;
  walletId?: string;
  walletDelta?: number;
  linkedTransactionId?: string;
  notes?: string;
  /**
   * v4.3 daily-record fields. `meal` is the meal/item label for a
   * daily record (Breakfast/Lunch/Dinner/Other); `presentMemberIds`
   * is who was present that day — splits cover exactly those
   * members, and absent members owe nothing for the record.
   * Legacy expenses have neither field; readers fall back to the
   * split ids as the present set and no meal label.
   */
  meal?: 'Breakfast' | 'Lunch' | 'Dinner' | 'Other';
  presentMemberIds?: string[];
  /**
   * v4.1: false hides this expense from the group's expense list (and
   * hides its linked history record). Group totals/balances unchanged.
   * Undefined = shown (all pre-v4.1 expenses).
   */
  includeInHistory?: boolean;
}

/**
 * v4.3 group payment (month-end / 15-day payment, Hamza's flow): one
 * member pays an amount into the GROUP POT — not to one person, and
 * not tied to a single day's record. It reduces only that member's
 * pending amount; it never enters expense totals and never moves a
 * wallet. A payment to one specific member is a GroupSettlement
 * instead (see recordGroupSettlement); the two lists are shown
 * together as "Payment history" in the UI and both feed the ledger.
 */
export interface GroupPayment {
  id: string;
  date: string; // ISO string
  personId: string;
  amount: number;
  /** How it was paid, e.g. Cash / Online / Card — user-typed, optional. */
  method?: string;
  notes?: string;
  includeInHistory?: boolean;
  createdAt: string;
}

/**
 * A first-class settlement payment inside a group (v4.2, D11): one member
 * pays another to clear part of a balance. Wallet-neutral by default,
 * history-visible by default, applied in balance computation, and NEVER
 * counted in expense totals. Editing/deleting expenses is no longer the
 * only way to clear a balance.
 */
export interface GroupSettlement {
  id: string;
  date: string; // ISO string
  fromPersonId: string;
  toPersonId: string;
  amount: number;
  notes?: string;
  includeInHistory?: boolean;
  createdAt: string;
}

/**
 * A borrow/lend group (e.g. a hostel mess). The group ledger is SEPARATE
 * from person lent/borrowed nets — group activity never changes them.
 * Members are BorrowLendPerson ids; a member removed with a non-zero
 * group balance is blocked, and removed members stay visible as removed.
 */
export interface BorrowLendGroup {
  id: string;
  name: string;
  memberIds: string[];
  removedMemberIds?: string[];
  expenses: GroupExpense[];
  /** Recorded settlement payments (v4.2). Absent = none yet. */
  settlements?: GroupSettlement[];
  /** v4.3 pot payments (see GroupPayment). Absent = none yet. */
  payments?: GroupPayment[];
  /**
   * v4.3 month cycle. 'active' (default, editable) or 'archived'
   * (read-only: totals frozen, kept separate from the next month's
   * group, still viewable and shareable). Absent = active.
   */
  status?: 'active' | 'archived';
  /** ISO timestamp when the group was closed/archived, if any. */
  archivedAt?: string;
  /** Id of the group this group was closed from (the previous month), if any. */
  previousGroupId?: string;
  /** Human period label, e.g. "December 2026", shown in statements. Optional. */
  periodLabel?: string;
  createdAt: string;
}

export interface BorrowLendItem {
  id: string;
  personName: string;
  type: 'borrowed' | 'lent'; // borrowed = money you owe someone else; lent = someone owes you
  totalAmount: number;
  repaidAmount: number;
  waivedAmount?: number;
  dueDate: string;
  contactPhone?: string;
  notes?: string;
  status: 'active' | 'settled';
  createdAt: string;
  entries?: BorrowLendEntry[];
}

export interface UserProfile {
  name: string;
  username: string;
  email: string;
  avatarUrl: string;
  currencySymbol: string;
  currencyCode: string;
  isPinProtected: boolean;
  /**
   * SHA-256 hash of the 4-digit device PIN (salt stored separately on the
   * device, never in a backup). The PIN is a local device lock, not
   * encryption. v3.1.0 stored a plain `pinCode` here; v3.2 migrates it
   * on first unlock and never stores it again.
   */
  pinHash?: string;
  themeMode: 'light' | 'dark' | 'system';
  firebaseSyncEnabled: boolean;
  lastSyncTimestamp?: string;
  savedCustomCategories?: string[];
  isLoggedIn?: boolean;

  /** Address used by Settings -> Email a Backup. */
  syncEmail?: string;
  /** ISO timestamp of the last successful backup export/share. */
  lastBackupAt?: string;
  /** Warn in Settings when a backup is older than this many days. 0 = off. */
  backupReminderDays?: number;
  /** Masks every money figure on screen. Toggled from the dashboard. */
  hideBalance?: boolean;
  /** True once the new-user "add your banks/wallets/cash" wizard has run (or been skipped). */
  hasCompletedAccountSetup?: boolean;
  /** Google account email once Drive backup is connected. */
  googleEmail?: string;
  /**
   * The user's OWN Google OAuth Client ID for Drive sync (v3.3 flow,
   * restored in v4.2). Runtime setting only: stored on this device,
   * NEVER hardcoded, NEVER written into a backup file (stripped on
   * export/import like other local-only credentials).
   */
  googleClientId?: string;
  /** ISO timestamp of the last successful Google Drive sync. */
  lastCloudSyncAt?: string;
  /** User's own free Gemini API key — enables real-time AI chat directly
   *  from the device, with no server required (works inside the APK). */
  geminiApiKey?: string;

  // --- AI providers (P3, v3.2) -------------------------------------------
  /** Selected AI provider. Absent = 'gemini' (legacy behaviour for users
   *  who already have a Gemini key). 'offline' = on-device engine only. */
  aiProvider?: 'gemini' | 'groq' | 'openai' | 'custom' | 'offline';
  /** Per-provider model ids — editable in Settings, never assumed permanent. */
  aiModelGemini?: string;
  aiModelGroq?: string;
  aiModelOpenai?: string;
  aiModelCustom?: string;
  /** Per-provider keys. Local-only, never in backups/sync snapshots/logs. */
  groqApiKey?: string;
  openaiApiKey?: string;
  customApiKey?: string;
  /** OpenAI-compatible base URL for the Custom provider (user-typed). */
  customBaseUrl?: string;

  // --- Supabase sync (P3, v3.2) -------------------------------------------
  /** The user's OWN free Supabase project URL. Never a hardcoded value,
   *  never the service_role key, never in backups/sync snapshots. */
  supabaseUrl?: string;
  /** The project's publishable/anon key (sb_publishable_… / anon JWT).
   *  NEVER paste a service_role / sb_secret_ key here — the app refuses
   *  to save one (see src/lib/supabaseSync.ts). */
  supabaseAnonKey?: string;
  /** Email used for Supabase email/password sign-in on this device. */
  supabaseEmail?: string;
  /** ISO timestamp of the last successful Supabase sync (local only). */
  lastSupabaseSyncAt?: string;
}

export interface AiInsight {
  healthScore: number;
  summary: string;
  highlights: string[];
  suggestions: string[];
  spendingHabitRisk: 'low' | 'medium' | 'high';
  predictedNextMonthExpense: number;
  /** 'live' = a provider answered; 'offline' = built from on-device records only. */
  source?: 'live' | 'offline';
}

export interface ChatMessage {
  id: string;
  sender: 'user' | 'assistant';
  text: string;
  timestamp: string;
  isOfflineResponse?: boolean;
}

/** A single restock or consumption event against a tracked item. */
export type ItemLogType = 'restock' | 'consume';

export interface ItemLogEntry {
  id: string;
  type: ItemLogType;
  quantity: number;
  date: string; // ISO string
  /** Money spent on this restock. Not meaningful for a 'consume' entry. */
  cost?: number;
  notes?: string;
}

/** A simple consumable stock item — snacks, toiletries, anything bought in
 *  bulk and used up over time (e.g. "Lays Chips", "Digestive Biscuits"). */
export interface TrackedItem {
  id: string;
  name: string;
  unit: string; // e.g. "packs", "pcs", "bottles"
  currentQuantity: number;
  createdAt: string;
  logs: ItemLogEntry[];
}
