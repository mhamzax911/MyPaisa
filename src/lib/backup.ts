/**
 * Backup, share and email-sync helpers.
 *
 * ---------------------------------------------------------------------------
 *  What "email sync" honestly is in this app
 * ---------------------------------------------------------------------------
 *  The previous build advertised email sync but did none of it. The signup flow
 *  generated a six-digit code *in the browser*, compared it to what you typed,
 *  and showed "Account created & synced". No email was ever sent, no data ever
 *  left the device, and a hard-coded code was accepted as a universal bypass.
 *
 *  A real send-from-the-app email sync needs a mail server (SMTP credentials or
 *  a provider API key). Shipping one inside an APK means shipping that secret
 *  to every user who installs it, so this build does NOT do that.
 *
 *  Instead it uses the device's own mail app, which is both safer and works
 *  fully offline-to-online:
 *
 *   1. Web Share (preferred on Android) - hands the real .json backup file to
 *      the system share sheet. Pick Gmail/Outlook and it arrives as a genuine
 *      attachment, sent from your own address.
 *   2. mailto: fallback - opens a pre-filled draft; the file is downloaded
 *      alongside so it can be attached manually.
 *   3. Plain download - always available as a last resort.
 *
 *  If you later host `server.ts` somewhere, `POST /api/sync/email` will send
 *  the backup server-side using your own SMTP settings. It is disabled until
 *  those environment variables are present.
 * ---------------------------------------------------------------------------
 */

export type BackupMethod = 'share' | 'mailto' | 'download' | 'server';

export interface BackupResult {
  ok: boolean;
  method: BackupMethod;
  message: string;
}

export function backupFilename(): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').split('T');
  return `MyPaisa-Backup-${stamp[0]}_${stamp[1].slice(0, 5)}.json`;
}

function toFile(json: string, filename: string): File {
  return new File([json], filename, { type: 'application/json' });
}

/** Straight download to the device. Always works. */
export function downloadBackup(json: string, filename = backupFilename()): BackupResult {
  try {
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    // Revoke on the next tick — revoking immediately cancels the download in
    // some Android WebViews, which is why the old Settings export silently
    // produced a 0-byte file on certain devices.
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    return { ok: true, method: 'download', message: `Saved ${filename} to your Downloads folder.` };
  } catch (e) {
    return { ok: false, method: 'download', message: `Could not save the file: ${String(e)}` };
  }
}

/** True when the device can share an actual file (Android Chrome/WebView, iOS Safari). */
export function canShareFiles(): boolean {
  try {
    const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
    if (typeof navigator.share !== 'function' || typeof nav.canShare !== 'function') return false;
    const probe = new File(['{}'], 'probe.json', { type: 'application/json' });
    return nav.canShare({ files: [probe] });
  } catch {
    return false;
  }
}

/**
 * Send the backup through the system share sheet (Gmail, Drive, WhatsApp...).
 * Falls back to a download when sharing is unavailable or cancelled.
 */
export async function shareBackup(json: string, filename = backupFilename()): Promise<BackupResult> {
  if (canShareFiles()) {
    try {
      await navigator.share({
        files: [toFile(json, filename)],
        title: 'My Paisa Backup',
        text: `My Paisa data backup - ${new Date().toLocaleString()}`,
      });
      return { ok: true, method: 'share', message: 'Backup handed to your share sheet.' };
    } catch (e) {
      // AbortError just means the user closed the sheet — not a failure.
      if (e instanceof DOMException && e.name === 'AbortError') {
        return { ok: false, method: 'share', message: 'Sharing cancelled.' };
      }
      // Anything else: fall through to download.
    }
  }
  return downloadBackup(json, filename);
}

/**
 * Email the backup to a specific address.
 * Uses the share sheet when possible, otherwise downloads the file and opens a
 * pre-filled draft in the device mail app.
 */
export async function emailBackup(
  json: string,
  toAddress: string,
  filename = backupFilename()
): Promise<BackupResult> {
  const address = toAddress.trim();
  if (!address || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
    return { ok: false, method: 'mailto', message: 'Enter a valid email address first.' };
  }

  if (canShareFiles()) {
    const shared = await shareBackup(json, filename);
    if (shared.ok) {
      return {
        ok: true,
        method: 'share',
        message: `Pick your mail app in the share sheet and send to ${address}.`,
      };
    }
    if (shared.message === 'Sharing cancelled.') return shared;
  }

  // Download first so the user has the file, then open the draft.
  const saved = downloadBackup(json, filename);

  const subject = encodeURIComponent(`My Paisa Backup - ${new Date().toLocaleDateString()}`);
  const body = encodeURIComponent(
    [
      'My Paisa data backup.',
      '',
      `File: ${filename}`,
      `Created: ${new Date().toLocaleString()}`,
      '',
      'The backup file has been saved to your Downloads folder.',
      'Attach it to this email before sending, then keep the message so you can',
      'restore it later from Settings > Restore Backup.',
    ].join('\n')
  );

  try {
    window.location.href = `mailto:${encodeURIComponent(address)}?subject=${subject}&body=${body}`;
  } catch {
    return saved;
  }

  return {
    ok: saved.ok,
    method: 'mailto',
    message: `Draft opened for ${address}. Attach ${filename} from Downloads before sending.`,
  };
}

/**
 * Optional server-side send. Only succeeds when server.ts is running AND SMTP
 * environment variables are configured. Returns a clear message otherwise.
 */
