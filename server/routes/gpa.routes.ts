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
import { recordAuditEvent } from '../modules/audit/audit.service.js';
import { getStudentGpaReport, upsertResitStatus } from '../modules/gpa/gpa.service.js';
import { calculateTargetGpa } from '../modules/gpa/gpaEngine.js';
import { canViewerAccessStudent, listStudentsForViewer } from '../modules/users/users.service.js';

const uuidSchema = z.string().uuid();

const resitUpdateSchema = z.object({
  status: z.enum(['pending', 'registered', 'passed']),
  note: z.string().trim().max(240).optional().nullable(),
});

const targetSchema = z.object({
  currentCredits: z.coerce.number().finite().min(0).max(10000),
  currentGradePoints: z.coerce.number().finite().min(0).max(100000),
  targetGpa: z.coerce.number().finite().min(0).max(10000),
  nextSemesterCredits: z.coerce.number().finite().positive().max(1000),
  maxGpa: z.coerce.number().finite().positive().max(10000),
});

export function createGpaRouter(
  pool: pg.Pool,
  requireAuth: ReturnType<typeof createAuthMiddleware>,
): Router {
  const router = Router();
  router.use((req, res, next) => void requireAuth(req, res, next));

  // GET /api/gpa?studentId=<uuid>&weakThreshold=<0-100>
  // Student: own only. Parent: linked students only (read-only). Admin: any student.
  router.get('/', asyncHandler(async (req, res) => {
    const viewer = req.auth!.user;
    const students = viewer.role === 'student' ? [] : await listStudentsForViewer(pool, viewer);

    let targetStudentId: string | null = null;
    const rawStudentId =
      typeof req.query.studentId === 'string' && req.query.studentId !== 'all'
        ? req.query.studentId
        : undefined;

    if (viewer.role === 'student') {
      if (rawStudentId && rawStudentId !== viewer.id) {
        await recordAuditEvent(pool, {
          actorUserId: viewer.id,
          targetUserId: rawStudentId,
          action: 'authz.denied',
          outcome: 'denied',
          details: { path: req.originalUrl, reason: 'student_other_gpa_read' },
          ipAddress: getClientIp(req),
          userAgent: getUserAgent(req),
        });
        res.status(403).json({
          error: 'You can only view your own GPA analytics.',
          code: 'FORBIDDEN',
        });
        return;
      }
      targetStudentId = viewer.id;
    } else if (rawStudentId) {
      const idCheck = uuidSchema.safeParse(rawStudentId);
      if (!idCheck.success) {
        res.status(400).json({ error: 'Invalid studentId.', code: 'VALIDATION_ERROR' });
        return;
      }
      const allowed = await canViewerAccessStudent(pool, viewer, idCheck.data);
      if (!allowed) {
        await recordAuditEvent(pool, {
          actorUserId: viewer.id,
          targetUserId: idCheck.data,
          action: 'authz.denied',
          outcome: 'denied',
          details: { path: req.originalUrl, reason: 'unauthorized_gpa_read' },
          ipAddress: getClientIp(req),
          userAgent: getUserAgent(req),
        });
        res.status(403).json({
          error: 'You do not have permission to view GPA analytics for this student.',
          code: 'FORBIDDEN',
        });
        return;
      }
      targetStudentId = idCheck.data;
    } else {
      targetStudentId = students[0]?.id ?? null;
    }

    const thresholdRaw =
      typeof req.query.weakThreshold === 'string' && req.query.weakThreshold.trim() !== ''
        ? Number(req.query.weakThreshold)
        : undefined;
    const weakThreshold =
      thresholdRaw !== undefined && Number.isFinite(thresholdRaw) && thresholdRaw >= 0 && thresholdRaw <= 100
        ? thresholdRaw
        : undefined;

    if (!targetStudentId) {
      res.status(200).json({
        students,
        report: null,
      });
      return;
    }

    const report = await getStudentGpaReport(pool, targetStudentId, { weakThreshold });
    res.status(200).json({ students, report });
  }));

  // POST /api/gpa/target — calculates GPA needed next semester to reach a target cumulative GPA
  router.post('/target', asyncHandler(async (req, res) => {
    const parsed = targetSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid target GPA input.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }
    const result = calculateTargetGpa(parsed.data);
    res.status(200).json({ target: result });
  }));

  // PUT /api/gpa/resits/:courseCode — student updates own resit status (parents & admins are read-only)
  router.put('/resits/:courseCode', requireRole(pool, 'student'), asyncHandler(async (req, res) => {
    const rawCode = String(req.params.courseCode ?? '').trim().toUpperCase();
    if (!rawCode || rawCode.length > 32 || !/^[A-Z0-9._-]+$/.test(rawCode)) {
      res.status(400).json({ error: 'Invalid course code.', code: 'VALIDATION_ERROR' });
      return;
    }

    const parsed = resitUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid resit status.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }

    const saved = await upsertResitStatus(pool, {
      studentId: req.auth!.user.id,
      courseCode: rawCode,
      status: parsed.data.status,
      note: parsed.data.note,
      updatedBy: req.auth!.user.id,
    });

    await recordAuditEvent(pool, {
      actorUserId: req.auth!.user.id,
      targetUserId: req.auth!.user.id,
      action: 'gpa.resit_status_updated',
      outcome: 'success',
      details: {
        courseCode: saved.courseCode,
        status: saved.status,
        note: saved.note,
      },
      ipAddress: getClientIp(req),
      userAgent: getUserAgent(req),
    });

    res.status(200).json({ resit: saved });
  }));

  return router;
}
