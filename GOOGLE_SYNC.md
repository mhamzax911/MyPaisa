# Google Drive sync — setup (v4.2)

My Paisa can keep one backup file in a private folder inside **your own** Google
Drive, so you can restore your ledger on another device.

It is switched off until you supply an OAuth Client ID.

## Why you have to create the Client ID yourself

I cannot ship one with the app. Anything bundled into an APK — including an
OAuth client — is readable by anyone who installs it. A shared client ID would
mean every user of every copy of this app is hitting Google under the same
identity, which Google will suspend, and which would put your project quota at
the mercy of strangers.

It is free and takes about ten minutes.

> **Drive is the secondary sync path.** Supabase sync (email + password, works
> inside the APK) is primary — see [`SYNC.md`](SYNC.md). Drive remains useful
> as a second copy. If your Google session expires, the app asks you to sign
> in again instead of failing silently.

## Steps

1. Go to <https://console.cloud.google.com> and create a project.
2. **APIs & Services → Library** → search "Google Drive API" → **Enable**.
3. **APIs & Services → OAuth consent screen**
   - User type: **External**
   - Fill in app name and your email
   - Under **Test users**, add the Google account you will sign in with
   - You do not need to publish or get verified for personal use. (Publishing
     the consent screen later — still free, no verification needed for this
     scope — avoids the 7-day refresh-token expiry that applies to Testing
     mode.)
4. **APIs & Services → Credentials → Create Credentials → OAuth client ID**
   - For the **web/PWA flow**: Application type **Web application**, with your
     hosting origin under **Authorised JavaScript origins** (e.g.
     `http://localhost:3000`, your real domain).
   - For the **installed APK (native flow)**: also create an **Android** OAuth
     client for package `com.sihfz.mypaisa`, registered with the SHA-1
     fingerprint of the key the APK was signed with. The fingerprint comes
     from your signing key, which only you hold. **Signing-key decision
     (open):** the SHA-1 registered in Google Cloud matches only
     keystore-signed builds; runner/debug-signed builds will not match and
     the native flow will refuse them. Decide which key signs releases
     before relying on Drive sync in the APK.
5. Open **Settings → Google Drive Sync** in the app and paste the Client ID
   into the **Google OAuth Client ID** field, then **Save Client ID**. It is
   stored on that device only — never in backups, never in sync snapshots,
   never hardcoded. (A `VITE_GOOGLE_CLIENT_ID` build-time value is still
   honoured as a fallback when no runtime ID is saved.)
6. Tap **Sign in with Google**.
   - In the installed APK the sign-in opens your **system browser** (native
     PKCE flow, custom scheme `com.sihfz.mypaisa:/oauth2redirect`, via
     `@capacitor/browser` + `@capacitor/app`). It does not rely on the
     WebView, so Google's WebView block does not apply. The manifest
     intent-filter for the scheme is added by
     `scripts/apply-android-assets.mjs` during `cap sync`.
   - In a browser/PWA the Google Identity Services web flow is used instead.

## Scope

The app requests only `drive.appdata`. That grants access to a hidden
per-application folder and **nothing else** — it cannot read, list or touch any
other file in your Drive. You can revoke it any time at
<https://myaccount.google.com/permissions>.

## What the app does with Drive (v4.2)

- Uploads are **encrypted envelopes** (`encodeBackup` — app key, or the
  backup password from Settings), never plaintext.
- Uploads check the remote copy first: when the Drive copy is newer than your
  last Drive sync, the upload is refused with a conflict message instead of
  silently overwriting it. Choosing **Keep mine** re-runs the upload with
  `force` after you have seen the warning.
- The signed-in Google account's email is shown in Settings after sign-in.
- The session persists on the device (refresh token for the native flow).
  An expired session is renewed or cleared with a visible message.
- A Drive **401** means the session expired — sign in again. A Drive **403**
  usually means the Drive API is disabled or the project is paused — it does
  **not** sign you out, and the message says so.
- Sign-out revokes the token (best-effort) and clears the stored session.

## Token expiry

Google access tokens expire (about an hour). The native flow renews them with
the stored refresh token; the web flow re-prompts sign-in. If an
upload/download reports an expired session, sign in with Google again and
retry — no data is lost; the local ledger is untouched.

## What works everywhere in the meantime

**Settings → Share Backup** hands the real backup file to Android's share sheet.
Pick Gmail, Drive, or WhatsApp and it goes out as a genuine attachment. It works
offline, in the APK, with no setup, and produces the identical file this Drive
sync uploads. Restoring it is **Settings → Restore Backup**.

## Untested on a real phone (v4.2)

The native PKCE/system-browser flow, the Drive upload/download round trip,
and the conflict UI have **not** been verified on a real device. They are
implemented from the v3.3 reference flow and unit-checked only as far as the
browser will allow. Do not present Drive sync in the APK as working until it
has been tried on Hamza's phone with the registered SHA-1.
