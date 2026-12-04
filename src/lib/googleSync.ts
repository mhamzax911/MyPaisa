/**
 * Google Drive backup — sign in with Google, keep an encrypted copy of
 * your ledger in your own Drive (appDataFolder only), restore it on
 * any device.
 *
 * Flow restored from the v3.3 reference in v4.2 (P0-3), with v4.2
 * hardening: session persistence + signed-in account display, refresh
 * tokens for the native flow, 403 handling that does NOT sign the user
 * out, encrypted uploads, and remote-first conflict checks.
 *
 * No OAuth client can be shipped inside the app: a client ID baked
 * into an APK belongs to whoever unpacks it. The user creates one and
 * pastes it into Settings → Google Drive Sync → OAuth Client ID. It is
 * stored on the device only (profile.googleClientId) and is never
 * written into a backup file.
 *
 * HOW THE APK SIGN-IN WORKS (installed-app PKCE flow):
 * Google refuses OAuth inside embedded WebViews (disallowed_useragent).
 * On a native platform the consent page opens in the SYSTEM browser
 * (Capacitor Browser / Chrome Custom Tab) with PKCE, and comes back
 * through the custom scheme `com.sihfz.mypaisa:/oauth2redirect`, which
 * scripts/apply-android-assets.mjs registers in AndroidManifest.xml.
 * The browser flow (Google Identity Services) is still used on the web.
 *
 * Drive is optional. Save-to-phone and the share sheet work offline
 * and need none of this. All Drive/Supabase/AI behaviour that needs a
 * phone or a live account is untested-on-phone — see TEST-REPORT-v4.2.
 */

import { Capacitor } from '@capacitor/core';
import { encodeBackup } from './backupCrypto';

const ENV_CLIENT_ID = (import.meta.env?.VITE_GOOGLE_CLIENT_ID as string | undefined) ?? '';

/** Set from Settings at runtime (profile.googleClientId); falls back to the build-time env var. */
let runtimeClientId = '';

export function setGoogleClientId(clientId: string | undefined): void {
  runtimeClientId = (clientId ?? '').trim();
}

function clientId(): string {
  return runtimeClientId || ENV_CLIENT_ID;
}

/** Deep link registered in AndroidManifest.xml for the installed-app flow. */
export const NATIVE_REDIRECT_URI = 'com.sihfz.mypaisa:/oauth2redirect';
const AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const USERINFO_ENDPOINT = 'https://www.googleapis.com/oauth2/v3/userinfo';

/** appDataFolder is a hidden per-app folder. It cannot read the rest of Drive. */
const SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
const BACKUP_NAME = 'mypaisa-backup.json';
const GIS_SRC = 'https://accounts.google.com/gsi/client';

const SESSION_KEY = 'mypaisa-google-session';

export interface GoogleSession {
  accessToken: string;
  expiresAt: number;
  email?: string;
  refreshToken?: string;
}

export interface SyncResult {
  ok: boolean;
  message: string;
  /** True when the remote copy is newer than the last sync and the caller must ask before overwriting it. */
  conflict?: boolean;
}

export interface DriveRemoteMeta {
  id: string;
  modifiedTime: string | null;
}

let session: GoogleSession | null = null;
let gisLoaded: Promise<boolean> | null = null;

function persistSession(s: GoogleSession | null): void {
  session = s;
  try {
    if (typeof localStorage === 'undefined') return;
    if (s) localStorage.setItem(SESSION_KEY, JSON.stringify(s));
    else localStorage.removeItem(SESSION_KEY);
  } catch {
    /* session persistence is best-effort; the in-memory session still works for this launch */
  }
}

function loadPersistedSession(): GoogleSession | null {
  if (session) return session;
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as GoogleSession;
    if (parsed && typeof parsed.accessToken === 'string') {
      session = parsed;
      return parsed;
    }
  } catch {
    /* corrupt stored session — treat as signed out */
  }
  return null;
}

export function isGoogleConfigured(): boolean {
  return clientId().length > 0;
}

export function isEmbeddedWebView(): boolean {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  return /; wv\)/.test(ua) || /Capacitor|Cordova/i.test(ua);
}

