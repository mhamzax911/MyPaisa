/**
 * AI providers (P3, v3.2) — one generic client for every provider.
 *
 * Providers:
 *  - Gemini: native REST (`generativelanguage.googleapis.com`), the
 *    existing direct-from-device pattern, now with an editable model id.
 *  - Groq / OpenAI (ChatGPT) / Custom: OpenAI-compatible
 *    `chat/completions` REST. Groq's endpoint is OpenAI-compatible;
 *    "Custom" lets the user point at any OpenAI-compatible base URL.
 *  - Offline-only: no network call at all — the on-device engine built
 *    from real local numbers (see buildOfflineInsight).
 *
 * Honesty rules (do not weaken them):
 *  - Muse has NO public user API key and cannot be integrated — it is
 *    deliberately absent from the provider list. Do not add it.
 *  - No key is ever hardcoded, logged, or included in a backup/sync
 *    snapshot. Keys live only in the device profile and are stripped
 *    on export by src/lib/backupValidation.ts.
 *  - Model ids are editable defaults, never assumed permanent: providers
 *    rotate ids and quotas without notice. A wrong/retired id surfaces
 *    as a plain error, never as a fabricated answer.
 *  - On ANY failure the caller falls back to the offline engine and says
 *    so. There are no dummy answers anywhere in this module.
 *
 * Pure functions (no DOM/storage) so they can be exercised from Node
 * by scripts/verify-p3.ts, except callAiProvider/testAiConnection
 * which perform the actual fetch.
 */

import type { AiInsight, UserProfile } from '../types';

export type AiProviderId = 'gemini' | 'groq' | 'openai' | 'custom' | 'offline';

export const AI_PROVIDERS: { id: AiProviderId; label: string }[] = [
  { id: 'gemini', label: 'Gemini' },
  { id: 'groq', label: 'Groq' },
  { id: 'openai', label: 'OpenAI (ChatGPT)' },
  { id: 'custom', label: 'Custom (OpenAI-compatible)' },
  { id: 'offline', label: 'Offline-only' },
];

export const AI_PROVIDER_LABELS: Record<AiProviderId, string> = {
  gemini: 'Gemini',
  groq: 'Groq',
  openai: 'OpenAI (ChatGPT)',
  custom: 'Custom (OpenAI-compatible)',
  offline: 'Offline-only',
};

/**
 * Editable defaults (Dec 2026). These are starting values only — if a
 * provider retires an id, the user edits the Model field in Settings
 * and Test Connection confirms the new one. Never treat them as facts
 * about what the provider serves today.
 */
export const DEFAULT_AI_MODELS: Record<Exclude<AiProviderId, 'offline'>, string> = {
  gemini: 'gemini-3-flash-preview',
  groq: 'openai/gpt-oss-120b',
  openai: 'gpt-4o-mini',
  custom: '',
};

export const OPENAI_COMPATIBLE_BASE_URLS: Record<'groq' | 'openai', string> = {
  groq: 'https://api.groq.com/openai/v1',
  openai: 'https://api.openai.com/v1',
};

/** 12–20s window required by the v3.2 brief; 18s keeps the UI responsive without cutting slow free tiers short. */
export const AI_TIMEOUT_MS = 18000;

export interface AiConfig {
  provider: AiProviderId;
  /** Model id to send ('' for Custom until the user types one). */
  model: string;
  /** User-entered key, or '' when none is set. Never logged. */
  apiKey: string;
  /** Base URL for OpenAI-compatible providers (Custom: user-typed). */
  baseUrl: string;
}

const AI_KEY_FIELDS: Record<Exclude<AiProviderId, 'offline'>, keyof UserProfile> = {
  gemini: 'geminiApiKey',
  groq: 'groqApiKey',
  openai: 'openaiApiKey',
  custom: 'customApiKey',
};