export async function emailBackupViaServer(json: string, toAddress: string): Promise<BackupResult> {
  try {
    const res = await fetch('/api/sync/email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ to: toAddress, backup: json, filename: backupFilename() }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.sent) {
      return { ok: true, method: 'server', message: `Backup emailed to ${toAddress}.` };
    }
    return {
      ok: false,
      method: 'server',
      message: data.error || 'Mail server is not configured. Using your device mail app instead.',
    };
  } catch {
    return {
      ok: false,
      method: 'server',
      message: 'No mail server reachable (normal for the offline APK). Using your device mail app instead.',
    };
  }
}

/** Days since the last successful backup, or null if there has never been one. */
export function daysSince(iso?: string): number | null {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return null;
  return Math.floor((Date.now() - t) / 86400000);
}

/* ---------------------------------------------------------------------------
 * Backups written by this app, kept on the device for one-tap restore (v4.1).
 *
 * The reference v3.3 build listed files through the Capacitor Filesystem
 * plugin, which this app does not depend on — and browser `<a download>`
 * writes inside an Android WebView are unreliable (empty files are common),
 * which is exactly how "the backup downloads but will not restore" happens.
 * So every backup this build writes through Settings is ALSO stored, as the
 * exact string that was handed to the download/share/email path, in a small
 * dedicated IndexedDB database. Restoring from the list reads that stored
 * copy and skips the file picker entirely. Best effort throughout: a storage
 * failure never blocks or fails the backup itself. Only the newest few
 * copies are kept, so the store cannot grow without bound. This registry
 * only ever contains backups written by THIS build — files written by
 * older builds, or saved elsewhere, are restored through the file picker
 * or the paste box instead.
 * ------------------------------------------------------------------------ */

export interface DeviceBackup {
  name: string;
  size: number;
  /** Epoch milliseconds the copy was recorded. */
  createdAt: number;
}

interface StoredDeviceBackup extends DeviceBackup {
  content: string;
}

const DEVICE_BACKUP_DB = 'MyPaisaDeviceBackups';
const DEVICE_BACKUP_STORE = 'backups';
const MAX_DEVICE_BACKUPS = 5;

function openDeviceBackupDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is unavailable.'));
      return;
    }
    const req = indexedDB.open(DEVICE_BACKUP_DB, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(DEVICE_BACKUP_STORE)) {
        req.result.createObjectStore(DEVICE_BACKUP_STORE, { keyPath: 'name' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Could not open the backup store.'));
  });
}

function idbRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Backup store request failed.'));
  });
}

async function pruneDeviceBackups(db: IDBDatabase): Promise<void> {
  const tx = db.transaction(DEVICE_BACKUP_STORE, 'readwrite');
  const store = tx.objectStore(DEVICE_BACKUP_STORE);
  const all = (await idbRequest(store.getAll())) as StoredDeviceBackup[];
  const ordered = [...all].sort((a, b) => a.createdAt - b.createdAt);
  const excess = ordered.slice(0, Math.max(0, ordered.length - MAX_DEVICE_BACKUPS));
  for (const old of excess) {
    await idbRequest(store.delete(old.name));
  }
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Backup store prune failed.'));
  });
}

/** Record the exact backup string just written, for one-tap restore later. Never throws. */
export async function recordDeviceBackup(content: string, filename = backupFilename()): Promise<void> {
  try {
    const db = await openDeviceBackupDb();
    try {
      const tx = db.transaction(DEVICE_BACKUP_STORE, 'readwrite');
      const store = tx.objectStore(DEVICE_BACKUP_STORE);
      await idbRequest(
        store.put({ name: filename, size: content.length, createdAt: Date.now(), content } as StoredDeviceBackup)
      );
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('Backup store write failed.'));
      });
      await pruneDeviceBackups(db);
    } finally {
      db.close();
    }
  } catch {
    // Best effort only — the backup itself already succeeded.
  }
}

/** Backups this build recorded, newest first. Empty when none exist or storage is unavailable. */
export async function listDeviceBackups(): Promise<DeviceBackup[]> {
  try {
    const db = await openDeviceBackupDb();
    try {
      const tx = db.transaction(DEVICE_BACKUP_STORE, 'readonly');
      const all = (await idbRequest(tx.objectStore(DEVICE_BACKUP_STORE).getAll())) as StoredDeviceBackup[];
      return all
        .map(({ name, size, createdAt }) => ({ name, size, createdAt }))
        .sort((a, b) => b.createdAt - a.createdAt);
    } finally {
      db.close();
    }
  } catch {
    return [];
  }
}

/** The stored content of one recorded backup. Throws when it is not there. */
export async function readDeviceBackup(name: string): Promise<string> {
  const db = await openDeviceBackupDb();
  try {
    const tx = db.transaction(DEVICE_BACKUP_STORE, 'readonly');
    const rec = (await idbRequest(tx.objectStore(DEVICE_BACKUP_STORE).get(name))) as
      | StoredDeviceBackup
      | undefined;
    if (!rec) throw new Error(`No stored backup named ${name}.`);
    return rec.content;
  } finally {
    db.close();
  }
}

/** Forget one recorded backup. Never throws. */
export async function deleteDeviceBackup(name: string): Promise<void> {
  try {
    const db = await openDeviceBackupDb();
    try {
      const tx = db.transaction(DEVICE_BACKUP_STORE, 'readwrite');
      await idbRequest(tx.objectStore(DEVICE_BACKUP_STORE).delete(name));
      await new Promise<void>((resolve) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    } finally {
      db.close();
    }
  } catch {
    /* best effort */
  }
}
