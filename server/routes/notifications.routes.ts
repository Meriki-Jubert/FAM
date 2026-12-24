import { Router } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { asyncHandler } from '../middleware/asyncHandler.js';
import type { createAuthMiddleware } from '../middleware/auth.js';
import {
  listNotificationsForUser,
  markAllNotificationsRead,
  markNotificationRead,
} from '../modules/notifications/notifications.service.js';

const uuidSchema = z.string().uuid();

export function createNotificationsRouter(
  pool: pg.Pool,
  requireAuth: ReturnType<typeof createAuthMiddleware>,
): Router {
  const router = Router();

  router.use((req, res, next) => void requireAuth(req, res, next));

  router.get('/', asyncHandler(async (req, res) => {
    const limitRaw = typeof req.query.limit === 'string' ? Number.parseInt(req.query.limit, 10) : 30;
    const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), 100) : 30;
    const unreadOnly = req.query.unreadOnly === '1' || req.query.unreadOnly === 'true';

    const data = await listNotificationsForUser(pool, req.auth!.user.id, { limit, unreadOnly });
    res.status(200).json(data);
  }));

  router.post('/read-all', asyncHandler(async (req, res) => {
    const updated = await markAllNotificationsRead(pool, req.auth!.user.id);
    res.status(200).json({ ok: true, updated });
  }));

  router.post('/:id/read', asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid notification ID.', code: 'VALIDATION_ERROR' });
      return;
    }
    const ok = await markNotificationRead(pool, req.auth!.user.id, idCheck.data);
    if (!ok) {
      res.status(404).json({ error: 'Notification not found.', code: 'NOT_FOUND' });
      return;
    }
    res.status(200).json({ ok: true });
  }));

  return router;
}
