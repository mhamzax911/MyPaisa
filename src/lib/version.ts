/**
 * Single source of truth for the user-facing app version label (v4.4).
 *
 * This is the DISPLAY version only — package.json / the Android
 * versionCode are owned by the release coordinator and are NOT bumped
 * here. Every visible "My Paisa v…" label must use this constant so a
 * hardcoded label can never again disagree with the installed build.
 */
export const APP_VERSION = '4.4.0';
