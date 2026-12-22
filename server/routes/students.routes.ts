import { Router } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { asyncHandler } from '../middleware/asyncHandler.js';
import { getClientIp, getUserAgent, type createAuthMiddleware } from '../middleware/auth.js';
import { recordAuditEvent } from '../modules/audit/audit.service.js';
import {
  canViewerAccessStudent,
  getUserById,
  listParentsForStudent,
  listStudentsForViewer,
} from '../modules/users/users.service.js';

const uuidSchema = z.string().uuid();

export function createStudentsRouter(
  pool: pg.Pool,
  requireAuth: ReturnType<typeof createAuthMiddleware>,
): Router {
  const router = Router();

  router.use((req, res, next) => void requireAuth(req, res, next));

  router.get('/', asyncHandler(async (req, res) => {
    const students = await listStudentsForViewer(pool, req.auth!.user);
    res.status(200).json({ students });
  }));

  router.get('/:id', asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid student ID format.', code: 'VALIDATION_ERROR' });
      return;
    }

    const viewer = req.auth!.user;
    const studentId = idCheck.data;

    const allowed = await canViewerAccessStudent(pool, viewer, studentId);
    if (!allowed) {
      await recordAuditEvent(pool, {
        actorUserId: viewer.id,
        targetUserId: studentId,
        action: 'authz.denied',
        outcome: 'denied',
        details: {
          method: req.method,
          path: req.originalUrl,
          role: viewer.role,
          reason: viewer.role === 'student' ? 'other_student_record' : 'unlinked_student_record',
        },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });
      res.status(403).json({
        error: 'You do not have permission to access this student record.',
        code: 'FORBIDDEN',
      });
      return;
    }

    const student = await getUserById(pool, studentId);
    if (!student || student.role !== 'student') {
      res.status(404).json({ error: 'Student not found.', code: 'NOT_FOUND' });
      return;
    }

    const linkedParents = await listParentsForStudent(pool, studentId);
    res.status(200).json({
      student: {
        id: student.id,
        username: student.username,
        displayName: student.displayName,
        role: student.role,
        isActive: student.isActive,
        lastLoginAt: student.lastLoginAt,
        createdAt: student.createdAt,
      },
      linkedParents,
    });
  }));

  return router;
}
