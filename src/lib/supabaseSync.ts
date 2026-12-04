/**
 * Supabase sync (P3, v3.2) — PRIMARY sync path.
 *
 * The user creates their OWN free Supabase project and pastes its URL +
 * publishable (anon) key into Settings. Nothing is hardcoded, no account
 * is created by this code, and sync never runs until it is configured.
 *
 * Security rules (do not weaken):
 *  - NEVER the service_role / sb_secret_ key. looksLikeServiceKey()
 *    refuses to save/use one, and the UI warns never to paste it.
 *  - The snapshot is the v3 backup JSON produced by exportBackup(),
 *    which already strips the PIN hash, all AI keys and the Supabase
 *    URL/key. stripSnapshotSecrets() re-strips defensively here too,
 *    so no sync code path can ever upload a credential.
 *  - Auth is email + password via Supabase Auth (works in a WebView,
 *    unlike Google OAuth). One row per user, guarded by RLS — see
 *    SUPABASE_SQL and SYNC.md for the exact policy.
 *  - Conflict rule: remote newer AND local dirty → ask the user
 *    ("Keep mine / Keep theirs"). Never silently overwrite either side.
 *    Downloading first always takes a local auto-backup (the caller
 *    does this before calling importBackup).
 *  - Sign-out never wipes local data.
 *
 * @supabase/supabase-js is pinned to 2.120.0 in package.json and loaded
 * via dynamic import so a failure to load it cannot break the app
 * bundle; the rest of the app never imports the SDK directly.
 */

import type { UserProfile } from '../types';
import { stripSecretsFromProfile } from './backupValidation';
import { uid } from './id';

export const SUPABASE_TABLE = 'mypaisa_snapshots';

/**
 * Exact setup SQL. This string is shown copyable in Settings and
 * reproduced verbatim in SYNC.md — keep the two in sync (verify:p3
 * checks both contain the RLS policy). Run it once in the Supabase
 * SQL editor of the user's own project.
 */
export const SUPABASE_SQL = `-- My Paisa sync table (run once in Supabase: SQL Editor -> New query)
create table if not exists public.mypaisa_snapshots (
  user_id uuid primary key references auth.users (id) on delete cascade,
  snapshot jsonb not null,
  updated_at timestamptz not null default now()
);

alter table public.mypaisa_snapshots enable row level security;

drop policy if exists "Users can manage only their own snapshot" on public.mypaisa_snapshots;

create policy "Users can manage only their own snapshot"
  on public.mypaisa_snapshots
  for all
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);`;

export interface SyncResult {
  ok: boolean;
  message: string;
}

export interface RemoteSnapshot {
  json: string;
  updatedAt: string;
}

const META_KEY = 'mypaisa_sync_meta';

export interface SyncMeta {
  lastSyncAt: string | null;
  lastSyncedHash: string | null;
  deviceId: string;
}

function lsGet(key: string): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function lsSet(key: string, value: string): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, value);
  } catch {
    /* storage unavailable — sync meta is best-effort */
  }
}

export function getSyncMeta(): SyncMeta {
  try {
    const raw = lsGet(META_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<SyncMeta>;
      if (typeof parsed.deviceId === 'string' && parsed.deviceId) {
        return {
          lastSyncAt: parsed.lastSyncAt ?? null,
          lastSyncedHash: parsed.lastSyncedHash ?? null,
          deviceId: parsed.deviceId,
        };
      }
    }
  } catch {
    /* fall through to a fresh meta object */
  }
  const meta: SyncMeta = { lastSyncAt: null, lastSyncedHash: null, deviceId: uid('device') };
  lsSet(META_KEY, JSON.stringify(meta));
  return meta;
}

export function setSyncMeta(patch: Partial<SyncMeta>): SyncMeta {
  const meta = { ...getSyncMeta(), ...patch };
  lsSet(META_KEY, JSON.stringify(meta));
  return meta;
}

/**
 * Canonicalise a snapshot string before hashing (P1-2, v4.2): parse,
 * sort object keys recursively, and drop volatile fields (exportedAt /
 * last-sync timestamps) so two serialisations of the SAME content hash
 * identically. Unparseable input falls back to the raw string, so the
 * hash never throws.
 */
