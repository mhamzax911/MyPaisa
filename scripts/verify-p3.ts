/**
 * P3 verification (v3.2) — run with:  npm run verify:p3
 *
 * Exercises the pure logic added in P3 outside a browser:
 *  - AI provider selection / model / key resolution + error classification
 *  - offline insight honesty (real numbers only, no invented uplift)
 *  - secret stripping for every new AI/Supabase field (backup + sync snapshot)
 *  - Supabase service-key rejection + config validation
 *  - sync conflict-decision matrix + dirty detection
 *  - setup SQL present in SYNC.md and shown in Settings
 *  - no fabricated/dummy AI text and no fake-export remnants in src/
 *
 * It does NOT verify: live calls to Gemini/Groq/OpenAI, a real Supabase
 * project, or the APK — those need Hamza's keys/project/phone and are
 * listed as unverified in TEST-REPORT-v3.2.md.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AI_PROVIDER_LABELS,
  aiConfigUsable,
  buildOfflineInsight,
  classifyAiError,
  resolveAiConfig,
  testAiConnection,
  type OfflineInsightInput,
} from '../src/lib/aiClient';
import {
  stripSecretsFromProfile,
  stripSecretsFromAccount,
} from '../src/lib/backupValidation';
import {
  SUPABASE_SQL,
  decideSyncAction,
  isLocalDirty,
  looksLikeServiceKey,
  stripSnapshotSecrets,
  supabaseConfigError,
  supabaseConfigWarning,
  isSupabaseConfigured,
} from '../src/lib/supabaseSync';
import { StorageEngine } from '../src/database/indexed_db';
import type { UserProfile } from '../src/types';

let failures = 0;
let checks = 0;

function check(name: string, cond: boolean, detail = ''): void {
  checks += 1;
  if (cond) {
    console.log(`  ok   ${name}`);
  } else {
    failures += 1;
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');
function readRoot(rel: string): string {
  return readFileSync(join(rootDir, rel), 'utf8');
}
function readSrc(rel: string): string {
  return readFileSync(join(rootDir, 'src', rel), 'utf8');
}

function baseProfile(patch: Partial<UserProfile> = {}): UserProfile {
  return {
    name: 'Test',
    username: 'test',
    email: '',
    avatarUrl: '',
    currencySymbol: 'Rs',
    currencyCode: 'PKR',
    isPinProtected: false,
    themeMode: 'dark',
    firebaseSyncEnabled: false,
    ...patch,
  };
}

function b64url(obj: unknown): string {
  return Buffer.from(JSON.stringify(obj)).toString('base64url');
}

async function main(): Promise<void> {
  console.log('P3 checks: AI provider resolution');
  const empty = resolveAiConfig(baseProfile());
  check('empty profile defaults to Gemini', empty.provider === 'gemini');
  check('Gemini default model is gemini-3-flash-preview', empty.model === 'gemini-3-flash-preview');
  check('empty config is not usable (no key)', !aiConfigUsable(empty));
  check('Gemini label present', AI_PROVIDER_LABELS.gemini === 'Gemini');

  const groq = resolveAiConfig(baseProfile({ aiProvider: 'groq', groqApiKey: 'gsk-test', aiModelGroq: 'my-model' }));
  check('Groq uses stored model + key', groq.model === 'my-model' && groq.apiKey === 'gsk-test');
  check('Groq base URL is OpenAI-compatible endpoint', groq.baseUrl === 'https://api.groq.com/openai/v1');
  check('Groq config usable', aiConfigUsable(groq));

  const openai = resolveAiConfig(baseProfile({ aiProvider: 'openai', openaiApiKey: 'sk-test' }));
  check('OpenAI default model is gpt-4o-mini', openai.model === 'gpt-4o-mini');
  check('OpenAI base URL set', openai.baseUrl === 'https://api.openai.com/v1');

  const customNoBase = resolveAiConfig(baseProfile({ aiProvider: 'custom', customApiKey: 'k', aiModelCustom: 'm' }));
  check('Custom without base URL is not usable', !aiConfigUsable(customNoBase));
  const custom = resolveAiConfig(
    baseProfile({ aiProvider: 'custom', customApiKey: 'k', aiModelCustom: 'm', customBaseUrl: 'https://example.test/v1' })
  );
  check('Custom with base URL + model + key is usable', aiConfigUsable(custom));
  check('Custom base URL preserved', custom.baseUrl === 'https://example.test/v1');

  const offline = resolveAiConfig(baseProfile({ aiProvider: 'offline', geminiApiKey: 'should-be-ignored' }));
  check('Offline provider never usable, key ignored', !aiConfigUsable(offline) && offline.apiKey === '');

  const legacy = resolveAiConfig(baseProfile({ geminiApiKey: 'legacy-key' }));
  check('legacy profile (key only, no provider) still resolves to Gemini', legacy.provider === 'gemini' && aiConfigUsable(legacy));

  console.log('P3 checks: AI error classification');
  const e401 = classifyAiError(new Error('HTTP 401 Unauthorized'));
  check('401 classified invalid-key', e401.kind === 'invalid-key');
  check('401 message tells user to check the key', /check the key/i.test(e401.message));
  const e429 = classifyAiError(new Error('429 RESOURCE_EXHAUSTED quota exceeded'));
  check('429 classified quota', e429.kind === 'quota');
  check('429 message tells user to wait', /wait/i.test(e429.message));
  const abort = new Error('The operation was aborted');
  abort.name = 'AbortError';
  check('AbortError classified network', classifyAiError(abort).kind === 'network');
  check('empty response classified empty', classifyAiError(new Error('Gemini returned an empty response.')).kind === 'empty');
  const noKey = await testAiConnection(resolveAiConfig(baseProfile({ aiProvider: 'gemini' })));
  check('Test Connection with no key reports failure honestly', !noKey.ok && /no api key/i.test(noKey.message));
  const offTest = await testAiConnection(resolveAiConfig(baseProfile({ aiProvider: 'offline' })));
  check('Test Connection for offline reports no connection to test', !offTest.ok && /offline/i.test(offTest.message));

  console.log('P3 checks: offline insight honesty');
  const noDataInput: OfflineInsightInput = {
    currencySymbol: 'Rs',
    healthScore: 50,
    netWorth: 0,
    totalIncome: 0,
    totalExpense: 0,
    totalLent: 0,
    totalBorrowed: 0,
    totalFixedObligationsAmount: 0,
    paidFixedObligationsAmount: 0,
    unpaidBillCount: 0,
    transactionCount: 0,
    topCategory: null,
    topCategoryAmount: 0,
    budgetOverCount: 0,
    goalCount: 0,
  };
  const noData = buildOfflineInsight(noDataInput);
  check('no-data insight says no transactions recorded', /no transactions/i.test(noData.summary));
  check('no-data insight is labelled offline', noData.source === 'offline');
  check('no-data insight predicts 0 (no invented figure)', noData.predictedNextMonthExpense === 0);
  check('no-data insight has no highlights to invent', noData.highlights.length === 0);

  const withData = buildOfflineInsight({
    ...noDataInput,
    healthScore: 80,
    netWorth: 50000,
    totalIncome: 100000,
    totalExpense: 40000,
    transactionCount: 5,
    topCategory: 'Food & Living',
    topCategoryAmount: 15000,
    totalFixedObligationsAmount: 20000,
    paidFixedObligationsAmount: 20000,
  });
  check('offline insight summary labelled offline', /Offline — from your on-device records/.test(withData.summary));
  check('predicted expense equals this month actual (no 1.05 uplift)', withData.predictedNextMonthExpense === 40000);
  check('offline insight names the real top category', withData.highlights.some((h) => h.includes('Food & Living') && h.includes('15,000')));
  check('no suggestions invented when nothing is wrong', withData.suggestions.length === 0);

  console.log('P3 checks: secret stripping (backup + sync snapshot)');
  const profileWithSecrets = baseProfile({
    geminiApiKey: 'SECRET-GEMINI-111',
    groqApiKey: 'SECRET-GROQ-222',
    openaiApiKey: 'SECRET-OPENAI-333',
    customApiKey: 'SECRET-CUSTOM-444',
    customBaseUrl: 'https://secret.example.test/v1',
    aiModelGemini: 'gemini-3-flash-preview',
    aiProvider: 'groq',
    supabaseUrl: 'https://secret-project.supabase.co',
    supabaseAnonKey: 'SECRET-SUPABASE-555',
    supabaseEmail: 'someone@example.com',
    pinHash: 'SECRET-PINHASH-666',
  });
  const stripped = stripSecretsFromProfile(profileWithSecrets as unknown as Record<string, unknown>);
  const strippedJson = JSON.stringify(stripped);
  for (const secret of ['SECRET-GEMINI-111', 'SECRET-GROQ-222', 'SECRET-OPENAI-333', 'SECRET-CUSTOM-444', 'SECRET-SUPABASE-555', 'SECRET-PINHASH-666', 'secret-project.supabase.co', 'secret.example.test']) {
    check(`stripped profile contains no "${secret.slice(0, 18)}…"`, !strippedJson.includes(secret));
  }
  check('stripped profile KEEPS provider + model selections', stripped.aiProvider === 'groq' && stripped.aiModelGemini === 'gemini-3-flash-preview');
  check('stripSecretsFromAccount removes pinHash', !('pinHash' in stripSecretsFromAccount({ id: 'a', username: 'u', name: 'n', pinHash: 'x' })));

  const snapshot = JSON.stringify({
    appName: 'My Paisa',
    schemaVersion: 3,
    transactions: [],
    userProfile: { ...profileWithSecrets, lastSupabaseSyncAt: '2026-12-02T00:00:00.000Z' },
  });
  const strippedSnapshot = stripSnapshotSecrets(snapshot);
  check('sync snapshot contains no AI key values', !/SECRET-(GEMINI|GROQ|OPENAI|CUSTOM|SUPABASE)/.test(strippedSnapshot));
  check('sync snapshot drops lastSupabaseSyncAt (local-only)', !strippedSnapshot.includes('lastSupabaseSyncAt'));

  console.log('P3 checks: Supabase service-key rejection + config validation');
  check('sb_secret_ key detected', looksLikeServiceKey('sb_secret_abc123'));
  const serviceJwt = `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url({ role: 'service_role', iss: 'supabase' })}.sig`;
  check('service_role JWT detected', looksLikeServiceKey(serviceJwt));
  const anonJwt = `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url({ role: 'anon', iss: 'supabase' })}.sig`;
  check('anon JWT is NOT flagged', !looksLikeServiceKey(anonJwt));
  check('publishable key is NOT flagged', !looksLikeServiceKey('sb_publishable_abc123'));
  check('unconfigured profile has no config error', supabaseConfigError(baseProfile()) === null);
  check('unconfigured profile is not configured', !isSupabaseConfigured(baseProfile()));
  const svcProfile = baseProfile({ supabaseUrl: 'https://x.supabase.co', supabaseAnonKey: 'sb_secret_abc' });
  const svcErr = supabaseConfigError(svcProfile);
  check('service key config is rejected with warning', svcErr !== null && /service/i.test(svcErr ?? ''));
  check('service key profile is not configured', !isSupabaseConfigured(svcProfile));
  check('http URL rejected', /https/.test(supabaseConfigError(baseProfile({ supabaseUrl: 'http://x.supabase.co', supabaseAnonKey: 'sb_publishable_k' })) ?? ''));
  check('non-supabase URL is a warning, not an error (v4.2 P2-1)', supabaseConfigError(baseProfile({ supabaseUrl: 'https://example.com', supabaseAnonKey: 'sb_publishable_k' })) === null && supabaseConfigWarning(baseProfile({ supabaseUrl: 'https://example.com', supabaseAnonKey: 'sb_publishable_k' })) !== null);
  check('valid config passes', supabaseConfigError(baseProfile({ supabaseUrl: 'https://abc.supabase.co', supabaseAnonKey: 'sb_publishable_k' })) === null);

  console.log('P3 checks: sync conflict decisions');
  check('no remote -> upload', decideSyncAction({ hasRemote: false, remoteUpdatedAtMs: 0, lastSyncAtMs: null, localDirty: false }) === 'upload');
  check('remote newer + local dirty -> conflict', decideSyncAction({ hasRemote: true, remoteUpdatedAtMs: 200, lastSyncAtMs: 100, localDirty: true }) === 'conflict');
  check('remote older + local dirty -> upload', decideSyncAction({ hasRemote: true, remoteUpdatedAtMs: 50, lastSyncAtMs: 100, localDirty: true }) === 'upload');
  check('remote newer + local clean -> download', decideSyncAction({ hasRemote: true, remoteUpdatedAtMs: 200, lastSyncAtMs: 100, localDirty: false }) === 'download');
  check('remote older + local clean -> nothing', decideSyncAction({ hasRemote: true, remoteUpdatedAtMs: 50, lastSyncAtMs: 100, localDirty: false }) === 'nothing');
  check('never synced + empty ledger is clean', !isLocalDirty(JSON.stringify({ transactions: [], budgets: [], goals: [] })));
  check(
    'never synced + one transaction is dirty',
    isLocalDirty(JSON.stringify({ transactions: [{ id: 't1', amount: 1 }], budgets: [], goals: [] }))
  );

  console.log('P3 checks: setup SQL in docs + Settings');
  const syncMd = readRoot('SYNC.md');
  for (const phrase of ['mypaisa_snapshots', 'enable row level security', 'auth.uid() = user_id', 'to authenticated', 'for all', 'snapshot jsonb']) {
    check(`SYNC.md contains "${phrase}"`, syncMd.includes(phrase));
  }
  check('SUPABASE_SQL constant matches SYNC.md policy name', SUPABASE_SQL.includes('Users can manage only their own snapshot') && syncMd.includes('Users can manage only their own snapshot'));
  const settingsSrc = readSrc('components/SettingsView.tsx');
  check('Settings shows the SQL from the shared constant', settingsSrc.includes('SUPABASE_SQL'));
  check('Settings warns never to paste a service key', /never paste a service/i.test(settingsSrc));
  check('Settings shows Not configured when unconfigured', settingsSrc.includes('Not configured'));

  console.log('P3 checks: no fabricated / dummy AI text, no fake exports');
  const ctxSrc = readSrc('state/FinancialContext.tsx');
  for (const forbidden of ['I analyzed your financial prompt', 'Your financial status is stable', 'budgets[0].category', '* 1.05', 'callGeminiDirect', 'gemini-3.6-flash']) {
    check(`FinancialContext has no "${forbidden}"`, !ctxSrc.includes(forbidden));
  }
  check('FinancialContext uses the generic provider client', ctxSrc.includes('callAiProvider') && ctxSrc.includes('resolveAiConfig'));
  check('aiClient labels offline answers', readSrc('lib/aiClient.ts').includes('Offline — from your on-device records'));
  check('aiClient documents that Muse has no API key', readSrc('lib/aiClient.ts').includes('Muse has NO public user API key'));

  // Walk src/ for fake-export remnants: no .xls generation and no
  // document.write outside the single escaped-HTML PDF path.
  const srcFiles: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(ts|tsx)$/.test(entry)) srcFiles.push(full);
    }
  };
  walk(join(rootDir, 'src'));
  let xlsHits = 0;
  let writeHitsOutsideStatement = 0;
  for (const f of srcFiles) {
    const content = readFileSync(f, 'utf8');
    const codeLines = content.split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*'));
    for (const line of codeLines) {
      if (/\.xls['"`]/.test(line)) xlsHits += 1;
      if (line.includes('document.write') && !f.endsWith('statement.ts')) writeHitsOutsideStatement += 1;
    }
  }
  check('no .xls export code remains in src/', xlsHits === 0);
  check('no document.write outside the escaped statement PDF path', writeHitsOutsideStatement === 0);
  const statementSrc = readSrc('lib/statement.ts');
  check('statement PDF path escapes user strings', statementSrc.includes('escapeHtml'));

  console.log('P3 checks: dependency pin + v2 fixture export hygiene');
  const pkg = JSON.parse(readRoot('package.json')) as { dependencies?: Record<string, string>; version?: string };
  check('supabase-js pinned to 2.120.0', pkg.dependencies?.['@supabase/supabase-js'] === '2.120.0');
  check('package version is 4.2.0', pkg.version === '4.2.0');

  const fixture = readFileSync(join(rootDir, 'scripts/fixtures/v2-backup.json'), 'utf8');
  const engine = StorageEngine.getInstance();
  const imported = await engine.importBackupJSON(fixture);
  check('v2 fixture still imports', imported.ok);
  const exported = await engine.exportBackupJSON();
  check('v2 fixture export has schemaVersion 3', JSON.parse(exported).schemaVersion === 3);
  check('v2 fixture export contains no pinCode/API key text', !/pinCode|apiKey|SECRET/i.test(exported));
  const exportedData = JSON.parse(exported) as { financialAccounts?: { balance: number }[] };
  const balanceSum = (exportedData.financialAccounts ?? []).reduce((s, a) => s + a.balance, 0);
  check('v2 fixture balances preserved through restore+export', balanceSum === 148000);
}

main()
  .then(() => {
    console.log(`\n${checks - failures}/${checks} checks passed.`);
    if (failures > 0) process.exit(1);
  })
  .catch((e) => {
    console.error('verify:p3 crashed:', e);
    process.exit(1);
  });
