import React, { useEffect, useRef, useState } from 'react';
import { Delete, ShieldCheck, Upload, Trash2 } from 'lucide-react';
import { Logo } from './Logo';
import { useFinancials } from '../state/FinancialContext';
import { pinLockRemainingSeconds } from '../lib/pinSecurity';
import { BackupPasswordError, decodeBackup } from '../lib/backupCrypto';
import { APP_VERSION } from '../lib/version';
import { emptyDiagnostics, fillDiagnosticsFromParsed, type RestoreDiagnostics } from '../lib/restoreDiagnostics';
import { RestoreDiagnosticsPanel } from './RestoreDiagnostics';
import { backupFilename, recordDeviceBackup } from '../lib/backup';

/**
 * App lock screen.
 *
 * BUGFIX: Settings exposed a "PIN Protection — Require PIN code on app launch"
 * toggle, but nothing in the app ever asked for a PIN. Turning it on changed a
 * boolean and nothing else, which is worse than having no lock at all because
 * it tells the user their financial data is protected when it is not.
 *
 * This screen is now rendered ahead of the app whenever a PIN is set.
 *
 * P0 (v3.2): the PIN is stored only as a salted SHA-256 hash. Five wrong
 * attempts lock the keypad for 30 seconds (persisted across reloads).
 * There is no in-app bypass: forgetting the PIN means restoring a backup
 * (backups contain no PIN — set a new one afterwards) or erasing all data
 * with DELETE confirmation.
 *
 * Scope note: this is a local, offline device lock. It stops someone picking up
 * your unlocked phone and reading your ledger. It is NOT encryption — the
 * records themselves are stored unencrypted in the browser database, so it will
 * not stop anyone with physical access to the device's app data.
 */
