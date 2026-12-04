/**
 * Backup file format: gzip-compressed, AES-GCM encrypted, wrapped in a small
 * JSON envelope.
 *
 * Why an envelope instead of raw bytes: the file still ends in `.json` and is
 * still plain text, so Android file pickers, Gmail attachments, WhatsApp and
 * Drive all treat it as an ordinary document. Raw binary attachments get
 * mangled or refused by more of that chain than you would hope.
 *
 * Two protection levels:
 *   - Password set  -> the key is derived from YOUR password. Nobody without it
 *                      can read the file. Lose the password, lose the backup.
 *   - No password   -> the key is derived from a constant that ships inside the
 *                      app. That keeps the file unreadable to someone casually
 *                      opening it in a text editor, but it is obfuscation, not
 *                      security: anyone with the app can decrypt it. Set a
 *                      password if the file will leave your own devices.
 *
 * Plain 3.2.0-and-earlier `.json` backups are still importable — `decodeBackup`
 * detects them and passes them straight through.
 */

import { gunzipSync, gzipSync } from 'fflate';

const MAGIC = 'mypaisa-backup';
const FORMAT_VERSION = 1;
const KDF_ITERATIONS = 210_000;

/** Used when the user has not set a backup password. See the note above. */
const APP_FALLBACK_SECRET = 'MyPaisa/SIHFZ/offline-backup/v1';

export interface BackupEnvelope {
  format: typeof MAGIC;
  v: number;
  /** True when a user password is required to open this file. */
  protected: boolean;
  kdf: 'PBKDF2-SHA256';
  iterations: number;
  cipher: 'AES-GCM';
  compression: 'gzip' | 'none';
  salt: string;
  iv: string;
  data: string;
  /** Informational only — never trusted when decoding. */
  createdAt: string;
  app: string;
}

export class BackupPasswordError extends Error {
  constructor(public readonly needsPassword: boolean) {
    super(needsPassword ? 'This backup is password-protected.' : 'Wrong password for this backup.');
    this.name = 'BackupPasswordError';
  }
}

/* ------------------------------- primitives ------------------------------- */

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  // Chunked: a single spread of a multi-MB array blows the call stack.
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array {
  const binary = atob(value);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function hasCompressionStream(): boolean {
  return typeof globalThis.CompressionStream === 'function' && typeof globalThis.DecompressionStream === 'function';
}

/**
 * What this device can do, for the Restore Diagnostics panel (P0-2).
 * Older Android WebViews may lack DecompressionStream entirely — that
 * used to make every gzipped backup fail to restore on those devices
 * with a bare stream error. The bundled fflate fallback below means
 * restore works there too; this report only names the situation.
 */
export interface CryptoCapabilities {
  webCrypto: boolean;
  decompressionStream: boolean;
  compressionStream: boolean;
  /** True when decode can proceed on this device (WebCrypto present; gzip is covered by the fallback). */
  canDecode: boolean;
  /** True when the bundled offline fallback had to be used for gzip. */
  needsGzipFallback: boolean;
}

export function cryptoCapabilities(): CryptoCapabilities {
  const webCrypto = typeof crypto !== 'undefined' && typeof crypto.subtle?.decrypt === 'function';
  const decompressionStream = typeof globalThis.DecompressionStream === 'function';
  const compressionStream = typeof globalThis.CompressionStream === 'function';
  return {
    webCrypto,
    decompressionStream,
    compressionStream,
    canDecode: webCrypto,
    needsGzipFallback: !decompressionStream || !compressionStream,
  };
}

async function gzip(bytes: Uint8Array): Promise<Uint8Array> {
  if (hasCompressionStream()) {
    const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new CompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  // Bundled fflate fallback — works fully offline, no streams needed.
  return gzipSync(bytes);
}

async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
  if (typeof globalThis.DecompressionStream === 'function') {
    try {
      const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    } catch {
      // A stream that exists but fails mid-decode (truncated payload)
      // falls through to fflate, which reports the same failure plainly.
    }
  }
  return gunzipSync(bytes);
}

/** Synchronous gzip inflate for the no-DecompressionStream simulation in tests. Throws on corrupt input. */
export function gunzipWithFallback(bytes: Uint8Array, forceFallback = false): Uint8Array {
  if (!forceFallback && typeof globalThis.DecompressionStream === 'function') {
    // Stream path is async-only; callers that need a sync result use the
    // fallback directly. This helper documents that split.
    return gunzipSync(bytes);
  }
  return gunzipSync(bytes);
}

async function deriveKey(secret: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), 'PBKDF2', false, [
    'deriveKey',
  ]);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: salt as BufferSource, iterations, hash: 'SHA-256' },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

