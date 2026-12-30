export interface CachedReadEntry<T = unknown> {
  key: string;
  userId: string;
  yearScope: string;
  cacheKey: string;
  payload: T;
  updatedAt: string;
}

export type OfflineMutationKind =
  | 'focus_start'
  | 'focus_pause'
  | 'focus_resume'
  | 'focus_checkin'
  | 'focus_stop'
  | 'planner_checkin'
  | 'planner_item_action'
  | 'planner_item_time';

export type OfflineMutationStatus = 'pending' | 'syncing' | 'failed' | 'conflict';

export interface OfflineMutationItem {
  id: string;
  clientOpId: string;
  userId: string;
  kind: OfflineMutationKind;
  label: string;
  payload: Record<string, unknown>;
  createdAt: string;
  attempts: number;
  status: OfflineMutationStatus;
  lastError: string | null;
}

const DB_NAME = 'fams_offline_v1';
const DB_VERSION = 1;
const STORE_CACHE = 'readCache';
const STORE_QUEUE = 'syncQueue';

let dbPromise: Promise<IDBDatabase | null> | null = null;
const memoryCache = new Map<string, CachedReadEntry>();
const memoryQueue = new Map<string, OfflineMutationItem>();

export function buildReadCacheKey(userId: string, yearScope: string, cacheKey: string): string {
  const safeYear = yearScope.trim() || 'current';
  return `${userId}::${safeYear}::${cacheKey}`;
}

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined' && indexedDB !== null;
}

function openOfflineDb(): Promise<IDBDatabase | null> {
  if (!hasIndexedDb()) return Promise.resolve(null);
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve) => {
    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_CACHE)) {
          const cacheStore = db.createObjectStore(STORE_CACHE, { keyPath: 'key' });
          cacheStore.createIndex('userId', 'userId', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_QUEUE)) {
          const queueStore = db.createObjectStore(STORE_QUEUE, { keyPath: 'id' });
          queueStore.createIndex('userId', 'userId', { unique: false });
          queueStore.createIndex('createdAt', 'createdAt', { unique: false });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });

  return dbPromise;
}

export async function getCachedEntry<T>(
  userId: string,
  yearScope: string,
  cacheKey: string,
): Promise<CachedReadEntry<T> | null> {
  const key = buildReadCacheKey(userId, yearScope, cacheKey);
  const db = await openOfflineDb();
  if (!db) {
    return (memoryCache.get(key) as CachedReadEntry<T> | undefined) ?? null;
  }

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_CACHE, 'readonly');
      const req = tx.objectStore(STORE_CACHE).get(key);
      req.onsuccess = () => resolve((req.result as CachedReadEntry<T> | undefined) ?? null);
      req.onerror = () => resolve((memoryCache.get(key) as CachedReadEntry<T> | undefined) ?? null);
    } catch {
      resolve((memoryCache.get(key) as CachedReadEntry<T> | undefined) ?? null);
    }
  });
}

export async function setCachedEntry<T>(
  userId: string,
  yearScope: string,
  cacheKey: string,
  payload: T,
): Promise<CachedReadEntry<T>> {
  const entry: CachedReadEntry<T> = {
    key: buildReadCacheKey(userId, yearScope, cacheKey),
    userId,
    yearScope: yearScope.trim() || 'current',
    cacheKey,
    payload,
    updatedAt: new Date().toISOString(),
  };

  memoryCache.set(entry.key, entry);
  const db = await openOfflineDb();
  if (!db) return entry;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_CACHE, 'readwrite');
      tx.objectStore(STORE_CACHE).put(entry);
      tx.oncomplete = () => resolve(entry);
      tx.onerror = () => resolve(entry);
    } catch {
      resolve(entry);
    }
  });
}

