import path from 'node:path';
import { Router } from 'express';
import type pg from 'pg';
import { asyncHandler } from '../middleware/asyncHandler.js';
import type { createAuthMiddleware } from '../middleware/auth.js';
import { extractRequestedViewYear } from '../middleware/readOnlyYear.js';
import { getBackupStatus } from '../modules/backup/backupStatus.service.js';
import { buildParentChildDashboardCards } from '../modules/dashboard/parentDashboard.service.js';
import {
  getAdminOverviewStats,
  listParentsForStudent,
  listStudentsForViewer,
} from '../modules/users/users.service.js';

export function createDashboardRouter(
  pool: pg.Pool,
  requireAuth: ReturnType<typeof createAuthMiddleware>,
  options: { backupDir?: string } = {},
): Router {
  const router = Router();
  const backupDir = options.backupDir ?? path.join(process.cwd(), 'backups');

  router.use((req, res, next) => void requireAuth(req, res, next));

  router.get('/', asyncHandler(async (req, res) => {
    const user = req.auth!.user;
    const viewYear = extractRequestedViewYear(req);

    if (user.role === 'admin') {
      const stats = await getAdminOverviewStats(pool);
      const backupStatus = getBackupStatus(backupDir);
      res.status(200).json({
        role: 'admin',
        user,
        stats,
        backupStatus,
      });
      return;
    }

    if (user.role === 'parent') {
      const linkedStudents = await listStudentsForViewer(pool, user);
      const childCards = await buildParentChildDashboardCards(pool, linkedStudents, Date.now(), viewYear);
      res.status(200).json({
        role: 'parent',
        user,
        linkedStudents,
        childCards,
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