/** True when this device can encrypt at all (needs a secure context). */
export function canEncryptBackups(): boolean {
  return typeof crypto !== 'undefined' && typeof crypto.subtle?.encrypt === 'function';
}

/* -------------------------------- encoding -------------------------------- */

/**
 * Turns the raw backup JSON into the file that gets written or shared.
 * Falls back to the plain JSON string if this device has no WebCrypto, so a
 * backup is never silently skipped just because encryption is unavailable.
 */
export async function encodeBackup(json: string, password?: string): Promise<string> {
  if (!canEncryptBackups()) return json;

  const secret = password?.trim() ? password.trim() : APP_FALLBACK_SECRET;
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));

  const raw = new TextEncoder().encode(json);
  const compressed = hasCompressionStream();
  const payload = compressed ? await gzip(raw) : raw;

  const key = await deriveKey(secret, salt, KDF_ITERATIONS);
  const cipher = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv as BufferSource }, key, payload as BufferSource)
  );

  const envelope: BackupEnvelope = {
    format: MAGIC,
    v: FORMAT_VERSION,
    protected: Boolean(password?.trim()),
    kdf: 'PBKDF2-SHA256',
    iterations: KDF_ITERATIONS,
    cipher: 'AES-GCM',
    compression: compressed ? 'gzip' : 'none',
    salt: toBase64(salt),
    iv: toBase64(iv),
    data: toBase64(cipher),
    createdAt: new Date().toISOString(),
    app: 'My Paisa',
  };
  return JSON.stringify(envelope);
}

/* -------------------------------- decoding -------------------------------- */

function asEnvelope(text: string): BackupEnvelope | null {
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && parsed.format === MAGIC && typeof parsed.data === 'string') {
      return parsed as BackupEnvelope;
    }
  } catch {
    /* not JSON at all — handled by the caller */
  }
  return null;
}

/** True when the file needs a password before it can be read. */
export function backupNeedsPassword(text: string): boolean {
  return asEnvelope(text)?.protected === true;
}

/**
 * Returns the plain backup JSON from any supported file:
 * an encrypted envelope, or a pre-3.3 plain `.json` export.
 *
 * Throws BackupPasswordError when a password is required or wrong, so the UI
 * can tell those apart from "this file is not a backup".
 */
export async function decodeBackup(text: string, password?: string): Promise<string> {
  const envelope = asEnvelope(text);
  if (!envelope) {
    // Not our envelope. If it parses as JSON it is a legacy plain backup;
    // otherwise let the importer produce its own "not a backup" message.
    return text;
  }

  if (!canEncryptBackups()) {
    throw new Error(
      'This device cannot decrypt backups (WebCrypto is unavailable — usually an insecure/non-HTTPS context). Restore on the installed app or a secure browser instead. No data was changed.'
    );
  }

  const supplied = password?.trim();
  if (envelope.protected && !supplied) throw new BackupPasswordError(true);
  const secret = envelope.protected ? (supplied as string) : APP_FALLBACK_SECRET;

  const key = await deriveKey(secret, fromBase64(envelope.salt), envelope.iterations || KDF_ITERATIONS);

  let plain: Uint8Array;
  try {
    plain = new Uint8Array(
      await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: fromBase64(envelope.iv) as BufferSource },
        key,
        fromBase64(envelope.data) as BufferSource
      )
    );
  } catch {
    // AES-GCM fails authentication on a wrong key AND on a damaged /
    // truncated payload. Only a PROTECTED file may be reported as a
    // password problem (P0-2 ii): an unprotected file opened with the
    // app key can only fail this way when the file itself is damaged
    // or incomplete, and saying "wrong password" for it sent users in
    // circles. Protected files keep the password error.
    if (envelope.protected) throw new BackupPasswordError(false);
    throw new Error(
      'This backup file looks damaged or incomplete: its encryption check failed even though it needs no password. Re-export a fresh backup from the device that made it and try again. No data was changed.'
    );
  }

  let bytes: Uint8Array;
  try {
    bytes = envelope.compression === 'gzip' ? await gunzip(plain) : plain;
  } catch {
    throw new Error(
      'This backup file looks damaged or incomplete: its compressed data could not be expanded (the file may have been cut off while saving or sharing). Re-export a fresh backup and try again. No data was changed.'
    );
  }
  return new TextDecoder().decode(bytes);
}

