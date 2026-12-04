# Supabase sync — setup (My Paisa v4.2, primary sync)

My Paisa can sync your ledger between devices: sign in with an email +
password on a second device and your data arrives. Supabase is the
**primary** sync path because email/password sign-in works inside the
Android APK's WebView, where Google sign-in is blocked. Google Drive
remains as a secondary path — see [`GOOGLE_SYNC.md`](GOOGLE_SYNC.md).
Share Backup (Settings → Share Backup) always works with no setup at all
and is the fallback everywhere.

Nothing is uploaded until you configure it. With no Supabase settings,
Settings shows **Sync status: Not configured** — never a fake "synced".

## What sync does (and does not do)

- **Whole-snapshot sync.** One row per user holds the whole v3 backup
  snapshot (the same JSON as Settings → Download JSON, with secrets
  stripped). There is no per-record merge: if both sides changed since
  the last sync, the app asks **Keep mine / Keep theirs** and never
  silently overwrites either side.
- **Secrets are never synced.** The snapshot excludes the PIN hash, all
  AI keys, the Google OAuth Client ID, and the Supabase URL/key themselves
  (stripped twice: once by the backup exporter, once defensively before
  upload — allowlist-based since v4.2). Keys must be re-entered on each
  device. `supabaseEmail` is deliberately NOT in snapshots either: it is a
  per-device sign-in identifier, re-entered per device. `googleEmail` is
  shown from the device's Google session, not from synced data.
- **Local-first, always.** The app works fully offline. Sync is manual
  ("Sync now") plus a debounced auto-upload (30 seconds after a change,
  only while signed in and online, only when data actually changed).
- **Sign-out never wipes local data.** Signing out only ends the
  Supabase session on that device.
- **Sync now checks the remote copy first** (download + decide: upload /
  download / conflict / nothing) under an in-flight lock, so a manual sync
  can never race auto-sync or silently overwrite a newer remote copy. A
  conflict re-checks the remote copy again between the dialog opening and
  "Keep mine" uploading.
- **Downloading first takes a safety copy** of your current local data
  (the same pre-restore backup as a file restore), so a wrong choice
  can be undone from the backup file.

## Setup (about 10 minutes, free)

Supabase's free plan is enough for personal use. You create the project
yourself — no account or key is created by the app, and nothing is
hardcoded in the code.

1. Go to <https://supabase.com>, create a free account, and create a new
   project. Note: free projects **pause after a week of inactivity** —
   if sync suddenly stops working, open the project in the Supabase
   dashboard and restore it. This is a Supabase free-tier behaviour,
   not an app bug.
2. In the Supabase dashboard, open **Project Settings → API** and copy:
   - **Project URL** — looks like `https://abcdefgh.supabase.co`
   - **Publishable key** — starts with `sb_publishable_…` (older
     dashboards label it "anon public" key)
3. Open the **SQL Editor** in Supabase, paste the SQL below, and run it
   **once**. It creates the sync table and turns on Row Level Security
   (RLS) so each signed-in user can only ever read/write their **own**
   row. The same SQL is shown copyable in Settings → Supabase Sync.

   > **Never paste a service_role / secret key anywhere in the app.**
   > The service key bypasses RLS and gives full database access to
   > anyone who sees it. The app refuses to save a key that looks like
   > one (`sb_secret_…` or a JWT with role `service_role`). Only ever
   > use the publishable (anon) key.

4. In My Paisa, open **Settings → Supabase Sync**, paste the URL and the
   publishable key, and tap **Save Supabase settings**.
5. Enter an email + password (at least 6 characters) and tap **Sign up**.
   If Supabase asks for email confirmation, open the confirmation email
   first, then tap **Sign in**.
6. On the second device, enter the same URL + key, then sign in with the
   same email + password. The app shows a preview decision (upload /
   download / conflict) before anything is overwritten.

## Setup SQL (exact — run once in the Supabase SQL Editor)

