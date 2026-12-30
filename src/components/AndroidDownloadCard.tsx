import { AlertCircle, Check, Copy, Download, ExternalLink, Smartphone } from 'lucide-react';
import { useEffect, useState } from 'react';
import { apiRequest, resolveDownloadUrl } from '../lib/api';
import { formatFileSize, formatTimestamp } from '../lib/format';
import { getMobileToken, isNativePlatform } from '../lib/platform';
import type { AppReleaseDTO } from '../types';

function isSafeGithubHref(url: string | null): url is string {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === 'https:' &&
      (parsed.hostname === 'github.com' || parsed.hostname === 'www.github.com')
    );
  } catch {
    return false;
  }
}

export function AndroidDownloadCard() {
  const [release, setRelease] = useState<AppReleaseDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedSha, setCopiedSha] = useState(false);

  const isNative = isNativePlatform();

  useEffect(() => {
    let active = true;
    const load = async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await apiRequest<{ release: AppReleaseDTO | null }>('/api/app/releases/latest');
        if (!active) return;
        setRelease(res.release);
      } catch {
        if (!active) return;
        setRelease(null);
      } finally {
        if (active) setLoading(false);
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, []);

  const handleServerDownload = async () => {
    if (!release?.downloadUrl) return;
    setDownloading(true);
    setError(null);
    try {
      const headers = new Headers();
      if (isNative) {
        headers.set('X-Fams-Client', 'capacitor');
        const token = getMobileToken();
        if (token) headers.set('Authorization', `Bearer ${token}`);
      }
      const res = await fetch(resolveDownloadUrl(release.downloadUrl), {
        headers,
        credentials: isNative ? 'omit' : 'same-origin',
      });
      if (!res.ok) {
        const payload = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(payload?.error ?? `Download failed with status ${res.status}.`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      const safeVer = release.versionName.replace(/[^a-zA-Z0-9._-]+/g, '-');
      link.download = `FAMS-${safeVer || 'android'}.apk`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(url), 1500);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to download the Android APK.');
    } finally {
      setDownloading(false);
    }
  };

  const handleCopyChecksum = async () => {
    if (!release?.sha256Checksum) return;
    try {
      await navigator.clipboard.writeText(release.sha256Checksum);
      setCopiedSha(true);
      setTimeout(() => setCopiedSha(false), 2000);
    } catch {
      // Clipboard unavailable in restricted browser context
    }
  };

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#0F2942] text-white dark:bg-blue-500 dark:text-slate-950">
            <Smartphone className="h-5 w-5" aria-hidden="true" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              {isNative ? 'Android App Updates' : 'Get Android App'}
            </h2>
            <p className="mt-0.5 text-sm text-slate-600 dark:text-slate-400">
              Full FAMS workspace with offline reading, Focus timer, and Planner support.
            </p>
          </div>
        </div>
      </div>

      {loading ? (
        <div className="mt-4 h-16 animate-pulse rounded-xl bg-slate-100 dark:bg-slate-800" />
      ) : !release ? (
        <p className="mt-4 text-sm text-slate-500 dark:text-slate-400">
          No Android release has been published yet. The family administrator can upload a signed APK or link a GitHub Release under Android App.
        </p>
      ) : (
        <div className="mt-5 space-y-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-t border-slate-100 pt-4 dark:border-slate-800">
            <p className="font-mono text-sm font-semibold text-slate-900 tabular-nums dark:text-slate-100">
              Version {release.versionName} (build {release.versionCode})
            </p>
            <p className="font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
              {release.fileSizeBytes ? `${formatFileSize(release.fileSizeBytes)} · ` : ''}
              Published {formatTimestamp(release.createdAt)}
            </p>
          </div>

          {release.releaseNotes && (
            <p className="whitespace-pre-line text-sm leading-relaxed text-slate-600 dark:text-slate-300">
              {release.releaseNotes}
            </p>
          )}

          {release.sha256Checksum && (
            <div className="flex items-center justify-between gap-2 rounded-xl bg-slate-50 px-3 py-2 dark:bg-slate-950/60">
              <div className="min-w-0">
                <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  SHA-256 checksum
                </p>
                <p className="truncate font-mono text-xs text-slate-700 tabular-nums dark:text-slate-300">
                  {release.sha256Checksum}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleCopyChecksum()}
                aria-label="Copy SHA-256 checksum"
                className="inline-flex min-h-[36px] min-w-[36px] shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                {copiedSha ? (
                  <Check className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
                ) : (
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                )}
              </button>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-200"
            >
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          <div className="flex flex-col gap-2.5 sm:flex-row">
            {release.hasServerApk && release.downloadUrl && (
              <button
                type="button"
                disabled={downloading}
                onClick={() => void handleServerDownload()}
                className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-xl bg-[#0F2942] px-4 text-sm font-medium text-white transition-colors hover:bg-[#173a5d] disabled:opacity-60 dark:bg-blue-500 dark:text-slate-950 dark:hover:bg-blue-400"
              >
                <Download className="h-4 w-4" aria-hidden="true" />
                {downloading ? 'Downloading APK...' : 'Download from server'}
              </button>
            )}
            {isSafeGithubHref(release.githubReleaseUrl) && (
              <a
                href={release.githubReleaseUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 text-sm font-medium text-slate-900 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:hover:bg-slate-800"
              >
                <ExternalLink className="h-4 w-4" aria-hidden="true" />
                Download from GitHub
              </a>
            )}
          </div>

          <ol className="list-decimal space-y-1 border-t border-slate-100 pt-3 pl-4 text-xs leading-relaxed text-slate-500 dark:border-slate-800 dark:text-slate-400">
            <li>Download the APK onto your Android phone (local Wi-Fi works with server download).</li>
            <li>Allow unknown apps for your browser when prompted, then install the APK.</li>
            <li>Open FAMS and enter your household HTTPS server address to sign in.</li>
          </ol>
        </div>
      )}
    </section>
  );
}
