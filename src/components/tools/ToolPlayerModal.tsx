import {
  AlertCircle,
  Check,
  Maximize2,
  Minimize2,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, apiRequest } from '../../lib/api';
import { resolveApiUrl } from '../../lib/platform';
import type { ToolLaunchResponse, ToolSummaryDTO } from '../../types';

const MAX_KEYS = 100;
const MAX_KEY_LEN = 200;
const MAX_VALUE_BYTES = 64 * 1024;
const MAX_TOTAL_BYTES = 512 * 1024;

const encoder = new TextEncoder();
function utf8Bytes(str: string): number {
  return encoder.encode(str).length;
}

interface StorageMessage {
  source: 'fams-tool-storage';
  bridgeId: string;
  action: 'set' | 'remove' | 'clear';
  key?: unknown;
  value?: unknown;
}

interface ToolPlayerModalProps {
  tool: ToolSummaryDTO;
  launch: ToolLaunchResponse;
  onClose: () => void;
  onRefreshLaunch: () => Promise<void>;
  onSaved?: (byteSize: number) => void;
}

export function ToolPlayerModal({
  tool,
  launch,
  onClose,
  onRefreshLaunch,
  onSaved,
}: ToolPlayerModalProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  const [isFullscreen, setIsFullscreen] = useState(false);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [linkExpired, setLinkExpired] = useState(false);

  // Mirror of student's saved tool key-value store, hydrated before applying queued mutations
  const storeRef = useRef<Record<string, string>>({});
  const hydratedRef = useRef(false);
  const dirtyRef = useRef(false);
  const pendingOpsRef = useRef<Array<{ action: 'set' | 'remove' | 'clear'; key?: string; value?: string }>>([]);
  const saveTimerRef = useRef<number | null>(null);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);

  const flushSave = useCallback(async () => {
    if (!launch.canPersist || !hydratedRef.current || !dirtyRef.current) return;
    if (inFlightRef.current) return;

    inFlightRef.current = true;
    dirtyRef.current = false;
    const snapshot = { ...storeRef.current };
    if (mountedRef.current) {
      setSaveState('saving');
      setSaveError(null);
    }

    try {
      const res = await apiRequest<{ ok: boolean; byteSize: number }>(`/api/tools/${tool.id}/storage`, {
        method: 'PUT',
        body: JSON.stringify({ data: snapshot }),
      });
      if (mountedRef.current) {
        setSaveState('saved');
        onSaved?.(res.byteSize);
      }
    } catch (err) {
      dirtyRef.current = true;
      if (mountedRef.current) {
        setSaveState('error');
        setSaveError(err instanceof ApiError ? err.message : 'Unable to save tool progress.');
      }
    } finally {
      inFlightRef.current = false;
      if (dirtyRef.current && mountedRef.current) {
        if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = window.setTimeout(() => {
          void flushSave();
        }, 600);
      }
    }
  }, [launch.canPersist, onSaved, tool.id]);

  const scheduleSave = useCallback(() => {
    if (!launch.canPersist) return;
    dirtyRef.current = true;
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
    }
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      void flushSave();
    }, 400);
  }, [flushSave, launch.canPersist]);

  const applyOp = useCallback(
    (op: { action: 'set' | 'remove' | 'clear'; key?: string; value?: string }) => {
      const store = storeRef.current;
      if (op.action === 'clear') {
        storeRef.current = {};
        scheduleSave();
        return;
      }
      if (!op.key || op.key.length > MAX_KEY_LEN) return;
      if (op.action === 'remove') {
        if (Object.prototype.hasOwnProperty.call(store, op.key)) {
          delete store[op.key];
          scheduleSave();
        }
        return;
      }
      if (op.action === 'set' && typeof op.value === 'string') {
        if (utf8Bytes(op.value) > MAX_VALUE_BYTES) {
          setSaveState('error');
          setSaveError('A value exceeded the 64 KB per-key limit and was not saved.');
          return;
        }
        const exists = Object.prototype.hasOwnProperty.call(store, op.key);
        if (!exists && Object.keys(store).length >= MAX_KEYS) {
          setSaveState('error');
          setSaveError(`Maximum ${MAX_KEYS} saved keys reached for this tool.`);
          return;
        }
        const prev = store[op.key];
        store[op.key] = op.value;
        if (utf8Bytes(JSON.stringify(store)) > MAX_TOTAL_BYTES) {
          if (exists) {
            store[op.key] = prev;
          } else {
            delete store[op.key];
          }
          setSaveState('error');
          setSaveError('Tool saved work exceeded the 512 KB storage limit.');
          return;
        }
        scheduleSave();
      }
    },
    [scheduleSave],
  );

  useEffect(() => {
    mountedRef.current = true;
    hydratedRef.current = false;
    pendingOpsRef.current = [];
    dirtyRef.current = false;

    if (!launch.canPersist) {
      hydratedRef.current = true;
      return () => {
        mountedRef.current = false;
      };
    }

    let cancelled = false;
    void (async () => {
      try {
        const res = await apiRequest<{ data: Record<string, string> }>(`/api/tools/${tool.id}/storage`);
        if (cancelled) return;
        const clean: Record<string, string> = {};
        if (res.data && typeof res.data === 'object') {
          for (const [k, v] of Object.entries(res.data)) {
            if (typeof v === 'string') clean[k] = v;
          }
        }
        storeRef.current = clean;
      } catch {
        if (cancelled) return;
        // Start from empty mirror if initial read fails; save error banner will surface if PUT also fails
        storeRef.current = {};
      } finally {
        if (!cancelled) {
          hydratedRef.current = true;
          const queued = pendingOpsRef.current.splice(0);
          for (const op of queued) {
            applyOp(op);
          }
        }
      }
    })();

    return () => {
      cancelled = true;
      mountedRef.current = false;
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
    };
  }, [applyOp, launch.canPersist, tool.id]);

  // Listen to strictly validated postMessage events from our sandboxed iframe
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const iframeWindow = iframeRef.current?.contentWindow;
      if (!iframeWindow || event.source !== iframeWindow) return;

      const data = event.data as Partial<StorageMessage> | null;
      if (!data || typeof data !== 'object') return;
      if (data.source !== 'fams-tool-storage') return;
      if (data.bridgeId !== launch.bridgeId) return;
      if (!launch.canPersist) return;

      if (data.action === 'clear') {
        const op = { action: 'clear' as const };
        if (hydratedRef.current) applyOp(op);
        else pendingOpsRef.current.push(op);
      } else if (data.action === 'remove' && typeof data.key === 'string') {
        const op = { action: 'remove' as const, key: data.key };
        if (hydratedRef.current) applyOp(op);
        else pendingOpsRef.current.push(op);
      } else if (
        data.action === 'set' &&
        typeof data.key === 'string' &&
        typeof data.value === 'string'
      ) {
        const op = { action: 'set' as const, key: data.key, value: data.value };
        if (hydratedRef.current) applyOp(op);
        else pendingOpsRef.current.push(op);
      }
    };

    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [applyOp, launch.bridgeId, launch.canPersist]);

  // Track signed URL expiration so user can refresh cleanly
  useEffect(() => {
    setLinkExpired(false);
    const expiresMs = new Date(launch.expiresAt).getTime();
    const delay = expiresMs - Date.now();
    if (!Number.isFinite(delay) || delay <= 0) {
      setLinkExpired(true);
      return;
    }
    const timer = window.setTimeout(() => {
      setLinkExpired(true);
    }, Math.min(delay, 2_147_000_000));
    return () => window.clearTimeout(timer);
  }, [launch.expiresAt]);

  // Sync browser Fullscreen API state if supported
  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Prevent background scroll while tool player is open
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  const handleToggleFullscreen = async () => {
    const el = containerRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      try {
        await document.exitFullscreen();
      } catch {
        setIsFullscreen(false);
      }
      return;
    }
    if (typeof el.requestFullscreen === 'function') {
      try {
        await el.requestFullscreen();
        return;
      } catch {
        // Fallback to expanded CSS modal mode on browsers that disallow programmatic fullscreen (e.g. iOS Safari)
      }
    }
    setIsFullscreen((prev) => !prev);
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await flushSave();
      await onRefreshLaunch();
    } finally {
      if (mountedRef.current) setRefreshing(false);
    }
  };

  const handleClose = async () => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (document.fullscreenElement) {
      try {
        await document.exitFullscreen();
      } catch {
        // ignore
      }
    }
    await flushSave();
    onClose();
  };

  return (
    <div
      ref={containerRef}
      role="dialog"
      aria-modal="true"
      aria-label={`Running tool: ${tool.name}`}
      className="fixed inset-0 z-50 flex flex-col bg-slate-950"
    >
      {/* Compact Sandboxed Toolbar */}
      <div className="flex min-h-[52px] shrink-0 items-center justify-between gap-2 border-b border-slate-800 bg-slate-900 px-3 py-1.5 text-slate-100 sm:px-4">
        <div className="flex min-w-0 items-center gap-2.5">
          <ShieldCheck
            className="h-4 w-4 shrink-0 text-emerald-400"
            aria-hidden="true"
          />
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold text-white">{tool.name}</h2>
            <p className="truncate text-[11px] text-slate-400">
              v{launch.versionNumber} · Offline sandbox
              {!launch.canPersist ? ' · Read-only preview' : ''}
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
          {launch.canPersist && saveState === 'saving' && (
            <span className="hidden text-xs text-slate-300 sm:inline">Saving...</span>
          )}
          {launch.canPersist && saveState === 'saved' && (
            <span className="hidden items-center gap-1 text-xs text-emerald-400 sm:inline-flex">
              <Check className="h-3.5 w-3.5" aria-hidden="true" />
              Saved
            </span>
          )}
          {launch.canPersist && saveState === 'error' && (
            <span
              title={saveError ?? 'Save failed'}
              className="hidden items-center gap-1 text-xs text-rose-400 sm:inline-flex"
            >
              <AlertCircle className="h-3.5 w-3.5" aria-hidden="true" />
              Save error
            </span>
          )}

          <button
            type="button"
            onClick={() => void handleRefresh()}
            disabled={refreshing}
            title="Reload tool with a fresh link"
            className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-700 bg-slate-800 text-slate-200 transition-colors hover:bg-slate-700 disabled:opacity-50"
            aria-label="Reload tool"
          >
            <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={() => void handleToggleFullscreen()}
            title={isFullscreen ? 'Exit full screen' : 'Full screen'}
            className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-700 bg-slate-800 text-slate-200 transition-colors hover:bg-slate-700"
            aria-label={isFullscreen ? 'Exit full screen' : 'Full screen'}
          >
            {isFullscreen ? (
              <Minimize2 className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Maximize2 className="h-4 w-4" aria-hidden="true" />
            )}
          </button>

          <button
            type="button"
            onClick={() => void handleClose()}
            className="flex h-9 items-center gap-1.5 rounded-lg bg-slate-100 px-3 text-xs font-semibold text-slate-900 transition-colors hover:bg-white"
            aria-label="Close tool"
          >
            <X className="h-4 w-4" aria-hidden="true" />
            <span className="hidden sm:inline">Close</span>
          </button>
        </div>
      </div>

      {saveState === 'error' && saveError && (
        <div
          role="alert"
          className="flex shrink-0 items-center gap-2 border-b border-rose-900/60 bg-rose-950/90 px-4 py-2 text-xs text-rose-200"
        >
          <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="flex-1">{saveError}</span>
        </div>
      )}

      {linkExpired && (
        <div
          role="alert"
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-amber-900/60 bg-amber-950/90 px-4 py-2 text-xs text-amber-200"
        >
          <span>This tool&apos;s temporary link has expired. Refresh to continue loading assets safely.</span>
          <button
            type="button"
            onClick={() => void handleRefresh()}
            disabled={refreshing}
            className="rounded-md bg-amber-200 px-2.5 py-1 text-xs font-semibold text-amber-950 hover:bg-amber-100 disabled:opacity-50"
          >
            Refresh link
          </button>
        </div>
      )}

      {/* Strictly sandboxed iframe: allow-scripts, allow-downloads, and allow-modals only — never allow-same-origin */}
      <div className="relative flex-1 bg-white">
        {(() => {
          const resolvedLaunchUrl = resolveApiUrl(launch.launchUrl);
          return (
            <iframe
              key={resolvedLaunchUrl}
              ref={iframeRef}
              title={tool.name}
              src={resolvedLaunchUrl}
              sandbox="allow-scripts allow-downloads allow-modals"
              referrerPolicy="no-referrer"
              allow=""
              className="h-full w-full border-0 bg-white"
            />
          );
        })()}
      </div>
    </div>
  );
}
