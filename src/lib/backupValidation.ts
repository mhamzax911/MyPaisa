/**
 * Backup validation + secret stripping (P0, v3.2).
 *
 * Pure functions, no DOM/storage access, so they can be exercised from
 * Node (scripts/verify-p0.ts) as well as from the storage engine.
 *
 * Rules:
 *  - schemaVersion missing / 2 / 3 are accepted (v2 = the 3.1.0 shape).
 *    Any other present value is rejected with a specific message.
 *  - The file must look like a My Paisa backup (appName check, when present).
 *  - Every store array is validated record-by-record: objects with a
 *    non-empty string id, finite amounts, and parseable dates. Invalid
 *    records are DROPPED (never crash, never written) and counted, with
 *    the first reason kept for the message. A file with no valid records
 *    at all is rejected and writes nothing.
 *  - Secrets are stripped from the profile and saved accounts: PIN hash,
 *    any legacy plain PIN, AI keys, Supabase credentials, Google tokens,
 *    and any other key that looks like a token/secret. Stripping happens
 *    on export AND on import; a PIN is never restored from a file.
 */

import type {
  BorrowLendGroup,
  BorrowLendPerson,
  Budget,
  BorrowLendItem,
  CategoryDefinition,
  FinancialAccount,
  FinancialMemory,
  FixedObligation,
  SavingsGoal,
  TrackedItem,
  Transaction,
  UserAccount,
  UserProfile,
} from '../types';

/** Keys that must never appear in a backup file, even if a future phase adds them. */
const SECRET_KEY_PATTERN = /(pinCode|pinHash|token|secret|apiKey|api_key|supabase|password|credential|session)/i;

/**
 * Exact field names stripped even when they do not match the pattern
 * above (P3): every per-provider AI key, the Custom base URL, and the
 * Supabase project URL/key. Provider/model SELECTIONS are not secrets
 * and are kept, so a restore preserves the user's choice — only the
 * credentials must be re-entered per device.
 */
const SECRET_FIELD_NAMES = new Set([
  'geminiApiKey',
  'groqApiKey',
  'openaiApiKey',
  'customApiKey',
  'customBaseUrl',
  'supabaseUrl',
  'supabaseAnonKey',
  'supabaseServiceKey',
  'supabaseSecretKey',
  'pinCode',
  'pinHash',
]);

function isSecretField(key: string): boolean {
  return SECRET_FIELD_NAMES.has(key) || SECRET_KEY_PATTERN.test(key);
}

export function stripSecretsFromProfile(profile: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(profile)) {
    if (isSecretField(key)) continue;
    out[key] = value;
  }
  return out;
}