export async function enqueueOfflineMutation(
  item: OfflineMutationItem,
): Promise<OfflineMutationItem> {
  // Ensure idempotency by clientOpId in memory
  for (const existing of memoryQueue.values()) {
    if (existing.userId === item.userId && existing.clientOpId === item.clientOpId) {
      return existing;
    }
  }
  memoryQueue.set(item.id, item);

  const db = await openOfflineDb();
  if (!db) return item;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_QUEUE, 'readwrite');
      const store = tx.objectStore(STORE_QUEUE);
      store.put(item);
      tx.oncomplete = () => resolve(item);
      tx.onerror = () => resolve(item);
    } catch {
      resolve(item);
    }
  });
}

export async function listOfflineMutations(userId: string): Promise<OfflineMutationItem[]> {
  const db = await openOfflineDb();
  let items: OfflineMutationItem[];

  if (!db) {
    items = Array.from(memoryQueue.values()).filter((m) => m.userId === userId);
  } else {
    items = await new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_QUEUE, 'readonly');
        const index = tx.objectStore(STORE_QUEUE).index('userId');
        const req = index.getAll(userId);
        req.onsuccess = () => resolve((req.result as OfflineMutationItem[]) ?? []);
        req.onerror = () =>
          resolve(Array.from(memoryQueue.values()).filter((m) => m.userId === userId));
      } catch {
        resolve(Array.from(memoryQueue.values()).filter((m) => m.userId === userId));
      }
    });
  }

  return items.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export async function updateOfflineMutation(
  id: string,
  patch: Partial<Pick<OfflineMutationItem, 'status' | 'attempts' | 'lastError' | 'payload'>>,
): Promise<OfflineMutationItem | null> {
  const existingMem = memoryQueue.get(id);
  const db = await openOfflineDb();

  if (!db) {
    if (!existingMem) return null;
    const next = { ...existingMem, ...patch };
    memoryQueue.set(id, next);
    return next;
  }

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_QUEUE, 'readwrite');
      const store = tx.objectStore(STORE_QUEUE);
      const getReq = store.get(id);
      let updated: OfflineMutationItem | null = null;
      getReq.onsuccess = () => {
        const current = getReq.result as OfflineMutationItem | undefined;
        if (!current) {
          resolve(null);
          return;
        }
        updated = { ...current, ...patch };
        memoryQueue.set(id, updated);
        store.put(updated);
      };
      tx.oncomplete = () => resolve(updated);
      tx.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function removeOfflineMutation(id: string): Promise<void> {
  memoryQueue.delete(id);
  const db = await openOfflineDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_QUEUE, 'readwrite');
      tx.objectStore(STORE_QUEUE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function clearUserOfflineData(userId: string): Promise<void> {
  for (const [k, entry] of memoryCache.entries()) {
    if (entry.userId === userId) memoryCache.delete(k);
  }
  for (const [id, item] of memoryQueue.entries()) {
    if (item.userId === userId) memoryQueue.delete(id);
  }

  const db = await openOfflineDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction([STORE_CACHE, STORE_QUEUE], 'readwrite');
      const cacheStore = tx.objectStore(STORE_CACHE);
      const cacheIdx = cacheStore.index('userId');
      const cacheKeysReq = cacheIdx.getAllKeys(userId);
      cacheKeysReq.onsuccess = () => {
        for (const k of cacheKeysReq.result ?? []) {
          cacheStore.delete(k);
        }
      };

      const queueStore = tx.objectStore(STORE_QUEUE);
      const queueIdx = queueStore.index('userId');
      const queueKeysReq = queueIdx.getAllKeys(userId);
      queueKeysReq.onsuccess = () => {
        for (const k of queueKeysReq.result ?? []) {
          queueStore.delete(k);
        }
      };

      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function clearAllOfflineData(): Promise<void> {
  memoryCache.clear();
  memoryQueue.clear();
  const db = await openOfflineDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction([STORE_CACHE, STORE_QUEUE], 'readwrite');
      tx.objectStore(STORE_CACHE).clear();
      tx.objectStore(STORE_QUEUE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}