export function canonicalizeSnapshot(text: string): string {
  try {
    const parsed: unknown = JSON.parse(text);
    const sort = (v: unknown): unknown => {
      if (Array.isArray(v)) return v.map(sort);
      if (v && typeof v === 'object') {
        const out: Record<string, unknown> = {};
        for (const k of Object.keys(v as Record<string, unknown>).sort()) {
          if (k === 'exportedAt' || k === 'lastSyncAt' || k === 'lastSupabaseSyncAt' || k === 'lastCloudSyncAt') continue;
          out[k] = sort((v as Record<string, unknown>)[k]);
        }
        return out;
      }
      return v;
    };
    return JSON.stringify(sort(parsed));
  } catch {
    return text;
  }
}

/** Cheap content hash (FNV-1a + length) over the CANONICALISED snapshot — used only to detect "did local data change since the last sync". */
export function snapshotHash(text: string): string {
  const canonical = canonicalizeSnapshot(text);
  let h = 0x811c9dc5;
  for (let i = 0; i < canonical.length; i++) {
    h ^= canonical.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${(h >>> 0).toString(16)}:${canonical.length}`;
}

/** In-flight sync lock (P0-3 i): manual "Sync now" and auto-sync can never race each other. A second caller gets a plain "already syncing" result. */
let syncInFlight = false;
export function isSyncInFlight(): boolean {
  return syncInFlight;
}
export async function withSyncLock<T>(fn: () => Promise<T>): Promise<{ locked: boolean; result?: T }> {
  if (syncInFlight) return { locked: true };
  syncInFlight = true;
  try {
    return { locked: false, result: await fn() };
  } finally {
    syncInFlight = false;
  }
}

/** Classify a sync failure so the UI can say what actually happened (P1-3): session expiry, network, paused/deleted project, or a data/RLS problem. */
export type SyncErrorKind = 'session' | 'network' | 'project' | 'data' | 'unknown';
export function classifySyncError(message: string, status?: number): SyncErrorKind {
  const m = message.toLowerCase();
  if (status === 401 || status === 403 || /jwt|expired|session|unauthori|not signed in|refresh token/i.test(m)) return 'session';
  if (/fetch failed|network|econnrefused|enotfound|failed to fetch|offline|timeout|abort/i.test(m)) return 'network';
  if (/paused|project.*not.*found|does not exist|name or service not known|dns/i.test(m)) return 'project';
  if (/relation|row level|rls|policy|permission|table/i.test(m)) return 'data';
  return 'unknown';
}

/** Guided copy for raw PostgREST/RLS failures (P2): what to do + where the SQL lives, instead of the raw error. */
export function friendlySyncError(message: string, status?: number): string {
  const kind = classifySyncError(message, status);
  if (kind === 'session') return 'Your Supabase session expired (or you are signed out). Sign in again in Settings → Supabase Sync, then retry. Nothing was overwritten.';
  if (kind === 'network') return 'Could not reach Supabase. Check your internet connection and that the project URL is correct, then retry.';
  if (kind === 'project') return 'Supabase could not find this project (it may be paused — free projects pause after inactivity). Open the project in the Supabase dashboard to resume it, then retry.';
  if (kind === 'data')
    return 'Supabase refused the sync (usually the sync table or its row-level-security policy is missing). In Supabase, open the SQL Editor, paste the setup SQL shown in Settings → Supabase Sync, and run it once — then retry.';
  return `Sync failed: ${message}`;
}

/**
 * Detect a key that must never be used: Supabase secret keys start with
 * `sb_secret_`, and legacy service_role keys are JWTs whose payload
 * role is `service_role`. The anon/publishable key has role `anon`.
 * Detection is best-effort (a malformed key is rejected by Supabase
 * itself); the UI warning is the primary guard.
 */
export function looksLikeServiceKey(key: string): boolean {
  const k = key.trim();
  if (!k) return false;
  if (k.startsWith('sb_secret_')) return true;
  if (/service_role/i.test(k)) return true;
  const parts = k.split('.');
  if (parts.length === 3) {
    try {
      // No Buffer in a browser/WebView (P1-1): base64url-decode with
      // atob + TextDecoder instead.
      const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const binary = atob(b64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      const payload = JSON.parse(new TextDecoder().decode(bytes));
      if (payload?.role === 'service_role') return true;
    } catch {
      /* not a decodable JWT — leave it to Supabase to reject */
    }
  }
  return false;
}

/**
 * Non-blocking warning for a URL that is valid https but is not a
 * standard *.supabase.co host (self-hosted / custom domain, P2-1).
 * Shown as guidance, never as a hard error — the hard error is only
 * for missing/invalid/non-https URLs.
 */
export function supabaseConfigWarning(profile: UserProfile): string | null {
  const url = (profile.supabaseUrl ?? '').trim();
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'https:' && !parsed.hostname.endsWith('.supabase.co')) {
      return 'That URL does not end in .supabase.co — fine for a self-hosted Supabase, but double-check it is really your project URL.';
    }
  } catch {
    return null;
  }
  return null;
}

export function supabaseConfigError(profile: UserProfile): string | null {
  const url = (profile.supabaseUrl ?? '').trim();
  const key = (profile.supabaseAnonKey ?? '').trim();
  if (!url && !key) return null; // not configured at all — setup guidance, not an error
  if (!url) return 'Supabase URL is missing. Paste your project URL from the Supabase dashboard.';
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return 'Supabase URL must start with https://';
  } catch {
    return 'Supabase URL is not a valid URL. Copy it again from Project Settings → API.';
  }
  if (!key) return 'Supabase anon key is missing. Paste the publishable key from Project Settings → API.';
  if (looksLikeServiceKey(key)) {
    return 'That looks like a service_role / secret key. NEVER paste a service key into the app — it would give anyone full access to your database. Use the publishable (anon) key only.';
  }
  return null;
}

export function isSupabaseConfigured(profile: UserProfile): boolean {
  return (
    !!(profile.supabaseUrl ?? '').trim() &&
    !!(profile.supabaseAnonKey ?? '').trim() &&
    supabaseConfigError(profile) === null
  );
}

/**
 * Allowlist for profile fields that may travel in a sync snapshot
 * (P2, v4.2): only display/preference fields survive. Everything else —
 * keys, tokens, emails used for sign-in, sync meta — is dropped, even
 * if a future field name does not match a secret pattern. In
 * particular `supabaseEmail` is NOT in a snapshot: it is a per-device
 * sign-in identifier and is re-entered on each device. (It is also
 * stripped by stripSecretsFromProfile's pattern, but the allowlist is
 * the guarantee.)
 */
const SNAPSHOT_PROFILE_ALLOWLIST = new Set([
  'name',
  'username',
  'avatarUrl',
  'currencySymbol',
  'currencyCode',
  'themeMode',
  'isPinProtected',
  'hideBalance',
  'hasCompletedAccountSetup',
  'backupReminderDays',
  'syncEmail',
  'aiProvider',
  'aiModelGemini',
  'aiModelGroq',
  'aiModelOpenai',
  'aiModelCustom',
  'firebaseSyncEnabled',
  'isLoggedIn',
]);

const SNAPSHOT_ACCOUNT_ALLOWLIST = new Set(['id', 'username', 'name', 'email', 'avatarUrl', 'createdAt']);

/**
 * Defence in depth: re-strip secrets from a snapshot JSON string before
 * upload, even though exportBackup() already stripped them. Returns the
 * original string unchanged when it is not parseable JSON (the caller
 * then fails validation on the server side, not here).
 */
export function stripSnapshotSecrets(snapshotJson: string): string {
  try {
    const parsed = JSON.parse(snapshotJson) as Record<string, unknown>;
    if (parsed && typeof parsed === 'object' && parsed.userProfile && typeof parsed.userProfile === 'object') {
      const raw = parsed.userProfile as Record<string, unknown>;
      const kept: Record<string, unknown> = {};
      for (const k of SNAPSHOT_PROFILE_ALLOWLIST) {
        if (raw[k] !== undefined) kept[k] = raw[k];
      }
      // Defence in depth: even an allowlisted field is re-checked
      // against the pattern stripper, so a future rename cannot leak.
      parsed.userProfile = stripSecretsFromProfile(kept);
    }
    if (Array.isArray(parsed.savedAccounts)) {
      parsed.savedAccounts = parsed.savedAccounts.map((a) => {
        if (typeof a !== 'object' || a === null) return a;
        const raw = a as Record<string, unknown>;
        const kept: Record<string, unknown> = {};
        for (const k of SNAPSHOT_ACCOUNT_ALLOWLIST) {
          if (raw[k] !== undefined) kept[k] = raw[k];
        }
        return stripSecretsFromProfile(kept);
      });
    }
    return JSON.stringify(parsed);
  } catch {
    return snapshotJson;
  }
}

// --- Client (lazy, cached per URL+key) --------------------------------------

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type SupabaseClientLike = any;
let cachedClient: SupabaseClientLike | null = null;
let cachedUrl = '';
let cachedKey = '';

async function getClient(profile: UserProfile): Promise<SupabaseClientLike> {
  const url = (profile.supabaseUrl ?? '').trim();
  const key = (profile.supabaseAnonKey ?? '').trim();
  if (cachedClient && cachedUrl === url && cachedKey === key) return cachedClient;
  const { createClient } = await import('@supabase/supabase-js');
  cachedClient = createClient(url, key, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      storageKey: 'mypaisa-supabase-auth',
    },
  });
  cachedUrl = url;
  cachedKey = key;
  return cachedClient;
}

export function clearSupabaseClientCache(): void {
  cachedClient = null;
  cachedUrl = '';
  cachedKey = '';
}

export async function getSupabaseSessionUser(
  profile: UserProfile
): Promise<{ userId: string; email?: string } | null> {
  if (!isSupabaseConfigured(profile)) return null;
  try {
    const client = await getClient(profile);
    const { data, error } = await client.auth.getSession();
    if (error || !data.session?.user) return null;
    return { userId: data.session.user.id, email: data.session.user.email ?? undefined };
  } catch {
    return null;
  }
}

/** The current Supabase access token, for authenticated server fallbacks (P1-8: Authorization bearer when a token is configured). Null when signed out. */
export async function getSupabaseAccessToken(profile: UserProfile): Promise<string | null> {
  if (!isSupabaseConfigured(profile)) return null;
  try {
    const client = await getClient(profile);
    const { data, error } = await client.auth.getSession();
    if (error || !data.session?.access_token) return null;
    return data.session.access_token;
  } catch {
    return null;
  }
}

/**
 * Auth-state listener (P1-3): the Settings UI subscribes once so a
 * session expiry / sign-out elsewhere updates the displayed session
 * state instead of showing a stale "signed in". Returns an unsubscribe
 * function. The SDK persists the session across restarts; this only
 * reports changes.
 */
export async function subscribeSupabaseAuth(
  profile: UserProfile,
  cb: (user: { userId: string; email?: string } | null) => void
): Promise<() => void> {
  if (!isSupabaseConfigured(profile)) return () => undefined;
  try {
    const client = await getClient(profile);
    const { data } = client.auth.onAuthStateChange((_event: string, session: { user?: { id: string; email?: string } } | null) => {
      cb(session?.user ? { userId: session.user.id, email: session.user.email ?? undefined } : null);
    });
    return () => data.subscription.unsubscribe();
  } catch {
    return () => undefined;
  }
}

export async function supabaseSignUp(
  profile: UserProfile,
  email: string,
  password: string
): Promise<SyncResult & { userId?: string }> {
  if (!isSupabaseConfigured(profile)) {
    return { ok: false, message: 'Supabase is not configured yet. Follow the setup steps in Settings first.' };
  }
  try {
    const client = await getClient(profile);
    const { data, error } = await client.auth.signUp({ email, password });
    if (error) return { ok: false, message: friendlyAuthError(error.message) };
    if (!data.user) return { ok: false, message: 'Sign-up did not return an account. Check your email for a confirmation link, then sign in.' };
    // P1-9: success is only claimed when a session actually exists.
    // With email confirmation ON, signUp returns a user but NO session
    // until the link is clicked — saying "signed in" then would be a lie.
    if (!data.session) {
      return {
        ok: true,
        message:
          'Account created, but email confirmation is required: open the confirmation email from Supabase, click the link, then sign in here. You can resend the confirmation from the sign-in screen if it does not arrive.',
        userId: data.user.id,
      };
    }
    return { ok: true, message: 'Account created and signed in.', userId: data.user.id };
  } catch (e) {
    return { ok: false, message: `Sign-up failed: ${String(e)}` };
  }
}

/** Resend the email-confirmation link, or start a password reset (P1-9). Both are real Supabase Auth flows — no code is generated or checked in the app. */
export async function supabaseResendConfirmation(profile: UserProfile, email: string): Promise<SyncResult> {
  if (!isSupabaseConfigured(profile)) return { ok: false, message: 'Supabase is not configured yet.' };
  try {
    const client = await getClient(profile);
    const { error } = await client.auth.resend({ type: 'signup', email });
    if (error) return { ok: false, message: friendlyAuthError(error.message) };
    return { ok: true, message: 'Confirmation email re-sent. Check your inbox (and spam folder).' };
  } catch (e) {
    return { ok: false, message: `Could not resend the confirmation email: ${String(e)}` };
  }
}

export async function supabaseResetPassword(profile: UserProfile, email: string): Promise<SyncResult> {
  if (!isSupabaseConfigured(profile)) return { ok: false, message: 'Supabase is not configured yet.' };
  try {
    const client = await getClient(profile);
    const { error } = await client.auth.resetPasswordForEmail(email);
    if (error) return { ok: false, message: friendlyAuthError(error.message) };
    return { ok: true, message: 'Password-reset email sent. Open the link in that email to choose a new password.' };
  } catch (e) {
    return { ok: false, message: `Could not send the reset email: ${String(e)}` };
  }
}

export async function supabaseSignIn(
  profile: UserProfile,
  email: string,
  password: string
): Promise<SyncResult & { userId?: string }> {
  if (!isSupabaseConfigured(profile)) {
    return { ok: false, message: 'Supabase is not configured yet. Follow the setup steps in Settings first.' };
  }
  try {
    const client = await getClient(profile);
    const { data, error } = await client.auth.signInWithPassword({ email, password });
    if (error) return { ok: false, message: friendlyAuthError(error.message) };
    if (!data.user) return { ok: false, message: 'Sign-in did not return an account. Try again.' };
    return { ok: true, message: 'Signed in.', userId: data.user.id };
  } catch (e) {
    return { ok: false, message: `Sign-in failed: ${String(e)}` };
  }
}

export async function supabaseSignOut(profile: UserProfile): Promise<SyncResult> {
  try {
    if (isSupabaseConfigured(profile)) {
      const client = await getClient(profile);
      await client.auth.signOut();
    }
  } catch {
    /* sign-out is best-effort; local data is never touched */
  }
  // P2: clear the cached client AND the SDK's persisted session storage
  // so a sign-out cannot leave a stale session behind for the next call.
  clearSupabaseClientCache();
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem('mypaisa-supabase-auth');
  } catch {
    /* best effort */
  }
  return { ok: true, message: 'Signed out. Your data stays on this device.' };
}

function friendlyAuthError(message: string): string {
  if (/invalid login credentials/i.test(message)) {
    return 'Email or password is wrong. If you have not created an account yet, use Sign up first — and check your email for a confirmation link.';
  }
  if (/email.*confirm/i.test(message)) {
    return 'This email needs confirmation first. Open the confirmation email from Supabase, then sign in again.';
  }
  if (/user already registered/i.test(message)) {
    return 'An account with this email already exists. Sign in instead of signing up.';
  }
  if (/password/i.test(message)) {
    return 'Password problem: Supabase needs at least 6 characters. Try a longer password.';
  }
  if (/fetch|network|failed/i.test(message)) {
    return 'Could not reach Supabase. Check your internet connection and that the project URL is correct.';
  }
  return message;
}

export async function uploadSnapshot(
  profile: UserProfile,
  snapshotJson: string
): Promise<SyncResult> {
  if (!isSupabaseConfigured(profile)) {
    return { ok: false, message: 'Supabase is not configured. Sync status: Not configured.' };
  }
  const user = await getSupabaseSessionUser(profile);
  if (!user) return { ok: false, message: 'You are not signed in to Supabase. Sign in first — nothing was uploaded.' };
  const safeJson = stripSnapshotSecrets(snapshotJson);
  let parsed: unknown;
  try {
    parsed = JSON.parse(safeJson);
  } catch {
    return { ok: false, message: 'The local snapshot could not be read, so nothing was uploaded.' };
  }
  try {
    const client = await getClient(profile);
    const updatedAt = new Date().toISOString();
    const { error } = await client
      .from(SUPABASE_TABLE)
      .upsert({ user_id: user.userId, snapshot: parsed, updated_at: updatedAt });
    if (error) return { ok: false, message: friendlySyncError(error.message, (error as { status?: number }).status) };
    setSyncMeta({ lastSyncAt: updatedAt, lastSyncedHash: snapshotHash(safeJson) });
    return { ok: true, message: 'Synced to Supabase.' };
  } catch (e) {
    return { ok: false, message: friendlySyncError(String(e)) };
  }
}

export async function downloadSnapshot(
  profile: UserProfile
): Promise<{ ok: boolean; message: string; remote?: RemoteSnapshot }> {
  if (!isSupabaseConfigured(profile)) {
    return { ok: false, message: 'Supabase is not configured. Sync status: Not configured.' };
  }
  const user = await getSupabaseSessionUser(profile);
  if (!user) return { ok: false, message: 'You are not signed in to Supabase. Sign in first.' };
  try {
    const client = await getClient(profile);
    const { data, error } = await client
      .from(SUPABASE_TABLE)
      .select('snapshot, updated_at')
      .eq('user_id', user.userId)
      .maybeSingle();
    if (error) return { ok: false, message: friendlySyncError(error.message, (error as { status?: number }).status) };
    if (!data) return { ok: true, message: 'No snapshot exists in Supabase yet. Upload from this device first.', remote: undefined };
    return {
      ok: true,
      message: 'Snapshot downloaded.',
      remote: { json: JSON.stringify(data.snapshot), updatedAt: data.updated_at as string },
    };
  } catch (e) {
    return { ok: false, message: friendlySyncError(String(e)) };
  }
}

// --- Conflict decision (pure — tested in verify:p3) -------------------------

export type SyncDecision = 'upload' | 'download' | 'conflict' | 'nothing';

export interface SyncDecisionInput {
  hasRemote: boolean;
  /** Remote updated_at, ms since epoch. 0 when there is no remote row. */
  remoteUpdatedAtMs: number;
  /** Last successful sync, ms since epoch, or null when never synced. */
  lastSyncAtMs: number | null;
  /** True when local data changed since the last successful sync. */
  localDirty: boolean;
}

/**
 * Never silently overwrite either side:
 *  - No remote row → upload (first sync from this account).
 *  - Remote newer AND local dirty → conflict dialog.
 *  - Local dirty, remote not newer → upload.
 *  - Local clean, remote newer → download.
 *  - Otherwise → nothing to do.
 */
export function decideSyncAction(input: SyncDecisionInput): SyncDecision {
  if (!input.hasRemote) return 'upload';
  // NaN timestamps (unparseable updated_at) must never decide a sync:
  // treat them as "no usable remote timestamp" (remote not newer).
  const remoteMs = Number.isFinite(input.remoteUpdatedAtMs) ? input.remoteUpdatedAtMs : 0;
  const lastSync = input.lastSyncAtMs !== null && Number.isFinite(input.lastSyncAtMs) ? input.lastSyncAtMs : 0;
  const remoteNewer = remoteMs > lastSync;
  if (input.localDirty && remoteNewer) return 'conflict';
  if (input.localDirty) return 'upload';
  if (remoteNewer) return 'download';
  return 'nothing';
}

/** Local dirty check: current snapshot hash vs the hash stored at the last successful sync. */
export function isLocalDirty(snapshotJson: string): boolean {
  const meta = getSyncMeta();
  if (meta.lastSyncedHash === null) {
    // Never synced: dirty only if there is anything worth uploading.
    // A completely empty ledger counts as clean (nothing to lose).
    try {
      const parsed = JSON.parse(snapshotJson) as Record<string, unknown>;
      const stores = ['transactions', 'budgets', 'goals', 'borrowLend', 'fixedObligations', 'memories', 'financialAccounts', 'borrowLendPersons'];
      return stores.some((k) => Array.isArray(parsed[k]) && (parsed[k] as unknown[]).length > 0);
    } catch {
      return true;
    }
  }
  return snapshotHash(stripSnapshotSecrets(snapshotJson)) !== meta.lastSyncedHash;
}