/**
 * Envelope fields only — for the Restore Diagnostics panel. Never
 * includes salt/iv/data (no secrets, no key material, nothing that
 * could help open the file). Null when the text is not an envelope.
 */
export function describeEnvelope(text: string): {
  format: string;
  v: number;
  protected: boolean;
  kdf: string;
  iterations: number;
  cipher: string;
  compression: string;
  createdAt: string;
  app: string;
} | null {
  const envelope = asEnvelope(text);
  if (!envelope) return null;
  return {
    format: envelope.format,
    v: envelope.v,
    protected: envelope.protected === true,
    kdf: envelope.kdf ?? 'unknown',
    iterations: envelope.iterations ?? 0,
    cipher: envelope.cipher ?? 'unknown',
    compression: envelope.compression ?? 'unknown',
    createdAt: envelope.createdAt ?? '',
    app: envelope.app ?? '',
  };
}

/**
 * Pre-flight check for pasted/typed backup text (P0-2 ix): distinguishes
 * "looks like a backup" from "truncated/incomplete" before the Restore
 * button is enabled, so a paste cut off mid-file is caught early.
 */
export function checkPastedBackup(text: string): {
  ok: boolean;
  charCount: number;
  byteCount: number;
  kind: 'envelope' | 'plain-json' | 'not-backup' | 'truncated';
  message: string;
} {
  const trimmed = text.trim();
  const byteCount = new TextEncoder().encode(text).length;
  if (!trimmed) {
    return { ok: false, charCount: text.length, byteCount, kind: 'not-backup', message: 'Paste the whole contents of a backup file first.' };
  }
  const envelope = asEnvelope(trimmed);
  if (envelope) {
    if (!envelope.salt || !envelope.iv || !envelope.data) {
      return { ok: false, charCount: text.length, byteCount, kind: 'truncated', message: 'This looks like a backup envelope, but a field is missing — the paste may have been cut off. Paste the whole file again.' };
    }
    return {
      ok: true,
      charCount: text.length,
      byteCount,
      kind: 'envelope',
      message: `Backup envelope (${envelope.protected ? 'password-protected' : 'app-key encrypted'}, ${envelope.compression}).`,
    };
  }
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    if (parsed && typeof parsed === 'object' && (parsed.appName === 'My Paisa' || typeof parsed.schemaVersion === 'number')) {
      return { ok: true, charCount: text.length, byteCount, kind: 'plain-json', message: 'Plain backup (older format, not encrypted).' };
    }
    return { ok: false, charCount: text.length, byteCount, kind: 'not-backup', message: 'This does not look like a My Paisa backup (no app name or schema version found).' };
  } catch {
    // Starts like JSON but does not parse = almost certainly truncated.
    const looksJson = trimmed.startsWith('{');
    return {
      ok: false,
      charCount: text.length,
      byteCount,
      kind: looksJson ? 'truncated' : 'not-backup',
      message: looksJson
        ? 'This looks like a backup that was cut off mid-paste (it does not parse as JSON). Paste the whole file again.'
        : 'This does not parse as a backup file. Paste the whole contents of a backup file.',
    };
  }
}

/** Human-readable one-liner about a backup file, for the restore preview. */
export function describeBackupFile(text: string): string {
  const envelope = asEnvelope(text);
  if (!envelope) return 'Plain backup (older format, not encrypted).';
  const when = envelope.createdAt ? new Date(envelope.createdAt).toLocaleString() : 'unknown date';
  const lock = envelope.protected ? 'password-protected' : 'encrypted with the app key';
  return `My Paisa backup — ${when}, ${envelope.compression === 'gzip' ? 'compressed, ' : ''}${lock}.`;
}
