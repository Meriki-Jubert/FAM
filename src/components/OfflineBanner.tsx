import { AlertCircle, RefreshCw, Trash2, WifiOff, X } from 'lucide-react';
import { useState } from 'react';
import { formatTimestamp } from '../lib/format';
import {
  discardOfflineAction,
  retryOfflineAction,
  syncPendingOfflineActions,
  useOfflineSyncState,
} from '../lib/offlineSync';

export function OfflineBanner() {
  const { online, syncing, pendingCount, failedCount, queueItems, syncError } =
    useOfflineSyncState();
  const [drawerOpen, setDrawerOpen] = useState(false);

  const shouldShow = !online || syncing || pendingCount > 0;
  if (!shouldShow) return null;

  const summaryParts: string[] = [];
  if (!online) {
    summaryParts.push('Offline');
    summaryParts.push('Viewing saved data');
  } else if (syncing) {
    summaryParts.push(`Syncing ${pendingCount} ${pendingCount === 1 ? 'change' : 'changes'}`);
  } else if (failedCount > 0) {
    summaryParts.push(`${failedCount} ${failedCount === 1 ? 'change needs' : 'changes need'} attention`);
  }
  if (pendingCount > 0 && !syncing) {
    summaryParts.push(`${pendingCount} pending ${pendingCount === 1 ? 'change' : 'changes'}`);
  }

  return (
    <>
      <div
        role="status"
        className={`border-b px-4 py-2 text-xs font-medium ${
          !online || failedCount > 0
            ? 'border-amber-200 bg-amber-50 text-amber-950 dark:border-amber-900/60 dark:bg-amber-950/60 dark:text-amber-200'
            : 'border-slate-200 bg-slate-100 text-slate-800 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200'
        }`}
      >
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-center gap-x-3 gap-y-1.5">
          <div className="flex items-center gap-2">
            {!online ? (
              <WifiOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            ) : failedCount > 0 ? (
              <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <RefreshCw
                className={`h-3.5 w-3.5 shrink-0 ${syncing ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
            )}
            <span>{summaryParts.join(' · ')}</span>
          </div>

          {pendingCount > 0 && (
            <div className="flex items-center gap-2">
              {online && (
                <button
                  type="button"
                  disabled={syncing}
                  onClick={() => void syncPendingOfflineActions()}
                  className="font-semibold underline underline-offset-2 hover:opacity-80 disabled:opacity-50"
                >
                  Sync now
                </button>
              )}
              <button
                type="button"
                onClick={() => setDrawerOpen(true)}
                className="font-semibold underline underline-offset-2 hover:opacity-80"
              >
                Queue ({pendingCount})
              </button>
            </div>
          )}
        </div>
      </div>

      {drawerOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/60 p-4 backdrop-blur-xs sm:items-center"
          role="dialog"
          aria-modal="true"
          aria-labelledby="offline-queue-title"
        >
          <div className="max-h-[80dvh] w-full max-w-lg overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-center justify-between gap-4 border-b border-slate-200 px-5 py-4 dark:border-slate-800">
              <div>
                <h2
                  id="offline-queue-title"
                  className="text-base font-semibold text-slate-900 dark:text-slate-100"
                >
                  Pending Offline Changes
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {online
                    ? 'Connected · Ready to sync queued Focus and Planner actions.'
                    : 'Offline · Changes stay saved on this device until you reconnect.'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                aria-label="Close sync queue"
                className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            <div className="max-h-[55dvh] space-y-2 overflow-y-auto p-5">
              {syncError && (
                <p className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
                  {syncError}
                </p>
              )}

              {queueItems.length === 0 ? (
                <p className="py-6 text-center text-sm text-slate-500 dark:text-slate-400">
                  All changes are synced.
                </p>
              ) : (
                queueItems.map((item) => (
                  <div
                    key={item.id}
                    className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-950/60"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-slate-900 dark:text-slate-100">
                          {item.label}
                        </p>
                        <p className="mt-0.5 font-mono text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                          {formatTimestamp(item.createdAt)} ·{' '}
                          {item.status === 'conflict'
                            ? 'Conflict'
                            : item.status === 'failed'
                              ? 'Failed'
                              : item.status === 'syncing'
                                ? 'Syncing'
                                : 'Waiting'}
                        </p>
                        {item.lastError && (
                          <p className="mt-1 text-xs text-red-700 dark:text-red-300">
                            {item.lastError}
                          </p>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        {(item.status === 'failed' || item.status === 'conflict') && online && (
                          <button
                            type="button"
                            onClick={() => void retryOfflineAction(item.id)}
                            aria-label={`Retry ${item.label}`}
                            className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                          >
                            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void discardOfflineAction(item.id)}
                          aria-label={`Discard ${item.label}`}
                          className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg border border-red-200 bg-white text-red-700 hover:bg-red-50 dark:border-red-900/60 dark:bg-slate-900 dark:text-red-300 dark:hover:bg-red-950/40"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-200 px-5 py-3 dark:border-slate-800">
              {online && pendingCount > 0 && (
                <button
                  type="button"
                  disabled={syncing}
                  onClick={() => void syncPendingOfflineActions()}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#0F2942] px-4 text-sm font-medium text-white hover:bg-[#173a5d] disabled:opacity-60 dark:bg-blue-500 dark:text-slate-950 dark:hover:bg-blue-400"
                >
                  <RefreshCw className={`h-4 w-4 ${syncing ? 'animate-spin' : ''}`} aria-hidden="true" />
                  Sync now
                </button>
              )}
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                className="min-h-[44px] rounded-xl border border-slate-300 bg-white px-4 text-sm font-medium text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
