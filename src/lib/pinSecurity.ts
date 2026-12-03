/**
 * PIN security helpers (P0, v3.2).
 *
 * The PIN is a LOCAL DEVICE LOCK, not encryption: the ledger itself is
 * stored unencrypted in the browser database, exactly as before. What
 * changed in v3.2 is that the PIN itself is never stored in plain text:
 *
 *   - Only a SHA-256 hash of `salt + ":" + PIN` is kept, on the profile
 *     (`UserProfile.pinHash`) and on saved accounts (`UserAccount.pinHash`).
 *   - The per-device salt lives SEPARATELY from the profile, in localStorage
 *     (mirrored into IndexedDB via StorageEngine.savePinSalt/loadPinSalt),
 *     and is NEVER written into a backup file.
 *   - Backup export/import strip both the hash and any legacy plain PIN.
 *
 * WebCrypto (`crypto.subtle`) needs a secure context. On very old WebViews
 * it may be missing; `hashPin` then returns null and callers must refuse
 * to set/verify a PIN rather than falling back to plain-text storage.
 * That path is UNVERIFIED on a real device — see the P0 report.
 */

const SALT_KEY = 'mypaisa_pin_salt';
const LOCK_KEY = 'mypaisa_pin_lock';

export const MAX_PIN_ATTEMPTS = 5;
export const PIN_LOCK_MS = 30_000;

export interface PinLockState {
  failedAttempts: number;
  /** Epoch ms until which the keypad stays disabled, or 0 when not locked. */
  lockUntil: number;
}

/* ------------------------------------------------------------------ */
/*  Storage abstraction: localStorage when available, memory fallback  */
/*  (the fallback exists so these helpers stay testable under Node).    */
/* ------------------------------------------------------------------ */

const memoryFallback = new Map<string, string>();

function lsGet(key: string): string | null {
  try {
    if (typeof localStorage !== 'undefined') return localStorage.getItem(key);
  } catch {
    /* storage blocked — fall through to memory */
  }
  return memoryFallback.get(key) ?? null;
}

function lsSet(key: string, value: string): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(key, value);
      return;
    }
  } catch {
    /* ignore — memory fallback below */
  }
  memoryFallback.set(key, value);
}

function lsRemove(key: string): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
  memoryFallback.delete(key);
}

/* ------------------------------------------------------------------ */
/*  Salt                                                                */
/* ------------------------------------------------------------------ */

export function generateSalt(): string {
  const bytes = new Uint8Array(16);
  const cryptoObj = globalThis.crypto;
  if (cryptoObj?.getRandomValues) {
    cryptoObj.getRandomValues(bytes);
  } else {
    // Last-resort entropy when WebCrypto is entirely absent. The hash
    // still requires the salt, but this path is weaker — callers that
    // need a strong guarantee should check hashPin() != null instead,
    // which is the real gate (it needs crypto.subtle).
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The per-device salt, or null when none has been stored yet. */
export function getStoredSalt(): string | null {
  return lsGet(SALT_KEY);
}

export function storeSalt(salt: string): void {
  lsSet(SALT_KEY, salt);
}

export function clearStoredSalt(): void {
  lsRemove(SALT_KEY);
}

/* ------------------------------------------------------------------ */
/*  Hashing                                                             */
/* ------------------------------------------------------------------ */

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * SHA-256 hex digest of `${salt}:${pin}`. Returns null when WebCrypto is
 * unavailable (non-secure context / old WebView) — callers must treat
 * that as "cannot set or verify a PIN", never as "store it plain".
 */
export async function hashPin(pin: string, salt: string): Promise<string | null> {
  try {
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) return null;
    const data = new TextEncoder().encode(`${salt}:${pin}`);
    return toHex(await subtle.digest('SHA-256', data));
  } catch {
    return null;
  }
}

export async function verifyPin(pin: string, hash: string, salt: string): Promise<boolean> {
  const computed = await hashPin(pin, salt);
  if (computed === null) return false;
  if (computed.length !== hash.length) return false;
  // Constant-time-ish comparison over the fixed-length hex strings.
  let diff = 0;
  for (let i = 0; i < computed.length; i++) diff |= computed.charCodeAt(i) ^ hash.charCodeAt(i);
  return diff === 0;
}

/* ------------------------------------------------------------------ */
/*  Brute-force lockout state (persisted, survives reload)              */
/* ------------------------------------------------------------------ */

export function getPinLockState(): PinLockState {
  try {
    const raw = lsGet(LOCK_KEY);
    if (!raw) return { failedAttempts: 0, lockUntil: 0 };
    const parsed = JSON.parse(raw) as Partial<PinLockState>;
    return {
      failedAttempts: Number.isFinite(parsed.failedAttempts) ? Math.max(0, parsed.failedAttempts as number) : 0,
      lockUntil: Number.isFinite(parsed.lockUntil) ? Math.max(0, parsed.lockUntil as number) : 0,
    };
  } catch {
    return { failedAttempts: 0, lockUntil: 0 };
  }
}

function setPinLockState(state: PinLockState): void {
  lsSet(LOCK_KEY, JSON.stringify(state));
}

export function clearPinLockState(): void {
  lsRemove(LOCK_KEY);
}

/** True while a lock is in force. An expired lock is cleared (but the attempt count is kept — see recordPinFailure). */
export function isPinLocked(now = Date.now()): boolean {
  const state = getPinLockState();
  if (state.lockUntil > now) return true;
  if (state.lockUntil !== 0) {
    // Lock expired: release the lock, keep the attempt count so the next
    // wrong PIN locks again immediately (count only resets on success).
    setPinLockState({ failedAttempts: state.failedAttempts, lockUntil: 0 });
  }
  return false;
}

/** Remaining lock time in whole seconds, or 0 when not locked. */
export function pinLockRemainingSeconds(now = Date.now()): number {
  const state = getPinLockState();
  if (state.lockUntil <= now) return 0;
  return Math.ceil((state.lockUntil - now) / 1000);
}

/**
 * Record a failed attempt. At MAX_PIN_ATTEMPTS (and every attempt after
 * that while the count is not reset) a 30-second lock starts.
 * Returns the updated state.
 */
export function recordPinFailure(now = Date.now()): PinLockState {
  const state = getPinLockState();
  const failedAttempts = state.failedAttempts + 1;
  const lockUntil = failedAttempts >= MAX_PIN_ATTEMPTS ? now + PIN_LOCK_MS : 0;
  const next: PinLockState = { failedAttempts, lockUntil };
  setPinLockState(next);
  return next;
}

/** Reset the counter + lock after a successful unlock. */
export function resetPinFailures(): void {
  clearPinLockState();
}
