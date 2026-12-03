# My Paisa (MP)

Offline-first personal finance manager. React 19 + Vite + Tailwind 4, wrapped
with Capacitor for Android. Your records never leave the device unless you
export them yourself.

**Version 3.2.0** — see [`AUDIT.md`](AUDIT.md) for what changed and why.

---

## Quick start

```bash
npm install
npx vite build          # static web build -> dist/
npm run dev             # dev server on http://localhost:3000
```

Want it on your phone? → [`BUILD_APK.md`](BUILD_APK.md)

---

## Features

- **Accounts** — track every bank account (e.g. Meezan Bank), digital wallet
  (NayaPay, JazzCash) and cash-in-hand as separate balances. A first-run
  wizard collects them; a grand total and a Banks/Wallets/Cash breakdown are
  always visible on the Dashboard and the dedicated Accounts screen
- **Transfers** — move money between any two accounts (e.g. bank → cash)
  without it being counted as income or expense. One transfer record,
  blocked when funds are insufficient, fully reversible on delete/edit
- **Wallet-first payment methods** — pick a wallet first, then only that
  wallet's own methods (1–5, typed by you, editable at setup and later).
  Cash wallets show a fixed Cash method, no empty second dropdown
- **Custom categories** — create a main + sub-category while adding a
  transaction, with a save-for-future checkbox (default on); manage,
  rename and delete categories in Settings
- **Borrow & lend persons** — one persistent person per name, signed
  balance that can flip between "owes you" and "you owe", settled
  history kept in the same timeline, share selected entries only
- **Groups** — hostel-mess style groups with equal-split or daily
  per-person records, who-paid / who-owes, and settlements
- **Wallet-affect checkbox** — borrow/lend and savings actions only move
  a wallet balance when you tick the box and pick a wallet (default off),
  with a linked, reversible record
- **Monthly statement export** — choose a month or custom range, export
  CSV (BOM, RFC 4180) or an escaped printable summary. Columns: Date,
  Amount, Category, Sub-category, Description, Wallet, Payment Method,
  Type, Transfer From/To. No fake `.xls` file
- **Real-time AI advisor** — choose a provider in Settings: Gemini,
  Groq, OpenAI (ChatGPT), Custom (OpenAI-compatible) or Offline-only.
  Each provider has its own key (password field, device-only) and an
  editable model id, plus a Test Connection button. Calls go directly
  from the device (no server needed, works inside the APK) with a
  timeout and plain 401/429/network error wording. With no key, or on
  any failure, the assistant falls back to an offline engine built only
  from your real on-device numbers, clearly labelled offline. Muse has
  no public user API key and cannot be integrated. OpenAI keys are paid
  with no free tier; Gemini/Groq free tiers have quotas.
- **Supabase sync (primary)** — create your own free Supabase project,
  run the provided SQL once, and sign in with email + password to sync
  your ledger to another device. Works in the APK. See
  [`SYNC.md`](SYNC.md). Google Drive sync remains as a secondary path
  (web/PWA only — Google blocks OAuth in app WebViews), see
  [`GOOGLE_SYNC.md`](GOOGLE_SYNC.md)
- Transactions, budgets, savings goals, borrow/lend ledger, fixed monthly
  bills — each with full add/edit/delete
- **Receipts** — attach a photo of the bill to any transaction (compressed
  on-device before saving)
- **Base price vs. tax/fee** — optionally record the actual item price
  separately from tax, delivery or service charges included in the total
- **Your Financial Situation** — a dashboard inside Analytics that combines
  current balance, money lent out, money owed, and unpaid fixed bills into
  one bottom-line number
- Hostel mode for per-meal daily expense tracking
- Financial memories, analytics with date-range filtering and CSV/Excel/PDF
  export
