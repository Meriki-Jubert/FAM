import { Router } from 'express';
import type pg from 'pg';
import { asyncHandler } from '../middleware/asyncHandler.js';
import type { createAuthMiddleware } from '../middleware/auth.js';
import {
  getAdminOverviewStats,
  listParentsForStudent,
  listStudentsForViewer,
} from '../modules/users/users.service.js';

export function createDashboardRouter(
  pool: pg.Pool,
  requireAuth: ReturnType<typeof createAuthMiddleware>,
): Router {
  const router = Router();

  router.use((req, res, next) => void requireAuth(req, res, next));

  router.get('/', asyncHandler(async (req, res) => {
    const user = req.auth!.user;

    if (user.role === 'admin') {
      const stats = await getAdminOverviewStats(pool);
      res.status(200).json({
        role: 'admin',
        user,
        stats,
      });
      return;
    }

    if (user.role === 'parent') {
      const linkedStudents = await listStudentsForViewer(pool, user);
      res.status(200).json({
        role: 'parent',
        user,
        linkedStudents,
      });
      return;
    }

    const linkedParents = await listParentsForStudent(pool, user.id);
    res.status(200).json({
      role: 'student',
      user,
      linkedParents,
    });
  }));

  return router;
}
