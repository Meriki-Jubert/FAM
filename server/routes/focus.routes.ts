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
import {
  addCustomFocusCourse,
  confirmFocusCheckin,
  getStudentFocusReport,
  getStudentLiveStatuses,
  pauseFocusSession,
  resumeFocusSession,
  setFocusCourseExcluded,
  softDeleteFocusSession,
  startFocusSession,
  stopFocusSession,
  upsertFocusGoals,
} from '../modules/focus/focus.service.js';
import {
  notifyAppStudyFinished,
  notifyAppStudyStarted,
} from '../modules/notifications/appNotifications.service.js';
import { emitStudentDomainEvent } from '../modules/realtime/liveEvents.js';
import { canViewerAccessStudent, listStudentsForViewer } from '../modules/users/users.service.js';

const uuidSchema = z.string().uuid();

const addCourseSchema = z.object({
  courseCode: z
    .string()
    .trim()
    .min(1, 'Course code is required.')
    .max(32)
    .transform((v) => v.toUpperCase()),
  courseName: z.string().trim().min(1, 'Course name is required.').max(160),
  creditValue: z.coerce.number().finite().min(0).max(50).optional().default(0),
  semesterLabel: z.string().trim().max(80).optional(),
});

const startSessionSchema = z.object({
  courseCode: z
    .string()
    .trim()
    .min(1, 'Select a course first.')
    .max(32)
    .transform((v) => v.toUpperCase()),
  courseName: z.string().trim().min(1, 'Course name is required.').max(160),
  creditValue: z.coerce.number().finite().min(0).max(50).optional().default(0),
  source: z.enum(['result', 'custom']).optional().default('result'),
});

const goalsSchema = z.object({
  dailyTargetMinutes: z.coerce.number().int().min(10, 'Daily target must be at least 10 minutes.').max(720),
  weeklyTargetMinutes: z.coerce.number().int().min(30, 'Weekly target must be at least 30 minutes.').max(5040),
});

const excludeCourseSchema = z.object({
  excluded: z.boolean(),
});

function isPgUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === '23505';
}