```sql
-- My Paisa sync table (run once in Supabase: SQL Editor -> New query)
create table if not exists public.mypaisa_snapshots (
  user_id uuid primary key references auth.users (id) on delete cascade,
  snapshot jsonb not null,
  updated_at timestamptz not null default now()
);

alter table public.mypaisa_snapshots enable row level security;

drop policy if exists "Users can manage only their own snapshot" on public.mypaisa_snapshots;

create policy "Users can manage only their own snapshot"
  on public.mypaisa_snapshots
  for all
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);
```

This is the exact SQL in `src/lib/supabaseSync.ts` (`SUPABASE_SQL`),
shown copyable in Settings. If the two ever disagree, the Settings copy
is generated from the code constant — report it as a bug.

## Key handling

- The URL + publishable key are stored **only on the device** (in the
  local profile), never in a backup file, never in a sync snapshot,
  never in code, and never in logs.
- The publishable key is designed by Supabase to be safe to expose to
  the app itself **when RLS is on** — but this app still never ships
  any key in the public repo: every user supplies their own project's
  key, so one user's data can never be read through another user's app.
- If RLS is misconfigured (for example, the SQL above was not run),
  Supabase rejects the requests and the app reports the error — it
  does not fall back to an insecure mode. Verify RLS is on in
  Supabase: **Authentication → Policies** should list the policy above
  for `mypaisa_snapshots`.

## Conflict behaviour

| Situation | What happens |
|---|---|
| No snapshot in Supabase yet | Upload from this device |
| Remote is newer, local unchanged since last sync | Download (after a local safety backup) |
| Local changed, remote unchanged since last sync | Upload |
| **Both** changed since the last sync | Dialog: **Keep mine** (upload) or **Keep theirs** (download after a local safety backup). "Decide later" leaves both untouched. |
| Neither side changed | "Already up to date" — no upload, no download |

"Changed" is decided by comparing a hash of the current local snapshot
with the hash stored at the last successful sync, plus the remote
`updated_at` timestamp.

## Limits

- One snapshot per user; the whole ledger is uploaded/downloaded each
  time (fine for personal use; receipt photos are compressed on-device
  before saving, but a very large photo library still makes snapshots
  bigger — keep an eye on the free-plan database size, 500 MB).
- Supabase free projects pause after 1 week of inactivity; restore the
  project from the dashboard if sync stops.
- Auth emails (confirmation / password reset) are rate-limited on the
  free plan — if a confirmation email does not arrive, wait and check
  spam before retrying repeatedly.
- Sync is **not** end-to-end encrypted: the snapshot is stored in your
  own Supabase project under RLS. The PIN and keys are stripped, but
  transaction titles/amounts are readable by anyone with access to
  that Supabase project (i.e. you). Treat your Supabase dashboard
  login as carefully as your email login.

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| "Not configured" | URL or key missing in Settings. Complete steps 2–4 above. |
| "That looks like a service_role / secret key" | You pasted the secret key. Use the publishable key from Project Settings → API. |
| "Email or password is wrong" | Wrong credentials, or the account was never created — use Sign up first, and confirm the email if Supabase asked. |
| "Could not reach Supabase" | No internet, wrong URL, or a paused project (restore it in the dashboard). |
| Upload/download fails with a Postgres/RLS error | The setup SQL was not run, or was run in a different project. Re-run it in the SQL Editor of the project whose URL you pasted. |
| Conflict dialog appears every time | One side keeps changing between syncs (e.g. auto-upload on one device while you edit on another). Pick a side, then sync the other device once. |
| Data missing after sign-in on device 2 | You signed in with a different email, or into a different Supabase project (URL/key). Both must match device 1. Check the preview: if Supabase has no snapshot, nothing downloads. |

## For developers

- Client: `@supabase/supabase-js` pinned to `2.120.0` in `package.json`,
  loaded via dynamic import in `src/lib/supabaseSync.ts` so the main
  bundle stays lean. Table: `mypaisa_snapshots` (`user_id`, `snapshot`
  jsonb, `updated_at`). Auth session persists via the SDK's storage.
- Pure decision logic (`decideSyncAction`, `isLocalDirty`,
  `looksLikeServiceKey`, `stripSnapshotSecrets`) is covered by
  `npm run verify:p3`. Live Supabase behaviour (real project, real
  keys) is **not** verified in this repo — see `TEST-REPORT-v3.2.md`.
