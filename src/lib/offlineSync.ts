import { useSyncExternalStore } from 'react';
import { ApiError, apiRequest } from './api';
import {
  clearUserOfflineData,
  enqueueOfflineMutation,
  getCachedEntry,
  listOfflineMutations,
  removeOfflineMutation,
  setCachedEntry,
  updateOfflineMutation,
  type OfflineMutationItem,
  type OfflineMutationKind,
} from './offlineStore';
import { isNativePlatform } from './platform';
import { getActiveViewYear } from './yearContext';

export interface OfflineSyncSnapshot {
  online: boolean;
  syncing: boolean;
  pendingCount: number;
  failedCount: number;
  lastSyncedAt: string | null;
  syncError: string | null;
  queueItems: OfflineMutationItem[];
}

export type OfflineReplayExecutor = (
  item: OfflineMutationItem,
  sessionIdMap: Map<string, string>,
) => Promise<void>;

let activeUserId: string | null = null;
let snapshot: OfflineSyncSnapshot = {
  online: typeof navigator !== 'undefined' ? navigator.onLine : true,
  syncing: false,
  pendingCount: 0,
  failedCount: 0,
  lastSyncedAt: null,
  syncError: null,
  queueItems: [],
};

const listeners = new Set<() => void>();
const syncCompletedListeners = new Set<() => void>();
let syncInFlight: Promise<void> | null = null;
let listenersInitialized = false;
const localToServerSessionIds = new Map<string, string>();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function updateSnapshot(patch: Partial<OfflineSyncSnapshot>): void {
  snapshot = { ...snapshot, ...patch };
  emit();
}

export function getOfflineSyncSnapshot(): OfflineSyncSnapshot {
  return snapshot;
}