export function createFocusRouter(
  pool: pg.Pool,
  requireAuth: ReturnType<typeof createAuthMiddleware>,
): Router {
  const router = Router();
  router.use((req, res, next) => void requireAuth(req, res, next));
  router.use(createReadOnlyYearGuard(pool));

  // GET /api/focus?studentId=<uuid>
  // Student: own only. Parent: linked students only (read-only + live statuses). Admin: any student.
  router.get('/', asyncHandler(async (req, res) => {
    const viewer = req.auth!.user;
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
          details: { path: req.originalUrl, reason: 'student_other_focus_read' },
          ipAddress: getClientIp(req),
          userAgent: getUserAgent(req),
        });
        res.status(403).json({
          error: 'You can only view your own focus timer and study reports.',
          code: 'FORBIDDEN',
        });
        return;
      }
      const viewYear = extractRequestedViewYear(req);
      const data = await getStudentFocusReport(pool, viewer.id, Date.now(), viewYear);
      res.status(200).json({ students: [], liveStatuses: [], data });
      return;
    }

    const students = await listStudentsForViewer(pool, viewer);
    let targetStudentId: string | null = null;
    if (rawStudentId) {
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
          details: { path: req.originalUrl, reason: 'unauthorized_focus_read' },
          ipAddress: getClientIp(req),
          userAgent: getUserAgent(req),
        });
        res.status(403).json({
          error: 'You do not have permission to view study hours for this student.',
          code: 'FORBIDDEN',
        });
        return;
      }
      targetStudentId = idCheck.data;
    } else {
      targetStudentId = students[0]?.id ?? null;
    }

    const viewYear = extractRequestedViewYear(req);
    const liveStatuses = await getStudentLiveStatuses(pool, students);
    const data = targetStudentId
      ? await getStudentFocusReport(pool, targetStudentId, Date.now(), viewYear)
      : null;
    res.status(200).json({ students, liveStatuses, data });
  }));

  // POST /api/focus/courses — student adds a custom course for the current semester
  router.post('/courses', requireRole(pool, 'student'), asyncHandler(async (req, res) => {
    const parsed = addCourseSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid course details.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }

    const course = await addCustomFocusCourse(pool, req.auth!.user.id, parsed.data);
    await recordAuditEvent(pool, {
      actorUserId: req.auth!.user.id,
      targetUserId: req.auth!.user.id,
      action: 'focus.course_added',
      outcome: 'success',
      details: {
        courseCode: course.courseCode,
        courseName: course.courseName,
        creditValue: course.creditValue,
      },
      ipAddress: getClientIp(req),
      userAgent: getUserAgent(req),
    });
    res.status(201).json({ course });
  }));

  // PUT /api/focus/courses/:courseCode/exclude — student excludes/includes a course from weekly suggestions
  router.put('/courses/:courseCode/exclude', requireRole(pool, 'student'), asyncHandler(async (req, res) => {
    const rawCode = String(req.params.courseCode ?? '').trim().toUpperCase();
    if (!rawCode || rawCode.length > 32 || !/^[A-Z0-9._-]+$/.test(rawCode)) {
      res.status(400).json({ error: 'Invalid course code.', code: 'VALIDATION_ERROR' });
      return;
    }

    const parsed = excludeCourseSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid exclusion payload.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }

    const result = await setFocusCourseExcluded(
      pool,
      req.auth!.user.id,
      rawCode,
      parsed.data.excluded,
    );
    await recordAuditEvent(pool, {
      actorUserId: req.auth!.user.id,
      targetUserId: req.auth!.user.id,
      action: 'focus.course_exclusion_updated',
      outcome: 'success',
      details: {
        courseCode: result.courseCode,
        excluded: result.excluded,
      },
      ipAddress: getClientIp(req),
      userAgent: getUserAgent(req),
    });
    res.status(200).json(result);
  }));

  // PUT /api/focus/goals — student updates daily and weekly targets (parents/admins read-only)
  router.put('/goals', requireRole(pool, 'student'), asyncHandler(async (req, res) => {
    const parsed = goalsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid study target.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }

    const goals = await upsertFocusGoals(pool, req.auth!.user.id, parsed.data);
    await recordAuditEvent(pool, {
      actorUserId: req.auth!.user.id,
      targetUserId: req.auth!.user.id,
      action: 'focus.goals_updated',
      outcome: 'success',
      details: {
        dailyTargetMinutes: goals.dailyTargetMinutes,
        weeklyTargetMinutes: goals.weeklyTargetMinutes,
      },
      ipAddress: getClientIp(req),
      userAgent: getUserAgent(req),
    });
    void emitStudentDomainEvent(pool, req.auth!.user.id, 'focus:updated', {
      studentId: req.auth!.user.id,
      action: 'goals',
    }).catch(() => undefined);
    res.status(200).json({ goals });
  }));

  // POST /api/focus/sessions/start — server creates timestamp; no manual time entry allowed
  router.post('/sessions/start', requireRole(pool, 'student'), asyncHandler(async (req, res) => {
    const parsed = startSessionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid course selection.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }

    try {
      const session = await startFocusSession(pool, req.auth!.user.id, parsed.data);
      await recordAuditEvent(pool, {
        actorUserId: req.auth!.user.id,
        targetUserId: req.auth!.user.id,
        action: 'focus.session_started',
        outcome: 'success',
        details: {
          sessionId: session.id,
          courseCode: session.courseCode,
          source: session.source,
        },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });
      void notifyAppStudyStarted(pool, {
        studentId: req.auth!.user.id,
        studentName: req.auth!.user.displayName,
        courseCode: session.courseCode,
        courseName: session.courseName,
      }).catch(() => undefined);
      void emitStudentDomainEvent(pool, req.auth!.user.id, 'focus:updated', {
        studentId: req.auth!.user.id,
        action: 'started',
        sessionId: session.id,
      }).catch(() => undefined);
      void emitStudentDomainEvent(pool, req.auth!.user.id, 'dashboard:updated', {
        studentId: req.auth!.user.id,
      }).catch(() => undefined);
      res.status(201).json({ session });
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        res.status(409).json({
          error: 'You already have an active timer. Stop it before starting a new session.',
          code: 'ACTIVE_TIMER_EXISTS',
        });
        return;
      }
      throw err;
    }
  }));

  router.post('/sessions/:id/pause', requireRole(pool, 'student'), asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid session ID.', code: 'VALIDATION_ERROR' });
      return;
    }

    const result = await pauseFocusSession(pool, idCheck.data, req.auth!.user.id);
    if (!result) {
      res.status(404).json({ error: 'Focus session not found.', code: 'NOT_FOUND' });
      return;
    }

    if (!result.autoEvent) {
      await recordAuditEvent(pool, {
        actorUserId: req.auth!.user.id,
        targetUserId: req.auth!.user.id,
        action: 'focus.session_paused',
        outcome: 'success',
        details: {
          sessionId: result.session.id,
          courseCode: result.session.courseCode,
          reason: 'manual',
          durationSeconds: result.session.accumulatedSeconds,
        },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });
    }
    void emitStudentDomainEvent(pool, req.auth!.user.id, 'focus:updated', {
      studentId: req.auth!.user.id,
      action: 'paused',
      sessionId: result.session.id,
    }).catch(() => undefined);
    void emitStudentDomainEvent(pool, req.auth!.user.id, 'dashboard:updated', {
      studentId: req.auth!.user.id,
    }).catch(() => undefined);
    res.status(200).json(result);
  }));

  router.post('/sessions/:id/resume', requireRole(pool, 'student'), asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid session ID.', code: 'VALIDATION_ERROR' });
      return;
    }

    const session = await resumeFocusSession(pool, idCheck.data, req.auth!.user.id);
    if (!session) {
      res.status(404).json({ error: 'Focus session not found.', code: 'NOT_FOUND' });
      return;
    }

    if (session.status === 'running') {
      await recordAuditEvent(pool, {
        actorUserId: req.auth!.user.id,
        targetUserId: req.auth!.user.id,
        action: 'focus.session_resumed',
        outcome: 'success',
        details: {
          sessionId: session.id,
          courseCode: session.courseCode,
          accumulatedSeconds: session.accumulatedSeconds,
        },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });
    }
    void emitStudentDomainEvent(pool, req.auth!.user.id, 'focus:updated', {
      studentId: req.auth!.user.id,
      action: 'resumed',
      sessionId: session.id,
    }).catch(() => undefined);
    void emitStudentDomainEvent(pool, req.auth!.user.id, 'dashboard:updated', {
      studentId: req.auth!.user.id,
    }).catch(() => undefined);
    res.status(200).json({ session });
  }));

  router.post('/sessions/:id/checkin', requireRole(pool, 'student'), asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid session ID.', code: 'VALIDATION_ERROR' });
      return;
    }

    const result = await confirmFocusCheckin(pool, idCheck.data, req.auth!.user.id);
    if (!result) {
      res.status(404).json({ error: 'Focus session not found.', code: 'NOT_FOUND' });
      return;
    }
    void emitStudentDomainEvent(pool, req.auth!.user.id, 'focus:updated', {
      studentId: req.auth!.user.id,
      action: 'checkin',
      sessionId: idCheck.data,
    }).catch(() => undefined);
    res.status(200).json(result);
  }));

  router.post('/sessions/:id/stop', requireRole(pool, 'student'), asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid session ID.', code: 'VALIDATION_ERROR' });
      return;
    }

    const result = await stopFocusSession(pool, idCheck.data, req.auth!.user.id);
    if (!result) {
      res.status(404).json({ error: 'Focus session not found.', code: 'NOT_FOUND' });
      return;
    }

    if (!result.autoStopped) {
      await recordAuditEvent(pool, {
        actorUserId: req.auth!.user.id,
        targetUserId: req.auth!.user.id,
        action: 'focus.session_stopped',
        outcome: 'success',
        details: {
          sessionId: result.session.id,
          courseCode: result.session.courseCode,
          reason: 'manual',
          durationSeconds: result.session.durationSeconds,
        },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });
    }
    void notifyAppStudyFinished(pool, {
      sessionId: result.session.id,
      studentId: req.auth!.user.id,
      studentName: req.auth!.user.displayName,
      courseCode: result.session.courseCode,
      durationSeconds: result.session.durationSeconds,
    }).catch(() => undefined);
    void emitStudentDomainEvent(pool, req.auth!.user.id, 'focus:updated', {
      studentId: req.auth!.user.id,
      action: 'stopped',
      sessionId: result.session.id,
    }).catch(() => undefined);
    void emitStudentDomainEvent(pool, req.auth!.user.id, 'dashboard:updated', {
      studentId: req.auth!.user.id,
    }).catch(() => undefined);
    res.status(200).json(result);
  }));

  // DELETE /api/focus/sessions/:id — soft-deletes session and logs audit event
  router.delete('/sessions/:id', requireRole(pool, 'student'), asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid session ID.', code: 'VALIDATION_ERROR' });
      return;
    }

    const deleted = await softDeleteFocusSession(pool, idCheck.data, req.auth!.user.id);
    if (!deleted) {
      res.status(404).json({ error: 'Focus session not found.', code: 'NOT_FOUND' });
      return;
    }

    await recordAuditEvent(pool, {
      actorUserId: req.auth!.user.id,
      targetUserId: req.auth!.user.id,
      action: 'focus.session_deleted',
      outcome: 'success',
      details: {
        sessionId: idCheck.data,
        courseCode: deleted.courseCode,
        durationSeconds: deleted.durationSeconds,
        startedAt: deleted.startedAt,
        status: deleted.status,
      },
      ipAddress: getClientIp(req),
      userAgent: getUserAgent(req),
    });

    void emitStudentDomainEvent(pool, req.auth!.user.id, 'focus:updated', {
      studentId: req.auth!.user.id,
      action: 'deleted',
      sessionId: idCheck.data,
    }).catch(() => undefined);
    void emitStudentDomainEvent(pool, req.auth!.user.id, 'dashboard:updated', {
      studentId: req.auth!.user.id,
    }).catch(() => undefined);

    res.status(200).json({ ok: true, deleted });
  }));

  return router;
}
