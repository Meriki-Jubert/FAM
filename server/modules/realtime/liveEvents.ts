import { Router } from 'express';
import type pg from 'pg';
import type { createAuthMiddleware } from '../../middleware/auth.js';
import { listParentsForStudent } from '../users/users.service.js';

export type LiveEventType =
  | 'notification:created'
  | 'app_notification:created'
  | 'focus:updated'
  | 'results:updated'
  | 'planner:updated'
  | 'dashboard:updated';

export interface LiveEventMessage {
  type: LiveEventType;
  at: string;
  payload: Record<string, unknown>;
}

type LiveEventListener = (event: LiveEventMessage) => void;

const listenersByUser = new Map<string, Set<LiveEventListener>>();

export function subscribeUserLiveEvents(
  userId: string,
  listener: LiveEventListener,
): () => void {
  let set = listenersByUser.get(userId);
  if (!set) {
    set = new Set();
    listenersByUser.set(userId, set);
  }
  set.add(listener);
  return () => {
    const current = listenersByUser.get(userId);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) {
      listenersByUser.delete(userId);
    }
  };
}

export function getLiveSubscriberCount(userId?: string): number {
  if (userId) {
    return listenersByUser.get(userId)?.size ?? 0;
  }
  let total = 0;
  for (const set of listenersByUser.values()) {
    total += set.size;
  }
  return total;
}

export function emitLiveEventToUsers(
  userIds: string[],
  input: {
    type: LiveEventType;
    payload?: Record<string, unknown>;
    at?: string;
  },
): number {
  const uniqueIds = Array.from(new Set(userIds.filter(Boolean)));
  if (uniqueIds.length === 0) return 0;

  const message: LiveEventMessage = {
    type: input.type,
    at: input.at ?? new Date().toISOString(),
    payload: input.payload ?? {},
  };

  let delivered = 0;
  for (const userId of uniqueIds) {
    const listeners = listenersByUser.get(userId);
    if (!listeners || listeners.size === 0) continue;
    for (const listener of listeners) {
      try {
        listener(message);
        delivered += 1;
      } catch {
        // Ignore disconnected/broken listeners
      }
    }
  }
  return delivered;
}

/**
 * Resolves the exact list of active user IDs authorized to receive live updates
 * about a student. Private student signals (energy check-ins, auto return time,
 * quiz results, AI chats) MUST pass `{ studentOnly: true }`.
 */
export async function resolveAuthorizedViewerIdsForStudent(
  pool: pg.Pool,
  studentId: string,
  options: { studentOnly?: boolean } = {},
): Promise<string[]> {
  if (!studentId) return [];
  if (options.studentOnly) {
    return [studentId];
  }

  const [parents, adminsRes] = await Promise.all([
    listParentsForStudent(pool, studentId),
    pool.query<{ id: string }>(
      "SELECT id FROM users WHERE role = 'admin' AND is_active = TRUE",
    ),
  ]);

  const ids = new Set<string>([studentId]);
  for (const parent of parents) {
    if (parent.id) ids.add(parent.id);
  }
  for (const row of adminsRes.rows) {
    if (row.id) ids.add(row.id);
  }
  return Array.from(ids);
}

export async function emitStudentDomainEvent(
  pool: pg.Pool,
  studentId: string,
  type: 'focus:updated' | 'results:updated' | 'planner:updated' | 'dashboard:updated',
  payload: Record<string, unknown> = {},
  options: { studentOnly?: boolean } = {},
): Promise<number> {
  const viewerIds = await resolveAuthorizedViewerIdsForStudent(pool, studentId, options);
  return emitLiveEventToUsers(viewerIds, { type, payload });
}

export function formatSseFrame(event: string, data: Record<string, unknown>): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

export function createLiveEventsRouter(
  requireAuth: ReturnType<typeof createAuthMiddleware>,
): Router {
  const router = Router();
  router.use((req, res, next) => void requireAuth(req, res, next));

  // GET /api/live/stream — strictly scoped to the authenticated user's ID
  router.get('/stream', (req, res) => {
    const userId = req.auth!.user.id;

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const writeFrame = (event: string, data: Record<string, unknown>) => {
      try {
        res.write(formatSseFrame(event, data));
      } catch {
        // Client already disconnected
      }
    };

    writeFrame('ready', { serverNow: new Date().toISOString() });

    const unsubscribe = subscribeUserLiveEvents(userId, (message) => {
      writeFrame(message.type, {
        at: message.at,
        ...message.payload,
      });
    });

    const heartbeat = setInterval(() => {
      writeFrame('ping', { at: new Date().toISOString() });
    }, 25_000);
    heartbeat.unref?.();

    req.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  });

  return router;
}
