import express from 'express';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { GoogleGenAI } from '@google/genai';
import nodemailer from 'nodemailer';
import dotenv from 'dotenv';

dotenv.config();

const app = express();
app.use(express.json({ limit: '10mb' }));

const PORT = Number(process.env.PORT) || 3000;

/**
 * The model id was hard-coded as 'gemini-3.6-flash' in v3.1.0. If that id
 * is not enabled on your key the request 500s and the app silently falls
 * back to offline mode, which looks like "the AI is broken". v3.2 default
 * is 'gemini-3-flash-preview' (editable per provider in Settings for the
 * direct device calls). Override with GEMINI_MODEL if needed.
 */
const MODEL = process.env.GEMINI_MODEL || 'gemini-3-flash-preview';

/* ------------------------------------------------------------------------ */
/*  Bearer-token guard (P0)                                                  */
/*                                                                           */
/*  MYPAISA_SERVER_TOKEN is optional, because this server is an optional,    */
/*  self-hosted companion — the APK never calls it and local dev runs        */
/*  without it.                                                              */
/*    - Token SET: /api/ai/* and /api/sync/email require                     */
/*      `Authorization: Bearer <token>` and answer 401 without it. No         */
/*      unauthenticated call is ever accepted when a token is configured.    */
/*    - Token UNSET: those endpoints answer 501 with a clear message. The    */
/*      app client treats any non-2xx here as "fall back to direct/offline",  */
/*      so an unconfigured server never looks like a working backend and      */
/*      never requires a token that was never set.                           */
/* ------------------------------------------------------------------------ */

const SERVER_TOKEN = process.env.MYPAISA_SERVER_TOKEN || '';

function requireServerToken(req: express.Request, res: express.Response): boolean {
  if (!SERVER_TOKEN) {
    res.status(501).json({
      error:
        'My Paisa server is not configured: set MYPAISA_SERVER_TOKEN (and GEMINI_API_KEY / SMTP settings) to enable this endpoint. The app will use its direct/offline mode instead.',
    });
    return false;
  }
  const auth = req.headers.authorization ?? '';
  if (auth !== `Bearer ${SERVER_TOKEN}`) {
    res.status(401).json({ error: 'Unauthorized: a valid bearer token is required for this endpoint.' });
    return false;
  }
  return true;
}

/* ------------------------------------------------------------------------ */
/*  In-memory rate limiting (P0): 30 requests/minute per IP on /api/*        */
/* ------------------------------------------------------------------------ */

const RATE_WINDOW_MS = 60_000;
const RATE_MAX = 30;
const rateBuckets = new Map<string, { count: number; windowStart: number }>();

function rateLimit(req: express.Request, res: express.Response, next: express.NextFunction): void {
  const ip = req.ip || 'unknown';
  const now = Date.now();
  const bucket = rateBuckets.get(ip);
  if (!bucket || now - bucket.windowStart >= RATE_WINDOW_MS) {
    rateBuckets.set(ip, { count: 1, windowStart: now });
    next();
    return;
  }
  bucket.count += 1;
  if (bucket.count > RATE_MAX) {
    res.setHeader('Retry-After', String(Math.ceil((RATE_WINDOW_MS - (now - bucket.windowStart)) / 1000)));
    res.status(429).json({ error: 'Too many requests. Please wait a moment and try again.' });
    return;
  }
  next();
}

app.use('/api/', rateLimit);

/* ------------------------------------------------------------------------ */
/*  Input validation helpers (P0)                                            */
/* ------------------------------------------------------------------------ */

const MAX_MESSAGES = 50;
const MAX_MESSAGE_CHARS = 4000;
const MAX_TOTAL_MESSAGE_CHARS = 20_000;
const CHAT_ROLES = new Set(['user', 'model', 'assistant']);

interface ValidChatMessage {
  role: string;
  content: string;
}

