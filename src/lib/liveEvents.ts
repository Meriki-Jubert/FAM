import { getMobileToken, isNativePlatform, resolveApiUrl } from './platform';

export type LiveEventType =
  | 'notification:created'
  | 'app_notification:created'
  | 'focus:updated'
  | 'results:updated'
  | 'planner:updated'
  | 'dashboard:updated';

export interface ParsedSseFrame {
  event: string;
  data: string;
}

export interface LiveEventPayload {
  at?: string;
  [key: string]: unknown;
}

type LiveEventHandler = (payload: LiveEventPayload) => void;
type ReconnectHandler = () => void;

const RECONNECT_DELAYS_MS = [1_000, 2_000, 5_000, 10_000, 30_000];

const KNOWN_EVENTS = new Set<LiveEventType>([
  'notification:created',
  'app_notification:created',
  'focus:updated',
  'results:updated',
  'planner:updated',
  'dashboard:updated',
]);

/**
 * Pure incremental SSE stream parser safe for arbitrary TCP/fetch chunk boundaries.
 */
export function createSseStreamParser(onFrame: (frame: ParsedSseFrame) => void): {
  push: (chunk: string) => void;
  reset: () => void;
} {
  let buffer = '';
  let currentEvent = 'message';
  let dataLines: string[] = [];

  const flushFrame = () => {
    if (dataLines.length > 0 || currentEvent !== 'message') {
      if (dataLines.length > 0) {
        onFrame({
          event: currentEvent || 'message',
          data: dataLines.join('\n'),
        });
      }
    }
    currentEvent = 'message';
    dataLines = [];
  };

  const processLine = (rawLine: string) => {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (line === '') {
      flushFrame();
      return;
    }
    if (line.startsWith(':')) {
      return;
    }
    const colonIdx = line.indexOf(':');
    const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
    let value = colonIdx === -1 ? '' : line.slice(colonIdx + 1);
    if (value.startsWith(' ')) {
      value = value.slice(1);
    }
    if (field === 'event') {
      currentEvent = value.trim() || 'message';
    } else if (field === 'data') {
      dataLines.push(value);
    }
  };

  return {
    push(chunk: string) {
      buffer += chunk;
      let newlineIdx = buffer.indexOf('\n');
      while (newlineIdx !== -1) {
        const line = buffer.slice(0, newlineIdx);
        buffer = buffer.slice(newlineIdx + 1);
        processLine(line);
        newlineIdx = buffer.indexOf('\n');
      }
    },
    reset() {
      buffer = '';
      currentEvent = 'message';
      dataLines = [];
    },
  };
}

const handlersByType = new Map<LiveEventType, Set<LiveEventHandler>>();
const reconnectHandlers = new Set<ReconnectHandler>();

let activeUserId: string | null = null;
let generation = 0;
let abortController: AbortController | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let attemptCount = 0;
let hasConnectedOnce = false;
let listenersAttached = false;
let isConnecting = false;

function dispatchEvent(type: LiveEventType, payload: LiveEventPayload): void {
  const set = handlersByType.get(type);
  if (!set) return;
  for (const handler of set) {
    try {
      handler(payload);
    } catch {
      // Keep other subscribers healthy
    }
  }
}

function dispatchReconnect(): void {
  for (const handler of reconnectHandlers) {
    try {
      handler();
    } catch {
      // Keep other subscribers healthy
    }
  }
}

function clearReconnectTimer(): void {
  if (reconnectTimer !== null) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function scheduleReconnect(expectedGen: number): void {
  if (expectedGen !== generation || !activeUserId) return;
  clearReconnectTimer();
  const delay = RECONNECT_DELAYS_MS[Math.min(attemptCount, RECONNECT_DELAYS_MS.length - 1)];
  attemptCount += 1;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (expectedGen === generation && activeUserId) {
      void connectStream(expectedGen);
    }
  }, delay);
}

function forceReconnectNow(): void {
  if (!activeUserId) return;
  clearReconnectTimer();
  attemptCount = 0;
  if (abortController) {
    // Let the aborted stream reconnect cleanly via a new generation
    generation += 1;
    const prevAbort = abortController;
    abortController = null;
    isConnecting = false;
    prevAbort.abort();
    void connectStream(generation);
  } else if (!isConnecting) {
    void connectStream(generation);
  }
}

function onWindowOnline(): void {
  forceReconnectNow();
}