export function subscribeOfflineSync(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function onOfflineSyncCompleted(listener: () => void): () => void {
  syncCompletedListeners.add(listener);
  return () => syncCompletedListeners.delete(listener);
}

export function useOfflineSyncState(): OfflineSyncSnapshot {
  return useSyncExternalStore(
    subscribeOfflineSync,
    getOfflineSyncSnapshot,
    getOfflineSyncSnapshot,
  );
}

export function isNetworkOrOfflineError(err: unknown): boolean {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return true;
  if (err instanceof ApiError && err.status === 0 && err.code === 'NETWORK_ERROR') return true;
  return false;
}

export function generateClientOpId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `op-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export async function refreshOfflineQueueSnapshot(): Promise<void> {
  if (!activeUserId) {
    updateSnapshot({ pendingCount: 0, failedCount: 0, queueItems: [], syncError: null });
    return;
  }
  const items = await listOfflineMutations(activeUserId);
  const failedCount = items.filter((i) => i.status === 'failed' || i.status === 'conflict').length;
  updateSnapshot({
    pendingCount: items.length,
    failedCount,
    queueItems: items,
  });
}

export function setOfflineActiveUser(userId: string | null): void {
  activeUserId = userId;
  if (!userId) {
    localToServerSessionIds.clear();
  }
  void refreshOfflineQueueSnapshot();
}

export async function wipeUserOfflineData(userId: string): Promise<void> {
  await clearUserOfflineData(userId);
  localToServerSessionIds.clear();
  if (activeUserId === userId) {
    updateSnapshot({
      pendingCount: 0,
      failedCount: 0,
      queueItems: [],
      syncError: null,
    });
  }
}

export async function queueOfflineAction(params: {
  userId: string;
  kind: OfflineMutationKind;
  label: string;
  payload: Record<string, unknown>;
  clientOpId?: string;
}): Promise<OfflineMutationItem> {
  const opId = params.clientOpId ?? generateClientOpId();
  const item: OfflineMutationItem = {
    id: opId,
    clientOpId: opId,
    userId: params.userId,
    kind: params.kind,
    label: params.label,
    payload: params.payload,
    createdAt: new Date().toISOString(),
    attempts: 0,
    status: 'pending',
    lastError: null,
  };
  await enqueueOfflineMutation(item);
  await refreshOfflineQueueSnapshot();
  return item;
}

export async function discardOfflineAction(id: string): Promise<void> {
  await removeOfflineMutation(id);
  await refreshOfflineQueueSnapshot();
}

export async function retryOfflineAction(id: string): Promise<void> {
  await updateOfflineMutation(id, { status: 'pending', lastError: null });
  await refreshOfflineQueueSnapshot();
  await syncPendingOfflineActions();
}

export async function defaultReplayExecutor(
  item: OfflineMutationItem,
  sessionIdMap: Map<string, string>,
): Promise<void> {
  const resolveSessionId = (raw: unknown): string => {
    const id = typeof raw === 'string' ? raw : '';
    return sessionIdMap.get(id) ?? id;
  };

  switch (item.kind) {
    case 'focus_start': {
      const localId = typeof item.payload.localSessionId === 'string' ? item.payload.localSessionId : null;
      const res = await apiRequest<{ session: { id: string } }>('/api/focus/sessions/start', {
        method: 'POST',
        body: JSON.stringify({
          courseCode: item.payload.courseCode,
          courseName: item.payload.courseName,
          creditValue: item.payload.creditValue ?? 0,
          source: item.payload.source ?? 'result',
        }),
      });
      if (localId && res.session?.id) {
        sessionIdMap.set(localId, res.session.id);
      }
      return;
    }
    case 'focus_pause': {
      const targetId = resolveSessionId(item.payload.sessionId);
      if (!targetId || targetId.startsWith('offline-')) {
        throw new ApiError(
          'Offline focus session was never started on the server.',
          409,
          'OFFLINE_SESSION_MISSING',
        );
      }
      await apiRequest(`/api/focus/sessions/${encodeURIComponent(targetId)}/pause`, {
        method: 'POST',
      });
      return;
    }
    case 'focus_resume': {
      const targetId = resolveSessionId(item.payload.sessionId);
      if (!targetId || targetId.startsWith('offline-')) {
        throw new ApiError(
          'Offline focus session was never started on the server.',
          409,
          'OFFLINE_SESSION_MISSING',
        );
      }
      await apiRequest(`/api/focus/sessions/${encodeURIComponent(targetId)}/resume`, {
        method: 'POST',
      });
      return;
    }
    case 'focus_checkin': {
      const targetId = resolveSessionId(item.payload.sessionId);
      if (!targetId || targetId.startsWith('offline-')) return;
      await apiRequest(`/api/focus/sessions/${encodeURIComponent(targetId)}/checkin`, {
        method: 'POST',
      });
      return;
    }
    case 'focus_stop': {
      const targetId = resolveSessionId(item.payload.sessionId);
      if (!targetId || targetId.startsWith('offline-')) {
        throw new ApiError(
          'Offline focus session was never started on the server.',
          409,
          'OFFLINE_SESSION_MISSING',
        );
      }
      await apiRequest(`/api/focus/sessions/${encodeURIComponent(targetId)}/stop`, {
        method: 'POST',
      });
      return;
    }
    case 'planner_checkin': {
      await apiRequest('/api/planner/checkin', {
        method: 'PUT',
        body: JSON.stringify({
          dayType: item.payload.dayType,
          isSchoolDay: Boolean(item.payload.isSchoolDay),
          returnTime: item.payload.returnTime ?? null,
          energy: item.payload.energy,
          heavyDay: Boolean(item.payload.heavyDay),
        }),
      });
      return;
    }
    case 'planner_item_action': {
      const itemId = typeof item.payload.itemId === 'string' ? item.payload.itemId : '';
      const action = typeof item.payload.action === 'string' ? item.payload.action : '';
      if (!itemId || !['accept', 'postpone', 'dismiss'].includes(action)) return;
      await apiRequest(`/api/planner/items/${encodeURIComponent(itemId)}/${action}`, {
        method: 'POST',
        body: '{}',
      });
      return;
    }
    case 'planner_item_time': {
      const itemId = typeof item.payload.itemId === 'string' ? item.payload.itemId : '';
      if (!itemId) return;
      await apiRequest(`/api/planner/items/${encodeURIComponent(itemId)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          startTime: item.payload.startTime,
          endTime: item.payload.endTime,
        }),
      });
      return;
    }
  }
}

