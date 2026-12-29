import { Router } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { asyncHandler } from '../middleware/asyncHandler.js';
import {
  getClientIp,
  getUserAgent,
  requireRole,
  type createAuthMiddleware,
} from '../middleware/auth.js';
import {
  createReadOnlyYearGuard,
  extractRequestedViewYear,
} from '../middleware/readOnlyYear.js';
import { recordAuditEvent } from '../modules/audit/audit.service.js';
import { getFamilyLeague, updateFamilyGoal } from '../modules/league/league.service.js';

const familyGoalSchema = z.object({
  weeklyHoursTarget: z.coerce
    .number()
    .finite()
    .min(1, 'Weekly family goal must be at least 1 hour.')
    .max(500, 'Weekly family goal must be 500 hours or less.'),
  rewardText: z
    .string()
    .trim()
    .min(1, 'Describe the reward for the family goal.')
    .max(160, 'Reward description must be 160 characters or less.'),
});

export function createLeagueRouter(
  pool: pg.Pool,
  requireAuth: ReturnType<typeof createAuthMiddleware>,
): Router {
  const router = Router();
  router.use((req, res, next) => void requireAuth(req, res, next));
  router.use(createReadOnlyYearGuard(pool));

  // GET /api/league — all authenticated users see students-only boards (read-only)
  router.get('/', asyncHandler(async (req, res) => {
    const viewYear = extractRequestedViewYear(req);
    const data = await getFamilyLeague(pool, Date.now(), viewYear);
    res.status(200).json({ data });
  }));

  // PUT /api/league/family-goal — admin or parent sets shared weekly hours + reward
  router.put(
    '/family-goal',
    requireRole(pool, 'admin', 'parent'),
    asyncHandler(async (req, res) => {
      const parsed = familyGoalSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: parsed.error.issues[0]?.message ?? 'Invalid family goal.',
          code: 'VALIDATION_ERROR',
        });
        return;
      }

      const goal = await updateFamilyGoal(pool, parsed.data, req.auth!.user.id);
      await recordAuditEvent(pool, {
        actorUserId: req.auth!.user.id,
        action: 'league.family_goal_updated',
        outcome: 'success',
        details: {
          weeklyHoursTarget: goal.weeklyHoursTarget,
          rewardText: goal.rewardText,
        },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });
      res.status(200).json({ goal });
    }),
  );

  return router;
}