function onVisibilityChange(): void {
  if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
    forceReconnectNow();
  }
}

function attachBrowserListeners(): void {
  if (listenersAttached || typeof window === 'undefined') return;
  window.addEventListener('online', onWindowOnline);
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }
  listenersAttached = true;
}

function detachBrowserListeners(): void {
  if (!listenersAttached || typeof window === 'undefined') return;
  window.removeEventListener('online', onWindowOnline);
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', onVisibilityChange);
  }
  listenersAttached = false;
}

async function connectStream(expectedGen: number): Promise<void> {
  if (expectedGen !== generation || !activeUserId || typeof fetch !== 'function') return;

  const nativeMode = isNativePlatform();
  const headers = new Headers({
    Accept: 'text/event-stream',
    'Cache-Control': 'no-cache',
  });
  if (nativeMode) {
    headers.set('X-Fams-Client', 'capacitor');
    const token = getMobileToken();
    if (!token) {
      return;
    }
    headers.set('Authorization', `Bearer ${token}`);
  }

  const controller = new AbortController();
  abortController = controller;
  isConnecting = true;

  try {
    const response = await fetch(resolveApiUrl('/api/live/stream'), {
      method: 'GET',
      headers,
      credentials: nativeMode ? 'omit' : 'same-origin',
      signal: controller.signal,
    });

    if (expectedGen !== generation) return;

    if (response.status === 401 || response.status === 403) {
      // Session expired or revoked — stop retrying until next sign-in
      stopLiveEvents();
      return;
    }

    if (!response.ok || !response.body) {
      scheduleReconnect(expectedGen);
      return;
    }

    attemptCount = 0;
    const isReconnect = hasConnectedOnce;
    hasConnectedOnce = true;

    const parser = createSseStreamParser((frame) => {
      if (expectedGen !== generation) return;
      if (frame.event === 'ready') {
        if (isReconnect) {
          dispatchReconnect();
        }
        return;
      }
      if (frame.event === 'ping') {
        return;
      }
      if (KNOWN_EVENTS.has(frame.event as LiveEventType)) {
        let payload: LiveEventPayload = {};
        try {
          const parsed = JSON.parse(frame.data) as unknown;
          if (parsed && typeof parsed === 'object') {
            payload = parsed as LiveEventPayload;
          }
        } catch {
          payload = {};
        }
        dispatchEvent(frame.event as LiveEventType, payload);
      }
    });

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    try {
      while (expectedGen === generation) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          parser.push(decoder.decode(value, { stream: true }));
        }
      }
      const tail = decoder.decode();
      if (tail) parser.push(tail);
    } finally {
      reader.releaseLock();
    }

    if (expectedGen === generation) {
      scheduleReconnect(expectedGen);
    }
  } catch (err) {
    if (expectedGen !== generation) return;
    if (err instanceof DOMException && err.name === 'AbortError') return;
    scheduleReconnect(expectedGen);
  } finally {
    if (abortController === controller) {
      abortController = null;
      isConnecting = false;
    }
  }
}

export function startLiveEvents(userId: string): void {
  if (!userId) return;
  if (activeUserId === userId && (abortController || reconnectTimer || isConnecting)) {
    return;
  }
  stopLiveEvents();
  activeUserId = userId;
  hasConnectedOnce = false;
  attemptCount = 0;
  generation += 1;
  attachBrowserListeners();
  void connectStream(generation);
}

export function stopLiveEvents(): void {
  activeUserId = null;
  hasConnectedOnce = false;
  attemptCount = 0;
  generation += 1;
  clearReconnectTimer();
  detachBrowserListeners();
  if (abortController) {
    const controller = abortController;
    abortController = null;
    isConnecting = false;
    controller.abort();
  }
}

export function subscribeLiveEvent(
  type: LiveEventType,
  handler: LiveEventHandler,
): () => void {
  let set = handlersByType.get(type);
  if (!set) {
    set = new Set();
    handlersByType.set(type, set);
  }
  set.add(handler);
  return () => {
    const current = handlersByType.get(type);
    if (!current) return;
    current.delete(handler);
    if (current.size === 0) {
      handlersByType.delete(type);
    }
  };
}

export function subscribeLiveReconnect(handler: ReconnectHandler): () => void {
  reconnectHandlers.add(handler);
  return () => {
    reconnectHandlers.delete(handler);
  };
}