export async function syncPendingOfflineActions(
  executor: OfflineReplayExecutor = defaultReplayExecutor,
): Promise<void> {
  if (!activeUserId) return;
  if (syncInFlight) return syncInFlight;

  syncInFlight = (async () => {
    const userId = activeUserId;
    if (!userId) return;

    const items = await listOfflineMutations(userId);
    const pending = items.filter((i) => i.status === 'pending' || i.status === 'syncing');
    if (pending.length === 0) {
      updateSnapshot({ syncing: false, syncError: null });
      return;
    }

    updateSnapshot({ syncing: true, syncError: null });
    let syncedAny = false;
    let firstError: string | null = null;

    for (const item of pending) {
      await updateOfflineMutation(item.id, { status: 'syncing', attempts: item.attempts + 1 });
      try {
        await executor(item, localToServerSessionIds);
        await removeOfflineMutation(item.id);
        syncedAny = true;
      } catch (err) {
        if (err instanceof ApiError && err.status === 0 && err.code === 'NETWORK_ERROR') {
          await updateOfflineMutation(item.id, {
            status: 'pending',
            lastError: 'Waiting for connection to the FAMS server.',
          });
          firstError = 'Server unreachable. Pending changes will sync when back online.';
          updateSnapshot({ online: false });
          break;
        }
        const isConflict = err instanceof ApiError && (err.status === 404 || err.status === 409);
        const message =
          err instanceof Error ? err.message : 'Unable to sync this change with the server.';
        await updateOfflineMutation(item.id, {
          status: isConflict ? 'conflict' : 'failed',
          lastError: isConflict
            ? `Updated on server already: ${message}`
            : message,
        });
        if (!firstError) firstError = message;
      }
    }

    const updatedAt = syncedAny ? new Date().toISOString() : snapshot.lastSyncedAt;
    updateSnapshot({
      syncing: false,
      lastSyncedAt: updatedAt,
      syncError: firstError,
    });
    await refreshOfflineQueueSnapshot();

    if (syncedAny) {
      for (const cb of syncCompletedListeners) {
        try {
          cb();
        } catch {
          // Listener errors must not break sync loop
        }
      }
    }
  })().finally(() => {
    syncInFlight = null;
  });

  return syncInFlight;
}

export async function cachedApiGet<T>(
  path: string,
  options: { cacheKey?: string } = {},
): Promise<{ data: T; fromCache: boolean; updatedAt: string | null }> {
  const userId = activeUserId;
  const yearScope = getActiveViewYear() ?? 'current';
  const cacheKey = options.cacheKey ?? path;

  try {
    const data = await apiRequest<T>(path);
    updateSnapshot({ online: true });
    if (userId) {
      const saved = await setCachedEntry(userId, yearScope, cacheKey, data);
      return { data, fromCache: false, updatedAt: saved.updatedAt };
    }
    return { data, fromCache: false, updatedAt: new Date().toISOString() };
  } catch (err) {
    if (isNetworkOrOfflineError(err)) {
      updateSnapshot({ online: false });
      if (userId) {
        const cached = await getCachedEntry<T>(userId, yearScope, cacheKey);
        if (cached) {
          return { data: cached.payload, fromCache: true, updatedAt: cached.updatedAt };
        }
      }
    }
    throw err;
  }
}

export function initOfflineNetworkListeners(): () => void {
  if (listenersInitialized || typeof window === 'undefined') {
    return () => undefined;
  }
  listenersInitialized = true;

  const handleOnline = () => {
    updateSnapshot({ online: true, syncError: null });
    void syncPendingOfflineActions();
  };
  const handleOffline = () => {
    updateSnapshot({ online: false });
  };
  const handleVisibility = () => {
    if (document.visibilityState === 'visible' && navigator.onLine) {
      updateSnapshot({ online: true });
      void syncPendingOfflineActions();
    }
  };

  window.addEventListener('online', handleOnline);
  window.addEventListener('offline', handleOffline);
  document.addEventListener('visibilitychange', handleVisibility);

  let cleanupNative: (() => void) | null = null;
  if (isNativePlatform()) {
    void import('@capacitor/network')
      .then(async ({ Network }) => {
        const status = await Network.getStatus();
        updateSnapshot({ online: status.connected });
        const handle = await Network.addListener('networkStatusChange', (next) => {
          updateSnapshot({ online: next.connected });
          if (next.connected) {
            void syncPendingOfflineActions();
          }
        });
        cleanupNative = () => void handle.remove();
      })
      .catch(() => undefined);
  }

  return () => {
    window.removeEventListener('online', handleOnline);
    window.removeEventListener('offline', handleOffline);
    document.removeEventListener('visibilitychange', handleVisibility);
    cleanupNative?.();
    listenersInitialized = false;
  };
}