/** True when the code is running as a native (Capacitor) app rather than a browser tab. */
export function isNativePlatform(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

/**
 * The live session, or null when signed out / expired. A stored session
 * is restored from device storage (P1-4: the session persists across
 * restarts); an expired access token with a refresh token is refreshed
 * by ensureGoogleSession(), not here — this stays synchronous.
 */
export function currentSession(): GoogleSession | null {
  const s = loadPersistedSession();
  if (s && s.expiresAt > Date.now()) return s;
  if (s && s.refreshToken) return s; // refreshable — ensureGoogleSession() will renew it
  if (s) persistSession(null);
  return null;
}

/** The signed-in Google account's email, when known (shown in Settings). */
export function currentGoogleEmail(): string | null {
  return currentSession()?.email ?? loadPersistedSession()?.email ?? null;
}

/** Refresh an expired access token using the stored refresh token (native flow only). Returns the live session or null. */
export async function ensureGoogleSession(): Promise<GoogleSession | null> {
  const s = loadPersistedSession();
  if (!s) return null;
  if (s.expiresAt > Date.now()) return s;
  if (!s.refreshToken) {
    persistSession(null);
    return null;
  }
  try {
    const body = new URLSearchParams({
      client_id: clientId(),
      refresh_token: s.refreshToken,
      grant_type: 'refresh_token',
    });
    const res = await fetch(TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.access_token) {
      persistSession(null);
      return null;
    }
    const next: GoogleSession = {
      accessToken: data.access_token,
      expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000 - 60_000,
      email: s.email,
      refreshToken: data.refresh_token ?? s.refreshToken,
    };
    persistSession(next);
    return next;
  } catch {
    // Network failure while refreshing: keep the stored session so the
    // UI can report "signed in, but offline" honestly instead of
    // silently signing the user out.
    return s;
  }
}

async function fetchGoogleEmail(accessToken: string): Promise<string | undefined> {
  try {
    const res = await fetch(USERINFO_ENDPOINT, { headers: { Authorization: `Bearer ${accessToken}` } });
    if (!res.ok) return undefined;
    const data = await res.json();
    return typeof data.email === 'string' ? data.email : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A 401 means the token was revoked/expired server-side — clear it so
 * the user re-auths. A 403 does NOT clear the session (P0-3): it
 * usually means the Drive API is disabled or the project is paused,
 * and signing the user out for it loses the refresh token for nothing.
 * Returns 'auth' | 'forbidden' | null.
 */
function handleDriveFailure(status: number): 'auth' | 'forbidden' | null {
  if (status === 401) {
    persistSession(null);
    return 'auth';
  }
  if (status === 403) return 'forbidden';
  return null;
}

function driveErrorMessage(status: number, failure: 'auth' | 'forbidden' | null): string {
  if (failure === 'auth') return 'Your Google session expired. Sign in with Google again, then retry.';
  if (failure === 'forbidden')
    return 'Google Drive refused access (403) — usually the Drive API is not enabled for this project, or the project is paused. Your Google sign-in was kept; check the project in Google Cloud Console, then retry.';
  return `Drive request failed (${status}). Try again.`;
}

function loadGis(): Promise<boolean> {
  if (gisLoaded) return gisLoaded;
  gisLoaded = new Promise((resolve) => {
    if (typeof document === 'undefined') return resolve(false);
    if (document.querySelector(`script[src="${GIS_SRC}"]`)) return resolve(true);
    let settled = false;
    const done = (v: boolean) => {
      if (!settled) {
        settled = true;
        resolve(v);
      }
    };
    // GIS load timeout (P2): a hung script tag must not leave the
    // sign-in button spinning forever. The caller retries once.
    const timer = setTimeout(() => done(false), 10_000);
    const el = document.createElement('script');
    el.src = GIS_SRC;
    el.async = true;
    el.defer = true;
    el.onload = () => {
      clearTimeout(timer);
      done(true);
    };
    el.onerror = () => {
      clearTimeout(timer);
      done(false);
    };
    document.head.appendChild(el);
  });
  return gisLoaded;
}

/* ----------------------- installed-app (APK) sign-in ---------------------- */

function base64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function pkcePair(): Promise<{ verifier: string; challenge: string }> {
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(64)));
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return { verifier, challenge: base64Url(new Uint8Array(digest)) };
}

/**
 * Opens the consent page in the system browser and waits for Android to
 * hand the app back the redirect. Resolves with the authorisation
 * code, or null if the user backed out.
 */
async function awaitNativeAuthCode(url: string): Promise<string | null> {
  const { Browser } = await import('@capacitor/browser');
  const { App } = await import('@capacitor/app');

  return new Promise((resolve) => {
    let settled = false;
    const finish = (code: string | null) => {
      if (settled) return;
      settled = true;
      void urlHandle.then((h) => h.remove());
      void closeHandle.then((h) => h.remove());
      void Browser.close().catch(() => undefined);
      resolve(code);
    };

    const urlHandle = App.addListener('appUrlOpen', ({ url: incoming }) => {
      if (!incoming.startsWith(NATIVE_REDIRECT_URI)) return;
      const query = incoming.slice(incoming.indexOf('?') + 1);
      const params = new URLSearchParams(query);
      finish(params.get('code'));
    });

    const closeHandle = Browser.addListener('browserFinished', () => {
      setTimeout(() => finish(null), 400);
    });

    void Browser.open({ url, presentationStyle: 'popover' }).catch(() => finish(null));
  });
}

async function signInNative(): Promise<SyncResult> {
  try {
    const { verifier, challenge } = await pkcePair();
    const authUrl =
      `${AUTH_ENDPOINT}?client_id=${encodeURIComponent(clientId())}` +
      `&redirect_uri=${encodeURIComponent(NATIVE_REDIRECT_URI)}` +
      `&response_type=code&scope=${encodeURIComponent(SCOPE)}` +
      `&code_challenge=${challenge}&code_challenge_method=S256` +
      '&access_type=offline&prompt=consent';

    const code = await awaitNativeAuthCode(authUrl);
    if (!code) return { ok: false, message: 'Google sign-in was cancelled.' };

    const body = new URLSearchParams({
      client_id: clientId(),
      code,
      code_verifier: verifier,
      grant_type: 'authorization_code',
      redirect_uri: NATIVE_REDIRECT_URI,
    });
    const res = await fetch(TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.access_token) {
      const detail = data.error_description || data.error || `HTTP ${res.status}`;
      return {
        ok: false,
        message:
          `Google rejected the sign-in (${detail}). Check that the Client ID is an ` +
          '"Android" type client, and that its package name and SHA-1 match this build.',
      };
    }
    const email = await fetchGoogleEmail(data.access_token);
    persistSession({
      accessToken: data.access_token,
      expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000 - 60_000,
      email,
      refreshToken: data.refresh_token,
    });
    return { ok: true, message: email ? `Signed in to Google as ${email}.` : 'Signed in to Google.' };
  } catch (e) {
    return { ok: false, message: `Google sign-in failed: ${String(e)}` };
  }
}

/* ------------------------------ web sign-in ------------------------------- */

/** Opens Google's consent screen and returns an access token. */
export async function signInWithGoogle(): Promise<SyncResult> {
  if (!isGoogleConfigured()) {
    return {
      ok: false,
      message: 'Add your Google OAuth Client ID in Settings first — the field is just above this button.',
    };
  }

  // A real device leaves the WebView entirely; Google blocks OAuth inside one.
  if (isNativePlatform()) return signInNative();

  if (isEmbeddedWebView()) {
    return {
      ok: false,
      message:
        'Google blocks sign-in inside embedded browsers. Open My Paisa in Chrome, or use the installed app.',
    };
  }
  const gisOk = (await loadGis()) || (await loadGis());
  if (!gisOk) {
    return { ok: false, message: 'Could not reach Google (the sign-in library did not load). Check your connection and try again.' };
  }

  return new Promise((resolve) => {
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const google = (window as any).google;
      const client = google.accounts.oauth2.initTokenClient({
        client_id: clientId(),
        scope: SCOPE,
        callback: async (resp: { access_token?: string; expires_in?: number; error?: string }) => {
          if (!resp.access_token) {
            resolve({ ok: false, message: resp.error || 'Sign-in was cancelled.' });
            return;
          }
          const email = await fetchGoogleEmail(resp.access_token);
          persistSession({
            accessToken: resp.access_token,
            expiresAt: Date.now() + (resp.expires_in ?? 3600) * 1000 - 60_000,
            email,
          });
          resolve({ ok: true, message: email ? `Signed in to Google as ${email}.` : 'Signed in to Google.' });
        },
      });
      client.requestAccessToken();
    } catch (e) {
      resolve({ ok: false, message: `Google sign-in failed: ${String(e)}` });
    }
  });
}

