import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useFinancials } from '../state/FinancialContext';
import {
  Settings,
  Download,
  Upload,
  Globe,
  Sun,
  Moon,
  FileText,
  Lock,
  Trash2,
  Mail,
  Share2,
  Database,
  AlertTriangle,
  CheckCircle2,
  Beaker,
  KeyRound,
  HardDriveDownload,
  Cloud,
  CloudUpload,
  CloudDownload,
  ExternalLink,
  Sparkles,
} from 'lucide-react';
import { Logo } from './Logo';
import { useOnline } from '../lib/useOnline';
import {
  AI_PROVIDERS,
  DEFAULT_AI_MODELS,
  OPENAI_COMPATIBLE_BASE_URLS,
  testAiConnection,
  validateCustomBaseUrl,
  type AiProviderId,
} from '../lib/aiClient';
import {
  SUPABASE_SQL,
  clearSupabaseClientCache,
  decideSyncAction,
  downloadSnapshot,
  getSupabaseSessionUser,
  getSyncMeta,
  isLocalDirty,
  isSupabaseConfigured,
  looksLikeServiceKey,
  setSyncMeta,
  snapshotHash,
  stripSnapshotSecrets,
  supabaseConfigError,
  supabaseConfigWarning,
  supabaseResendConfirmation,
  supabaseResetPassword,
  withSyncLock,
  supabaseSignIn,
  supabaseSignOut,
  supabaseSignUp,
  uploadSnapshot,
  type RemoteSnapshot,
} from '../lib/supabaseSync';
import {
  signInWithGoogle,
  signOutGoogle,
  uploadBackup as driveUpload,
  downloadBackup as driveDownload,
  isGoogleConfigured,
  currentGoogleEmail,
  currentSession,
} from '../lib/googleSync';
import {
  shareBackup,
  emailBackup,
  emailBackupViaServer,
  downloadBackup,
  backupFilename,
  canShareFiles,
  daysSince,
  recordDeviceBackup,
  listDeviceBackups,
  readDeviceBackup,
  deleteDeviceBackup,
  type DeviceBackup,
} from '../lib/backup';
import {
  BackupPasswordError,
  checkPastedBackup,
  decodeBackup,
  describeBackupFile,
  encodeBackup,
} from '../lib/backupCrypto';
import { APP_VERSION } from '../lib/version';
import {
  emptyDiagnostics,
  fillDiagnosticsFromParsed,
  type RestoreDiagnostics,
} from '../lib/restoreDiagnostics';
import { RestoreDiagnosticsPanel } from './RestoreDiagnostics';
import { ConfirmDialog } from './ConfirmDialog';

const CURRENCIES = [
  { code: 'PKR', symbol: 'Rs', name: 'Pakistani Rupee (Rs)' },
  { code: 'USD', symbol: '$', name: 'US Dollar ($)' },
  { code: 'EUR', symbol: '€', name: 'Euro (€)' },
  { code: 'GBP', symbol: '£', name: 'British Pound (£)' },
  { code: 'INR', symbol: '₹', name: 'Indian Rupee (₹)' },
  { code: 'AED', symbol: 'AED', name: 'UAE Dirham (AED)' },
  { code: 'SAR', symbol: 'SAR', name: 'Saudi Riyal (SAR)' },
  { code: 'CAD', symbol: 'CA$', name: 'Canadian Dollar (CA$)' },
  { code: 'AUD', symbol: 'A$', name: 'Australian Dollar (A$)' },
  { code: 'JPY', symbol: '¥', name: 'Japanese Yen (¥)' },
];

type Banner = { tone: 'ok' | 'warn' | 'error'; text: string } | null;