function validateMessages(body: unknown): { ok: true; messages: ValidChatMessage[] } | { ok: false; error: string } {
  const messages = (body as { messages?: unknown } | null)?.messages;
  if (!Array.isArray(messages)) return { ok: false, error: '"messages" must be an array.' };
  if (messages.length === 0) return { ok: false, error: '"messages" must not be empty.' };
  if (messages.length > MAX_MESSAGES) {
    return { ok: false, error: `"messages" must contain at most ${MAX_MESSAGES} entries.` };
  }
  let total = 0;
  const cleaned: ValidChatMessage[] = [];
  for (const m of messages) {
    if (typeof m !== 'object' || m === null) return { ok: false, error: 'Each message must be an object with "role" and "content".' };
    const { role, content } = m as { role?: unknown; content?: unknown };
    if (typeof role !== 'string' || !CHAT_ROLES.has(role)) {
      return { ok: false, error: 'Each message "role" must be "user", "model", or "assistant".' };
    }
    if (typeof content !== 'string' || content.length === 0) {
      return { ok: false, error: 'Each message "content" must be a non-empty string.' };
    }
    if (content.length > MAX_MESSAGE_CHARS) {
      return { ok: false, error: `Each message "content" must be at most ${MAX_MESSAGE_CHARS} characters.` };
    }
    total += content.length;
    if (total > MAX_TOTAL_MESSAGE_CHARS) {
      return { ok: false, error: 'Total message content is too large.' };
    }
    cleaned.push({ role, content });
  }
  return { ok: true, messages: cleaned };
}

/**
 * userContext must be NUMBERS ONLY. The client is not allowed to send
 * free-form prompt text, account names, or bill titles — the system
 * instruction is built server-side from these numeric fields only.
 * Unknown keys are rejected so a future client cannot smuggle text in.
 */
const NUMERIC_CONTEXT_FIELDS = new Set([
  'balance',
  'currentAccountsBalance',
  'monthlyIncome',
  'monthlyExpenses',
  'fixedBillsTotal',
  'fixedBillsPaid',
  'unpaidFixedBillsCount',
  'budgetCount',
  'goalCount',
  'borrowLendNet',
  'totalLent',
  'totalBorrowed',
  'healthScore',
]);

function validateNumericContext(body: unknown): { ok: true; context: Record<string, number> } | { ok: false; error: string } {
  const ctx = (body as { userContext?: unknown } | null)?.userContext;
  if (ctx === undefined) return { ok: true, context: {} };
  if (typeof ctx !== 'object' || ctx === null || Array.isArray(ctx)) {
    return { ok: false, error: '"userContext" must be an object of numbers only.' };
  }
  const context: Record<string, number> = {};
  for (const [key, value] of Object.entries(ctx as Record<string, unknown>)) {
    if (!NUMERIC_CONTEXT_FIELDS.has(key)) {
      return { ok: false, error: `"userContext" field "${key}" is not allowed. Only numeric summary fields are accepted.` };
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return { ok: false, error: `"userContext.${key}" must be a finite number.` };
    }
    context[key] = value;
  }
  return { ok: true, context };
}

function buildChatSystemInstruction(ctx: Record<string, number>): string {
  const n = (key: string) => ctx[key] ?? 0;
  return `You are My Paisa, an expert AI Personal Financial Assistant developed by SIHFZ.
You provide clear, accurate, encouraging, and actionable financial advice.
User's Financial Context:
- Net Balance: $${n('balance')}
- Monthly Income: $${n('monthlyIncome')}
- Monthly Expenses: $${n('monthlyExpenses')}
- Active Budgets: ${n('budgetCount')} categories
- Active Savings Goals: ${n('goalCount')} goals
- Borrowed / Lent Net: $${n('borrowLendNet')}

Rules:
1. Always be professional, empathetic, and concise.
2. Provide concrete numbers and formulas when helpful (e.g. 50/30/20 budget rule).
3. Warn against high impulse spending if expenses exceed 70% of income.
4. Format output with clean Markdown formatting (bullet points, bold highlights).`;
}

// Lazy initialization of Gemini client
function getGeminiClient() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

// Liveness probe (P3): the app calls this BEFORE attempting a server AI
// fallback, so a self-hosted server that is not running is detected in
// ~5s instead of hanging the AI panel. Public on purpose — it reveals
// nothing except "a My Paisa server is here". It does NOT mean the AI
// endpoints are configured (those still need MYPAISA_SERVER_TOKEN).
app.get('/api/health', (_req, res) => {
  res.status(200).json({ ok: true, service: 'mypaisa-server' });
});