const AI_MODEL_FIELDS: Record<Exclude<AiProviderId, 'offline'>, keyof UserProfile> = {
  gemini: 'aiModelGemini',
  groq: 'aiModelGroq',
  openai: 'aiModelOpenai',
  custom: 'aiModelCustom',
};

/** Resolve the effective provider/model/key/baseUrl from a profile. */
export function resolveAiConfig(profile: UserProfile): AiConfig {
  const provider: AiProviderId = profile.aiProvider ?? 'gemini';
  if (provider === 'offline') {
    return { provider, model: '', apiKey: '', baseUrl: '' };
  }
  const keyField = AI_KEY_FIELDS[provider];
  const modelField = AI_MODEL_FIELDS[provider];
  const storedModel = typeof profile[modelField] === 'string' ? (profile[modelField] as string).trim() : '';
  const model = storedModel || DEFAULT_AI_MODELS[provider];
  const apiKey = (typeof profile[keyField] === 'string' ? (profile[keyField] as string) : '').trim();
  const baseUrl =
    provider === 'custom'
      ? (profile.customBaseUrl ?? '').trim()
      : OPENAI_COMPATIBLE_BASE_URLS[provider as 'groq' | 'openai'] ?? '';
  return { provider, model, apiKey, baseUrl };
}

/** True when the selected provider can actually be called (key + model where required). */
export function aiConfigUsable(config: AiConfig): boolean {
  if (config.provider === 'offline') return false;
  if (!config.apiKey) return false;
  if (config.provider === 'custom' && (!config.model || !config.baseUrl)) return false;
  if (!config.model) return false;
  return true;
}

/** Short label for the AI view header, e.g. "Live AI (Groq)" or "Offline". */
export function aiDisplayName(profile: UserProfile): string {
  const config = resolveAiConfig(profile);
  if (!aiConfigUsable(config)) return 'Offline';
  return `Live AI (${AI_PROVIDER_LABELS[config.provider]})`;
}

export type AiErrorKind = 'invalid-key' | 'quota' | 'network' | 'empty' | 'other';

export interface ClassifiedAiError {
  kind: AiErrorKind;
  /** Plain wording: what happened + what to do. Safe to show verbatim. */
  message: string;
}

/**
 * Classify a provider failure into the three cases the user must be able
 * to tell apart: wrong key (401), quota/rate limit (429), and network
 * failure (fetch threw / aborted). Anything else is 'other' with the
 * provider's own message when it is safe (never echo a key).
 */
export function classifyAiError(error: unknown): ClassifiedAiError {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  const statusMatch = raw.match(/\b(401|403|429)\b/);
  const status = statusMatch ? Number(statusMatch[1]) : null;
  if (status === 401 || status === 403 || /invalid.{0,20}(api[ -]?key|key)|unauthorized|incorrect api key/i.test(raw)) {
    return {
      kind: 'invalid-key',
      message:
        'Your API key was rejected. Check the key in Settings → AI Assistant (copy it again from the provider) and try Test Connection. The offline mode below still uses your real on-device records.',
    };
  }
  if (
    status === 429 ||
    /429|rate limit|quota|resource_exhausted|too many requests|insufficient_quota/i.test(raw)
  ) {
    return {
      kind: 'quota',
      message:
        'The free quota / rate limit was reached. Wait a while and try again, or keep using offline mode — your records are unaffected and no data was lost.',
    };
  }
  if (
    error instanceof Error &&
    (error.name === 'AbortError' || /abort|timed out|timeout|network|failed to fetch|econnrefused|enotfound/i.test(raw))
  ) {
    return {
      kind: 'network',
      message:
        'The AI service could not be reached. Check your internet connection, or switch to Offline-only in Settings. The offline answer below is built from your real on-device records.',
    };
  }
  if (/empty response/i.test(raw)) {
    return {
      kind: 'empty',
      message:
        'The AI service returned an empty answer. Try again, or check the model id in Settings — providers retire model ids without notice.',
    };
  }
  return {
    kind: 'other',
    message: `The AI service did not answer (${raw || 'unknown error'}). Check the model id and key in Settings, or use offline mode below.`,
  };
}

