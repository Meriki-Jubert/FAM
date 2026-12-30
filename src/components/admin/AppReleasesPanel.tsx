import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  Smartphone,
  Trash2,
  Upload,
} from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, apiRequest, apiUploadFormData } from '../../lib/api';
import { formatFileSize, formatTimestamp } from '../../lib/format';
import type { AppReleaseDTO } from '../../types';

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

export function AppReleasesPanel() {
  const [releases, setReleases] = useState<AppReleaseDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [versionName, setVersionName] = useState('');
  const [versionCode, setVersionCode] = useState('1');
  const [githubReleaseUrl, setGithubReleaseUrl] = useState('');
  const [releaseNotes, setReleaseNotes] = useState('');
  const [setActiveOnCreate, setSetActiveOnCreate] = useState(true);
  const [apkFile, setApkFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const loadReleases = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ releases: AppReleaseDTO[] }>('/api/app/releases');
      setReleases(res.releases ?? []);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load Android releases.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadReleases();
  }, [loadReleases]);

  const handlePublish = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    setNotice(null);

    if (!versionName.trim()) {
      setError('Enter a version name (for example, 1.0.0).');
      return;
    }
    if (!apkFile && !githubReleaseUrl.trim()) {
      setError('Upload a signed .apk file or enter an https://github.com/ release URL.');
      return;
    }

    const formData = new FormData();
    formData.set('versionName', versionName.trim());
    formData.set('versionCode', versionCode.trim() || '1');
    formData.set('releaseNotes', releaseNotes.trim());
    formData.set('githubReleaseUrl', githubReleaseUrl.trim());
    formData.set('isActive', String(setActiveOnCreate));
    if (apkFile) {
      formData.set('apk', apkFile);
    }

    setSubmitting(true);
    try {
      const res = await apiUploadFormData<{ release: AppReleaseDTO }>('/api/app/releases', formData);
      setVersionName('');
      setVersionCode(String(res.release.versionCode + 1));
      setGithubReleaseUrl('');
      setReleaseNotes('');
      setApkFile(null);
      if (fileRef.current) fileRef.current.value = '';
      setNotice(`Published Android release ${res.release.versionName} (build ${res.release.versionCode}).`);
      await loadReleases();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not publish Android release.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSetActive = async (release: AppReleaseDTO) => {
    setBusyId(release.id);
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/app/releases/${release.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: true }),
      });
      setNotice(`Set ${release.versionName} as the active release for downloads.`);
      await loadReleases();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not activate release.');
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (release: AppReleaseDTO) => {
    setBusyId(release.id);
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/app/releases/${release.id}`, { method: 'DELETE' });
      setConfirmDeleteId(null);
      setNotice(`Deleted Android release ${release.versionName}.`);
      await loadReleases();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not delete release.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
          Android App Releases
        </h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          Upload signed APKs for home LAN downloads or link GitHub Releases built by GitHub Actions.
        </p>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-200"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div
          role="status"
          className="flex items-start gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200"
        >
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{notice}</span>
        </div>
      )}

      <section className="rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
        <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
          Publish New Release
        </h2>
        <form onSubmit={(e) => void handlePublish(e)} className="mt-4 space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="release-version-name"
                className="block text-sm font-medium text-slate-700 dark:text-slate-300"
              >
                Version name
              </label>
              <input
                id="release-version-name"
                type="text"
                required
                placeholder="1.0.0"
                value={versionName}
                onChange={(e) => setVersionName(e.target.value)}
                className="mt-1.5 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3.5 font-mono text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>
            <div>
              <label
                htmlFor="release-version-code"
                className="block text-sm font-medium text-slate-700 dark:text-slate-300"
              >
                Version code (build number)
              </label>
              <input
                id="release-version-code"
                type="number"
                min={1}
                required
                value={versionCode}
                onChange={(e) => setVersionCode(e.target.value)}
                className="mt-1.5 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3.5 font-mono text-sm tabular-nums text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="release-github-url"
              className="block text-sm font-medium text-slate-700 dark:text-slate-300"
            >
              GitHub Release URL (optional)
            </label>
            <input
              id="release-github-url"
              type="url"
              placeholder="https://github.com/your-org/fams/releases/tag/v1.0.0"
              value={githubReleaseUrl}
              onChange={(e) => setGithubReleaseUrl(e.target.value)}
              className="mt-1.5 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3.5 font-mono text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>

          <div>
            <label
              htmlFor="release-apk-file"
              className="block text-sm font-medium text-slate-700 dark:text-slate-300"
            >
              Signed APK file (optional, max 150 MB)
            </label>
            <input
              ref={fileRef}
              id="release-apk-file"
              type="file"
              accept=".apk,application/vnd.android.package-archive"
              onChange={(e) => setApkFile(e.target.files?.[0] ?? null)}
              className="mt-1.5 block w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 file:mr-3 file:rounded-lg file:border-0 file:bg-slate-100 file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-slate-800 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300 dark:file:bg-slate-800 dark:file:text-slate-200"
            />
            {apkFile && (
              <p className="mt-1 font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
                Selected: {apkFile.name} · {formatFileSize(apkFile.size)}
              </p>
            )}
          </div>

          <div>
            <label
              htmlFor="release-notes"
              className="block text-sm font-medium text-slate-700 dark:text-slate-300"
            >
              Release notes (optional)
            </label>
            <textarea
              id="release-notes"
              rows={3}
              placeholder="What changed in this Android version..."
              value={releaseNotes}
              onChange={(e) => setReleaseNotes(e.target.value)}
              className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>

          <label className="inline-flex min-h-[40px] cursor-pointer items-center gap-2 text-sm text-slate-700 dark:text-slate-300">
            <input
              type="checkbox"
              checked={setActiveOnCreate}
              onChange={(e) => setSetActiveOnCreate(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 text-[#0F2942]"
            />
            Make this the active download for students and parents immediately
          </label>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#0F2942] px-5 text-sm font-semibold text-white transition-colors hover:bg-[#173a5d] disabled:opacity-60 dark:bg-blue-500 dark:text-slate-950 dark:hover:bg-blue-400"
            >
              <Upload className="h-4 w-4" aria-hidden="true" />
              {submitting ? 'Publishing...' : 'Publish release'}
            </button>
          </div>
        </form>
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
        <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
          Published Releases
        </h2>

        {loading ? (
          <div className="mt-4 h-24 animate-pulse rounded-xl bg-slate-100 dark:bg-slate-800" />
        ) : releases.length === 0 ? (
          <div className="mt-4 rounded-xl border border-dashed border-slate-300 p-6 text-center dark:border-slate-700">
            <Smartphone className="mx-auto h-6 w-6 text-slate-400" aria-hidden="true" />
            <p className="mt-2 text-sm font-medium text-slate-700 dark:text-slate-300">
              No releases published yet
            </p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Run the GitHub Actions Android Build workflow to produce a signed APK, then upload it here or paste the GitHub Release URL.
            </p>
          </div>
        ) : (
          <div className="mt-4 divide-y divide-slate-100 dark:divide-slate-800">
            {releases.map((rel) => (
              <div key={rel.id} className="flex flex-col gap-3 py-4 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="font-mono text-sm font-semibold text-slate-900 tabular-nums dark:text-slate-100">
                      v{rel.versionName} (build {rel.versionCode})
                    </span>
                    <span
                      className={`text-xs font-medium ${
                        rel.isActive
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      · {rel.isActive ? 'Active' : 'Archived'}
                    </span>
                  </div>
                  <p className="font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
                    {formatTimestamp(rel.createdAt)}
                    {rel.fileSizeBytes ? ` · ${formatFileSize(rel.fileSizeBytes)}` : ''}
                    {rel.hasServerApk ? ' · Stored on server' : ''}
                  </p>
                  {rel.releaseNotes && (
                    <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                      {rel.releaseNotes}
                    </p>
                  )}
                  {rel.sha256Checksum && (
                    <p className="truncate font-mono text-[11px] text-slate-500 dark:text-slate-400">
                      SHA-256: {rel.sha256Checksum}
                    </p>
                  )}
                  {isSafeGithubHref(rel.githubReleaseUrl) && (
                    <a
                      href={rel.githubReleaseUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-xs font-medium text-[#0F2942] hover:underline dark:text-blue-400"
                    >
                      GitHub Release
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    </a>
                  )}
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  {!rel.isActive && (
                    <button
                      type="button"
                      disabled={busyId === rel.id}
                      onClick={() => void handleSetActive(rel)}
                      className="min-h-[38px] rounded-xl border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800"
                    >
                      Set active
                    </button>
                  )}
                  {confirmDeleteId === rel.id ? (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={busyId === rel.id}
                        onClick={() => void handleDelete(rel)}
                        className="min-h-[38px] rounded-xl bg-red-600 px-3 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                      >
                        Confirm delete
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="min-h-[38px] rounded-xl border border-slate-300 px-2.5 text-xs font-medium text-slate-700 dark:border-slate-700 dark:text-slate-300"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(rel.id)}
                      aria-label={`Delete release ${rel.versionName}`}
                      className="inline-flex min-h-[38px] min-w-[38px] items-center justify-center rounded-xl border border-red-200 text-red-700 hover:bg-red-50 dark:border-red-900/60 dark:text-red-300 dark:hover:bg-red-950/40"
                    >
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