// AI Financial Advisor Endpoints
app.post('/api/ai/chat', async (req, res) => {
  if (!requireServerToken(req, res)) return;
  try {
    const validated = validateMessages(req.body);
    if (!validated.ok) return res.status(400).json({ error: validated.error });
    const ctxResult = validateNumericContext(req.body);
    if (!ctxResult.ok) return res.status(400).json({ error: ctxResult.error });

    const ai = getGeminiClient();
    if (!ai) {
      // No fabricated advice: the client falls back to its offline engine.
      return res.status(501).json({
        error: 'Gemini is not configured on this server (GEMINI_API_KEY is not set).',
      });
    }

    const formattedPrompt = validated.messages.map((m) => `${m.role.toUpperCase()}: ${m.content}`).join('\n');

    const response = await ai.models.generateContent({
      model: MODEL,
      contents: formattedPrompt,
      config: {
        systemInstruction: buildChatSystemInstruction(ctxResult.context),
        temperature: 0.7,
      },
    });

    res.json({ reply: response.text || 'I analyzed your financial prompt. Keep tracking your daily transactions for higher precision!' });
  } catch (error: unknown) {
    console.error('Gemini Chat Error:', error);
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to generate AI advice' });
  }
});

const MAX_ANALYZE_TRANSACTIONS = 30;
const MAX_ANALYZE_BUDGETS = 50;
const TRANSACTION_TYPES = new Set(['income', 'expense', 'borrow', 'lend']);

function validateAnalyzeBody(body: unknown): { ok: true } | { ok: false; error: string } {
  const b = body as { transactions?: unknown; budgets?: unknown } | null;
  if (b === null || typeof b !== 'object') return { ok: false, error: 'Request body must be an object.' };
  if (b.transactions !== undefined) {
    if (!Array.isArray(b.transactions)) return { ok: false, error: '"transactions" must be an array.' };
    if (b.transactions.length > MAX_ANALYZE_TRANSACTIONS) {
      return { ok: false, error: `"transactions" must contain at most ${MAX_ANALYZE_TRANSACTIONS} entries.` };
    }
    for (const t of b.transactions) {
      if (typeof t !== 'object' || t === null) return { ok: false, error: 'Each transaction must be an object.' };
      const tx = t as Record<string, unknown>;
      if (typeof tx.amount !== 'number' || !Number.isFinite(tx.amount)) {
        return { ok: false, error: 'Each transaction "amount" must be a finite number.' };
      }
      if (typeof tx.type !== 'string' || !TRANSACTION_TYPES.has(tx.type)) {
        return { ok: false, error: 'Each transaction "type" must be income, expense, borrow, or lend.' };
      }
      if (tx.title !== undefined && (typeof tx.title !== 'string' || tx.title.length > 200)) {
        return { ok: false, error: 'Each transaction "title" must be a string of at most 200 characters.' };
      }
    }
  }
  if (b.budgets !== undefined) {
    if (!Array.isArray(b.budgets)) return { ok: false, error: '"budgets" must be an array.' };
    if (b.budgets.length > MAX_ANALYZE_BUDGETS) {
      return { ok: false, error: `"budgets" must contain at most ${MAX_ANALYZE_BUDGETS} entries.` };
    }
    for (const budget of b.budgets) {
      if (typeof budget !== 'object' || budget === null) return { ok: false, error: 'Each budget must be an object.' };
      const limit = (budget as Record<string, unknown>).limitAmount;
      if (typeof limit !== 'number' || !Number.isFinite(limit)) {
        return { ok: false, error: 'Each budget "limitAmount" must be a finite number.' };
      }
    }
  }
  return { ok: true };
}