async function fetchWithTimeout(url: string, init: RequestInit, ms: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function readErrorText(res: Response): Promise<string> {
  const body = await res.text().catch(() => '');
  try {
    const parsed = JSON.parse(body);
    const msg = parsed?.error?.message ?? parsed?.error?.code ?? parsed?.message;
    if (typeof msg === 'string' && msg.trim()) return `${res.status} ${msg}`;
  } catch {
    /* not JSON — fall through */
  }
  return `HTTP ${res.status}`;
}

async function callGemini(
  config: AiConfig,
  systemInstruction: string,
  userText: string,
  opts: { json?: boolean }
): Promise<string> {
  const res = await fetchWithTimeout(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(config.model)}:generateContent?key=${encodeURIComponent(config.apiKey)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: userText }] }],
        systemInstruction: { parts: [{ text: systemInstruction }] },
        generationConfig: {
          temperature: opts.json ? 0.2 : 0.7,
          ...(opts.json ? { responseMimeType: 'application/json' } : {}),
        },
      }),
    },
    AI_TIMEOUT_MS
  );
  if (!res.ok) throw new Error(await readErrorText(res));
  const data = await res.json();
  const text =
    data?.candidates?.[0]?.content?.parts?.map((p: { text?: string }) => p.text ?? '').join('') ?? '';
  if (!text.trim()) throw new Error('Gemini returned an empty response.');
  return text;
}

async function callOpenAiCompatible(
  config: AiConfig,
  systemInstruction: string,
  userText: string,
  opts: { json?: boolean }
): Promise<string> {
  const base = config.baseUrl.replace(/\/+$/, '');
  const res = await fetchWithTimeout(`${base}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.apiKey}`,
    },
    body: JSON.stringify({
      model: config.model,
      messages: [
        { role: 'system', content: systemInstruction },
        { role: 'user', content: userText },
      ],
      temperature: opts.json ? 0.2 : 0.7,
      ...(opts.json ? { response_format: { type: 'json_object' } } : {}),
    }),
  }, AI_TIMEOUT_MS);
  if (!res.ok) throw new Error(await readErrorText(res));
  const data = await res.json();
  const text = data?.choices?.[0]?.message?.content ?? '';
  if (typeof text !== 'string' || !text.trim()) throw new Error('The provider returned an empty response.');
  return text;
}

/**
 * Call the selected provider. Throws an Error whose message carries the
 * HTTP status (for classifyAiError). The key is sent ONLY to the
 * provider's own endpoint, never logged.
 */
export async function callAiProvider(
  config: AiConfig,
  systemInstruction: string,
  userText: string,
  opts: { json?: boolean } = {}
): Promise<string> {
  if (!aiConfigUsable(config)) {
    throw new Error('No usable AI configuration: set a provider, key and model in Settings.');
  }
  if (config.provider === 'gemini') return callGemini(config, systemInstruction, userText, opts);
  return callOpenAiCompatible(config, systemInstruction, userText, opts);
}

/** Tiny probe used by Settings → Test Connection. Reports honestly; never fabricates success. */
export async function testAiConnection(
  config: AiConfig
): Promise<{ ok: boolean; message: string }> {
  if (config.provider === 'offline') {
    return { ok: false, message: 'Offline-only is selected, so there is no connection to test. The offline engine is always available.' };
  }
  if (!config.apiKey) return { ok: false, message: 'No API key is entered for this provider yet.' };
  if (!config.model) return { ok: false, message: 'No model id is entered for this provider yet.' };
  if (config.provider === 'custom' && !config.baseUrl) {
    return { ok: false, message: 'No base URL is entered for the Custom provider yet.' };
  }
  try {
    const reply = await callAiProvider(
      config,
      'You are a connectivity test. Reply with exactly: OK',
      'Reply with exactly: OK',
      {}
    );
    return {
      ok: true,
      message: `Connected to ${AI_PROVIDER_LABELS[config.provider]} (${config.model}). The provider replied: "${reply.trim().slice(0, 80)}"`,
    };
  } catch (e) {
    return { ok: false, message: classifyAiError(e).message };
  }
}