export const SettingsView: React.FC = () => {
  const {
    userProfile,
    isDark,
    updateProfile,
    exportBackup,
    importBackup,
    resetToCleanData,
    loadDemoData,
    storageBackend,
    storageDurable,
    transactions,
    categories,
    saveCategoryDefinition,
    renameCategory,
    deleteCategory,
    countCategoryUsage,
    lockApp,
    setPin,
    clearPin,
    autoSyncError,
  } = useFinancials();

  const [banner, setBanner] = useState<Banner>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const [resetConfirmText, setResetConfirmText] = useState('');
  const [emailInput, setEmailInput] = useState(userProfile.syncEmail ?? userProfile.email ?? '');
  const [googleBusy, setGoogleBusy] = useState<string | null>(null);
  const [googleOn, setGoogleOn] = useState(() => currentSession() !== null);
  const [pinDraft, setPinDraft] = useState('');
  const [pinConfirm, setPinConfirm] = useState('');
  const [catMainDraft, setCatMainDraft] = useState('');
  const [catSubDraft, setCatSubDraft] = useState('');
  const [catMsg, setCatMsg] = useState('');
  const [renamingCatId, setRenamingCatId] = useState<string | null>(null);
  const [renameMainDraft, setRenameMainDraft] = useState('');
  const [renameSubDraft, setRenameSubDraft] = useState('');
  const [reassignDraft, setReassignDraft] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  /** Optional password applied to new file backups. Never stored. */
  const [backupPassword, setBackupPassword] = useState('');
  /** Password typed to open a protected file during a restore. */
  const [restorePassword, setRestorePassword] = useState('');
  /** Raw text of the file waiting to be restored, if it needs a password. */
  const [pendingRestore, setPendingRestore] = useState<{ text: string; label: string } | null>(null);
  /** Backups this build wrote, kept on the device for one-tap restore. */
  const [deviceBackups, setDeviceBackups] = useState<DeviceBackup[]>([]);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pastedBackup, setPastedBackup] = useState('');
  /** Restore diagnostics for the last restore attempt (counts only, no content). P0-2 (vi). */
  const [restoreDiag, setRestoreDiag] = useState<RestoreDiagnostics | null>(null);
  /** Restore errors persist until dismissed — never auto-cleared (P0-2 vi). */
  const [restoreError, setRestoreError] = useState<string | null>(null);
  /** A restore whose safety copy failed, awaiting an explicit continue choice (P0-2 iv). */
  const [unsafeRestore, setUnsafeRestore] = useState<{ text: string; label: string; password?: string } | null>(null);
  /** Picked file name + size, shown before decode (P0-2 iii). */
  const [pickedFile, setPickedFile] = useState<{ name: string; size: number } | null>(null);
  /** Drive upload conflict awaiting the user's Keep-mine / restore choice (P0-3). */
  const [driveConflict, setDriveConflict] = useState(false);
  const [googleEmail, setGoogleEmail] = useState<string | null>(() => currentGoogleEmail());
  const [googleClientIdDraft, setGoogleClientIdDraft] = useState(userProfile.googleClientId ?? '');
  const [confirmDeleteDeviceBackup, setConfirmDeleteDeviceBackup] = useState<string | null>(null);
  const [confirmLoadSample, setConfirmLoadSample] = useState(false);
  const [confirmDeleteCategory, setConfirmDeleteCategory] = useState<{ id: string; label: string; used: number; reassign: string } | null>(null);

  const refreshDeviceBackups = useCallback(() => {
    void listDeviceBackups()
      .then(setDeviceBackups)
      .catch(() => setDeviceBackups([]));
  }, []);

  useEffect(() => {
    refreshDeviceBackups();
  }, [refreshDeviceBackups]);

  /* ------------------------- AI providers (P3) -------------------------- */
  const [aiProviderDraft, setAiProviderDraft] = useState<AiProviderId>(userProfile.aiProvider ?? 'gemini');
  const [aiKeyDrafts, setAiKeyDrafts] = useState<Record<string, string>>({
    gemini: userProfile.geminiApiKey ?? '',
    groq: userProfile.groqApiKey ?? '',
    openai: userProfile.openaiApiKey ?? '',
    custom: userProfile.customApiKey ?? '',
  });
  const [aiModelDrafts, setAiModelDrafts] = useState<Record<string, string>>({
    gemini: userProfile.aiModelGemini ?? '',
    groq: userProfile.aiModelGroq ?? '',
    openai: userProfile.aiModelOpenai ?? '',
    custom: userProfile.aiModelCustom ?? '',
  });
  const [customBaseUrlDraft, setCustomBaseUrlDraft] = useState(userProfile.customBaseUrl ?? '');
  const [aiTest, setAiTest] = useState<{ ok: boolean; message: string } | null>(null);
  const [aiTesting, setAiTesting] = useState(false);
  const [aiMsg, setAiMsg] = useState('');

  const aiKeyFieldFor = (p: AiProviderId): 'geminiApiKey' | 'groqApiKey' | 'openaiApiKey' | 'customApiKey' | null => {
    if (p === 'gemini') return 'geminiApiKey';
    if (p === 'groq') return 'groqApiKey';
    if (p === 'openai') return 'openaiApiKey';
    if (p === 'custom') return 'customApiKey';
    return null;
  };
  const aiModelFieldFor = (p: AiProviderId): 'aiModelGemini' | 'aiModelGroq' | 'aiModelOpenai' | 'aiModelCustom' | null => {
    if (p === 'gemini') return 'aiModelGemini';
    if (p === 'groq') return 'aiModelGroq';
    if (p === 'openai') return 'aiModelOpenai';
    if (p === 'custom') return 'aiModelCustom';
    return null;
  };

  const handleSaveAiProvider = () => {
    const keyField = aiKeyFieldFor(aiProviderDraft);
    const modelField = aiModelFieldFor(aiProviderDraft);
    const patch: Record<string, unknown> = { aiProvider: aiProviderDraft };
    if (keyField) {
      const key = (aiKeyDrafts[aiProviderDraft] ?? '').trim();
      patch[keyField] = key || undefined;
    }
    if (modelField) {
      const model = (aiModelDrafts[aiProviderDraft] ?? '').trim();
      patch[modelField] = model || undefined;
    }
    if (aiProviderDraft === 'custom') patch.customBaseUrl = customBaseUrlDraft.trim() || undefined;
    updateProfile(patch as Parameters<typeof updateProfile>[0]);
    setAiMsg('AI settings saved. Keys stay on this device only — they are never in backups.');
  };

  const handleTestAiConnection = async () => {
    setAiTesting(true);
    setAiTest(null);
    try {
      const provider = aiProviderDraft;
      const model = (aiModelDrafts[provider] ?? '').trim() || DEFAULT_AI_MODELS[provider as keyof typeof DEFAULT_AI_MODELS] || '';
      const config = {
        provider,
        model,
        apiKey: (aiKeyDrafts[provider] ?? '').trim(),
        baseUrl:
          provider === 'custom'
            ? customBaseUrlDraft.trim()
            : OPENAI_COMPATIBLE_BASE_URLS[provider as 'groq' | 'openai'] ?? '',
      };
      setAiTest(await testAiConnection(config));
    } finally {
      setAiTesting(false);
    }
  };

  /* --------------------------- Supabase sync (P3) ------------------------ */
  const isOnline = useOnline();
  const [sbUrlDraft, setSbUrlDraft] = useState(userProfile.supabaseUrl ?? '');
  const [sbKeyDraft, setSbKeyDraft] = useState(userProfile.supabaseAnonKey ?? '');
  const [sbEmailDraft, setSbEmailDraft] = useState(userProfile.supabaseEmail ?? userProfile.email ?? '');
  const [sbPasswordDraft, setSbPasswordDraft] = useState('');
  const [sbBusy, setSbBusy] = useState<string | null>(null);
  const [sbSession, setSbSession] = useState<{ userId: string; email?: string } | null>(null);
  const [sbChecked, setSbChecked] = useState(false);
  const [sbConflict, setSbConflict] = useState<RemoteSnapshot | null>(null);
  const [sbMeta, setSbMeta] = useState(() => getSyncMeta());

  const sbConfigured = isSupabaseConfigured(userProfile);
  const sbConfigProblem = supabaseConfigError(userProfile);
  const sbProfileForCalls = {
    ...userProfile,
    supabaseUrl: sbUrlDraft.trim() || userProfile.supabaseUrl,
    supabaseAnonKey: sbKeyDraft.trim() || userProfile.supabaseAnonKey,
  };

  const refreshSbSession = async () => {
    try {
      const s = await getSupabaseSessionUser(sbProfileForCalls);
      setSbSession(s);
    } catch {
      setSbSession(null);
    } finally {
      setSbChecked(true);
    }
  };

  // Check for an existing Supabase session once (a signed-in session
  // survives app restarts via the SDK's persisted session).
  React.useEffect(() => {
    if (isSupabaseConfigured(userProfile)) void refreshSbSession();
    else setSbChecked(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSaveSupabaseConfig = () => {
    const draftProfile = { ...userProfile, supabaseUrl: sbUrlDraft.trim(), supabaseAnonKey: sbKeyDraft.trim() };
    if (looksLikeServiceKey(sbKeyDraft)) {
      say('error', 'That looks like a service_role / secret key. NEVER paste a service key here — use the publishable (anon) key only. Nothing was saved.');
      return;
    }
    const problem = supabaseConfigError(draftProfile);
    if (problem) {
      say('error', problem);
      return;
    }
    clearSupabaseClientCache();
    updateProfile({ supabaseUrl: sbUrlDraft.trim(), supabaseAnonKey: sbKeyDraft.trim(), supabaseEmail: sbEmailDraft.trim() || undefined });
    say('ok', 'Supabase settings saved on this device only. They are never included in backups or sync snapshots.');
    void refreshSbSession();
  };

  /** After sign-in (or Download): decide upload/download/conflict — never silently overwrite either side. */
  const handleSupabaseDownloadDecision = async (): Promise<void> => {
    setSbBusy('download');
    try {
      const dl = await downloadSnapshot(sbProfileForCalls);
      if (!dl.ok) {
        say('error', dl.message);
        return;
      }
      if (!dl.remote) {
        say('ok', dl.message);
        return;
      }
      const localJson = await exportBackup();
      const dirty = isLocalDirty(localJson);
      const lastSyncMs = sbMeta.lastSyncAt ? Date.parse(sbMeta.lastSyncAt) : null;
      const decision = decideSyncAction({
        hasRemote: true,
        remoteUpdatedAtMs: Date.parse(dl.remote.updatedAt),
        lastSyncAtMs: lastSyncMs,
        localDirty: dirty,
      });
      if (decision === 'conflict') {
        setSbConflict(dl.remote);
        say('warn', 'Both this device and Supabase changed since the last sync. Choose which copy to keep below — nothing was overwritten.');
        return;
      }
      if (decision === 'nothing') {
        say('ok', 'Already up to date with Supabase.');
        return;
      }
      if (decision === 'upload') {
        const up = await uploadSnapshot(sbProfileForCalls, localJson);
        setSbMeta(getSyncMeta());
        say(up.ok ? 'ok' : 'error', up.ok ? 'Your newer local data was uploaded to Supabase.' : up.message);
        return;
      }
      // download: safety copy first, then restore the remote snapshot.
      // The snapshot may be an encrypted envelope — decode it first.
      // A failed safety copy BLOCKS the restore (explicit, visible).
      const safe = await downloadPreRestoreBackup();
      if (!safe) {
        setRestoreError('A safety copy of your current data could not be saved, so the Supabase download was not restored. Try again — your data is unchanged.');
        return;
      }
      const decoded = await decodeSnapshot(dl.remote.json);
      if (!decoded.ok) {
        say('error', decoded.message);
        return;
      }
      const res = await importBackup(decoded.json);
      if (res.ok) {
        // Mark this snapshot as the synced baseline: hash the STRIPPED
        // remote snapshot, matching how uploadSnapshot records hashes.
        setSyncMeta({
          lastSyncAt: dl.remote.updatedAt,
          lastSyncedHash: snapshotHash(stripSnapshotSecrets(dl.remote.json)),
        });
        setSbMeta(getSyncMeta());
      }
      if (res.ok) say('ok', res.message);
      else setRestoreError(res.message);
    } finally {
      setSbBusy(null);
    }
  };

  const handleSupabaseSyncNow = async () => {
    if (!isOnline) {
      say('error', 'You are offline. Sync needs an internet connection — your data is safe on this device.');
      return;
    }
    // Remote-first + in-flight lock (P0-3 i): never upload over a newer
    // remote copy, and never race a manual sync with auto-sync.
    const { locked } = await withSyncLock(async () => {
      await handleSupabaseDownloadDecision();
    });
    if (locked) {
      say('warn', 'A sync is already running — your data was not overwritten. Try again in a moment.');
    }
  };

  const backupAge = daysSince(userProfile.lastBackupAt);
  const shareSupported = useMemo(() => canShareFiles(), []);

  /* ------------------------------ theme tokens ---------------------------- */
  const card = isDark
    ? 'bg-[#131316] border-zinc-800'
    : 'bg-white border-slate-200 shadow-sm';
  const heading = isDark ? 'text-white' : 'text-slate-900';
  const sub = isDark ? 'text-zinc-500' : 'text-slate-500';
  const field = isDark
    ? 'border-zinc-800 bg-zinc-900 text-white placeholder-zinc-600 focus:border-emerald-500'
    : 'border-slate-300 bg-slate-50 text-slate-900 placeholder-slate-400 focus:border-emerald-500';
  const softBtn = isDark
    ? 'bg-zinc-900 text-zinc-200 border-zinc-800 hover:bg-zinc-800'
    : 'bg-slate-100 text-slate-700 border-slate-200 hover:bg-slate-200';
  const inset = isDark ? 'bg-zinc-900 border-zinc-800' : 'bg-slate-50 border-slate-200';

  const say = (tone: Banner extends null ? never : 'ok' | 'warn' | 'error', text: string) => {
    setBanner({ tone, text });
    setTimeout(() => setBanner(null), 7000);
  };

  const markBackedUp = () => updateProfile({ lastBackupAt: new Date().toISOString() });

  /**
   * Decode a backup string that arrived without a password prompt (a
   * Supabase/Drive snapshot). Plain JSON passes through unchanged; an
   * unprotected encrypted envelope is decrypted with the app key. A
   * password-protected file cannot be opened here — the user restores it
   * through the file/paste restore below, where the password can be typed.
   */
  const decodeSnapshot = async (
    text: string
  ): Promise<{ ok: true; json: string } | { ok: false; message: string }> => {
    try {
      return { ok: true, json: await decodeBackup(text) };
    } catch (e) {
      if (e instanceof BackupPasswordError) {
        return {
          ok: false,
          message:
            'That backup is password-protected. Restore it from Settings > Restore Backup (or paste its contents there) and enter the backup password when asked.',
        };
      }
      return { ok: false, message: `Could not open that backup: ${String(e)}` };
    }
  };

  /**
   * The single path every file/paste/device restore goes through, whatever
   * the file came from. Decrypts first, then imports; a password problem is
   * reported as one rather than as "this file is not a backup". The
   * pre-restore safety copy is always taken first (plain JSON, so it can be
   * opened anywhere), exactly as before.
   */
  const restoreFrom = async (text: string, label: string, password?: string, opts?: { skipSafetyCopy?: boolean }) => {
    setBusy('import');
    setRestoreError(null);
    const diag = emptyDiagnostics(label, text);
    diag.storageBackend = storageBackend;
    diag.storageDurable = storageDurable;
    try {
      let json: string;
      try {
        json = await decodeBackup(text, password);
        diag.decodeOutcome = 'ok';
      } catch (e) {
        if (e instanceof BackupPasswordError) {
          diag.decodeOutcome = 'password-required';
          diag.decodeError = e.message;
          setRestoreDiag(diag);
          setPendingRestore({ text, label });
          setRestorePassword('');
          say('warn', `${e.message} Enter the backup password below to continue.`);
          return;
        }
        diag.decodeOutcome = 'damaged';
        diag.decodeError = String(e);
        setRestoreDiag(diag);
        setRestoreError(`Could not open that file: ${String(e)} See the Restore Diagnostics panel below for the exact cause.`);
        return;
      }
      // Safety copy FIRST (IndexedDB fallback + file download). A failed
      // copy does not silently proceed — the user chooses explicitly.
      if (!opts?.skipSafetyCopy) {
        const preBackedUp = await downloadPreRestoreBackup();
        if (!preBackedUp) {
          diag.decodeOutcome = 'ok';
          setRestoreDiag(diag);
          setUnsafeRestore({ text, label, password });
          return;
        }
      }
      const result = await importBackup(json);
      let parsed: unknown = null;
      try { parsed = JSON.parse(json); } catch { /* diagnostics only */ }
      const filled = fillDiagnosticsFromParsed(diag, parsed, result.counts ?? []);
      filled.importResult = result.message;
      filled.restoredCount = result.restored;
      setRestoreDiag(filled);
      if (result.ok) {
        setPendingRestore(null);
        setRestorePassword('');
        setPasteOpen(false);
        setPastedBackup('');
        say('ok', `${result.message} (${label})`);
      } else {
        setRestoreError(`${result.message} See the Restore Diagnostics panel below for per-store counts.`);
      }
    } finally {
      setBusy(null);
    }
  };

  const handleRestoreFromDevice = async (name: string) => {
    try {
      const text = await readDeviceBackup(name);
      await restoreFrom(text, name);
    } catch (err) {
      say('error', `Could not read ${name}: ${String(err)}`);
    }
  };

  /** Drive upload with conflict handling; `force` is set only after the user chooses Keep mine. */
  const uploadToDrive = async (force: boolean) => {
    setGoogleBusy('up');
    try {
      const r = await driveUpload(await exportBackup(), {
        password: backupPassword || undefined,
        lastSyncAt: userProfile.lastCloudSyncAt,
        force,
      });
      if (r.ok) {
        setDriveConflict(false);
        updateProfile({ lastCloudSyncAt: new Date().toISOString(), lastBackupAt: new Date().toISOString() });
      }
      if (!r.ok && /expired|revoked|sign in/i.test(r.message) && !/403|disabled|paused/i.test(r.message)) setGoogleOn(false);
      if (r.conflict) {
        setDriveConflict(true);
        say('warn', `${r.message} Choose "Keep mine" below to overwrite it deliberately.`);
      } else {
        say(r.ok ? 'ok' : 'error', r.message);
      }
    } finally {
      setGoogleBusy(null);
    }
  };

  /* -------------------------------- actions ------------------------------- */

  const handleDownload = async () => {
    setBusy('download');
    try {
      const json = await exportBackup();
      // New file backups are encrypted (app key, or the password above).
      // The restore path decrypts them; plain older backups still restore.
      const fileText = await encodeBackup(json, backupPassword);
      const res = downloadBackup(fileText);
      if (res.ok) {
        markBackedUp();
        await recordDeviceBackup(fileText);
        refreshDeviceBackups();
      }
      say(res.ok ? 'ok' : 'error', res.message);
    } finally {
      setBusy(null);
    }
  };

  const handleShare = async () => {
    setBusy('share');
    try {
      const json = await exportBackup();
      const fileText = await encodeBackup(json, backupPassword);
      const res = await shareBackup(fileText);
      if (res.ok) {
        markBackedUp();
        await recordDeviceBackup(fileText);
        refreshDeviceBackups();
      }
      say(res.ok ? 'ok' : 'warn', res.message);
    } finally {
      setBusy(null);
    }
  };

  const handleEmail = async () => {
    const address = emailInput.trim();
    setBusy('email');
    try {
      const json = await exportBackup();

      // Try a real server-side send first; fall back to the device mail app.
      const viaServer = await emailBackupViaServer(json, address);
      if (viaServer.ok) {
        updateProfile({ syncEmail: address, lastBackupAt: new Date().toISOString() });
        say('ok', viaServer.message);
        return;
      }

      const fileText = await encodeBackup(json, backupPassword);
      const res = await emailBackup(fileText, address, backupFilename());
      if (res.ok) {
        updateProfile({ syncEmail: address, lastBackupAt: new Date().toISOString() });
        await recordDeviceBackup(fileText);
        refreshDeviceBackups();
      }
      say(res.ok ? 'ok' : 'error', res.message);
    } finally {
      setBusy(null);
    }
  };

  /**
   * Safety copy of the CURRENT data before any restore overwrites it.
   * The IndexedDB copy (recordDeviceBackup) is the reliable fallback —
   * kept even when the file download fails. Returns true when at least
   * one copy survived.
   */
  const downloadPreRestoreBackup = async (): Promise<boolean> => {
    try {
      const current = await exportBackup();
      const filename = backupFilename().replace('MyPaisa-Backup-', 'MyPaisa-PreRestore-Backup-');
      let indexedOk = false;
      try {
        await recordDeviceBackup(current, filename);
        indexedOk = true;
      } catch {
        indexedOk = false;
      }
      let fileOk = false;
      try {
        fileOk = downloadBackup(current, filename).ok;
      } catch {
        fileOk = false;
      }
      if (indexedOk) refreshDeviceBackups();
      return indexedOk || fileOk;
    } catch {
      return false;
    }
  };

  const handleImportFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    // Reset immediately so picking the same file twice still fires a change.
    e.target.value = '';
    if (!file) return;
    setPickedFile({ name: file.name, size: file.size });

    const reader = new FileReader();
    reader.onerror = () => say('error', 'Could not read that file.');
    reader.onload = (event) => {
      const content = event.target?.result;
      if (typeof content !== 'string' || content.trim() === '') {
        say(
          'error',
          'That file came back empty. If it was saved by an older version, re-export it and try again.'
        );
        return;
      }
      void restoreFrom(content, file.name);
    };
    reader.readAsText(file);
  };

  const handleReset = async () => {
    if (resetConfirmText.trim().toUpperCase() !== 'DELETE') {
      say('error', 'Type DELETE to confirm.');
      return;
    }
    setBusy('reset');
    try {
      await resetToCleanData();
      setShowResetConfirm(false);
      setResetConfirmText('');
      say('ok', 'All records cleared. Your settings and profile were kept.');
    } finally {
      setBusy(null);
    }
  };

  const handleSavePin = async () => {
    if (!/^\d{4}$/.test(pinDraft)) {
      say('error', 'PIN must be exactly 4 digits.');
      return;
    }
    if (pinDraft !== pinConfirm) {
      say('error', 'The two PINs do not match.');
      return;
    }
    // Stored only as a salted hash — never in plain text, never in backups.
    const ok = await setPin(pinDraft);
    if (!ok) {
      say('error', 'Secure PIN storage is not available on this device. The PIN was not set.');
      return;
    }
    setPinDraft('');
    setPinConfirm('');
    say('ok', 'PIN lock enabled. Only its hash is stored, and it is requested next time you open the app.');
  };

  const handleDisablePin = () => {
    clearPin();
    say('ok', 'PIN lock disabled.');
  };

  /* --------------------------------- render ------------------------------- */

  return (
    <div className="flex flex-col gap-6 animate-in fade-in duration-300">
      {/* Header */}
      <div className={`rounded-[2rem] border p-5 sm:p-7 shadow-xl ${card}`}>
        <div className="mb-1 flex items-center gap-2">
          <Settings className="h-5 w-5 text-indigo-400" />
          <h2 className={`text-xl font-bold tracking-tight ${heading}`}>Settings &amp; Data Vault</h2>
        </div>
        <p className={`text-xs font-medium ${sub}`}>
          My Paisa by SIHFZ &middot; Storage, security, currency and backups. &middot; Version {APP_VERSION}
        </p>
      </div>

      {/* Global banner */}
      {banner && (
        <div
          className={`rounded-2xl border p-4 text-xs font-semibold ${
            banner.tone === 'ok'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-500'
              : banner.tone === 'warn'
              ? 'border-amber-500/30 bg-amber-500/10 text-amber-500'
              : 'border-rose-500/30 bg-rose-500/10 text-rose-500'
          }`}
        >
          {banner.text}
        </div>
      )}

      {/* Persistent restore errors: stay until dismissed (P0-2 vi). */}
      {restoreError && (
        <div className="rounded-2xl border border-rose-500/30 bg-rose-500/10 p-4 text-xs font-semibold text-rose-500" role="alert">
          <p>{restoreError}</p>
          <button type="button" onClick={() => setRestoreError(null)} className="mt-2 rounded-xl border border-rose-500/40 px-3 py-1.5 text-[11px] font-bold">
            Dismiss
          </button>
        </div>
      )}

      {/* Unsafe restore: safety copy failed — explicit choice required (P0-2 iv). */}
      {unsafeRestore && (
        <div className="rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4 text-xs font-semibold text-amber-500" role="alert">
          <p>A safety copy of your current data could not be saved, so restoring would overwrite it with no way back. You can retry, or continue without a safety copy — your current data will be replaced.</p>
          <div className="mt-3 flex gap-2">
            <button
              type="button"
              onClick={() => { const u = unsafeRestore; setUnsafeRestore(null); void restoreFrom(u.text, u.label, u.password, { skipSafetyCopy: true }); }}
              className="rounded-xl bg-amber-500 px-4 py-2 text-[11px] font-bold text-black"
            >
              Continue without a safety copy
            </button>
            <button type="button" onClick={() => setUnsafeRestore(null)} className="rounded-xl border border-amber-500/40 px-4 py-2 text-[11px] font-bold">
              Cancel restore
            </button>
          </div>
        </div>
      )}

      {/* Storage health */}
      <div className={`rounded-[2rem] border p-5 sm:p-7 shadow-xl ${card}`}>
        <div className={`mb-4 flex items-center gap-2 border-b pb-3 ${isDark ? 'border-zinc-800' : 'border-slate-200'}`}>
          <Database className="h-4 w-4 text-emerald-400" />
          <h3 className={`text-sm font-bold tracking-tight ${heading}`}>Storage Health</h3>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <div className={`rounded-2xl border p-4 ${inset}`}>
            <span className={`block text-[10px] font-bold uppercase tracking-wider ${sub}`}>Engine</span>
            <span className={`text-sm font-bold ${heading}`}>
              {storageBackend === 'indexeddb'
                ? 'IndexedDB'
                : storageBackend === 'localstorage'
                ? 'Local Storage'
                : 'Memory only'}
            </span>
          </div>
          <div className={`rounded-2xl border p-4 ${inset}`}>
            <span className={`block text-[10px] font-bold uppercase tracking-wider ${sub}`}>Records</span>
            <span className={`text-sm font-bold ${heading}`}>{transactions.length} transactions</span>
          </div>
          <div className={`rounded-2xl border p-4 ${inset}`}>
            <span className={`block text-[10px] font-bold uppercase tracking-wider ${sub}`}>Last backup</span>
            <span className={`text-sm font-bold ${heading}`}>
              {backupAge === null ? 'Never' : backupAge === 0 ? 'Today' : `${backupAge} day(s) ago`}
            </span>
          </div>
        </div>

        {!storageDurable && (
          <div className="mt-4 flex items-start gap-2 rounded-2xl border border-rose-500/30 bg-rose-500/10 p-4">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-500" />
            <p className="text-[11px] font-medium leading-relaxed text-rose-400">
              This device is not allowing persistent storage, so records will be lost when the app
              closes. This normally means private/incognito browsing or an embedded preview frame.
              Open the installed app directly, or export a backup before you close it.
            </p>
          </div>
        )}

        {storageDurable && backupAge !== null && backupAge >= 14 && (
          <div className="mt-4 flex items-start gap-2 rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
            <p className="text-[11px] font-medium leading-relaxed text-amber-400">
              Your last backup was {backupAge} days ago. Uninstalling the app or clearing its data
              erases everything, so keep a recent copy.
            </p>
          </div>
        )}

        {storageDurable && backupAge === null && (
          <div className="mt-4 flex items-start gap-2 rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
            <p className="text-[11px] font-medium leading-relaxed text-amber-400">
              You have never taken a backup. Your data lives only on this device.
            </p>
          </div>
        )}
      </div>

      {/* Backup & Email Sync */}
      <div className={`rounded-[2rem] border p-5 sm:p-7 shadow-xl ${card}`}>
        <div className={`mb-4 flex items-center gap-2 border-b pb-3 ${isDark ? 'border-zinc-800' : 'border-slate-200'}`}>
          <Mail className="h-4 w-4 text-emerald-400" />
          <h3 className={`text-sm font-bold tracking-tight ${heading}`}>Backup &amp; Email Sync</h3>
        </div>

        <div className={`mb-5 rounded-2xl border p-4 ${inset}`}>
          <p className={`text-[11px] font-medium leading-relaxed ${sub}`}>
            My Paisa keeps everything on your device — nothing is uploaded to a server. Email sync
            works by handing the backup file to your own mail app
            {shareSupported ? ' through the system share sheet, so it arrives as a real attachment.' : '. Your device does not support file sharing, so the file is downloaded and a pre-filled draft opens for you to attach it.'}
          </p>
          <p className={`mt-2 text-[11px] font-medium leading-relaxed ${sub}`}>
            Backups do <strong>not</strong> include your PIN, your AI keys or your
            sync credentials. After restoring a backup on a device, set a new PIN in
            App Lock below and re-enter your keys. Before every restore, a safety copy
            of your current data is downloaded automatically.
          </p>
        </div>

        <label className={`mb-1 block text-xs font-semibold ${sub}`}>Backup email address</label>
        <div className="mb-4 flex flex-col gap-2 sm:flex-row">
          <input autoComplete="email" autoCapitalize="none" enterKeyHint="done"
            type="email"
            inputMode="email"
            value={emailInput}
            onChange={(e) => setEmailInput(e.target.value)}
            placeholder="you@example.com"
            className={`flex-1 rounded-xl border px-3.5 py-2.5 text-xs outline-none transition-colors ${field}`}
          />
          <button
            type="button"
            onClick={handleEmail}
            disabled={busy !== null}
            className="flex items-center justify-center gap-2 rounded-xl bg-emerald-500 px-5 py-2.5 text-xs font-bold uppercase tracking-wider text-black transition-colors hover:bg-emerald-400 disabled:opacity-50"
          >
            <Mail className="h-4 w-4" />
            {busy === 'email' ? 'Preparing...' : 'Email Backup'}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={handleShare}
            disabled={busy !== null}
            className={`flex items-center gap-2 rounded-2xl border px-5 py-3 text-xs font-bold uppercase tracking-wider transition-colors disabled:opacity-50 ${softBtn}`}
          >
            <Share2 className="h-4 w-4 text-emerald-500" />
            {busy === 'share' ? 'Opening...' : 'Share Backup'}
          </button>

          <button
            type="button"
            onClick={handleDownload}
            disabled={busy !== null}
            className={`flex items-center gap-2 rounded-2xl border px-5 py-3 text-xs font-bold uppercase tracking-wider transition-colors disabled:opacity-50 ${softBtn}`}
          >
            <Download className="h-4 w-4 text-indigo-400" />
            {busy === 'download' ? 'Saving...' : 'Download JSON'}
          </button>

          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            className={`flex items-center gap-2 rounded-2xl border px-5 py-3 text-xs font-bold uppercase tracking-wider transition-colors ${softBtn}`}
          >
            <Upload className="h-4 w-4 text-amber-400" />
            Restore Backup
          </button>
          <input ref={fileRef} type="file" accept=".json,.bin,.txt,application/json,application/octet-stream,text/plain,*/*" onChange={handleImportFile} className="hidden" />
          {pickedFile && (
            <p className={`text-[11px] ${sub}`}>
              Picked: {pickedFile.name} · {(pickedFile.size / 1024).toFixed(1)} KB — read before decoding.
            </p>
          )}
        </div>

        <label className={`mb-1 mt-4 block text-xs font-semibold ${sub}`}>Backup password (optional, for new file backups)</label>
        <input autoComplete="off" autoCapitalize="none" spellCheck={false}
          type="password"
          value={backupPassword}
          onChange={(e) => setBackupPassword(e.target.value)}
          placeholder="Leave empty to use the app key"
          className={`w-full rounded-xl border px-3.5 py-2.5 text-xs outline-none transition-colors ${field}`}
        />
        <p className={`mt-1 text-[11px] leading-relaxed ${sub}`}>
          New file backups are encrypted. With no password they open with the app key — any copy
          of My Paisa can open them. Set a password only if the file will leave your devices, and
          write it down: nobody, including this app, can recover it. The password is never stored.
        </p>

        {pendingRestore && (
          <div className={`mt-4 rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4 ${isDark ? '' : ''}`}>
            <p className={`text-xs font-bold ${heading}`}>This backup is password-protected ({pendingRestore.label})</p>
            <p className={`mt-1 text-[11px] leading-relaxed ${sub}`}>Enter the backup password to continue. It is used only on this device to open the file.</p>
            <div className="mt-3 flex flex-col gap-2 sm:flex-row">
              <input autoComplete="off" autoCapitalize="none" spellCheck={false}
                type="password"
                value={restorePassword}
                onChange={(e) => setRestorePassword(e.target.value)}
                placeholder="Backup password"
                className={`min-w-0 flex-1 rounded-xl border px-3.5 py-2.5 text-xs outline-none transition-colors ${field}`}
              />
              <button
                type="button"
                disabled={busy !== null || restorePassword.length === 0}
                onClick={() => void restoreFrom(pendingRestore.text, pendingRestore.label, restorePassword)}
                className="rounded-xl bg-emerald-500 px-4 py-2.5 text-xs font-bold text-black disabled:opacity-50"
              >
                Unlock &amp; restore
              </button>
              <button
                type="button"
                onClick={() => { setPendingRestore(null); setRestorePassword(''); }}
                className={`rounded-xl border px-4 py-2.5 text-xs font-bold ${softBtn}`}
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        <div className="mt-5">
          <div className="mb-2 flex items-center justify-between">
            <h4 className={`text-xs font-bold ${heading}`}>Backups on this phone</h4>
            <button
              type="button"
              onClick={refreshDeviceBackups}
              className={`rounded-xl border px-3 py-1.5 text-[11px] font-bold ${softBtn}`}
            >
              Refresh
            </button>
          </div>
          <p className={`mb-2 text-[11px] leading-relaxed ${sub}`}>
            Backups written by this version of the app, kept on the device so restoring skips the
            file picker. Files saved by older versions are restored with Restore Backup above.
          </p>
          {deviceBackups.length === 0 ? (
            <p className={`text-[11px] ${sub}`}>No backups on this phone yet. Download, share or email a backup and it will appear here.</p>
          ) : (
            <ul className="space-y-2">
              {deviceBackups.map((file) => (
                <li key={file.name} className={`flex min-w-0 items-center gap-2 rounded-xl border p-3 ${inset}`}>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-semibold">{file.name}</span>
                    <span className={`block text-[11px] ${sub}`}>{(file.size / 1024).toFixed(1)} KB · {new Date(file.createdAt).toLocaleString()}</span>
                  </span>
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void handleRestoreFromDevice(file.name)}
                    className="shrink-0 rounded-xl bg-emerald-500 px-3 py-2 text-[11px] font-bold text-black disabled:opacity-50"
                  >
                    Restore
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteDeviceBackup(file.name)}
                    className={`shrink-0 rounded-xl border px-3 py-2 text-[11px] font-bold ${softBtn}`}
                  >
                    Delete
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="mt-5">
          <button
            type="button"
            onClick={() => setPasteOpen((v) => !v)}
            className={`rounded-xl border px-4 py-2.5 text-xs font-bold ${softBtn}`}
          >
            {pasteOpen ? 'Hide paste restore' : 'Paste backup contents'}
          </button>
          {pasteOpen && (
            <div className="mt-3">
              <p className={`mb-2 text-[11px] leading-relaxed ${sub}`}>
                Last resort when no file can be picked: paste the whole contents of a backup file
                here. Nothing leaves this device.
              </p>
              <textarea
                value={pastedBackup}
                onChange={(e) => setPastedBackup(e.target.value)}
                placeholder="Paste the backup file contents here…"
                rows={6}
                spellCheck={false}
                autoCapitalize="none"
                className={`w-full rounded-xl border px-3.5 py-2.5 font-mono text-[11px] outline-none transition-colors ${field}`}
              />
              {(() => {
                const check = pastedBackup.trim() ? checkPastedBackup(pastedBackup.trim()) : null;
                if (!check) return null;
                return (
                  <div className="mt-1 space-y-1">
                    <p className={`text-[11px] ${sub}`}>{check.charCount.toLocaleString()} characters · {check.byteCount.toLocaleString()} bytes · {check.kind === 'envelope' ? 'encrypted backup' : check.kind === 'plain-json' ? 'plain backup' : check.kind === 'truncated' ? 'looks truncated' : 'not recognised as a backup'}</p>
                    {check.kind === 'truncated' && (
                      <p className="text-[11px] font-bold text-amber-500">This paste looks cut off — the backup ends mid-file. Paste the whole file contents or the restore will fail.</p>
                    )}
                    {check.kind === 'not-backup' && (
                      <p className="text-[11px] font-bold text-rose-400">This does not look like a My Paisa backup. Restore is disabled until a backup is pasted.</p>
                    )}
                    <p className={`text-[11px] ${sub}`}>{describeBackupFile(pastedBackup.trim())}</p>
                  </div>
                );
              })()}
              <div className="mt-2 flex gap-2">
                <button
                  type="button"
                  disabled={busy !== null || pastedBackup.trim() === '' || (() => { const c = checkPastedBackup(pastedBackup.trim()); return c.kind === 'not-backup' || c.kind === 'truncated'; })()}
                  onClick={() => void restoreFrom(pastedBackup.trim(), 'pasted backup')}
                  className="rounded-xl bg-emerald-500 px-4 py-2.5 text-xs font-bold text-black disabled:opacity-50"
                >
                  Restore pasted backup
                </button>
                <button
                  type="button"
                  onClick={() => setPastedBackup('')}
                  className={`rounded-xl border px-4 py-2.5 text-xs font-bold ${softBtn}`}
                >
                  Clear
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Restore Diagnostics (P0-2 vi) */}
      {restoreDiag && <RestoreDiagnosticsPanel diagnostics={restoreDiag} isDark={isDark} />}

      {/* Supabase sync — PRIMARY (P3) */}
      <div className={`rounded-[2rem] border p-5 sm:p-7 shadow-xl ${card}`}>
        <div className={`mb-4 flex items-center gap-2 border-b pb-3 ${isDark ? 'border-zinc-800' : 'border-slate-200'}`}>
          <Cloud className="h-4 w-4 text-emerald-400" />
          <h3 className={`text-sm font-bold tracking-tight ${heading}`}>Supabase Sync (sign in on another device)</h3>
        </div>

        <p className={`mb-4 text-[11px] leading-relaxed ${sub}`}>
          Sync status:{' '}
          <strong>
            {!sbConfigured
              ? 'Not configured'
              : sbSession
                ? `Signed in${sbSession.email ? ` as ${sbSession.email}` : ''}`
                : sbChecked
                  ? 'Configured — signed out'
                  : 'Configured — checking session…'}
          </strong>
          {sbMeta.lastSyncAt && (
            <> · Last sync: {new Date(sbMeta.lastSyncAt).toLocaleString()}</>
          )}
          {sbConfigProblem && sbConfigured && <> · {sbConfigProblem}</>}
          {supabaseConfigWarning(userProfile) && <> · {supabaseConfigWarning(userProfile)}</>}
          {autoSyncError && <> · <span className="text-rose-400">Auto-sync failed: {autoSyncError}</span></>}
        </p>

        {!sbConfigured ? (
          <>
            <div className={`rounded-2xl border p-4 ${inset}`}>
              <p className={`text-[11px] font-medium leading-relaxed ${sub}`}>
                Not configured yet — nothing has been uploaded and nothing claims to be synced.
                Sync needs a free Supabase project that only you create and control. It works
                in the installed APK (email + password sign-in works inside the app WebView,
                unlike Google sign-in). Setup takes about ten minutes and is free; full steps
                are in SYNC.md. Your PIN, AI keys and Supabase credentials are never uploaded —
                only your ledger snapshot, with secrets stripped.
              </p>
              <ol className={`mt-3 list-decimal space-y-1.5 pl-5 text-[11px] leading-relaxed ${sub}`}>
                <li>Create a free project at supabase.com, then open <strong>Project Settings → API</strong> and copy the Project URL and the <strong>publishable</strong> key.</li>
                <li>In Supabase, open the <strong>SQL Editor</strong>, paste the SQL below and run it once. It creates one private row per user, guarded so each user can only read/write their own row.</li>
                <li>Paste the URL + publishable key below, save, then sign up with an email + password. Sign in on another device with the same email to download your data.</li>
              </ol>
              <pre className="mt-3 max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-xl border border-zinc-800 bg-zinc-950 p-3 text-[10px] leading-relaxed text-zinc-300">{SUPABASE_SQL}</pre>
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(SUPABASE_SQL).then(
                    () => say('ok', 'Setup SQL copied. Paste it into the Supabase SQL Editor and run it.'),
                    () => say('error', 'Could not copy automatically — select the SQL text and copy it manually.')
                  );
                }}
                className={`mt-2 rounded-xl border px-4 py-2 text-xs font-bold ${softBtn}`}
              >
                Copy setup SQL
              </button>
              <p className="mt-3 text-[11px] font-bold text-rose-400">
                Never paste a service_role / secret key here. Only the publishable (anon) key.
                A service key gives full database access to anyone who sees it, and the app
                will refuse to save one.
              </p>
            </div>
          </>
        ) : null}

        <div className="mt-4 flex flex-col gap-2">
          <label className={`text-xs font-semibold ${sub}`}>Supabase project URL</label>
          <input
            type="text"
            value={sbUrlDraft}
            onChange={(e) => setSbUrlDraft(e.target.value)}
            placeholder="https://your-project.supabase.co"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            className={`w-full rounded-xl border px-3.5 py-2.5 text-xs outline-none transition-colors ${field}`}
          />
          <label className={`text-xs font-semibold ${sub}`}>Publishable (anon) key — never a service_role key</label>
          <input
            type="password"
            value={sbKeyDraft}
            onChange={(e) => setSbKeyDraft(e.target.value)}
            placeholder="sb_publishable_…"
            autoComplete="off"
            className={`w-full rounded-xl border px-3.5 py-2.5 text-xs outline-none transition-colors ${field}`}
          />
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={handleSaveSupabaseConfig}
              className="rounded-xl bg-emerald-500 px-4 py-2.5 text-xs font-bold text-black transition-colors hover:bg-emerald-400"
            >
              Save Supabase settings
            </button>
            {sbConfigured && (
              <button
                type="button"
                onClick={() => {
                  clearSupabaseClientCache();
                  updateProfile({ supabaseUrl: undefined, supabaseAnonKey: undefined, supabaseEmail: undefined });
                  setSbUrlDraft('');
                  setSbKeyDraft('');
                  setSbSession(null);
                  say('ok', 'Supabase settings removed from this device. Local data is untouched.');
                }}
                className={`rounded-xl border px-4 py-2.5 text-xs font-bold ${softBtn}`}
              >
                Remove settings
              </button>
            )}
          </div>
        </div>

        {sbConfigured && (
          <div className="mt-5 flex flex-col gap-2 border-t border-zinc-800/50 pt-4">
            <label className={`text-xs font-semibold ${sub}`}>Email</label>
            <input
              type="email"
              inputMode="email"
              autoComplete="email"
              autoCapitalize="none"
              value={sbEmailDraft}
              onChange={(e) => setSbEmailDraft(e.target.value)}
              placeholder="you@example.com"
              className={`w-full rounded-xl border px-3.5 py-2.5 text-xs outline-none transition-colors ${field}`}
            />
            <label className={`text-xs font-semibold ${sub}`}>Password (Supabase account password — at least 6 characters)</label>
            <input
              type="password"
              autoComplete="current-password"
              value={sbPasswordDraft}
              onChange={(e) => setSbPasswordDraft(e.target.value)}
              placeholder="Your Supabase password"
              className={`w-full rounded-xl border px-3.5 py-2.5 text-xs outline-none transition-colors ${field}`}
            />
            <div className="flex flex-wrap gap-2">
              {!sbSession ? (
                <>
                  <button
                    type="button"
                    disabled={sbBusy !== null || !sbEmailDraft.trim() || sbPasswordDraft.length < 6}
                    onClick={async () => {
                      setSbBusy('in');
                      const r = await supabaseSignIn(sbProfileForCalls, sbEmailDraft.trim(), sbPasswordDraft);
                      if (r.ok) {
                        updateProfile({ supabaseEmail: sbEmailDraft.trim() });
                        setSbPasswordDraft('');
                        await refreshSbSession();
                        say('ok', r.message);
                        await handleSupabaseDownloadDecision();
                      } else {
                        say('error', r.message);
                      }
                      setSbBusy(null);
                    }}
                    className="rounded-xl bg-emerald-500 px-4 py-2.5 text-xs font-bold text-black disabled:opacity-50"
                  >
                    {sbBusy === 'in' ? 'Signing in…' : 'Sign in'}
                  </button>
                  <button
                    type="button"
                    disabled={sbBusy !== null || !sbEmailDraft.trim() || sbPasswordDraft.length < 6}
                    onClick={async () => {
                      setSbBusy('up');
                      const r = await supabaseSignUp(sbProfileForCalls, sbEmailDraft.trim(), sbPasswordDraft);
                      say(r.ok ? 'ok' : 'error', r.message);
                      setSbBusy(null);
                    }}
                    className={`rounded-xl border px-4 py-2.5 text-xs font-bold disabled:opacity-50 ${softBtn}`}
                  >
                    {sbBusy === 'up' ? 'Creating…' : 'Sign up'}
                  </button>
                  <button
                    type="button"
                    disabled={sbBusy !== null || !sbEmailDraft.trim()}
                    onClick={async () => {
                      setSbBusy('resend');
                      const r = await supabaseResendConfirmation(sbProfileForCalls, sbEmailDraft.trim());
                      say(r.ok ? 'ok' : 'error', r.message);
                      setSbBusy(null);
                    }}
                    className={`rounded-xl border px-4 py-2.5 text-xs font-bold disabled:opacity-50 ${softBtn}`}
                  >
                    Resend confirmation email
                  </button>
                  <button
                    type="button"
                    disabled={sbBusy !== null || !sbEmailDraft.trim()}
                    onClick={async () => {
                      setSbBusy('resetpw');
                      const r = await supabaseResetPassword(sbProfileForCalls, sbEmailDraft.trim());
                      say(r.ok ? 'ok' : 'error', r.message);
                      setSbBusy(null);
                    }}
                    className={`rounded-xl border px-4 py-2.5 text-xs font-bold disabled:opacity-50 ${softBtn}`}
                  >
                    Reset password
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={sbBusy !== null}
                    onClick={handleSupabaseSyncNow}
                    className={`flex items-center gap-2 rounded-xl border px-4 py-2.5 text-xs font-bold disabled:opacity-50 ${softBtn}`}
                  >
                    <CloudUpload className="h-3.5 w-3.5 text-emerald-500" />
                    {sbBusy === 'sync' ? 'Syncing…' : 'Sync now'}
                  </button>
                  <button
                    type="button"
                    disabled={sbBusy !== null}
                    onClick={handleSupabaseDownloadDecision}
                    className={`flex items-center gap-2 rounded-xl border px-4 py-2.5 text-xs font-bold disabled:opacity-50 ${softBtn}`}
                  >
                    <CloudDownload className="h-3.5 w-3.5 text-amber-500" />
                    {sbBusy === 'download' ? 'Checking…' : 'Download from Supabase'}
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      const r = await supabaseSignOut(sbProfileForCalls);
                      setSbSession(null);
                      say('ok', r.message);
                    }}
                    className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-xs font-bold text-rose-500"
                  >
                    Sign out
                  </button>
                </>
              )}
            </div>
            <p className={`text-[10px] leading-relaxed ${sub}`}>
              Auto-sync uploads (debounced, 30s) only while signed in and online, and only when
              local data actually changed. Signing out never deletes local data. Downloading
              always saves a safety copy of your current data first.
            </p>
          </div>
        )}

        {sbConflict && (
          <div className="mt-4 rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4">
            <p className="text-xs font-bold text-amber-500">
              Sync conflict — both sides changed since the last sync.
            </p>
            <p className={`mt-1 text-[11px] leading-relaxed ${sub}`}>
              Supabase copy updated: {new Date(sbConflict.updatedAt).toLocaleString()}. Your
              local data also changed since the last sync. Nothing has been overwritten.
              Choose which copy to keep — the other side is replaced by your choice.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                disabled={sbBusy !== null}
                onClick={async () => {
                  setSbBusy('conflict-mine');
                  // Re-check the remote copy right before uploading (P0-3 i):
                  // if it changed again since the dialog opened, do not overwrite it.
                  const recheck = await downloadSnapshot(sbProfileForCalls);
                  if (!recheck.ok) {
                    say('error', `Could not re-check Supabase before uploading: ${recheck.message}. Nothing was overwritten.`);
                    setSbBusy(null);
                    return;
                  }
                  if (recheck.remote && recheck.remote.updatedAt !== sbConflict.updatedAt) {
                    setSbConflict(recheck.remote);
                    say('warn', 'The Supabase copy changed again since this dialog opened. Review the new copy before choosing — nothing was overwritten.');
                    setSbBusy(null);
                    return;
                  }
                  const up = await uploadSnapshot(sbProfileForCalls, await exportBackup());
                  setSbConflict(null);
                  setSbMeta(getSyncMeta());
                  say(up.ok ? 'ok' : 'error', up.ok ? 'Kept your local copy — uploaded to Supabase.' : up.message);
                  setSbBusy(null);
                }}
                className="rounded-xl bg-emerald-500 px-4 py-2.5 text-xs font-bold text-black disabled:opacity-50"
              >
                Keep mine
              </button>
              <button
                type="button"
                disabled={sbBusy !== null}
                onClick={async () => {
                  setSbBusy('conflict-theirs');
                  const safeTheirs = await downloadPreRestoreBackup();
                  if (!safeTheirs) {
                    setRestoreError('A safety copy of your current data could not be saved, so the Supabase copy was not restored. Try again — your data is unchanged.');
                    setSbBusy(null);
                    return;
                  }
                  const decodedConflict = await decodeSnapshot(sbConflict.json);
                  if (!decodedConflict.ok) {
                    say('error', decodedConflict.message);
                    setSbBusy(null);
                    return;
                  }
                  const res = await importBackup(decodedConflict.json);
                  if (res.ok) {
                    setSyncMeta({
                      lastSyncAt: sbConflict.updatedAt,
                      lastSyncedHash: snapshotHash(stripSnapshotSecrets(sbConflict.json)),
                    });
                    setSbMeta(getSyncMeta());
                  }
                  setSbConflict(null);
                  if (res.ok) say('ok', res.message);
                  else setRestoreError(res.message);
                  setSbBusy(null);
                }}
                className={`rounded-xl border px-4 py-2.5 text-xs font-bold disabled:opacity-50 ${softBtn}`}
              >
                Keep theirs
              </button>
              <button
                type="button"
                onClick={() => setSbConflict(null)}
                className="rounded-xl px-4 py-2.5 text-xs font-bold"
              >
                Decide later
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Google Drive sync */}
      <div className={`rounded-[2rem] border p-5 sm:p-7 shadow-xl ${card}`}>
        <div className={`mb-4 flex items-center gap-2 border-b pb-3 ${isDark ? 'border-zinc-800' : 'border-slate-200'}`}>
          <Cloud className="h-4 w-4 text-emerald-400" />
          <h3 className={`text-sm font-bold tracking-tight ${heading}`}>Google Drive Sync (secondary)</h3>
        </div>

        <p className={`mb-4 text-[11px] leading-relaxed ${sub}`}>
          Drive is the secondary sync path — Supabase (above) is primary. On the installed
          app, sign-in opens your system browser (native PKCE flow, custom scheme
          com.sihfz.mypaisa:/oauth2redirect) — it does not rely on the WebView. Only the
          drive.appdata scope is requested: one private app folder in your own Drive.
          Uploads are encrypted envelopes, never plaintext. Setup takes about ten
          minutes and is free; see GOOGLE_SYNC.md.
        </p>

        <label className={`mb-1 block text-xs font-semibold ${sub}`}>Google OAuth Client ID (stored on this device only, never in backups)</label>
        <div className="mb-4 flex flex-col gap-2 sm:flex-row">
          <input
            type="text"
            value={googleClientIdDraft}
            onChange={(e) => setGoogleClientIdDraft(e.target.value)}
            placeholder="…apps.googleusercontent.com"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            className={`min-w-0 flex-1 rounded-xl border px-3.5 py-2.5 text-xs outline-none transition-colors ${field}`}
          />
          <button
            type="button"
            onClick={() => {
              const id = googleClientIdDraft.trim();
              updateProfile({ googleClientId: id || undefined });
              say('ok', id ? 'Google Client ID saved on this device.' : 'Google Client ID cleared.');
            }}
            className="rounded-xl bg-emerald-500 px-4 py-2.5 text-xs font-bold text-black"
          >
            Save Client ID
          </button>
        </div>
        {(googleEmail || userProfile.googleEmail) && (
          <p className={`mb-4 text-[11px] ${sub}`}>
            Signed in as: <strong>{googleEmail ?? userProfile.googleEmail}</strong>
          </p>
        )}

        {!isGoogleConfigured() && !userProfile.googleClientId ? (
          <div className={`rounded-2xl border p-4 ${inset}`}>
            <p className={`text-[11px] font-medium leading-relaxed ${sub}`}>
              Not configured yet. Google sync needs an OAuth Client ID that only you can create —
              it cannot be shipped inside the app, because anything bundled in an APK is readable
              by everyone who installs it. Until then, Share Backup above works everywhere.
            </p>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap gap-2">
              {!googleOn ? (
                <button
                  type="button"
                  disabled={googleBusy !== null}
                  onClick={async () => {
                    setGoogleBusy('in');
                    const r = await signInWithGoogle();
                    setGoogleOn(r.ok);
                    if (r.ok) {
                      const email = currentGoogleEmail();
                      setGoogleEmail(email);
                      if (email) updateProfile({ googleEmail: email });
                    }
                    say(r.ok ? 'ok' : 'error', r.message);
                    setGoogleBusy(null);
                  }}
                  className="rounded-xl bg-emerald-500 px-5 py-2.5 text-xs font-bold uppercase tracking-wider text-black disabled:opacity-50"
                >
                  {googleBusy === 'in' ? 'Opening...' : 'Sign in with Google'}
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={googleBusy !== null}
                    onClick={() => void uploadToDrive(driveConflict)}
                    className={`flex items-center gap-2 rounded-xl border px-4 py-2.5 text-xs font-bold ${softBtn}`}
                  >
                    <CloudUpload className="h-3.5 w-3.5 text-emerald-500" />
                    {googleBusy === 'up' ? 'Uploading...' : 'Back up now'}
                  </button>
                  <button
                    type="button"
                    disabled={googleBusy !== null}
                    onClick={async () => {
                      setGoogleBusy('down');
                      const r = await driveDownload();
                      if (r.json) {
                        const safeDrive = await downloadPreRestoreBackup();
                        if (!safeDrive) {
                          setRestoreError('A safety copy of your current data could not be saved, so the Drive backup was not restored. Try again — your data is unchanged.');
                          setGoogleBusy(null);
                          return;
                        }
                        const decodedDrive = await decodeSnapshot(r.json);
                        if (!decodedDrive.ok) {
                          say('error', decodedDrive.message);
                        } else {
                          const res = await importBackup(decodedDrive.json);
                          if (res.ok) say('ok', res.message);
                          else setRestoreError(res.message);
                        }
                      } else {
                        if (/expired|revoked|sign in/i.test(r.message) && !/403|disabled|paused/i.test(r.message)) setGoogleOn(false);
                        say('error', r.message);
                      }
                      setGoogleBusy(null);
                    }}
                    className={`flex items-center gap-2 rounded-xl border px-4 py-2.5 text-xs font-bold ${softBtn}`}
                  >
                    <CloudDownload className="h-3.5 w-3.5 text-amber-500" />
                    {googleBusy === 'down' ? 'Restoring...' : 'Restore from Drive'}
                  </button>
                  <button
                    type="button"
                    onClick={() => { signOutGoogle(); setGoogleOn(false); setGoogleEmail(null); say('ok', 'Signed out of Google.'); }}
                    className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-xs font-bold text-rose-500"
                  >
                    Sign out
                  </button>
                </>
              )}
            </div>
            {driveConflict && (
              <div className="mt-4 rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4">
                <p className="text-xs font-bold text-amber-500">Drive conflict — the backup in Drive is newer than your last Drive sync.</p>
                <p className={`mt-1 text-[11px] leading-relaxed ${sub}`}>Uploading would overwrite it. Restore from Drive first to keep it, or choose Keep mine to overwrite it deliberately.</p>
                <div className="mt-3 flex gap-2">
                  <button
                    type="button"
                    disabled={googleBusy !== null}
                    onClick={() => void uploadToDrive(true)}
                    className="rounded-xl bg-amber-500 px-4 py-2 text-xs font-bold text-black disabled:opacity-50"
                  >
                    Keep mine (upload anyway)
                  </button>
                  <button
                    type="button"
                    onClick={() => setDriveConflict(false)}
                    className={`rounded-xl border px-4 py-2 text-xs font-bold ${softBtn}`}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
            {userProfile.lastCloudSyncAt && (
              <p className={`mt-3 text-[11px] ${sub}`}>
                Last Drive sync: {new Date(userProfile.lastCloudSyncAt).toLocaleString()}
              </p>
            )}
          </>
        )}
      </div>

      <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
        {/* Localisation */}
        <div className={`flex flex-col gap-4 rounded-[2rem] border p-5 sm:p-7 shadow-xl ${card}`}>
          <div className={`flex items-center gap-2 border-b pb-3 ${isDark ? 'border-zinc-800' : 'border-slate-200'}`}>
            <Globe className="h-4 w-4 text-emerald-400" />
            <h3 className={`text-sm font-bold tracking-tight ${heading}`}>Currency &amp; Appearance</h3>
          </div>

          <div>
            <label className={`mb-1 block text-xs font-medium ${sub}`}>Display currency</label>
            <select
              value={userProfile.currencyCode}
              onChange={(e) => {
                const found = CURRENCIES.find((c) => c.code === e.target.value);
                if (found) updateProfile({ currencyCode: found.code, currencySymbol: found.symbol });
              }}
              className={`w-full rounded-xl border px-3.5 py-2.5 text-xs outline-none transition-colors ${field}`}
            >
              {CURRENCIES.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className={`mb-1 block text-xs font-medium ${sub}`}>Theme</label>
            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => updateProfile({ themeMode: 'dark' })}
                className={`flex items-center justify-center gap-2 rounded-xl py-2.5 text-xs font-bold transition-all ${
                  userProfile.themeMode === 'dark' ? 'bg-indigo-600 text-white' : `border ${softBtn}`
                }`}
              >
                <Moon className="h-4 w-4" /> Dark
              </button>
              <button
                type="button"
                onClick={() => updateProfile({ themeMode: 'light' })}
                className={`flex items-center justify-center gap-2 rounded-xl py-2.5 text-xs font-bold transition-all ${
                  userProfile.themeMode === 'light' ? 'bg-amber-500 text-black' : `border ${softBtn}`
                }`}
              >
                <Sun className="h-4 w-4" /> Light
              </button>
              <button
                type="button"
                onClick={() => updateProfile({ themeMode: 'system' })}
                className={`flex items-center justify-center gap-2 rounded-xl py-2.5 text-xs font-bold transition-all ${
                  userProfile.themeMode === 'system' ? 'bg-emerald-600 text-white' : `border ${softBtn}`
                }`}
              >
                <Globe className="h-4 w-4" /> System
              </button>
            </div>
            {userProfile.themeMode === 'system' && (
              <p className={`mt-2 text-[10px] leading-relaxed ${sub}`}>
                System follows your device&apos;s light/dark setting and updates when it changes.
              </p>
            )}
          </div>
        </div>

        {/* Security */}
        <div className={`flex flex-col gap-4 rounded-[2rem] border p-5 sm:p-7 shadow-xl ${card}`}>
          <div className={`flex items-center gap-2 border-b pb-3 ${isDark ? 'border-zinc-800' : 'border-slate-200'}`}>
            <Lock className="h-4 w-4 text-indigo-400" />
            <h3 className={`text-sm font-bold tracking-tight ${heading}`}>App Lock</h3>
          </div>

          {userProfile.isPinProtected ? (
            <>
              <div className="flex items-center gap-2 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-4">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
                <span className="text-[11px] font-semibold text-emerald-500">
                  PIN lock is active. It is requested every time the app opens.
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={lockApp}
                  className={`flex items-center gap-2 rounded-xl border px-4 py-2 text-xs font-bold transition-colors ${softBtn}`}
                >
                  <KeyRound className="h-3.5 w-3.5" /> Lock now
                </button>
                <button
                  type="button"
                  onClick={handleDisablePin}
                  className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-2 text-xs font-bold text-rose-500 transition-colors hover:bg-rose-500/20"
                >
                  Disable PIN
                </button>
              </div>
            </>
          ) : (
            <>
              <p className={`text-[11px] leading-relaxed ${sub}`}>
                Set a 4-digit PIN to lock the app on launch. This is a local device lock, not
                encryption — it stops casual access, it does not protect the stored file itself.
              </p>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="password"
                  inputMode="numeric"
                  maxLength={4}
                  value={pinDraft}
                  onChange={(e) => setPinDraft(e.target.value.replace(/\D/g, ''))}
                  placeholder="New PIN"
                  className={`rounded-xl border px-3.5 py-2.5 text-center text-sm tracking-[0.4em] outline-none transition-colors ${field}`}
                />
                <input
                  type="password"
                  inputMode="numeric"
                  maxLength={4}
                  value={pinConfirm}
                  onChange={(e) => setPinConfirm(e.target.value.replace(/\D/g, ''))}
                  placeholder="Confirm"
                  className={`rounded-xl border px-3.5 py-2.5 text-center text-sm tracking-[0.4em] outline-none transition-colors ${field}`}
                />
              </div>
              <button
                type="button"
                onClick={handleSavePin}
                className="rounded-xl bg-indigo-600 py-2.5 text-xs font-bold uppercase tracking-wider text-white transition-colors hover:bg-indigo-500"
              >
                Enable PIN Lock
              </button>
            </>
          )}
        </div>
      </div>

      {/* AI Assistant — providers, keys and models (P3) */}
      <div className={`rounded-[2rem] border p-5 sm:p-7 shadow-xl ${card}`}>
        <div className={`mb-4 flex items-center gap-2 border-b pb-3 ${isDark ? 'border-zinc-800' : 'border-slate-200'}`}>
          <Sparkles className="h-4 w-4 text-violet-400" />
          <h3 className={`text-sm font-bold tracking-tight ${heading}`}>AI Assistant</h3>
        </div>

        <p className={`text-[11px] leading-relaxed mb-4 ${sub}`}>
          Without a key, the AI Advisor answers using a built-in offline engine that reads
          only the records on this device — accurate but scripted. Add your own key below
          and it answers your actual question in real time, using your real balance, debts
          and bills — called directly from the device, so it works inside the installed
          app too. No key is ever sent anywhere except to the provider you selected,
          and no key is ever included in backup files.
        </p>

        <p className={`text-[11px] leading-relaxed mb-4 ${sub}`}>
          Honest notes: Muse has no public user API key, so it cannot be added here.
          OpenAI/ChatGPT keys are paid with no free tier. Gemini and Groq offer free
          tiers with quotas — when a quota is reached the app says so and falls back
          to offline mode. Keys do not &ldquo;expire&rdquo; on a fixed date; quotas and
          model ids change, which is why the model field is editable — if a model id
          stops working, edit it and use Test Connection.
        </p>

        <label className={`mb-1 block text-xs font-semibold ${sub}`}>Provider</label>
        <select
          value={aiProviderDraft}
          onChange={(e) => {
            const p = e.target.value as AiProviderId;
            setAiProviderDraft(p);
            setAiTest(null);
            updateProfile({ aiProvider: p });
          }}
          className={`mb-4 w-full rounded-xl border px-3.5 py-2.5 text-xs outline-none transition-colors ${field}`}
        >
          {AI_PROVIDERS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>

        {aiProviderDraft === 'offline' ? (
          <div className={`rounded-2xl border p-4 ${inset}`}>
            <p className={`text-[11px] font-medium leading-relaxed ${sub}`}>
              Offline-only is selected. The assistant will always answer from your
              on-device records and will never call the internet. This is the default
              when no key is set for any provider.
            </p>
          </div>
        ) : (
          <>
            <label className={`mb-1 block text-xs font-semibold ${sub}`}>
              {aiProviderDraft === 'gemini'
                ? 'Gemini API key'
                : aiProviderDraft === 'groq'
                  ? 'Groq API key'
                  : aiProviderDraft === 'openai'
                    ? 'OpenAI API key'
                    : 'Custom provider API key'}
            </label>
            <input
              type="password"
              value={aiKeyDrafts[aiProviderDraft] ?? ''}
              onChange={(e) => setAiKeyDrafts((prev) => ({ ...prev, [aiProviderDraft]: e.target.value }))}
              placeholder="Paste your API key"
              autoComplete="off"
              className={`mb-3 w-full rounded-xl border px-3.5 py-2.5 text-xs outline-none transition-colors ${field}`}
            />

            <label className={`mb-1 block text-xs font-semibold ${sub}`}>Model</label>
            <input
              type="text"
              value={aiModelDrafts[aiProviderDraft] ?? ''}
              onChange={(e) => setAiModelDrafts((prev) => ({ ...prev, [aiProviderDraft]: e.target.value }))}
              placeholder={
                aiProviderDraft === 'custom'
                  ? 'e.g. your model id'
                  : `Default: ${DEFAULT_AI_MODELS[aiProviderDraft as keyof typeof DEFAULT_AI_MODELS] ?? ''} (leave blank for the default)`
              }
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              className={`mb-3 w-full rounded-xl border px-3.5 py-2.5 text-xs outline-none transition-colors ${field}`}
            />

            {aiProviderDraft === 'custom' && (
              <>
                <label className={`mb-1 block text-xs font-semibold ${sub}`}>Base URL (OpenAI-compatible, https only)</label>
                <input
                  type="text"
                  value={customBaseUrlDraft}
                  onChange={(e) => setCustomBaseUrlDraft(e.target.value)}
                  placeholder="https://your-provider.example.com/v1"
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  className={`mb-3 w-full rounded-xl border px-3.5 py-2.5 text-xs outline-none transition-colors ${field}`}
                />
                {customBaseUrlDraft.trim() && validateCustomBaseUrl(customBaseUrlDraft.trim()) && (
                  <p className="mb-3 text-[11px] font-semibold text-rose-400" role="alert">{validateCustomBaseUrl(customBaseUrlDraft.trim())}</p>
                )}
              </>
            )}

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={handleSaveAiProvider}
                className="rounded-xl bg-violet-600 px-4 py-2.5 text-xs font-bold text-white transition-colors hover:bg-violet-500"
              >
                Save
              </button>
              <button
                type="button"
                onClick={handleTestAiConnection}
                disabled={aiTesting}
                className={`rounded-xl border px-4 py-2.5 text-xs font-bold transition-colors disabled:opacity-50 ${softBtn}`}
              >
                {aiTesting ? 'Testing…' : 'Test Connection (tests the unsaved drafts above)'}
              </button>
              {aiKeyFieldFor(aiProviderDraft) && userProfile[aiKeyFieldFor(aiProviderDraft)!] && (
                <button
                  type="button"
                  onClick={() => {
                    const kf = aiKeyFieldFor(aiProviderDraft)!;
                    setAiKeyDrafts((prev) => ({ ...prev, [aiProviderDraft]: '' }));
                    updateProfile({ [kf]: undefined } as Parameters<typeof updateProfile>[0]);
                    setAiMsg('Key removed for this provider.');
                  }}
                  className={`rounded-xl border px-4 py-2.5 text-xs font-bold transition-colors ${softBtn}`}
                >
                  Remove key
                </button>
              )}
            </div>

            {aiTest && (
              <div
                className={`mt-3 rounded-2xl border p-4 text-[11px] font-medium leading-relaxed ${
                  aiTest.ok
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-500'
                    : 'border-amber-500/30 bg-amber-500/10 text-amber-500'
                }`}
              >
                {aiTest.message}
              </div>
            )}
            {aiMsg && <p className="mt-2 text-xs font-semibold text-emerald-400">{aiMsg}</p>}

            <p className={`mt-3 text-[10px] leading-relaxed ${sub}`}>
              {aiProviderDraft === 'gemini' && (
                <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-bold text-violet-500 hover:text-violet-400">
                  <ExternalLink className="h-3 w-3" /> Get a free key from Google AI Studio
                </a>
              )}
              {aiProviderDraft === 'groq' && (
                <a href="https://console.groq.com/keys" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-bold text-violet-500 hover:text-violet-400">
                  <ExternalLink className="h-3 w-3" /> Get a free key from Groq Console
                </a>
              )}
              {aiProviderDraft === 'openai' && (
                <span>OpenAI keys are paid — there is no free tier. Get one from platform.openai.com if you already pay for one.</span>
              )}
              {aiProviderDraft === 'custom' && (
                <span>Any provider that speaks the OpenAI chat/completions API works here. The key is sent only to the base URL you enter.</span>
              )}
            </p>
          </>
        )}
      </div>

      {/* Categories */}
      <div className={`rounded-[2rem] border p-5 sm:p-7 shadow-xl ${card}`}>
        <div className={`mb-4 flex items-center gap-2 border-b pb-3 ${isDark ? 'border-zinc-800' : 'border-slate-200'}`}>
          <FileText className="h-4 w-4 text-emerald-400" />
          <h3 className={`text-sm font-bold tracking-tight ${heading}`}>Categories</h3>
        </div>
        <p className={`mb-4 text-xs ${sub}`}>
          Presets stay, and you can add, rename or delete mains and subs. Deleting a category that is
          in use asks you to reassign its transactions first — nothing is lost silently.
        </p>
        <div className="flex flex-col gap-2 sm:flex-row">
          <input autoCapitalize="sentences" spellCheck={true} inputMode="text" enterKeyHint="next" value={catMainDraft} onChange={(e) => setCatMainDraft(e.target.value)} placeholder="Main category (e.g. Pets)" className={`w-full rounded-xl border px-3.5 py-2.5 text-xs outline-none ${field}`} />
          <input autoCapitalize="sentences" spellCheck={true} inputMode="text" enterKeyHint="next" value={catSubDraft} onChange={(e) => setCatSubDraft(e.target.value)} placeholder="Sub-category (optional)" className={`w-full rounded-xl border px-3.5 py-2.5 text-xs outline-none ${field}`} />
          <button
            type="button"
            onClick={() => {
              if (!catMainDraft.trim()) { setCatMsg('Enter a main category name.'); return; }
              saveCategoryDefinition(catMainDraft, catSubDraft || undefined);
              setCatMsg(`Saved “${catMainDraft.trim()}${catSubDraft.trim() ? ` • ${catSubDraft.trim()}` : ''}”.`);
              setCatMainDraft('');
              setCatSubDraft('');
            }}
            className="shrink-0 rounded-xl bg-emerald-500 px-5 py-2.5 text-xs font-bold text-black"
          >
            Add
          </button>
        </div>
        {catMsg && <p className="mt-2 text-xs font-semibold text-emerald-400">{catMsg}</p>}
        <div className="mt-4 flex flex-col gap-2">
          {categories.map((d) => {
            const used = countCategoryUsage(d.main, d.sub);
            const isRenaming = renamingCatId === d.id;
            return (
              <div key={d.id} className={`flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2 ${inset}`}>
                {isRenaming ? (
                  <>
                    <input autoCapitalize="sentences" spellCheck={true} inputMode="text" enterKeyHint="next" value={renameMainDraft} onChange={(e) => setRenameMainDraft(e.target.value)} className={`w-40 rounded-lg border px-2 py-1.5 text-xs outline-none ${field}`} placeholder="Main" />
                    <input autoCapitalize="sentences" spellCheck={true} inputMode="text" enterKeyHint="next" value={renameSubDraft} onChange={(e) => setRenameSubDraft(e.target.value)} className={`w-40 rounded-lg border px-2 py-1.5 text-xs outline-none ${field}`} placeholder="Sub (optional)" />
                    <button type="button" onClick={() => {
                      const res = renameCategory(d.id, renameMainDraft, renameSubDraft || undefined);
                      setCatMsg(res.message);
                      if (res.ok) setRenamingCatId(null);
                    }} className="rounded-lg bg-emerald-500 px-3 py-1.5 text-[11px] font-bold text-black">Save</button>
                    <button type="button" onClick={() => setRenamingCatId(null)} className="rounded-lg px-3 py-1.5 text-[11px] font-semibold">Cancel</button>
                  </>
                ) : (
                  <>
                    <span className="text-xs font-semibold">{d.main}{d.sub ? ` • ${d.sub}` : ''}</span>
                    {d.isCustom && <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-bold text-emerald-400">Custom</span>}
                    <span className={`text-[11px] ${sub}`}>{used} transaction{used === 1 ? '' : 's'}</span>
                    <button type="button" onClick={() => { setRenamingCatId(d.id); setRenameMainDraft(d.main); setRenameSubDraft(d.sub ?? ''); }} className="ml-auto text-[11px] font-bold text-indigo-400">Rename</button>
                    <button
                      type="button"
                      onClick={() => {
                        if (used > 0 && !reassignDraft.trim()) {
                          setCatMsg(`“${d.main}${d.sub ? ` • ${d.sub}` : ''}” is used by ${used} transaction(s). Type a main category below to reassign them to, then delete again.`);
                          return;
                        }
                        setConfirmDeleteCategory({ id: d.id, label: `${d.main}${d.sub ? ` • ${d.sub}` : ''}`, used, reassign: used > 0 ? reassignDraft.trim() : '' });
                      }}
                      className="text-[11px] font-bold text-rose-400"
                    >
                      Delete
                    </button>
                  </>
                )}
              </div>
            );
          })}
        </div>
        <div className="mt-3 flex items-center gap-2">
          <input autoCapitalize="sentences" spellCheck={true} inputMode="text" enterKeyHint="next" value={reassignDraft} onChange={(e) => setReassignDraft(e.target.value)} placeholder="Reassign-to main category (when deleting an in-use category)" className={`w-full rounded-xl border px-3.5 py-2.5 text-xs outline-none ${field}`} />
        </div>
      </div>

      {/* Danger zone */}
      <div className={`rounded-[2rem] border p-5 sm:p-7 shadow-xl ${card}`}>
        <div className={`mb-4 flex items-center gap-2 border-b pb-3 ${isDark ? 'border-zinc-800' : 'border-slate-200'}`}>
          <FileText className="h-4 w-4 text-rose-400" />
          <h3 className={`text-sm font-bold tracking-tight ${heading}`}>Sample Data &amp; Reset</h3>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => setConfirmLoadSample(true)}
            className={`flex items-center gap-2 rounded-2xl border px-5 py-3 text-xs font-bold uppercase tracking-wider transition-colors ${softBtn}`}
          >
            <Beaker className="h-4 w-4 text-cyan-400" /> Load Sample Data
          </button>

          <button
            type="button"
            onClick={() => setShowResetConfirm(true)}
            className="flex items-center gap-2 rounded-2xl border border-rose-500/30 bg-rose-500/10 px-5 py-3 text-xs font-bold uppercase tracking-wider text-rose-500 transition-colors hover:bg-rose-500/20"
          >
            <Trash2 className="h-4 w-4" /> Clear All Records
          </button>
        </div>

        {showResetConfirm && (
          <div className="mt-4 rounded-2xl border border-rose-500/30 bg-rose-500/10 p-5">
            <p className="text-xs font-bold text-rose-400">
              This permanently deletes every transaction, budget, goal, loan and memory on this
              device.
            </p>
            <p className={`mt-1 text-[11px] ${sub}`}>
              Your profile, currency, theme and PIN are kept. Take a backup first if you are unsure —
              this cannot be undone.
            </p>
            <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
              <input autoCapitalize="sentences" spellCheck={true} inputMode="text" enterKeyHint="done"
                value={resetConfirmText}
                onChange={(e) => setResetConfirmText(e.target.value)}
                placeholder='Type DELETE to confirm'
                className={`flex-1 rounded-xl border px-3.5 py-2.5 text-xs outline-none transition-colors ${field}`}
              />
              <button
                type="button"
                onClick={handleReset}
                disabled={busy === 'reset'}
                className="rounded-xl bg-rose-500 px-4 py-2.5 text-xs font-bold text-white transition-all hover:bg-rose-600 disabled:opacity-50"
              >
                {busy === 'reset' ? 'Clearing...' : 'Delete Everything'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowResetConfirm(false);
                  setResetConfirmText('');
                }}
                className={`rounded-xl border px-4 py-2.5 text-xs font-bold transition-all ${softBtn}`}
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Footer */}
      <div className={`rounded-[2rem] border p-5 sm:p-7 text-center ${card}`}>
        <div className="mb-2 flex justify-center">
          <Logo className="h-10 w-10" />
        </div>
        <h4 className={`text-sm font-bold tracking-tight ${heading}`}>My Paisa</h4>
        <p className={`mt-0.5 text-xs font-medium ${sub}`}>Offline-first personal finance</p>
        <p className={`mt-1 text-xs font-medium ${sub}`}>
          Developed &amp; designed by{' '}
          <a
            href="https://www.sihfz.com"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 font-bold mp-brand-fg underline underline-offset-2"
          >
            SIHFZ <ExternalLink className="h-3 w-3" />
          </a>
        </p>
        <p className={`mt-0.5 text-[11px] ${sub}`}>www.sihfz.com</p>
        <p className={`mt-2 flex items-center justify-center gap-1.5 text-[10px] ${sub}`}>
          <HardDriveDownload className="h-3 w-3" />
          Data stored locally on this device only
        </p>
      </div>

      <ConfirmDialog
        open={confirmDeleteCategory !== null}
        title="Delete this category?"
        message={confirmDeleteCategory ? `Delete “${confirmDeleteCategory.label}”?${confirmDeleteCategory.used > 0 ? ` ${confirmDeleteCategory.used} transaction(s) will move to “${confirmDeleteCategory.reassign}”.` : ''}` : ''}
        confirmLabel="Delete category"
        onConfirm={() => {
          if (confirmDeleteCategory) {
            const res = deleteCategory(confirmDeleteCategory.id, confirmDeleteCategory.used > 0 ? confirmDeleteCategory.reassign : undefined);
            setCatMsg(res.message);
            setReassignDraft('');
          }
          setConfirmDeleteCategory(null);
        }}
        onCancel={() => setConfirmDeleteCategory(null)}
      />
      <ConfirmDialog
        open={confirmLoadSample}
        title="Load sample data?"
        message="Sample records will be added alongside your real records. A safety copy of your current data is saved to this phone first, so you can restore it afterwards."
        confirmLabel="Save safety copy & load sample data"
        destructive={false}
        onConfirm={() => {
          setConfirmLoadSample(false);
          void (async () => {
            const safe = await downloadPreRestoreBackup();
            loadDemoData();
            say(safe ? 'ok' : 'warn', safe ? 'Sample data loaded. A safety copy was saved to this phone — restore it from "Backups on this phone" to undo. Use Clear All Records to remove sample data again.' : 'Sample data loaded, but the safety copy could not be saved. Use Clear All Records to remove it again.');
          })();
        }}
        onCancel={() => setConfirmLoadSample(false)}
      />
      <ConfirmDialog
        open={confirmDeleteDeviceBackup !== null}
        title="Delete this device backup?"
        message={confirmDeleteDeviceBackup ? `"${confirmDeleteDeviceBackup}" will be removed from this phone. Your ledger is not affected.` : ''}
        confirmLabel="Delete backup"
        onConfirm={() => {
          if (confirmDeleteDeviceBackup) void deleteDeviceBackup(confirmDeleteDeviceBackup).then(refreshDeviceBackups);
          setConfirmDeleteDeviceBackup(null);
        }}
        onCancel={() => setConfirmDeleteDeviceBackup(null)}
      />
    </div>
  );
};
