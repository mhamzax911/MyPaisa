import React, { useState } from 'react';
import { diagnosticsReport, type RestoreDiagnostics } from '../lib/restoreDiagnostics';
import { shareText } from '../lib/share';

/**
 * Restore Diagnostics panel (v4.2 P0-2 vi): shows everything needed
 * to tell a damaged file from a wrong-password file from a WebView
 * limitation — without ever showing file contents or secrets. The
 * copyable one-block report is what the user pastes to support.
 */
export function RestoreDiagnosticsPanel({
  diagnostics,
  isDark,
  readOnly = false,
}: {
  diagnostics: RestoreDiagnostics;
  isDark: boolean;
  readOnly?: boolean;
}) {
  const [copied, setCopied] = useState(false);

  const row = (label: string, value: string) => (
    <div key={label} className="flex items-start justify-between gap-3 py-1 text-xs">
      <span className="shrink-0 text-zinc-500">{label}</span>
      <span className="text-right font-mono break-all">{value}</span>
    </div>
  );

  const copyReport = async () => {
    const result = await shareText('My Paisa restore diagnostics', diagnosticsReport(diagnostics), 'mypaisa-restore-diagnostics.txt');
    setCopied(result.ok);
    if (result.ok) setTimeout(() => setCopied(false), 3000);
  };

  const env = diagnostics.envelope;

  return (
    <section
      className={`rounded-2xl border p-4 ${isDark ? 'border-zinc-800 bg-[#131316]' : 'border-zinc-200 bg-white'}`}
      aria-label="Restore diagnostics"
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-bold">Restore diagnostics</h3>
        <button
          type="button"
          onClick={copyReport}
          className={`rounded-lg px-2.5 py-1.5 text-xs font-semibold ${isDark ? 'bg-zinc-800 text-zinc-200' : 'bg-zinc-100 text-zinc-700'}`}
        >
          {copied ? 'Copied ✓' : 'Copy report'}
        </button>
      </div>
      <div className="mt-2 divide-y divide-zinc-500/10">
        {row('App version', diagnostics.appVersion)}
        {row('Storage', `${diagnostics.storageBackend}${diagnostics.storageDurable ? ' (durable)' : ' (not durable)'}`)}
        {row('Crypto (WebCrypto)', diagnostics.cryptoSubtleAvailable ? 'available' : 'NOT available — restore needs a secure context (https / app WebView)')}
        {row('Gzip inflate', diagnostics.decompressionStreamAvailable ? 'DecompressionStream available' : 'using bundled fallback (fflate)')}
        {row('Browser / WebView', diagnostics.userAgent || 'unknown')}
        {diagnostics.chromeVersion && row('Chrome version', diagnostics.chromeVersion)}
        {diagnostics.androidVersion && row('Android version', diagnostics.androidVersion)}
        {diagnostics.fileName && row('File', diagnostics.fileName)}
        {row('File size', `${diagnostics.fileChars.toLocaleString()} chars / ${diagnostics.fileBytes.toLocaleString()} bytes`)}
        {env && row('Envelope', `${env.format} v${env.v} · ${env.protected ? 'password-protected' : 'not protected'} · ${env.compression}`)}
        {env && row('KDF', `${env.kdf} · ${env.iterations.toLocaleString()} iterations · ${env.cipher}`)}
        {diagnostics.schemaVersion !== null && row('Backup schema', `v${diagnostics.schemaVersion}`)}
        {diagnostics.appName && row('Backup app', diagnostics.appName)}
        {row('Decode outcome', diagnostics.decodeOutcome)}
        {diagnostics.decodeError && row('Decode error', diagnostics.decodeError)}
        {diagnostics.importResult && row('Import result', diagnostics.importResult)}
        {diagnostics.restoredCount !== null && row('Records restored', String(diagnostics.restoredCount))}
      </div>
      {diagnostics.perStore.length > 0 && (
        <div className="mt-2">
          <p className="text-xs font-semibold text-zinc-500">Per-store validation</p>
          {diagnostics.perStore.map((c) => (
            <div key={c.store} className="flex items-start justify-between gap-3 py-1 text-xs">
              <span className="shrink-0">{c.store}</span>
              <span className="text-right">
                {c.valid}/{c.raw} valid{c.skipped > 0 ? `, ${c.skipped} skipped` : ''}
                {c.firstSkipReason && <span className="block text-zinc-500">First skip: {c.firstSkipReason}</span>}
              </span>
            </div>
          ))}
        </div>
      )}
      {!readOnly && (
        <p className="mt-2 text-[11px] leading-relaxed text-zinc-500">
          Diagnostics never include your record contents, passwords, or keys — only counts, versions, and error names.
        </p>
      )}
    </section>
  );
}