export interface OfflineInsightInput {
  currencySymbol: string;
  healthScore: number;
  netWorth: number;
  totalIncome: number;
  totalExpense: number;
  totalLent: number;
  totalBorrowed: number;
  totalFixedObligationsAmount: number;
  paidFixedObligationsAmount: number;
  unpaidBillCount: number;
  transactionCount: number;
  topCategory: string | null;
  topCategoryAmount: number;
  budgetOverCount: number;
  goalCount: number;
}

/**
 * Offline insight built ONLY from real local numbers, clearly labelled
 * offline. No invented percentages, no uplift factor, no generic
 * "stable" verdict: when there are no records it says so, and the
 * predicted figure is simply this month's actual expense so far (the
 * summary says exactly that). Suggestions appear only when a real
 * condition supports them.
 */
export function buildOfflineInsight(input: OfflineInsightInput): AiInsight {
  const cur = input.currencySymbol;
  const fmt = (n: number) => `${cur}${n.toLocaleString()}`;
  const hasData = input.transactionCount > 0 || input.totalIncome > 0 || input.totalExpense > 0;

  if (!hasData) {
    return {
      healthScore: input.healthScore,
      summary:
        'Offline — from your on-device records. No transactions have been recorded yet, so there is nothing to analyse. Add your first transaction and this panel will summarise it.',
      highlights: [],
      suggestions: ['Add your first transaction, or load the sample data from Settings to see how the analysis looks.'],
      spendingHabitRisk: 'low',
      predictedNextMonthExpense: 0,
      source: 'offline',
    };
  }

  const highlights: string[] = [
    `Monthly Income: ${fmt(input.totalIncome)}`,
    `Monthly Expenses: ${fmt(input.totalExpense)}`,
    `Fixed Obligations: ${fmt(input.paidFixedObligationsAmount)} paid of ${fmt(input.totalFixedObligationsAmount)}`,
  ];
  if (input.topCategory) {
    highlights.push(`Largest spending category: ${input.topCategory} (${fmt(input.topCategoryAmount)})`);
  }
  if (input.totalLent > 0 || input.totalBorrowed > 0) {
    highlights.push(`Lent out: ${fmt(input.totalLent)} · Borrowed: ${fmt(input.totalBorrowed)}`);
  }

  const suggestions: string[] = [];
  if (input.unpaidBillCount > 0) {
    suggestions.push(`${input.unpaidBillCount} fixed bill(s) are still unpaid this month — settle those first.`);
  }
  if (input.budgetOverCount > 0) {
    suggestions.push(`${input.budgetOverCount} budget(s) are over their limit this month.`);
  }
  if (input.totalExpense > input.totalIncome && input.totalIncome > 0) {
    suggestions.push('Spending this month is higher than income recorded this month — check the largest category above.');
  }
  if (input.goalCount > 0 && input.totalIncome > input.totalExpense) {
    suggestions.push('Income is above spending this month — any surplus can go toward a savings goal.');
  }

  const risk: AiInsight['spendingHabitRisk'] =
    input.healthScore > 70 ? 'low' : input.healthScore > 50 ? 'medium' : 'high';

  return {
    healthScore: input.healthScore,
    // Predicted = this month's actual expense so far. No uplift is
    // invented: a forecast would need history the app does not claim.
    summary: `Offline — from your on-device records. Your current net worth is ${fmt(input.netWorth)}. Fixed monthly bills take up ${fmt(input.totalFixedObligationsAmount)}.`,
    highlights,
    suggestions,
    spendingHabitRisk: risk,
    predictedNextMonthExpense: Math.round(input.totalExpense),
    source: 'offline',
  };
}
