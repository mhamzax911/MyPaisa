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

async function gzip(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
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
    throw new Error('This device cannot decrypt backups (WebCrypto unavailable).');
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
    // AES-GCM fails authentication on a wrong key — that is the only way a
    // wrong password shows up, so report it as one.
    throw new BackupPasswordError(false);
  }

  const bytes = envelope.compression === 'gzip' ? await gunzip(plain) : plain;
  return new TextDecoder().decode(bytes);
}

/** Human-readable one-liner about a backup file, for the restore preview. */
export function describeBackupFile(text: string): string {
  const envelope = asEnvelope(text);
  if (!envelope) return 'Plain backup (older format, not encrypted).';
  const when = envelope.createdAt ? new Date(envelope.createdAt).toLocaleString() : 'unknown date';
  const lock = envelope.protected ? 'password-protected' : 'encrypted with the app key';
  return `My Paisa backup — ${when}, ${envelope.compression === 'gzip' ? 'compressed, ' : ''}${lock}.`;
}
