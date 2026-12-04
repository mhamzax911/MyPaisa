/**
 * Share helper (P1) — one path for every share button: Web Share API when
 * the device supports sharing text, clipboard copy next, and a .txt
 * download as the last resort. Never invents a share: if all three fail,
 * the caller gets ok:false and a message to show.
 */

export interface ShareResult {
  ok: boolean;
  method: 'share' | 'clipboard' | 'download' | 'none';
  message: string;
}

/** Filenames built from user-typed names (D18): strip path separators and control characters so a group/person name can never escape the download name. */
export function sanitizeFilename(name: string, fallback = 'mypaisa-export'): string {
  const cleaned = name
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return cleaned || fallback;
}

/** Direct .txt/.json/.csv download (per-person export). Returns false when the download could not start. */
export function downloadTextFile(text: string, filename: string): boolean {
  return downloadText(text, sanitizeFilename(filename));
}

function downloadText(text: string, filename: string): boolean {
  try {
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    return true;
  } catch {
    return false;
  }
}

export async function shareText(title: string, text: string, filename: string): Promise<ShareResult> {
  filename = sanitizeFilename(filename);
  try {
    const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
    if (typeof navigator.share === 'function' && (!nav.canShare || nav.canShare({ text }))) {
      try {
        await navigator.share({ title, text });
        return { ok: true, method: 'share', message: 'Shared.' };
      } catch (e) {
        if (e instanceof DOMException && e.name === 'AbortError') {
          return { ok: false, method: 'none', message: 'Sharing cancelled.' };
        }
        // Fall through to clipboard/download.
      }
    }
  } catch {
    /* fall through */
  }
  try {
    if (typeof navigator.clipboard?.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return { ok: true, method: 'clipboard', message: 'Copied to clipboard.' };
    }
  } catch {
    /* fall through */
  }
  if (downloadText(text, filename)) {
    return { ok: true, method: 'download', message: `Saved ${filename} to your Downloads folder.` };
  }
  return { ok: false, method: 'none', message: 'Sharing is not available on this device.' };
}