export function signOutGoogle(): void {
  // Best-effort revoke so the token cannot be reused afterwards; the
  // local session is cleared regardless of the network result.
  const token = session?.accessToken ?? loadPersistedSession()?.accessToken;
  persistSession(null);
  if (token) {
    fetch('https://oauth2.googleapis.com/revoke?token=' + encodeURIComponent(token), {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    }).catch(() => {
      /* revoke is best-effort; the local session is already gone */
    });
  }
}

async function findBackupFile(token: string): Promise<{ meta: DriveRemoteMeta | null; failure: 'auth' | 'forbidden' | null; status: number }> {
  const url =
    'https://www.googleapis.com/drive/v3/files' +
    `?spaces=appDataFolder&fields=files(id,name,modifiedTime)&q=name='${BACKUP_NAME}'`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) return { meta: null, failure: handleDriveFailure(res.status), status: res.status };
  const data = await res.json();
  const file = data.files?.[0];
  return { meta: file ? { id: file.id, modifiedTime: file.modifiedTime ?? null } : null, failure: null, status: res.status };
}

/**
 * Uploads the backup, replacing any previous copy. The upload is the
 * ENCRYPTED envelope (encodeBackup, app key or the optional backup
 * password) — never plaintext (P0-3). When `lastSyncAt` is given and
 * the remote copy is newer than it, the upload is refused with
 * conflict: true instead of silently overwriting remote changes;
 * pass force: true after the user chooses "Keep mine".
 */
