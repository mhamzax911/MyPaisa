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

/** Cheap content hash (FNV-1a + length) used only to detect "did local data change since the last sync". */
export function snapshotHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${(h >>> 0).toString(16)}:${text.length}`;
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
      const payload = JSON.parse(
        Buffer.from(parts[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')
      );
      if (payload?.role === 'service_role') return true;
    } catch {
      /* not a decodable JWT — leave it to Supabase to reject */
    }
  }
  return false;
}

export function supabaseConfigError(profile: UserProfile): string | null {
  const url = (profile.supabaseUrl ?? '').trim();
  const key = (profile.supabaseAnonKey ?? '').trim();
  if (!url && !key) return null; // not configured at all — setup guidance, not an error
  if (!url) return 'Supabase URL is missing. Paste your project URL from the Supabase dashboard.';
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return 'Supabase URL must start with https://';
    if (!parsed.hostname.endsWith('.supabase.co')) {
      return 'That does not look like a Supabase project URL (it should end in .supabase.co). Check the URL you copied.';
    }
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
 * Defence in depth: re-strip secrets from a snapshot JSON string before
 * upload, even though exportBackup() already stripped them. Returns the
 * original string unchanged when it is not parseable JSON (the caller
 * then fails validation on the server side, not here).
 */
export function stripSnapshotSecrets(snapshotJson: string): string {
  try {
    const parsed = JSON.parse(snapshotJson) as Record<string, unknown>;
    if (parsed && typeof parsed === 'object' && parsed.userProfile && typeof parsed.userProfile === 'object') {
      const stripped = stripSecretsFromProfile(parsed.userProfile as Record<string, unknown>);
      // Local-only sync meta must not travel in the snapshot either.
      delete stripped.lastSupabaseSyncAt;
      parsed.userProfile = stripped;
    }
    if (Array.isArray(parsed.savedAccounts)) {
      parsed.savedAccounts = parsed.savedAccounts.map((a) =>
        typeof a === 'object' && a !== null ? stripSecretsFromProfile(a as Record<string, unknown>) : a
      );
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
    return { ok: true, message: 'Account created. Check your email for a confirmation link if Supabase asks for one, then sign in.', userId: data.user.id };
  } catch (e) {
    return { ok: false, message: `Sign-up failed: ${String(e)}` };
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
    if (error) return { ok: false, message: `Upload failed: ${error.message}` };
    setSyncMeta({ lastSyncAt: updatedAt, lastSyncedHash: snapshotHash(safeJson) });
    return { ok: true, message: 'Synced to Supabase.' };
  } catch (e) {
    return { ok: false, message: `Upload failed: ${String(e)}` };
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
    if (error) return { ok: false, message: `Download failed: ${error.message}` };
    if (!data) return { ok: true, message: 'No snapshot exists in Supabase yet. Upload from this device first.', remote: undefined };
    return {
      ok: true,
      message: 'Snapshot downloaded.',
      remote: { json: JSON.stringify(data.snapshot), updatedAt: data.updated_at as string },
    };
  } catch (e) {
    return { ok: false, message: `Download failed: ${String(e)}` };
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
  const lastSync = input.lastSyncAtMs ?? 0;
  const remoteNewer = input.remoteUpdatedAtMs > lastSync;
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
