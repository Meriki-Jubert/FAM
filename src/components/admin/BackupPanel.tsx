import {
  AlertTriangle,
  ArchiveRestore,
  CheckCircle2,
  DatabaseBackup,
  Download,
  FileArchive,
  HardDrive,
  Info,
  Loader2,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, apiRequest } from '../../lib/api';
import { formatFileSize, formatTimestamp } from '../../lib/format';
import type {
  BackupArchiveDTO,
  BackupInspectResultDTO,
  BackupListResponseDTO,
  BackupRestoreResultDTO,
  BackupStatusDTO,
  SystemResetResultDTO,
} from '../../types';

interface BackupPanelProps {
  onDataChanged?: () => void;
}

interface PendingRestoreTarget {
  source: 'stored' | 'upload';
  filename: string;
  file?: File;
  inspection: BackupInspectResultDTO;
}

function sourceLabel(source: BackupArchiveDTO['source']): string {
  if (source === 'manual') return 'Manual';
  if (source === 'safety') return 'Safety';
  return 'Scheduled';
}

function sourceStyle(source: BackupArchiveDTO['source']): string {
  if (source === 'manual') {
    return 'bg-blue-50 text-blue-800 border-blue-200 dark:bg-blue-950/50 dark:text-blue-200 dark:border-blue-900/60';
  }
  if (source === 'safety') {
    return 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-200 dark:border-amber-900/60';
  }
  return 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700';
}

function formatLabel(format: BackupInspectResultDTO['format']): string {
  return format === 'fams_json' ? 'FAMS Full Snapshot' : 'Scheduled pg_dump SQL';
}

async function parseErrorFromResponse(res: Response): Promise<string> {
  try {
    const data = (await res.json()) as { error?: string };
    if (typeof data.error === 'string' && data.error.trim() !== '') {
      return data.error;
    }
  } catch {
    // Non-JSON error body
  }
  return `Request failed with status ${res.status}.`;
}

function triggerBrowserDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function BackupPanel({ onDataChanged }: BackupPanelProps) {
  const [data, setData] = useState<BackupListResponseDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [creating, setCreating] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [downloadingName, setDownloadingName] = useState<string | null>(null);
  const [inspectingName, setInspectingName] = useState<string | null>(null);
  const [inspectingUpload, setInspectingUpload] = useState(false);
  const [deletingName, setDeletingName] = useState<string | null>(null);
  const [confirmDeleteName, setConfirmDeleteName] = useState<string | null>(null);

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [pendingRestore, setPendingRestore] = useState<PendingRestoreTarget | null>(null);
  const [confirmText, setConfirmText] = useState('');
  const [createSafetyBackup, setCreateSafetyBackup] = useState(true);
  const [keepCurrentSession, setKeepCurrentSession] = useState(true);
  const [restoring, setRestoring] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  const [feedback, setFeedback] = useState<{ kind: 'success' | 'error'; message: string } | null>(
    null,
  );
  const [lastRestoreResult, setLastRestoreResult] = useState<BackupRestoreResultDTO | null>(null);

  const [showResetModal, setShowResetModal] = useState(false);
  const [resetConfirmText, setResetConfirmText] = useState('');
  const [resetPassword, setResetPassword] = useState('');
  const [resetKeepAiProviders, setResetKeepAiProviders] = useState(true);
  const [resetKeepGradingScales, setResetKeepGradingScales] = useState(true);
  const [resetting, setResetting] = useState(false);
  const [resetModalError, setResetModalError] = useState<string | null>(null);
  const [lastResetResult, setLastResetResult] = useState<SystemResetResultDTO | null>(null);

  const loadBackups = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await apiRequest<BackupListResponseDTO>('/api/admin/backups');
      setData(res);
    } catch (err) {
      setLoadError(err instanceof ApiError ? err.message : 'Unable to load backup archives.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadBackups();
  }, [loadBackups]);

  const handleCreateBackup = async () => {
    setCreating(true);
    setFeedback(null);
    try {
      const res = await apiRequest<{
        archive: BackupArchiveDTO;
        backupStatus: BackupStatusDTO;
        tableCount: number;
        totalRowCount: number;
        storageFileCount: number;
      }>('/api/admin/backups', { method: 'POST' });
      setFeedback({
        kind: 'success',
        message: `Created ${res.archive.filename} (${formatFileSize(res.archive.sizeBytes)} · ${res.tableCount} tables, ${res.totalRowCount} rows, ${res.storageFileCount} files).`,
      });
      await loadBackups();
      onDataChanged?.();
    } catch (err) {
      setFeedback({
        kind: 'error',
        message: err instanceof ApiError ? err.message : 'Could not create backup.',
      });
    } finally {
      setCreating(false);
    }
  };

  const handleExportSnapshot = async () => {
    setExporting(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/admin/backups/export', {
        method: 'POST',
        credentials: 'same-origin',
      });
      if (!res.ok) {
        throw new Error(await parseErrorFromResponse(res));
      }
      const disposition = res.headers.get('content-disposition') ?? '';
      const match = /filename="([^"]+)"/.exec(disposition);
      const filename = match?.[1] ?? `fams_backup_export.tar.gz`;
      const blob = await res.blob();
      triggerBrowserDownload(blob, filename);
      setFeedback({
        kind: 'success',
        message: `Exported ${filename} (${formatFileSize(blob.size)}) directly to your device.`,
      });
    } catch (err) {
      setFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : 'Could not export snapshot.',
      });
    } finally {
      setExporting(false);
    }
  };

  const handleDownloadArchive = async (filename: string) => {
    setDownloadingName(filename);
    setFeedback(null);
    try {
      const res = await fetch(`/api/admin/backups/${encodeURIComponent(filename)}/download`, {
        method: 'GET',
        credentials: 'same-origin',
      });
      if (!res.ok) {
        throw new Error(await parseErrorFromResponse(res));
      }
      const blob = await res.blob();
      triggerBrowserDownload(blob, filename);
    } catch (err) {
      setFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : 'Could not download backup archive.',
      });
    } finally {
      setDownloadingName(null);
    }
  };

  const handleDeleteArchive = async (filename: string) => {
    setDeletingName(filename);
    setFeedback(null);
    try {
      await apiRequest(`/api/admin/backups/${encodeURIComponent(filename)}`, {
        method: 'DELETE',
      });
      setConfirmDeleteName(null);
      setFeedback({
        kind: 'success',
        message: `Deleted ${filename}.`,
      });
      await loadBackups();
      onDataChanged?.();
    } catch (err) {
      setFeedback({
        kind: 'error',
        message: err instanceof ApiError ? err.message : 'Could not delete backup archive.',
      });
    } finally {
      setDeletingName(null);
    }
  };

  const openRestoreModal = (target: PendingRestoreTarget) => {
    setPendingRestore(target);
    setConfirmText('');
    setCreateSafetyBackup(Boolean(data?.isWritable));
    setKeepCurrentSession(true);
    setModalError(null);
  };

  const handleInspectStored = async (filename: string) => {
    setInspectingName(filename);
    setFeedback(null);
    try {
      const res = await apiRequest<{ filename: string; inspection: BackupInspectResultDTO }>(
        `/api/admin/backups/${encodeURIComponent(filename)}/inspect`,
        { method: 'POST' },
      );
      openRestoreModal({
        source: 'stored',
        filename: res.filename,
        inspection: res.inspection,
      });
    } catch (err) {
      setFeedback({
        kind: 'error',
        message: err instanceof ApiError ? err.message : 'Could not inspect backup archive.',
      });
    } finally {
      setInspectingName(null);
    }
  };

  const handleInspectUpload = async () => {
    if (!selectedFile) return;
    setInspectingUpload(true);
    setFeedback(null);
    try {
      const formData = new FormData();
      formData.append('file', selectedFile);
      const res = await apiRequest<{ filename: string; inspection: BackupInspectResultDTO }>(
        '/api/admin/backups/inspect-upload',
        {
          method: 'POST',
          body: formData,
        },
      );
      openRestoreModal({
        source: 'upload',
        filename: res.filename,
        file: selectedFile,
        inspection: res.inspection,
      });
    } catch (err) {
      setFeedback({
        kind: 'error',
        message: err instanceof ApiError ? err.message : 'Could not inspect uploaded file.',
      });
    } finally {
      setInspectingUpload(false);
    }
  };

  const handleConfirmRestore = async () => {
    if (!pendingRestore || confirmText !== 'RESTORE') return;
    setRestoring(true);
    setModalError(null);
    try {
      let restoreResult: BackupRestoreResultDTO;
      if (pendingRestore.source === 'stored') {
        const res = await apiRequest<{
          result: BackupRestoreResultDTO;
          backupStatus: BackupStatusDTO;
        }>(`/api/admin/backups/${encodeURIComponent(pendingRestore.filename)}/restore`, {
          method: 'POST',
          body: JSON.stringify({
            confirmText: 'RESTORE',
            createSafetyBackup,
            keepCurrentSession,
          }),
        });
        restoreResult = res.result;
      } else {
        if (!pendingRestore.file) {
          setModalError('Selected upload file is missing. Please pick the file again.');
          setRestoring(false);
          return;
        }
        const formData = new FormData();
        formData.append('file', pendingRestore.file);
        formData.append('confirmText', 'RESTORE');
        formData.append('createSafetyBackup', String(createSafetyBackup));
        formData.append('keepCurrentSession', String(keepCurrentSession));
        const res = await apiRequest<{
          result: BackupRestoreResultDTO;
          backupStatus: BackupStatusDTO;
        }>('/api/admin/backups/restore-upload', {
          method: 'POST',
          body: formData,
        });
        restoreResult = res.result;
      }

      setPendingRestore(null);
      setSelectedFile(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      setLastRestoreResult(restoreResult);
      setFeedback({
        kind: 'success',
        message: `Restore complete: ${restoreResult.tablesRestored} tables (${restoreResult.rowsRestored} rows) and ${restoreResult.storageFilesRestored} stored files restored.`,
      });
      await loadBackups();
      onDataChanged?.();
    } catch (err) {
      setModalError(err instanceof ApiError ? err.message : 'Restore failed.');
    } finally {
      setRestoring(false);
    }
  };

  const openResetModal = () => {
    setResetConfirmText('');
    setResetPassword('');
    setResetModalError(null);
    setResetKeepAiProviders(true);
    setResetKeepGradingScales(true);
    setShowResetModal(true);
  };

  const handleConfirmReset = async () => {
    if (resetConfirmText !== 'RESET' || !resetPassword.trim() || !data?.isWritable) return;
    setResetting(true);
    setResetModalError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{
        result: SystemResetResultDTO;
        backupStatus?: BackupStatusDTO;
      }>('/api/admin/reset-system', {
        method: 'POST',
        body: JSON.stringify({
          confirmText: 'RESET',
          currentPassword: resetPassword,
          keepAiProviders: resetKeepAiProviders,
          keepGradingScales: resetKeepGradingScales,
        }),
      });
      setShowResetModal(false);
      setResetConfirmText('');
      setResetPassword('');
      setLastResetResult(res.result);
      setLastRestoreResult(null);
      setFeedback({
        kind: 'success',
        message: `System reset complete: cleared ${res.result.tablesCleared} tables and ${res.result.storageFilesRemoved} stored files while keeping ${res.result.preservedAdminCount} admin account(s).`,
      });
      await loadBackups();
      onDataChanged?.();
    } catch (err) {
      setResetModalError(err instanceof ApiError ? err.message : 'System reset failed.');
    } finally {
      setResetting(false);
    }
  };

  if (loading && !data) {
    return (
      <div className="space-y-4" aria-busy="true">
        <div className="h-32 animate-pulse rounded-2xl bg-slate-200/70 dark:bg-slate-800/70" />
        <div className="h-24 animate-pulse rounded-2xl bg-slate-200/70 dark:bg-slate-800/70" />
        <div className="h-56 animate-pulse rounded-2xl bg-slate-200/70 dark:bg-slate-800/70" />
      </div>
    );
  }

  if (loadError || !data) {
    return (
      <div className="rounded-2xl border border-red-200 bg-red-50 p-6 text-sm text-red-900 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-200">
        <p className="font-semibold">Unable to load backups</p>
        <p className="mt-1">{loadError ?? 'Unexpected error loading backup archives.'}</p>
        <button
          type="button"
          onClick={() => void loadBackups()}
          className="mt-4 min-h-[44px] rounded-xl bg-red-900 px-4 text-sm font-medium text-white hover:bg-red-800 dark:bg-red-200 dark:text-red-950 dark:hover:bg-red-100"
        >
          Retry
        </button>
      </div>
    );
  }

  const { backupStatus, archives, isWritable, retentionLimit, maxUploadBytes } = data;
  const totalStoredBytes = archives.reduce((acc, item) => acc + item.sizeBytes, 0);
  const busy =
    creating || exporting || restoring || resetting || inspectingUpload || inspectingName !== null;

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#0F2942]/10 text-[#0F2942] dark:bg-blue-500/15 dark:text-blue-400">
              <DatabaseBackup className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
                Backup &amp; Restore
              </h1>
              <p className="mt-1 max-w-2xl text-sm text-slate-600 dark:text-slate-400">
                Create full snapshots of PostgreSQL data, uploaded result PDFs, study notes, and
                Tool Centre packages. Compatible with daily scheduled archives.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void loadBackups()}
            disabled={loading || busy}
            className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            Refresh
          </button>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="rounded-xl bg-slate-50 p-4 dark:bg-slate-800/60">
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Last completed backup
            </p>
            <p className="mt-1 font-mono text-sm font-semibold text-slate-900 tabular-nums dark:text-slate-100">
              {backupStatus.lastSuccessAt ? formatTimestamp(backupStatus.lastSuccessAt) : 'None yet'}
            </p>
            <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
              {backupStatus.status === 'failed'
                ? 'Last attempt failed'
                : backupStatus.lastArchiveSizeBytes !== null
                  ? formatFileSize(backupStatus.lastArchiveSizeBytes)
                  : 'Waiting for first archive'}
            </p>
          </div>
          <div className="rounded-xl bg-slate-50 p-4 dark:bg-slate-800/60">
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Archives stored
            </p>
            <p className="mt-1 font-mono text-sm font-semibold text-slate-900 tabular-nums dark:text-slate-100">
              {archives.length} / {retentionLimit}
            </p>
            <p className="mt-0.5 font-mono text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
              {formatFileSize(totalStoredBytes)} total on disk
            </p>
          </div>
          <div className="rounded-xl bg-slate-50 p-4 dark:bg-slate-800/60">
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Backup folder access
            </p>
            <p className="mt-1 flex items-center gap-1.5 text-sm font-semibold text-slate-900 dark:text-slate-100">
              <HardDrive className="h-4 w-4 text-slate-500 dark:text-slate-400" aria-hidden="true" />
              {isWritable ? 'Read & write' : 'Read-only mount'}
            </p>
            <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
              {isWritable
                ? 'Ready for in-app backup & safety copies'
                : 'Use Export Snapshot or update compose mount'}
            </p>
          </div>
        </div>

        {!isWritable && (
          <div
            role="status"
            className="mt-4 flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50/80 px-4 py-3 text-xs leading-relaxed text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <p>
              The server backup folder (<code className="font-mono">/app/backups</code>) is
              currently mounted read-only. You can still download stored archives, export a fresh
              snapshot directly, and restore backups. To save backups inside the folder from this
              page, recreate the <code className="font-mono">app</code> container using the updated{' '}
              <code className="font-mono">docker-compose.yml</code>.
            </p>
          </div>
        )}

        <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3 text-xs leading-relaxed text-slate-600 dark:border-slate-800 dark:bg-slate-800/40 dark:text-slate-300">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-slate-500 dark:text-slate-400" aria-hidden="true" />
          <p>
            Backups include all database tables and uploaded files. Environment secrets (such as{' '}
            <code className="font-mono">POSTGRES_PASSWORD</code> and{' '}
            <code className="font-mono">AI_SECRET_KEY</code>) are not stored in backup archives.
            Keep your <code className="font-mono">.env</code> file backed up separately so saved AI
            provider keys remain readable after a restore.
          </p>
        </div>

        <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:flex-wrap">
          <button
            type="button"
            onClick={() => void handleCreateBackup()}
            disabled={!isWritable || busy}
            className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-[#0F2942] px-5 text-sm font-semibold text-white transition-colors hover:bg-[#173b5d] disabled:cursor-not-allowed disabled:opacity-50 dark:bg-blue-500 dark:text-slate-950 dark:hover:bg-blue-400"
          >
            {creating ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <DatabaseBackup className="h-4 w-4" aria-hidden="true" />
            )}
            {creating ? 'Creating backup...' : 'Create Backup Now'}
          </button>

          <button
            type="button"
            onClick={() => void handleExportSnapshot()}
            disabled={busy}
            className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-5 text-sm font-semibold text-slate-900 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800"
          >
            {exporting ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <Download className="h-4 w-4" aria-hidden="true" />
            )}
            {exporting ? 'Preparing download...' : 'Export Snapshot (.tar.gz)'}
          </button>
        </div>
      </section>

      {feedback && (
        <div
          role={feedback.kind === 'error' ? 'alert' : 'status'}
          className={`flex items-start justify-between gap-3 rounded-2xl border px-4 py-3 text-sm ${
            feedback.kind === 'success'
              ? 'border-emerald-200 bg-emerald-50/80 text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200'
              : 'border-red-200 bg-red-50/80 text-red-900 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200'
          }`}
        >
          <div className="flex items-start gap-2.5">
            {feedback.kind === 'success' ? (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            ) : (
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            )}
            <p>{feedback.message}</p>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            aria-label="Dismiss message"
            className="rounded-lg p-1 opacity-70 hover:opacity-100"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      )}

      {lastRestoreResult && (
        <section className="rounded-2xl border border-emerald-200 bg-white p-5 dark:border-emerald-900/60 dark:bg-slate-900">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-emerald-900 dark:text-emerald-300">
                Latest Restore Summary
              </h2>
              <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                {formatLabel(lastRestoreResult.format)} · {lastRestoreResult.tablesRestored} tables ·{' '}
                {lastRestoreResult.rowsRestored} rows · {lastRestoreResult.storageFilesRestored}{' '}
                files
                {lastRestoreResult.safetyBackupFilename
                  ? ` · Safety copy: ${lastRestoreResult.safetyBackupFilename}`
                  : ''}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setLastRestoreResult(null)}
              aria-label="Close restore summary"
              className="rounded-lg p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
          {lastRestoreResult.warnings.length > 0 && (
            <ul className="mt-3 list-disc space-y-1 pl-5 text-xs text-amber-800 dark:text-amber-300">
              {lastRestoreResult.warnings.map((w, idx) => (
                <li key={idx}>{w}</li>
              ))}
            </ul>
          )}
        </section>
      )}

      {lastResetResult && (
        <section className="rounded-2xl border border-amber-200 bg-white p-5 dark:border-amber-900/60 dark:bg-slate-900">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-amber-900 dark:text-amber-300">
                Latest System Reset Summary
              </h2>
              <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                {lastResetResult.tablesCleared} tables reset · {lastResetResult.storageFilesRemoved}{' '}
                stored files cleared · {lastResetResult.preservedAdminCount} admin account(s) kept
                {lastResetResult.safetyBackupFilename
                  ? ` · Safety copy: ${lastResetResult.safetyBackupFilename}`
                  : ''}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setLastResetResult(null)}
              aria-label="Close reset summary"
              className="rounded-lg p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </section>
      )}

      <section className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-start gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300">
            <Upload className="h-4 w-4" aria-hidden="true" />
          </div>
          <div>
            <h2 className="text-base font-semibold tracking-tight text-slate-900 dark:text-slate-100">
              Restore from Backup File
            </h2>
            <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
              Upload any FAMS <code className="font-mono">.tar.gz</code> archive (max{' '}
              {formatFileSize(maxUploadBytes)}). We inspect its contents before anything is changed.
            </p>
          </div>
        </div>

        <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center">
          <input
            ref={fileInputRef}
            type="file"
            accept=".tar.gz,.tgz,application/gzip"
            onChange={(e) => setSelectedFile(e.target.files?.[0] ?? null)}
            className="block w-full text-sm text-slate-700 file:mr-3 file:min-h-[40px] file:cursor-pointer file:rounded-xl file:border file:border-slate-300 file:bg-slate-50 file:px-4 file:text-xs file:font-semibold file:text-slate-800 hover:file:bg-slate-100 dark:text-slate-300 dark:file:border-slate-700 dark:file:bg-slate-800 dark:file:text-slate-100 dark:hover:file:bg-slate-700"
          />
          <button
            type="button"
            onClick={() => void handleInspectUpload()}
            disabled={!selectedFile || busy}
            className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-2 rounded-xl bg-[#0F2942] px-5 text-sm font-semibold text-white transition-colors hover:bg-[#173b5d] disabled:cursor-not-allowed disabled:opacity-50 dark:bg-blue-500 dark:text-slate-950 dark:hover:bg-blue-400"
          >
            {inspectingUpload ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <ArchiveRestore className="h-4 w-4" aria-hidden="true" />
            )}
            {inspectingUpload ? 'Inspecting...' : 'Inspect & Restore'}
          </button>
        </div>
        {selectedFile && (
          <p className="mt-2 font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
            Selected: {selectedFile.name} ({formatFileSize(selectedFile.size)})
          </p>
        )}
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-5 py-4 sm:px-6 dark:border-slate-800">
          <div>
            <h2 className="text-base font-semibold tracking-tight text-slate-900 dark:text-slate-100">
              Stored Backups
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Keeps the newest {retentionLimit} archives automatically.
            </p>
          </div>
        </div>

        {archives.length === 0 ? (
          <div className="px-5 py-10 text-center sm:px-6">
            <FileArchive className="mx-auto h-8 w-8 text-slate-300 dark:text-slate-600" aria-hidden="true" />
            <p className="mt-3 text-sm font-medium text-slate-700 dark:text-slate-300">
              No backup archives found yet
            </p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {isWritable
                ? 'Click "Create Backup Now" to save your first snapshot.'
                : 'Use "Export Snapshot" above to download a backup directly.'}
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">
            {archives.map((archive) => {
              const isDeleting = deletingName === archive.filename;
              const isDownloading = downloadingName === archive.filename;
              const isInspecting = inspectingName === archive.filename;
              const confirmingDelete = confirmDeleteName === archive.filename;

              return (
                <li
                  key={archive.filename}
                  className="flex flex-col gap-3 px-5 py-4 sm:px-6 lg:flex-row lg:items-center lg:justify-between"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate font-mono text-sm font-semibold text-slate-900 dark:text-slate-100">
                        {archive.filename}
                      </span>
                      <span
                        className={`rounded-md border px-2 py-0.5 text-[11px] font-medium ${sourceStyle(archive.source)}`}
                      >
                        {sourceLabel(archive.source)}
                      </span>
                      {archive.isLatest && (
                        <span className="rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/50 dark:text-emerald-200">
                          Latest
                        </span>
                      )}
                    </div>
                    <p className="mt-1 font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
                      {formatTimestamp(archive.createdAt)} · {formatFileSize(archive.sizeBytes)}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleDownloadArchive(archive.filename)}
                      disabled={isDownloading}
                      className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                    >
                      {isDownloading ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <Download className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      Download
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleInspectStored(archive.filename)}
                      disabled={busy}
                      className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl border border-[#0F2942]/20 bg-[#0F2942]/5 px-3 text-xs font-semibold text-[#0F2942] transition-colors hover:bg-[#0F2942]/10 disabled:opacity-50 dark:border-blue-500/30 dark:bg-blue-500/10 dark:text-blue-300 dark:hover:bg-blue-500/20"
                    >
                      {isInspecting ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <ArchiveRestore className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      Inspect &amp; Restore
                    </button>

                    {isWritable && !confirmingDelete && (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteName(archive.filename)}
                        disabled={isDeleting || busy}
                        aria-label={`Delete ${archive.filename}`}
                        className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl border border-red-200 bg-white px-3 text-xs font-semibold text-red-700 transition-colors hover:bg-red-50 disabled:opacity-50 dark:border-red-900/60 dark:bg-slate-900 dark:text-red-300 dark:hover:bg-red-950/40"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        Delete
                      </button>
                    )}

                    {isWritable && confirmingDelete && (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleDeleteArchive(archive.filename)}
                          disabled={isDeleting}
                          className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl bg-red-700 px-3 text-xs font-semibold text-white hover:bg-red-800 disabled:opacity-50 dark:bg-red-600 dark:hover:bg-red-500"
                        >
                          {isDeleting && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                          Confirm delete
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteName(null)}
                          disabled={isDeleting}
                          className="inline-flex min-h-[40px] items-center justify-center rounded-xl border border-slate-200 px-3 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                        >
                          Cancel
                        </button>
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="rounded-2xl border border-red-200 bg-white p-5 sm:p-6 dark:border-red-900/60 dark:bg-slate-900">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300">
              <RotateCcw className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
                Reset System Data (Clear All Test Data)
              </h2>
              <p className="mt-1 max-w-2xl text-sm text-slate-600 dark:text-slate-400">
                Wipes students, parents, courses, results, focus sessions, league scores, planner
                items, quizzes, wrapped reports, and uploaded files so you can start fresh while
                keeping administrator account(s) signed in.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={openResetModal}
            disabled={busy}
            className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-red-300 bg-red-700 px-5 text-sm font-semibold text-white transition-colors hover:bg-red-800 disabled:cursor-not-allowed disabled:opacity-50 dark:border-red-800 dark:bg-red-600 dark:hover:bg-red-500"
          >
            <RotateCcw className="h-4 w-4" aria-hidden="true" />
            Reset Database...
          </button>
        </div>
      </section>

      {pendingRestore && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/60 p-0 backdrop-blur-xs sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="restore-modal-title"
        >
          <div className="flex max-h-[92dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl border border-slate-200 bg-white shadow-xl sm:rounded-2xl dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-5 py-4 dark:border-slate-800">
              <div className="flex items-start gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300">
                  <ShieldAlert className="h-5 w-5" aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <h2
                    id="restore-modal-title"
                    className="text-base font-bold text-slate-900 dark:text-slate-100"
                  >
                    Confirm Backup Restore
                  </h2>
                  <p className="mt-0.5 truncate font-mono text-xs text-slate-500 dark:text-slate-400">
                    {pendingRestore.filename}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => !restoring && setPendingRestore(null)}
                disabled={restoring}
                aria-label="Close restore dialog"
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-800/60">
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">Format</p>
                  <p className="mt-0.5 text-xs font-semibold text-slate-900 dark:text-slate-100">
                    {pendingRestore.inspection.format === 'fams_json' ? 'FAMS Snapshot' : 'pg_dump SQL'}
                  </p>
                </div>
                <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-800/60">
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">Tables</p>
                  <p className="mt-0.5 font-mono text-sm font-semibold text-slate-900 tabular-nums dark:text-slate-100">
                    {pendingRestore.inspection.tableCount}
                  </p>
                </div>
                <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-800/60">
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">Total rows</p>
                  <p className="mt-0.5 font-mono text-sm font-semibold text-slate-900 tabular-nums dark:text-slate-100">
                    {pendingRestore.inspection.totalRowCount}
                  </p>
                </div>
                <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-800/60">
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">Stored files</p>
                  <p className="mt-0.5 font-mono text-sm font-semibold text-slate-900 tabular-nums dark:text-slate-100">
                    {pendingRestore.inspection.storageFileCount}
                    <span className="ml-1 text-[10px] font-normal text-slate-500 dark:text-slate-400">
                      ({formatFileSize(pendingRestore.inspection.storageTotalBytes)})
                    </span>
                  </p>
                </div>
              </div>

              {pendingRestore.inspection.createdAt && (
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  Archive created:{' '}
                  <span className="font-mono font-medium text-slate-900 tabular-nums dark:text-slate-200">
                    {formatTimestamp(pendingRestore.inspection.createdAt)}
                  </span>
                </p>
              )}

              {pendingRestore.inspection.warnings.length > 0 && (
                <div className="rounded-xl border border-amber-200 bg-amber-50/80 p-3 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
                  <p className="font-semibold">Notes</p>
                  <ul className="mt-1 list-disc space-y-0.5 pl-4">
                    {pendingRestore.inspection.warnings.map((w, idx) => (
                      <li key={idx}>{w}</li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="rounded-xl border border-slate-200 dark:border-slate-800">
                <div className="border-b border-slate-100 px-3 py-2 text-xs font-semibold text-slate-700 dark:border-slate-800 dark:text-slate-300">
                  Tables in this archive
                </div>
                <div className="max-h-40 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
                  {pendingRestore.inspection.tables.map((t) => (
                    <div
                      key={t.table}
                      className="flex items-center justify-between px-3 py-1.5 text-xs"
                    >
                      <span className="font-mono text-slate-700 dark:text-slate-300">{t.table}</span>
                      <span className="font-mono font-medium text-slate-900 tabular-nums dark:text-slate-100">
                        {t.rowCount} rows
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50/60 p-3.5 dark:border-slate-800 dark:bg-slate-800/40">
                <label className="flex cursor-pointer items-start gap-2.5 text-xs text-slate-800 dark:text-slate-200">
                  <input
                    type="checkbox"
                    checked={createSafetyBackup}
                    disabled={!isWritable || restoring}
                    onChange={(e) => setCreateSafetyBackup(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 text-[#0F2942]"
                  />
                  <span>
                    <span className="font-semibold">Create a safety backup before restoring</span>
                    <span className="block text-slate-500 dark:text-slate-400">
                      {isWritable
                        ? 'Saves current data first so you can roll back if needed.'
                        : 'Unavailable while /app/backups is mounted read-only.'}
                    </span>
                  </span>
                </label>

                <label className="flex cursor-pointer items-start gap-2.5 text-xs text-slate-800 dark:text-slate-200">
                  <input
                    type="checkbox"
                    checked={keepCurrentSession}
                    disabled={restoring}
                    onChange={(e) => setKeepCurrentSession(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 text-[#0F2942]"
                  />
                  <span>
                    <span className="font-semibold">Keep my current admin session signed in</span>
                    <span className="block text-slate-500 dark:text-slate-400">
                      Applies if your administrator account still exists and is active in the backup.
                    </span>
                  </span>
                </label>
              </div>

              <div className="rounded-xl border border-red-200 bg-red-50/70 p-3.5 dark:border-red-900/60 dark:bg-red-950/35">
                <p className="text-xs font-semibold text-red-900 dark:text-red-200">
                  Restoring replaces current database records and stored files.
                </p>
                <label className="mt-2 block text-xs text-red-800 dark:text-red-300">
                  Type <span className="font-mono font-bold">RESTORE</span> to confirm:
                  <input
                    type="text"
                    value={confirmText}
                    onChange={(e) => setConfirmText(e.target.value)}
                    disabled={restoring}
                    placeholder="RESTORE"
                    autoComplete="off"
                    className="mt-1.5 min-h-[44px] w-full rounded-xl border border-red-300 bg-white px-3 font-mono text-sm font-semibold text-slate-900 placeholder:text-slate-400 focus:border-red-600 focus:outline-none dark:border-red-800 dark:bg-slate-950 dark:text-slate-100"
                  />
                </label>
              </div>

              {modalError && (
                <p
                  role="alert"
                  className="rounded-xl border border-red-300 bg-red-100/70 px-3 py-2 text-xs font-medium text-red-900 dark:border-red-800 dark:bg-red-950/60 dark:text-red-200"
                >
                  {modalError}
                </p>
              )}
            </div>

            <div className="flex flex-col-reverse gap-2 border-t border-slate-100 px-5 py-4 sm:flex-row sm:justify-end dark:border-slate-800">
              <button
                type="button"
                onClick={() => setPendingRestore(null)}
                disabled={restoring}
                className="min-h-[44px] rounded-xl border border-slate-200 px-4 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmRestore()}
                disabled={confirmText !== 'RESTORE' || restoring}
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-red-700 px-5 text-sm font-semibold text-white transition-colors hover:bg-red-800 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-red-600 dark:hover:bg-red-500"
              >
                {restoring ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <ArchiveRestore className="h-4 w-4" aria-hidden="true" />
                )}
                {restoring ? 'Restoring data...' : 'Restore Now'}
              </button>
            </div>
          </div>
        </div>
      )}

      {showResetModal && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/60 p-0 backdrop-blur-xs sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="reset-modal-title"
        >
          <div className="flex max-h-[92dvh] w-full max-w-xl flex-col overflow-hidden rounded-t-2xl border border-slate-200 bg-white shadow-xl sm:rounded-2xl dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-5 py-4 dark:border-slate-800">
              <div className="flex items-start gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300">
                  <ShieldAlert className="h-5 w-5" aria-hidden="true" />
                </div>
                <div>
                  <h2
                    id="reset-modal-title"
                    className="text-base font-bold text-slate-900 dark:text-slate-100"
                  >
                    Reset System Database
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                    Removes all student, parent, academic, and activity data except administrator
                    accounts.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => !resetting && setShowResetModal(false)}
                disabled={resetting}
                aria-label="Close reset dialog"
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="rounded-xl border border-red-200 bg-red-50/70 p-3 text-xs dark:border-red-900/50 dark:bg-red-950/30">
                  <p className="font-semibold text-red-900 dark:text-red-200">Will be cleared</p>
                  <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-red-800 dark:text-red-300">
                    <li>Student &amp; parent user accounts</li>
                    <li>Academics, courses, results &amp; PDFs</li>
                    <li>Focus sessions, XP, league &amp; wrapped</li>
                    <li>Planner items, quizzes &amp; AI chats</li>
                    <li>Uploaded files &amp; Tool Centre packages</li>
                  </ul>
                </div>

                <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3 text-xs dark:border-emerald-900/50 dark:bg-emerald-950/30">
                  <p className="font-semibold text-emerald-900 dark:text-emerald-200">
                    Will be preserved
                  </p>
                  <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-emerald-800 dark:text-emerald-300">
                    <li>All administrator account(s)</li>
                    <li>Your active administrator session</li>
                    <li>Default app &amp; league goal settings</li>
                    <li>Optional: AI providers &amp; grading scales</li>
                    <li>Existing backup archives in storage</li>
                  </ul>
                </div>
              </div>

              <div className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50/60 p-3.5 dark:border-slate-800 dark:bg-slate-800/40">
                <div className="rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2 text-xs text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
                  <p className="font-semibold">Mandatory safety backup</p>
                  <p className="mt-0.5 text-amber-800 dark:text-amber-300">
                    {isWritable
                      ? 'A full safety snapshot is always created before any table or file is cleared. If the safety backup fails, the reset aborts.'
                      : 'Unavailable while /app/backups is read-only. System reset is blocked until backups are writable.'}
                  </p>
                </div>

                <label className="flex cursor-pointer items-start gap-2.5 text-xs text-slate-800 dark:text-slate-200">
                  <input
                    type="checkbox"
                    checked={resetKeepAiProviders}
                    disabled={resetting}
                    onChange={(e) => setResetKeepAiProviders(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 text-[#0F2942]"
                  />
                  <span>
                    <span className="font-semibold">Keep configured AI providers &amp; API keys</span>
                    <span className="block text-slate-500 dark:text-slate-400">
                      Preserves saved provider credentials and daily message limits.
                    </span>
                  </span>
                </label>

                <label className="flex cursor-pointer items-start gap-2.5 text-xs text-slate-800 dark:text-slate-200">
                  <input
                    type="checkbox"
                    checked={resetKeepGradingScales}
                    disabled={resetting}
                    onChange={(e) => setResetKeepGradingScales(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 text-[#0F2942]"
                  />
                  <span>
                    <span className="font-semibold">Keep custom grading scales</span>
                    <span className="block text-slate-500 dark:text-slate-400">
                      Otherwise only default grading scales are restored.
                    </span>
                  </span>
                </label>
              </div>

              <div className="space-y-3 rounded-xl border border-red-200 bg-red-50/70 p-3.5 dark:border-red-900/60 dark:bg-red-950/35">
                <p className="text-xs font-semibold text-red-900 dark:text-red-200">
                  This clears all non-admin records and uploaded files immediately.
                </p>
                <label className="block text-xs text-red-800 dark:text-red-300">
                  Enter your current administrator password:
                  <input
                    type="password"
                    value={resetPassword}
                    onChange={(e) => setResetPassword(e.target.value)}
                    disabled={resetting || !isWritable}
                    placeholder="Current admin password"
                    autoComplete="current-password"
                    className="mt-1.5 min-h-[44px] w-full rounded-xl border border-red-300 bg-white px-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-red-600 focus:outline-none dark:border-red-800 dark:bg-slate-950 dark:text-slate-100"
                  />
                </label>
                <label className="block text-xs text-red-800 dark:text-red-300">
                  Type <span className="font-mono font-bold">RESET</span> to confirm:
                  <input
                    type="text"
                    value={resetConfirmText}
                    onChange={(e) => setResetConfirmText(e.target.value)}
                    disabled={resetting || !isWritable}
                    placeholder="RESET"
                    autoComplete="off"
                    className="mt-1.5 min-h-[44px] w-full rounded-xl border border-red-300 bg-white px-3 font-mono text-sm font-semibold text-slate-900 placeholder:text-slate-400 focus:border-red-600 focus:outline-none dark:border-red-800 dark:bg-slate-950 dark:text-slate-100"
                  />
                </label>
              </div>

              {resetModalError && (
                <p
                  role="alert"
                  className="rounded-xl border border-red-300 bg-red-100/70 px-3 py-2 text-xs font-medium text-red-900 dark:border-red-800 dark:bg-red-950/60 dark:text-red-200"
                >
                  {resetModalError}
                </p>
              )}
            </div>

            <div className="flex flex-col-reverse gap-2 border-t border-slate-100 px-5 py-4 sm:flex-row sm:justify-end dark:border-slate-800">
              <button
                type="button"
                onClick={() => setShowResetModal(false)}
                disabled={resetting}
                className="min-h-[44px] rounded-xl border border-slate-200 px-4 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmReset()}
                disabled={!isWritable || !resetPassword.trim() || resetConfirmText !== 'RESET' || resetting}
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-red-700 px-5 text-sm font-semibold text-white transition-colors hover:bg-red-800 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-red-600 dark:hover:bg-red-500"
              >
                {resetting ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <RotateCcw className="h-4 w-4" aria-hidden="true" />
                )}
                {resetting ? 'Resetting database...' : 'Reset Database Now'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