export function stripSecretsFromAccount(account: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(account)) {
    if (isSecretField(key)) continue;
    out[key] = value;
  }
  return out;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasId(value: Record<string, unknown>): boolean {
  return typeof value.id === 'string' && value.id.trim().length > 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isParseableDate(value: unknown): boolean {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}

const TRANSACTION_TYPES = new Set(['income', 'expense', 'borrow', 'lend', 'transfer']);

/** Returns a reason string when the record is invalid, or null when valid. */
type RecordValidator = (rec: Record<string, unknown>) => string | null;

const VALIDATORS: Record<string, RecordValidator> = {
  transactions: (r) => {
    if (!hasId(r)) return 'missing id';
    if (!isNonEmptyString(r.title)) return 'missing title';
    if (!isFiniteNumber(r.amount)) return 'amount is not a finite number';
    if (typeof r.type !== 'string' || !TRANSACTION_TYPES.has(r.type)) return 'invalid type';
    if (!isNonEmptyString(r.mainCategory)) return 'missing mainCategory';
    if (!isNonEmptyString(r.category)) return 'missing category';
    if (!isParseableDate(r.date)) return 'date is not parseable';
    if (r.type === 'transfer' && (!isNonEmptyString(r.fromAccountId) || !isNonEmptyString(r.toAccountId))) {
      return 'transfer is missing fromAccountId/toAccountId';
    }
    return null;
  },
  budgets: (r) => {
    if (!hasId(r)) return 'missing id';
    if (!isNonEmptyString(r.category)) return 'missing category';
    if (!isFiniteNumber(r.limitAmount)) return 'limitAmount is not a finite number';
    if (r.spentAmount !== undefined && !isFiniteNumber(r.spentAmount)) return 'spentAmount is not a finite number';
    return null;
  },
  goals: (r) => {
    if (!hasId(r)) return 'missing id';
    if (!isNonEmptyString(r.title)) return 'missing title';
    if (!isFiniteNumber(r.targetAmount)) return 'targetAmount is not a finite number';
    if (!isFiniteNumber(r.currentAmount)) return 'currentAmount is not a finite number';
    return null;
  },
  borrowLend: (r) => {
    if (!hasId(r)) return 'missing id';
    if (!isNonEmptyString(r.personName)) return 'missing personName';
    if (!isFiniteNumber(r.totalAmount)) return 'totalAmount is not a finite number';
    if (!isFiniteNumber(r.repaidAmount)) return 'repaidAmount is not a finite number';
    return null;
  },
  fixedObligations: (r) => {
    if (!hasId(r)) return 'missing id';
    if (!isNonEmptyString(r.title)) return 'missing title';
    if (!isFiniteNumber(r.amount)) return 'amount is not a finite number';
    if (typeof r.dueDateDay !== 'number' || !Number.isInteger(r.dueDateDay) || r.dueDateDay < 1 || r.dueDateDay > 31) {
      return 'dueDateDay must be an integer from 1 to 31';
    }
    return null;
  },
  memories: (r) => {
    if (!hasId(r)) return 'missing id';
    if (!isNonEmptyString(r.title)) return 'missing title';
    if (!isParseableDate(r.date)) return 'date is not parseable';
    return null;
  },
  savedAccounts: (r) => {
    if (!hasId(r)) return 'missing id';
    if (!isNonEmptyString(r.username)) return 'missing username';
    if (!isNonEmptyString(r.name)) return 'missing name';
    return null;
  },
  trackedItems: (r) => {
    if (!hasId(r)) return 'missing id';
    if (!isNonEmptyString(r.name)) return 'missing name';
    if (!isFiniteNumber(r.currentQuantity)) return 'currentQuantity is not a finite number';
    return null;
  },
  financialAccounts: (r) => {
    if (!hasId(r)) return 'missing id';
    if (!isNonEmptyString(r.name)) return 'missing name';
    if (!isFiniteNumber(r.balance)) return 'balance is not a finite number';
    if (
      r.paymentMethods !== undefined &&
      (!Array.isArray(r.paymentMethods) ||
        r.paymentMethods.length > 5 ||
        r.paymentMethods.some((m: unknown) => typeof m !== 'string'))
    ) {
      return 'paymentMethods must be a list of at most 5 strings';
    }
    return null;
  },
  categories: (r) => {
    if (!hasId(r)) return 'missing id';
    if (!isNonEmptyString(r.main)) return 'missing main category';
    if (r.sub !== undefined && typeof r.sub !== 'string') return 'sub must be a string';
    return null;
  },
  borrowLendPersons: (r) => {
    if (!hasId(r)) return 'missing id';
    if (!isNonEmptyString(r.name)) return 'missing name';
    if (r.entries !== undefined && !Array.isArray(r.entries)) return 'entries must be a list';
    if (Array.isArray(r.entries)) {
      for (const e of r.entries) {
        if (!isRecord(e as unknown)) return 'entry is not an object';
        const er = e as unknown as Record<string, unknown>;
        if (!isFiniteNumber(er.amount)) return 'entry amount is not a finite number';
      }
    }
    return null;
  },
  borrowLendGroups: (r) => {
    if (!hasId(r)) return 'missing id';
    if (!isNonEmptyString(r.name)) return 'missing name';
    if (r.memberIds !== undefined && !Array.isArray(r.memberIds)) return 'memberIds must be a list';
    if (r.expenses !== undefined && !Array.isArray(r.expenses)) return 'expenses must be a list';
    return null;
  },
};

export interface SkippedRecord {
  store: string;
  id: string;
  reason: string;
}

export interface ValidatedBackupData {
  transactions: Transaction[];
  budgets: Budget[];
  goals: SavingsGoal[];
  borrowLend: BorrowLendItem[];
  fixedObligations: FixedObligation[];
  memories: FinancialMemory[];
  savedAccounts: UserAccount[];
  trackedItems: TrackedItem[];
  financialAccounts: FinancialAccount[];
  categories: CategoryDefinition[];
  borrowLendPersons: BorrowLendPerson[];
  borrowLendGroups: BorrowLendGroup[];
  /** Stripped profile (no PIN/keys), or undefined when the file has none. */
  userProfile?: UserProfile;
}

export type BackupValidationResult =
  | { ok: true; data: ValidatedBackupData; skipped: SkippedRecord[]; restored: number }
  | { ok: false; message: string };

const STORE_KEYS = Object.keys(VALIDATORS);

/**
 * Validate a parsed backup object. Never throws on malformed input.
 * Callers must write NOTHING when this returns ok:false.
 */
export function validateBackupObject(parsed: unknown): BackupValidationResult {
  if (!isRecord(parsed)) {
    return { ok: false, message: 'That file is not a My Paisa backup: expected a JSON object.' };
  }

  // Schema / version gate. Missing version = v2-era file (3.1.0 exports
  // carry schemaVersion 2; even older shapes carry none). Anything else
  // is a file from a newer/unknown format — refuse rather than guess.
  if (parsed.schemaVersion !== undefined) {
    if (typeof parsed.schemaVersion !== 'number' || !Number.isInteger(parsed.schemaVersion)) {
      return { ok: false, message: 'That backup has an invalid schema version. It cannot be restored.' };
    }
    if (parsed.schemaVersion !== 2 && parsed.schemaVersion !== 3) {
      return {
        ok: false,
        message: `Backup schema version ${parsed.schemaVersion} is not supported by this version of My Paisa. Restore it with the My Paisa version that created it, or export a fresh backup from that version first.`,
      };
    }
  }

  if (parsed.appName !== undefined && typeof parsed.appName === 'string' && parsed.appName.trim().length > 0) {
    if (parsed.appName !== 'My Paisa' && parsed.appName !== 'MoneyPilot') {
      return {
        ok: false,
        message: `This file does not look like a My Paisa backup (app: "${parsed.appName}"). No data was changed.`,
      };
    }
  }

  const skipped: SkippedRecord[] = [];
  const data: ValidatedBackupData = {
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
  };

  let restored = 0;

  for (const key of STORE_KEYS) {
    const value = parsed[key];
    if (value === undefined) continue;
    if (!Array.isArray(value)) {
      return {
        ok: false,
        message: `Invalid record in "${key}": expected a list of records. No data was changed.`,
      };
    }
    const validate = VALIDATORS[key];
    for (let i = 0; i < value.length; i++) {
      const rec = value[i];
      if (!isRecord(rec)) {
        skipped.push({ store: key, id: `#${i}`, reason: 'record is not an object' });
        continue;
      }
      const reason = validate(rec);
      if (reason) {
        skipped.push({
          store: key,
          id: typeof rec.id === 'string' ? rec.id : `#${i}`,
          reason,
        });
        continue;
      }
      (data[key as keyof ValidatedBackupData] as unknown[]).push(rec as never);
      restored += 1;
    }
  }

  // Profile: accept `userProfile` (current) or legacy `profile`. Secrets are
  // stripped here; the storage engine then decides whether to keep the
  // device's current PIN/keys (normal restore) or clear them (lock-screen
  // restore). A PIN is never taken from the file.
  const rawProfile = parsed.userProfile ?? parsed.profile;
  if (rawProfile !== undefined) {
    if (!isRecord(rawProfile)) {
      return { ok: false, message: 'Invalid record in "userProfile": expected an object. No data was changed.' };
    }
    data.userProfile = stripSecretsFromProfile(rawProfile) as unknown as UserProfile;
  }

  // Strip secrets from saved accounts too (a v2 file may carry a plain PIN
  // per account); the engine may re-attach the device's current hashes.
  data.savedAccounts = data.savedAccounts.map(
    (a) => stripSecretsFromAccount(a as unknown as Record<string, unknown>) as unknown as UserAccount
  );

  if (restored === 0 && !data.userProfile) {
    return {
      ok: false,
      message: 'No My Paisa records were found in that file. No data was changed.',
    };
  }

  return { ok: true, data, skipped, restored };
}

/** Human-readable restore summary, including any skipped invalid records. */
export function restoreSummary(restored: number, skipped: SkippedRecord[]): string {
  let msg = `Restored ${restored} record(s) successfully.`;
  if (skipped.length > 0) {
    const first = skipped[0];
    msg += ` Skipped ${skipped.length} invalid record(s) (first: ${first.store} "${first.id}" — ${first.reason}).`;
  }
  return msg;
}