export const PinLockScreen: React.FC = () => {
  const { unlockApp, userProfile, pinLock, pinNeedsReset, importBackup, eraseAllData, exportBackup, storageBackend, storageDurable } = useFinancials();
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [shake, setShake] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [restoreMsg, setRestoreMsg] = useState('');
  /** Raw text of a password-protected backup waiting for its password. */
  const [pendingRestore, setPendingRestore] = useState<string | null>(null);
  const [restorePassword, setRestorePassword] = useState('');
  const [showEraseConfirm, setShowEraseConfirm] = useState(false);
  const [eraseConfirmText, setEraseConfirmText] = useState('');
  const [busy, setBusy] = useState(false);
  /** Diagnostics for the last restore attempt (read-only panel, counts only). */
  const [restoreDiag, setRestoreDiag] = useState<RestoreDiagnostics | null>(null);
  /** A restore whose safety copy failed, awaiting an explicit continue choice. */
  const [unsafeRestore, setUnsafeRestore] = useState<{ json: string } | null>(null);
  const [pickedFile, setPickedFile] = useState<{ name: string; size: number } | null>(null);
  const verifyingRef = useRef(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const PIN_LENGTH = 4;
  const remainingSeconds = pinLockRemainingSeconds(now);
  const locked = remainingSeconds > 0;

  // Tick the lock countdown once a second while locked.
  useEffect(() => {
    if (!locked) return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [locked]);

  useEffect(() => {
    if (pin.length !== PIN_LENGTH || verifyingRef.current || locked) return;
    verifyingRef.current = true;
    setVerifying(true);
    let cancelled = false;
    void unlockApp(pin).then((ok) => {
      if (cancelled) return;
      verifyingRef.current = false;
      setVerifying(false);
      if (!ok) {
        setError('Incorrect PIN. Try again.');
        setShake(true);
        const t1 = setTimeout(() => setShake(false), 480);
        const t2 = setTimeout(() => {
          setPin('');
          setError('');
        }, 700);
        return () => {
          clearTimeout(t1);
          clearTimeout(t2);
        };
      }
    });
    return () => {
      cancelled = true;
    };
  }, [pin, unlockApp, locked]);

  const press = (digit: string) => {
    if (locked || verifying || pinNeedsReset) return;
    if (pin.length >= PIN_LENGTH) return;
    setPin((p) => p + digit);
  };

  const backspace = () => {
    if (locked || verifying) return;
    setPin((p) => p.slice(0, -1));
  };

  /** Safety copy of the current (locked) data before a forgot-PIN restore overwrites it. */
  const takeSafetyCopy = async (): Promise<boolean> => {
    try {
      const current = await exportBackup();
      await recordDeviceBackup(current, backupFilename().replace('MyPaisa-Backup-', 'MyPaisa-PreRestore-Backup-'));
      return true;
    } catch {
      return false;
    }
  };

  const restoreDecoded = async (text: string, opts?: { skipSafetyCopy?: boolean }) => {
    // Forgot-PIN restore: the backup has no PIN, so the local PIN is
    // cleared and no PIN is taken from the file. Set a new PIN in
    // Settings afterwards.
    if (busy) return;
    setBusy(true);
    try {
      if (!opts?.skipSafetyCopy) {
        const safe = await takeSafetyCopy();
        if (!safe) {
          setUnsafeRestore({ json: text });
          setRestoreMsg('A safety copy of your current data could not be saved. Restoring now would overwrite it with no way back — choose below.');
          return;
        }
      }
      const result = await importBackup(text, { preserveLocalSecrets: false });
      let parsed: unknown = null;
      try { parsed = JSON.parse(text); } catch { /* diagnostics only */ }
      const diag = emptyDiagnostics(pickedFile?.name ?? null, text);
      diag.storageBackend = storageBackend;
      diag.storageDurable = storageDurable;
      diag.decodeOutcome = 'ok';
      setRestoreDiag(fillDiagnosticsFromParsed(diag, parsed, result.counts ?? []));
      setRestoreMsg(
        result.ok
          ? `${result.message} Your PIN was cleared — set a new one in Settings.`
          : result.message
      );
      if (result.ok) {
        setPendingRestore(null);
        setRestorePassword('');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleRestoreFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setPickedFile({ name: file.name, size: file.size });
    const reader = new FileReader();
    reader.onerror = () => setRestoreMsg('Could not read that file.');
    reader.onload = async (event) => {
      const content = event.target?.result;
      if (typeof content !== 'string' || content.trim() === '') {
        setRestoreMsg('That file came back empty. Pick the backup file again.');
        return;
      }
      // Encrypted envelopes (v3.3+) must be decrypted first; plain
      // backups pass through unchanged. The backup password is typed
      // here on the device, never sent anywhere.
      try {
        const json = await decodeBackup(content);
        await restoreDecoded(json);
      } catch (err) {
        if (err instanceof BackupPasswordError) {
          setPendingRestore(content);
          setRestorePassword('');
          setRestoreMsg('This backup is password-protected. Enter its backup password below.');
        } else {
          const diag = emptyDiagnostics(file.name, content);
          diag.storageBackend = storageBackend;
          diag.storageDurable = storageDurable;
          diag.decodeOutcome = 'damaged';
          diag.decodeError = String(err);
          setRestoreDiag(diag);
          setRestoreMsg(`Could not open that file: ${String(err)}`);
        }
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handlePendingRestore = async () => {
    if (!pendingRestore || busy) return;
    try {
      const json = await decodeBackup(pendingRestore, restorePassword);
      await restoreDecoded(json);
    } catch (err) {
      setRestoreMsg(
        err instanceof BackupPasswordError
          ? 'Wrong backup password. Try again.'
          : `Could not open that file: ${String(err)}`
      );
    }
  };

  const handleErase = async () => {
    if (eraseConfirmText.trim().toUpperCase() !== 'DELETE') {
      setRestoreMsg('Type DELETE to confirm erasing all data.');
      return;
    }
    setBusy(true);
    try {
      await eraseAllData();
    } finally {
      setBusy(false);
    }
  };

  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];
  const showForgot = pinLock.failedAttempts >= 3 || locked || pinNeedsReset;

  return (
    <div
      className="fixed inset-0 z-[90] flex flex-col items-center justify-center bg-[#09090B] px-6"
      style={{ paddingTop: 'env(safe-area-inset-top)', paddingBottom: 'env(safe-area-inset-bottom)' }}
    >
      <div className="flex flex-col items-center gap-3">
        <Logo className="h-16 w-16" />
        <h1 className="text-lg font-bold tracking-tight text-white">Welcome back{userProfile.name ? `, ${userProfile.name.split(' ')[0]}` : ''}</h1>
        <p className="flex items-center gap-1.5 text-xs font-medium text-zinc-500">
          <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" />
          Enter your {PIN_LENGTH}-digit PIN to unlock
        </p>
      </div>

      {/* PIN dots */}
      <div className={`mt-9 flex items-center gap-4 ${shake ? 'mp-shake' : ''}`}>
        {Array.from({ length: PIN_LENGTH }).map((_, i) => (
          <span
            key={i}
            className={`h-3.5 w-3.5 rounded-full border transition-all duration-150 ${
              i < pin.length
                ? 'scale-110 border-emerald-400 bg-emerald-400'
                : error
                ? 'border-rose-500/60 bg-transparent'
                : 'border-zinc-700 bg-transparent'
            }`}
          />
        ))}
      </div>

      <p className={`mt-4 h-4 text-xs font-semibold ${error ? 'text-rose-400' : 'text-transparent'}`}>
        {error || 'placeholder'}
      </p>

      {locked && (
        <p className="mb-2 max-w-xs text-center text-xs font-semibold text-amber-400">
          Too many wrong attempts. Locked for {remainingSeconds} second{remainingSeconds === 1 ? '' : 's'}.
        </p>
      )}

      {pinNeedsReset && (
        <p className="mb-2 max-w-xs text-center text-[11px] leading-relaxed text-rose-400">
          Your PIN cannot be checked on this device (its security data is missing). Restore a
          backup or erase all data below — there is no other way to unlock.
        </p>
      )}

      {showForgot && !pinNeedsReset && (
        <p className="mb-2 max-w-xs text-center text-[11px] leading-relaxed text-zinc-500">
          Forgot your PIN? Restore a backup below — backups do not contain your PIN, so you
          will set a new one afterwards. Erasing all data also clears the lock, but it clears
          your records too.
        </p>
      )}

      {/* Keypad */}
      <div className="mt-4 grid w-full max-w-[264px] grid-cols-3 gap-3">
        {keys.map((k) => (
          <button
            key={k}
            type="button"
            disabled={locked || verifying || pinNeedsReset}
            onClick={() => press(k)}
            className="h-16 rounded-2xl border border-zinc-800 bg-zinc-900/70 text-xl font-semibold text-zinc-100 transition-all active:scale-95 active:bg-zinc-800 disabled:opacity-40"
          >
            {k}
          </button>
        ))}
        <span />
        <button
          type="button"
          disabled={locked || verifying || pinNeedsReset}
          onClick={() => press('0')}
          className="h-16 rounded-2xl border border-zinc-800 bg-zinc-900/70 text-xl font-semibold text-zinc-100 transition-all active:scale-95 active:bg-zinc-800 disabled:opacity-40"
        >
          0
        </button>
        <button
          type="button"
          disabled={locked || verifying}
          onClick={backspace}
          aria-label="Delete last digit"
          className="flex h-16 items-center justify-center rounded-2xl border border-zinc-800 bg-zinc-900/40 text-zinc-400 transition-all active:scale-95 active:bg-zinc-800 disabled:opacity-40"
        >
          <Delete className="h-5 w-5" />
        </button>
      </div>

      <div className="mt-5 flex w-full max-w-[264px] flex-col gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => fileRef.current?.click()}
            className="flex items-center justify-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900 px-4 py-2.5 text-xs font-bold text-zinc-200 transition-colors hover:bg-zinc-800 disabled:opacity-50"
          >
            <Upload className="h-3.5 w-3.5 text-amber-400" />
            {busy ? 'Restoring…' : 'Restore from backup'}
          </button>
          <input ref={fileRef} type="file" accept=".json,.bin,.txt,application/json,application/octet-stream,text/plain,*/*" onChange={handleRestoreFile} className="hidden" />
          {pickedFile && (
            <p className="text-center text-[11px] text-zinc-500">
              Picked: {pickedFile.name} · {(pickedFile.size / 1024).toFixed(1)} KB
            </p>
          )}
          {unsafeRestore && (
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3">
              <p className="text-[11px] leading-relaxed text-amber-200">
                The safety copy failed. Continue without one? Your current records will be replaced.
              </p>
              <div className="mt-2 flex gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => { const u = unsafeRestore; setUnsafeRestore(null); void restoreDecoded(u.json, { skipSafetyCopy: true }); }}
                  className="rounded-lg bg-amber-500 px-3 py-2 text-xs font-bold text-black disabled:opacity-50"
                >
                  Continue without safety copy
                </button>
                <button
                  type="button"
                  onClick={() => setUnsafeRestore(null)}
                  className="rounded-lg border border-zinc-700 px-3 py-2 text-xs font-bold text-zinc-200"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
          {pendingRestore && (
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3">
              <p className="text-[11px] leading-relaxed text-amber-200">
                Enter the backup password for this file. It is used only on this device.
              </p>
              <div className="mt-2 flex gap-2">
                <input autoCapitalize="none" spellCheck={false} inputMode="text" enterKeyHint="done"
                  type="password"
                  value={restorePassword}
                  onChange={(e) => setRestorePassword(e.target.value)}
                  placeholder="Backup password"
                  className="min-w-0 flex-1 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs text-white outline-none placeholder-zinc-500"
                />
                <button
                  type="button"
                  disabled={restorePassword.length === 0}
                  onClick={handlePendingRestore}
                  className="rounded-lg bg-emerald-500 px-3 py-2 text-xs font-bold text-black disabled:opacity-50"
                >
                  Unlock
                </button>
              </div>
            </div>
          )}
          <button
            type="button"
            onClick={() => setShowEraseConfirm((v) => !v)}
            className="flex items-center justify-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-xs font-bold text-rose-400 transition-colors hover:bg-rose-500/20"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Erase all data
          </button>
          {showEraseConfirm && (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3">
              <p className="text-[11px] leading-relaxed text-rose-300">
                This permanently deletes every record on this device. Type DELETE to confirm.
              </p>
              <div className="mt-2 flex gap-2">
                <input autoCapitalize="sentences" spellCheck={true} inputMode="text" enterKeyHint="done"
                  value={eraseConfirmText}
                  onChange={(e) => setEraseConfirmText(e.target.value)}
                  placeholder="DELETE"
                  className="min-w-0 flex-1 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs text-white outline-none placeholder-zinc-500"
                />
                <button
                  type="button"
                  onClick={handleErase}
                  disabled={busy}
                  className="rounded-lg bg-rose-500 px-3 py-2 text-xs font-bold text-white disabled:opacity-50"
                >
                  {busy ? 'Erasing...' : 'Erase'}
                </button>
              </div>
            </div>
          )}
          {restoreMsg && (
            <p className="text-center text-[11px] leading-relaxed text-zinc-400">{restoreMsg}</p>
          )}
      </div>

      {restoreDiag && (
        <div className="mt-5 w-full max-w-[420px]">
          <RestoreDiagnosticsPanel diagnostics={restoreDiag} isDark readOnly />
        </div>
      )}

      <p className="mt-5 max-w-xs text-center text-[10px] leading-relaxed text-zinc-600">
        My Paisa v{APP_VERSION} · The PIN is a local device lock, not encryption.
      </p>

      <style>{`
        @keyframes mpShake {
          0%,100% { transform: translateX(0); }
          20% { transform: translateX(-9px); }
          40% { transform: translateX(9px); }
          60% { transform: translateX(-6px); }
          80% { transform: translateX(6px); }
        }
        .mp-shake { animation: mpShake 460ms ease-in-out; }
      `}</style>
    </div>
  );
};