export async function uploadBackup(
  json: string,
  opts?: { password?: string; lastSyncAt?: string; force?: boolean }
): Promise<SyncResult> {
  const s = await ensureGoogleSession();
  if (!s) return { ok: false, message: 'Sign in to Google first.' };

  try {
    const found = await findBackupFile(s.accessToken);
    if (found.failure) {
      return { ok: false, message: driveErrorMessage(found.status, found.failure) };
    }
    if (!opts?.force && found.meta?.modifiedTime && opts?.lastSyncAt) {
      const remoteMs = Date.parse(found.meta.modifiedTime);
      const lastMs = Date.parse(opts.lastSyncAt);
      if (Number.isFinite(remoteMs) && Number.isFinite(lastMs) && remoteMs > lastMs) {
        return {
          ok: false,
          conflict: true,
          message:
            'The backup in Drive is newer than your last Drive sync. Uploading now would overwrite it — restore from Drive first, or choose "Keep mine" to overwrite it deliberately.',
        };
      }
    }
    const fileText = await encodeBackup(json, opts?.password);
    const existingId = found.meta?.id ?? null;
    const metadata = existingId
      ? { name: BACKUP_NAME }
      : { name: BACKUP_NAME, parents: ['appDataFolder'] };

    const body = new FormData();
    body.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
    body.append('file', new Blob([fileText], { type: 'application/json' }));

    const url = existingId
      ? `https://www.googleapis.com/upload/drive/v3/files/${existingId}?uploadType=multipart`
      : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart';

    const res = await fetch(url, {
      method: existingId ? 'PATCH' : 'POST',
      headers: { Authorization: `Bearer ${s.accessToken}` },
      body,
    });

    if (!res.ok) {
      const failure = handleDriveFailure(res.status);
      return { ok: false, message: driveErrorMessage(res.status, failure) };
    }
    return { ok: true, message: 'Backup saved to your Google Drive (encrypted).' };
  } catch (e) {
    return { ok: false, message: `Upload failed: ${String(e)}` };
  }
}

/** Downloads the most recent backup file text (an encrypted envelope — callers decode it), or null when none exists yet. */
export async function downloadBackup(): Promise<{ json: string | null; message: string }> {
  const s = await ensureGoogleSession();
  if (!s) return { json: null, message: 'Sign in to Google first.' };

  try {
    const found = await findBackupFile(s.accessToken);
    if (found.failure) {
      return { json: null, message: driveErrorMessage(found.status, found.failure) };
    }
    const id = found.meta?.id;
    if (!id) return { json: null, message: 'No backup found in your Drive yet.' };

    const res = await fetch(`https://www.googleapis.com/drive/v3/files/${id}?alt=media`, {
      headers: { Authorization: `Bearer ${s.accessToken}` },
    });
    if (!res.ok) {
      const failure = handleDriveFailure(res.status);
      return { json: null, message: driveErrorMessage(res.status, failure) };
    }

    return { json: await res.text(), message: 'Backup downloaded.' };
  } catch (e) {
    return { json: null, message: `Download failed: ${String(e)}` };
  }
}