- **Real-time AI advisor** — paste your own free [Gemini API
  key](https://aistudio.google.com/apikey) in Settings and the assistant
  answers from your actual, current numbers, calling Google's API directly
  from your device (no server needed, works inside the APK). Falls back to a
  full offline rule engine when no key is set
- PIN lock (salted hash, brute-force lockout), light/dark/system themes, 10 currencies
- Backup: download, share sheet, or email to yourself. Backups never
  include your PIN, AI keys or sync credentials
- Works fully offline

---

## Storage

IndexedDB is the primary store with a localStorage mirror, so one layer failing
does not lose data. Writes are flushed when the app is backgrounded, and
`navigator.storage.persist()` is requested so the OS will not evict the
database.

There is no server-side account. **Uninstalling the app deletes everything** —
Settings shows how long it has been since your last backup for exactly that
reason. An AI key you paste in Settings is stored the same way — only
on-device, and sent nowhere except directly to the provider you selected
when you ask the assistant a question. Supabase/Google credentials you
paste in Settings are likewise device-only and are never in backups.

## Public-repo no-secrets rules

This repo is meant to be published publicly. It must never contain a
working credential of any kind:

- No key, secret, password, keystore or `.env` file is committed.
  `.gitignore` excludes `.env`, `android/`, `node_modules/` and `dist/`.
  Check with `git status` before the first push.
- AI keys, the Supabase URL/key and the Google OAuth Client ID are
  supplied per device/per build by the user (Settings fields or build
  env), never as committed values. `.env.example` contains placeholders
  only.
- `server.ts` secrets (`GEMINI_API_KEY`, `SMTP_*`, `MYPAISA_SERVER_TOKEN`)
  stay server-side env only. The APK never calls that server.
- Release signing keys/passwords live in GitHub Secrets only (see the
  release job in `.github/workflows/build-apk.yml`), never in the repo.

---

## Sync & AI setup

- Supabase sync (primary, works in the APK): [`SYNC.md`](SYNC.md)
- Google Drive sync (secondary, web/PWA only): [`GOOGLE_SYNC.md`](GOOGLE_SYNC.md)
- AI providers: Settings → AI Assistant in the app. No setup file is
  needed; keys are entered on the device. Server-hosted AI (optional,
  web only) uses `GEMINI_API_KEY` / `GEMINI_MODEL` in `.env` — see
  `.env.example`.

---

## Project layout

```
src/
  database/indexed_db.ts     storage engine (IndexedDB + localStorage mirror)
  repositories/index.ts      thin data-access layer
  state/FinancialContext.tsx all app state, derived metrics, AI provider
                              calls and the offline engine
  lib/aiClient.ts            generic AI client (Gemini + OpenAI-compatible
                              providers), error classification, offline insight
  lib/supabaseSync.ts        Supabase auth + snapshot sync + conflict logic
  lib/googleSync.ts          Google Drive secondary sync (web/PWA only)
  components/                views and modals
  components/AccountSetupModal.tsx  first-run bank/wallet/cash wizard
  components/AccountsView.tsx       accounts management + transfers
  lib/id.ts                  collision-safe IDs
  lib/image.ts                on-device receipt photo compression
  lib/backup.ts               export / share / email helpers
  lib/useKeyboard.ts           mobile keyboard-inset detection
brand/
  generate_assets.py         renders every icon + splash from the logo geometry
  android-res/               generated Android resources
scripts/
  apply-android-assets.mjs   copies assets into android/ and patches its XML
server.ts                    optional Express host: Gemini proxy + SMTP backup
```

## Scripts

| Command | Purpose |
|---|---|
| `npm run dev` | Dev server (Vite middleware + API routes) |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run assets` | Regenerate all icons and splash images |
| `npm run android:add` | Create `android/` and apply branding (first time) |
| `npm run android:sync` | Rebuild web, push into `android/`, reapply assets |
| `npm run android:apk` | Build the debug APK |
| `npm run android:release` | Build a release APK (needs a keystore) |
| `npm run verify:p0` / `verify:p1` / `verify:p2` / `verify:p3` | Pure-logic checks for each v3.2 phase (no device/key needed) |

## Environment

All optional — the app runs without any of it. Each user can also paste
their own AI key straight into Settings, which works without any of
the server-side variables below and is the only AI path available inside
the Android APK (there is no server there). Supabase and AI keys for the
public app go in Settings on the device, **not** in `.env`.

```
GEMINI_API_KEY=     # enables the online AI advisor (server-hosted web build only)
GEMINI_MODEL=       # defaults to gemini-3-flash-preview
SMTP_HOST=          # enables server-side backup email
SMTP_PORT=
SMTP_USER=
SMTP_PASS=
SMTP_FROM=
```

Note that `server.ts` is **not** part of the APK. On a phone the app uses its
offline engine, or a user-supplied provider key called directly from the
device; the server is only relevant if you host the web version.

---

## What's new in 3.2.0

- **Security (P0):** PIN stored only as a salted SHA-256 hash (salt kept
  separately, never in backups), 5 wrong attempts → 30s persisted lockout,
  profile switching requires the PIN when set; backup import validates
  before writing, takes a pre-restore safety backup, and strips all
  secrets; fixed bills auto-reset monthly; server endpoints hardened
  (bearer guard, rate limit, validation)
- **Money correctness (P1):** single transfer record with insufficient-funds
  blocking and atomic reversal; wallet-first payment methods (1–5 per
  wallet); wallet-affect checkbox (default off) with linked records;
  custom categories with save-for-future; persistent borrow/lend persons
  with signed balances and share-selected; borrow/lend groups
  (equal/daily splits); edit/delete/share on every record
- **Navigation & keyboard (P2):** history-stack Back (no more jump to
  Dashboard), hardware back-button handling, pinned modal footers,
  suggestion-friendly input attributes, monthly statement export
  (CSV + printable summary, no fake `.xls`)
- **AI providers (P3):** Gemini / Groq / OpenAI / Custom /
  Offline-only, per-provider keys and editable models, Test Connection,
  plain 401/429/network errors, honest offline fallback from real numbers
- **Supabase sync (P3):** own-project email/password sync with RLS,
  conflict dialog (Keep mine / Keep theirs), debounced auto-upload,
  service-key rejection — see [`SYNC.md`](SYNC.md). Drive stays secondary
- **Verification:** `npm run verify:p0` (43 checks), `verify:p1` (52),
  `verify:p2` (53), `verify:p3` (88) — all pure-logic checks runnable
  without a device or a live key. Live-device/live-API checks remain
  unverified; see `TEST-REPORT-v3.2.md` in the delivery folder.

## What's new in 3.1.0

- Multi-account tracking (banks, wallets, cash) with a first-run setup wizard
  and a dedicated Accounts screen
- Account-to-account transfers
- Transaction delete, now reachable on touch devices
- Fixed monthly bills: add and delete UI (was previously view-only)
- Receipt photo attachment and optional base-price/tax-fee breakdown on
  transactions
- "Your Financial Situation" bottom-line dashboard in Analytics
- Real-time AI chat and insights powered by a user-supplied Gemini API key,
  managed from Settings
- Fixed: Gemini calls failing after Google retired the gemini-2.5-flash
  model — the AI advisor now targets gemini-3.6-flash
- Fixed: category/amount text rendering as a vertical single-character
  column in narrow layouts (Transactions, Analytics timeframe pills, Goals,
  Memories)
- Fixed: bottom navigation bar and the keyboard's suggestion strip
  overlapping when typing on Android
- Fixed: input fields zooming the whole page in on focus

See [`AUDIT.md`](AUDIT.md) for the full history.

---

Developed by SIHFZ.
