/**
 * Restore Diagnostics (v4.2, P0-2 vi) — the one-block report a user can
 * copy when a restore fails. Contains NO record content and NO secrets:
 * only counts, envelope fields, capability flags and error text.
 */
import { APP_VERSION } from './version';
import { cryptoCapabilities, describeEnvelope } from './backupCrypto';

export interface RestoreDiagnostics {
  appVersion: string;
  fileName: string | null;
  fileChars: number;
  fileBytes: number;
  envelope: ReturnType<typeof describeEnvelope>;
  cryptoSubtleAvailable: boolean;
  decompressionStreamAvailable: boolean;
  gzipFallbackNeeded: boolean;
  userAgent: string;
  webView: boolean;
  chromeVersion: string | null;
  androidVersion: string | null;
  decodeOutcome: 'not-attempted' | 'ok' | 'password-required' | 'wrong-password' | 'damaged' | 'failed';
  decodeError: string | null;
  schemaVersion: number | null;
  appName: string | null;
  perStore: { store: string; raw: number; valid: number; skipped: number; firstSkipReason: string | null }[];
  importResult: string | null;
  restoredCount: number | null;
  storageBackend: string;
  storageDurable: boolean;
}

export function emptyDiagnostics(fileName: string | null, fileText: string): RestoreDiagnostics {
  const caps = cryptoCapabilities();
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const chrome = /Chrome\/([\d.]+)/.exec(ua)?.[1] ?? null;
  const android = /Android\s+([\d.]+)/.exec(ua)?.[1] ?? null;
  return {
    appVersion: APP_VERSION,
    fileName,
    fileChars: fileText.length,
    fileBytes: new TextEncoder().encode(fileText).length,
    envelope: describeEnvelope(fileText),
    cryptoSubtleAvailable: caps.webCrypto,
    decompressionStreamAvailable: caps.decompressionStream,
    gzipFallbackNeeded: caps.needsGzipFallback,
    userAgent: ua,
    webView: /; wv\)/.test(ua) || /Capacitor|Cordova/i.test(ua),
    chromeVersion: chrome,
    androidVersion: android,
    decodeOutcome: 'not-attempted',
    decodeError: null,
    schemaVersion: null,
    appName: null,
    perStore: [],
    importResult: null,
    restoredCount: null,
    storageBackend: 'unknown',
    storageDurable: false,
  };
}

/** Fill schema/app fields + per-store counts from a parsed backup object (counts only — never record contents). */
export function fillDiagnosticsFromParsed(
  diag: RestoreDiagnostics,
  parsed: unknown,
  counts: { store: string; raw: number; valid: number; skipped: number; firstSkipReason: string | null }[]
): RestoreDiagnostics {
  const rec = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  return {
    ...diag,
    schemaVersion: typeof rec?.schemaVersion === 'number' ? rec.schemaVersion : null,
    appName: typeof rec?.appName === 'string' ? rec.appName : null,
    perStore: counts,
  };
}

export function diagnosticsReport(diag: RestoreDiagnostics): string {
  const lines = [
    `My Paisa restore diagnostics — app v${diag.appVersion}`,
    `File: ${diag.fileName ?? '(pasted/device backup)'} — ${diag.fileChars} chars / ${diag.fileBytes} bytes`,
    diag.envelope
      ? `Envelope: format=${diag.envelope.format} v=${diag.envelope.v} protected=${diag.envelope.protected} kdf=${diag.envelope.kdf} iterations=${diag.envelope.iterations} cipher=${diag.envelope.cipher} compression=${diag.envelope.compression} app=${diag.envelope.app}`
      : 'Envelope: none (plain backup or not a backup file)',
    `Capabilities: WebCrypto=${diag.cryptoSubtleAvailable} DecompressionStream=${diag.decompressionStreamAvailable} gzipFallbackNeeded=${diag.gzipFallbackNeeded}`,
    `WebView: ${diag.webView} Chrome=${diag.chromeVersion ?? 'unknown'} Android=${diag.androidVersion ?? 'unknown'}`,
    `Decode: ${diag.decodeOutcome}${diag.decodeError ? ` — ${diag.decodeError}` : ''}`,
    `Schema: version=${diag.schemaVersion ?? 'unknown'} appName=${diag.appName ?? 'unknown'}`,
    'Per-store (raw/valid/skipped):',
    ...(diag.perStore.length > 0
      ? diag.perStore.map(
          (s) => `  ${s.store}: ${s.raw}/${s.valid}/${s.skipped}${s.firstSkipReason ? ` (first skip: ${s.firstSkipReason})` : ''}`
        )
      : ['  (none reported)']),
    `Import: ${diag.importResult ?? 'not attempted'}${diag.restoredCount !== null ? ` — restored ${diag.restoredCount}` : ''}`,
    `Storage: backend=${diag.storageBackend} durable=${diag.storageDurable}`,
  ];
  return lines.join('\n');
}