app.post('/api/ai/analyze', async (req, res) => {
  if (!requireServerToken(req, res)) return;
  try {
    const validated = validateAnalyzeBody(req.body);
    if (!validated.ok) return res.status(400).json({ error: validated.error });
    const { transactions, budgets } = req.body as { transactions?: unknown[]; budgets?: unknown[] };
    const ai = getGeminiClient();

    if (!ai) {
      // No fabricated analysis: the client falls back to its offline engine.
      return res.status(501).json({
        error: 'Gemini is not configured on this server (GEMINI_API_KEY is not set).',
      });
    }

    // Only validated, capped fields reach the prompt — no raw client text.
    const safeTransactions = (transactions ?? []).slice(0, MAX_ANALYZE_TRANSACTIONS).map((t) => {
      const tx = t as Record<string, unknown>;
      return {
        title: typeof tx.title === 'string' ? tx.title.slice(0, 200) : '',
        amount: tx.amount,
        type: tx.type,
        category: typeof tx.mainCategory === 'string' ? tx.mainCategory.slice(0, 100) : '',
        date: typeof tx.date === 'string' ? tx.date.slice(0, 30) : '',
      };
    });
    const safeBudgets = (budgets ?? []).slice(0, MAX_ANALYZE_BUDGETS).map((b) => {
      const budget = b as Record<string, unknown>;
      return {
        category: typeof budget.category === 'string' ? budget.category.slice(0, 100) : '',
        limit: budget.limitAmount,
        spent: typeof budget.spentAmount === 'number' && Number.isFinite(budget.spentAmount) ? budget.spentAmount : 0,
      };
    });

    const prompt = `Analyze these personal financial transactions and budgets:
Transactions: ${JSON.stringify(safeTransactions)}
Budgets: ${JSON.stringify(safeBudgets)}

Provide a JSON output matching this structure:
{
  "healthScore": number (0 to 100),
  "summary": string,
  "highlights": string[],
  "suggestions": string[],
  "spendingHabitRisk": "low" | "medium" | "high",
  "predictedNextMonthExpense": number
}`;

    const response = await ai.models.generateContent({
      model: MODEL,
      contents: prompt,
      config: {
        responseMimeType: 'application/json',
        temperature: 0.2,
      },
    });

    let parsed: unknown;
    try {
      parsed = JSON.parse(response.text || '{}');
    } catch {
      return res.status(502).json({ error: 'The AI service returned a response that could not be read.' });
    }
    res.json({ analysis: parsed });
  } catch (error: unknown) {
    console.error('Gemini Analyze Error:', error);
    res.status(500).json({ error: 'Failed to analyze spending' });
  }
});

/* ------------------------------------------------------------------------ */
/*  Optional server-side backup email (P0)                                    */
/*                                                                            */
/*  Behind the bearer-token guard (see above) and disabled unless SMTP       */
/*  settings are present. `nodemailer` is a real dependency now, so a        */
/*  configured server sends for real; an unconfigured one answers 501 and    */
/*  the app falls back to the device mail app. The APK never calls this.     */
/* ------------------------------------------------------------------------ */

const MAX_BACKUP_CHARS = 5_000_000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function safeBackupFilename(raw: unknown): string {
  if (typeof raw !== 'string') return 'MyPaisa-Backup.json';
  const base = raw.split(/[\\/]/).pop() ?? '';
  if (!/^MyPaisa-Backup-[A-Za-z0-9._-]+\.json$/.test(base)) return 'MyPaisa-Backup.json';
  return base;
}

app.post('/api/sync/email', async (req, res) => {
  if (!requireServerToken(req, res)) return;
  const { to, backup, filename } = (req.body ?? {}) as { to?: unknown; backup?: unknown; filename?: unknown };

  if (typeof to !== 'string' || !EMAIL_RE.test(to)) {
    return res.status(400).json({ error: '"to" must be a valid email address.' });
  }
  if (typeof backup !== 'string' || backup.length === 0) {
    return res.status(400).json({ error: '"backup" must be a non-empty JSON string.' });
  }
  if (backup.length > MAX_BACKUP_CHARS) {
    return res.status(413).json({ error: 'Backup is too large to email from this server.' });
  }
  try {
    JSON.parse(backup);
  } catch {
    return res.status(400).json({ error: '"backup" must be valid JSON.' });
  }
  if (!process.env.SMTP_HOST || !process.env.SMTP_USER || !process.env.SMTP_PASS) {
    return res.status(501).json({
      error: 'Mail server not configured. Set SMTP_HOST, SMTP_USER and SMTP_PASS to enable this.',
    });
  }

  try {
    const transport = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT) || 587,
      secure: Number(process.env.SMTP_PORT) === 465,
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
    });

    await transport.sendMail({
      from: process.env.SMTP_FROM || process.env.SMTP_USER,
      to,
      subject: `My Paisa Backup - ${new Date().toLocaleDateString()}`,
      text: 'Your My Paisa backup is attached. Restore it from Settings > Restore Backup.',
      attachments: [
        {
          filename: safeBackupFilename(filename),
          content: backup,
          contentType: 'application/json',
        },
      ],
    });

    res.json({ sent: true });
  } catch (error: unknown) {
    console.error('Backup email error:', error);
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to send backup email.' });
  }
});

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`My Paisa Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
