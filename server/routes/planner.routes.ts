import crypto from 'node:crypto';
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
import { formatDoualaDateKey } from '../modules/focus/doualaTime.js';
import {
  createPlannerDeadline,
  deletePlannerDeadline,
  generateAndSaveTodayPlan,
  getParentPlannerView,
  getStudentPlannerView,
  respondToPlanItem,
  restoreSuppressedSubject,
  updatePlannerDeadline,
  upsertPlannerCheckin,
  upsertPlannerSettings,
} from '../modules/planner/planner.service.js';
import { canViewerAccessStudent, listStudentsForViewer } from '../modules/users/users.service.js';

const uuidSchema = z.string().uuid();
const hhmmSchema = z
  .string()
  .trim()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Time must use HH:MM (24-hour format).');
const dateKeySchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must use YYYY-MM-DD format.');

const commitmentSchema = z.object({
  id: z.string().trim().min(1).max(64).optional(),
  label: z.string().trim().min(1, 'Commitment name is required.').max(100),
  days: z.array(z.coerce.number().int().min(0).max(6)).min(1, 'Select at least one day.'),
  startTime: hhmmSchema,
  endTime: hhmmSchema,
});

const relaxSchema = z.object({
  id: z.string().trim().min(1).max(64).optional(),
  label: z.string().trim().min(1, 'Activity name is required.').max(100),
  durationMinutes: z.coerce.number().int().min(10).max(60).optional().default(25),
});

const settingsSchema = z.object({
  usualLeaveTime: hhmmSchema,
  usualReturnTime: hhmmSchema,
  bedtime: hhmmSchema,
  fixedCommitments: z.array(commitmentSchema).max(20).optional().default([]),
  relaxationActivities: z.array(relaxSchema).max(15).optional().default([]),
});

const checkinSchema = z.object({
  isSchoolDay: z.boolean(),
  returnTime: hhmmSchema.nullable().optional(),
  energy: z.enum(['low', 'ok', 'high']),
  heavyDay: z.boolean().optional().default(false),
});

const createDeadlineSchema = z.object({
  courseCode: z
    .string()
    .trim()
    .min(1, 'Course code is required.')
    .max(32)
    .transform((v) => v.toUpperCase()),
  courseName: z.string().trim().min(1, 'Course name is required.').max(160),
  kind: z.enum(['exam', 'assignment']),
  title: z.string().trim().min(1, 'Title is required.').max(180),
  dueDate: dateKeySchema,
  notes: z.string().trim().max(500).nullable().optional(),
});

const updateDeadlineSchema = z.object({
  courseCode: z
    .string()
    .trim()
    .min(1)
    .max(32)
    .transform((v) => v.toUpperCase())
    .optional(),
  courseName: z.string().trim().min(1).max(160).optional(),
  kind: z.enum(['exam', 'assignment']).optional(),
  title: z.string().trim().min(1).max(180).optional(),
  dueDate: dateKeySchema.optional(),
  notes: z.string().trim().max(500).nullable().optional(),
  isCompleted: z.boolean().optional(),
});

const restoreSchema = z.object({
  subjectKey: z.string().trim().min(1).max(120),
});

export function createPlannerRouter(
  pool: pg.Pool,
  requireAuth: ReturnType<typeof createAuthMiddleware>,
): Router {
  const router = Router();
  router.use((req, res, next) => void requireAuth(req, res, next));

  // GET /api/planner?studentId=<uuid>
  // Student: full planner (settings, private check-in, exams, today's plan, adherence).
  // Parent/Admin: strictly exams/assignments and adherence ONLY (never energy check-ins).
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
          details: { path: req.originalUrl, reason: 'student_other_planner_read' },
          ipAddress: getClientIp(req),
          userAgent: getUserAgent(req),
        });
        res.status(403).json({
          error: 'You can only view your own study planner.',
          code: 'FORBIDDEN',
        });
        return;
      }
      const studentView = await getStudentPlannerView(pool, viewer.id);
      res.status(200).json({ role: 'student', students: [], studentView, parentView: null });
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
          details: { path: req.originalUrl, reason: 'unauthorized_planner_read' },
          ipAddress: getClientIp(req),
          userAgent: getUserAgent(req),
        });
        res.status(403).json({
          error: 'You do not have permission to view this student\'s study planner.',
          code: 'FORBIDDEN',
        });
        return;
      }
      targetStudentId = idCheck.data;
    } else {
      targetStudentId = students[0]?.id ?? null;
    }

    const parentView = targetStudentId ? await getParentPlannerView(pool, targetStudentId) : null;
    res.status(200).json({ role: viewer.role, students, studentView: null, parentView });
  }));

  // Student-only routes: settings, private energy check-in, exams CRUD, plan generation, accept/postpone/dismiss
  router.put('/settings', requireRole(pool, 'student'), asyncHandler(async (req, res) => {
    const parsed = settingsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid planner settings.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }

    const settings = await upsertPlannerSettings(pool, req.auth!.user.id, {
      usualLeaveTime: parsed.data.usualLeaveTime,
      usualReturnTime: parsed.data.usualReturnTime,
      bedtime: parsed.data.bedtime,
      fixedCommitments: parsed.data.fixedCommitments.map((c) => ({
        id: c.id || crypto.randomUUID(),
        label: c.label,
        days: Array.from(new Set(c.days)).sort(),
        startTime: c.startTime,
        endTime: c.endTime,
      })),
      relaxationActivities: parsed.data.relaxationActivities.map((a) => ({
        id: a.id || crypto.randomUUID(),
        label: a.label,
        durationMinutes: a.durationMinutes,
      })),
    });

    await recordAuditEvent(pool, {
      actorUserId: req.auth!.user.id,
      targetUserId: req.auth!.user.id,
      action: 'planner.settings_updated',
      outcome: 'success',
      details: {
        usualReturnTime: settings.usualReturnTime,
        bedtime: settings.bedtime,
        commitmentCount: settings.fixedCommitments.length,
        relaxationCount: settings.relaxationActivities.length,
      },
      ipAddress: getClientIp(req),
      userAgent: getUserAgent(req),
    });

    res.status(200).json({ settings });
  }));

  // Strictly private to the student (parents/admins blocked with 403)
  router.get('/checkin', requireRole(pool, 'student'), asyncHandler(async (req, res) => {
    const view = await getStudentPlannerView(pool, req.auth!.user.id);
    res.status(200).json({ checkin: view.checkin });
  }));

  router.put('/checkin', requireRole(pool, 'student'), asyncHandler(async (req, res) => {
    const parsed = checkinSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid check-in.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }

    const planDate = formatDoualaDateKey(Date.now());
    const checkin = await upsertPlannerCheckin(pool, req.auth!.user.id, {
      planDate,
      isSchoolDay: parsed.data.isSchoolDay,
      returnTime: parsed.data.isSchoolDay ? parsed.data.returnTime ?? null : null,
      energy: parsed.data.energy,
      heavyDay: parsed.data.heavyDay,
    });

    // Automatically regenerate today's plan from the fresh check-in
    const { plan, suppressed } = await generateAndSaveTodayPlan(pool, req.auth!.user.id, {
      overrideCheckin: checkin,
    });

    res.status(200).json({ checkin, plan, suppressed });
  }));

  router.post('/generate', requireRole(pool, 'student'), asyncHandler(async (req, res) => {
    const { plan, suppressed } = await generateAndSaveTodayPlan(pool, req.auth!.user.id);
    res.status(200).json({ plan, suppressed });
  }));

  router.post('/exams', requireRole(pool, 'student'), asyncHandler(async (req, res) => {
    const parsed = createDeadlineSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid exam or assignment.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }

    const deadline = await createPlannerDeadline(pool, req.auth!.user.id, parsed.data);
    await recordAuditEvent(pool, {
      actorUserId: req.auth!.user.id,
      targetUserId: req.auth!.user.id,
      action: 'planner.deadline_added',
      outcome: 'success',
      details: {
        deadlineId: deadline.id,
        courseCode: deadline.courseCode,
        kind: deadline.kind,
        dueDate: deadline.dueDate,
      },
      ipAddress: getClientIp(req),
      userAgent: getUserAgent(req),
    });

    res.status(201).json({ deadline });
  }));

  router.patch('/exams/:id', requireRole(pool, 'student'), asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid deadline ID.', code: 'VALIDATION_ERROR' });
      return;
    }
    const parsed = updateDeadlineSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid update payload.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }

    const deadline = await updatePlannerDeadline(pool, req.auth!.user.id, idCheck.data, parsed.data);
    if (!deadline) {
      res.status(404).json({ error: 'Exam or assignment not found.', code: 'NOT_FOUND' });
      return;
    }
    res.status(200).json({ deadline });
  }));

  router.delete('/exams/:id', requireRole(pool, 'student'), asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid deadline ID.', code: 'VALIDATION_ERROR' });
      return;
    }
    const deleted = await deletePlannerDeadline(pool, req.auth!.user.id, idCheck.data);
    if (!deleted) {
      res.status(404).json({ error: 'Exam or assignment not found.', code: 'NOT_FOUND' });
      return;
    }
    res.status(200).json({ ok: true });
  }));

  // Accept starts the Focus Timer for study items
  router.post('/items/:itemId/accept', requireRole(pool, 'student'), asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.itemId);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid plan item ID.', code: 'VALIDATION_ERROR' });
      return;
    }
    const result = await respondToPlanItem(pool, req.auth!.user.id, idCheck.data, 'accepted');
    if (!result.ok) {
      res.status(404).json({ error: result.error, code: result.code });
      return;
    }

    if (result.session) {
      await recordAuditEvent(pool, {
        actorUserId: req.auth!.user.id,
        targetUserId: req.auth!.user.id,
        action: 'focus.session_started',
        outcome: 'success',
        details: {
          sessionId: result.session.id,
          courseCode: result.session.courseCode,
          source: 'planner_accept',
        },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });
    }

    res.status(200).json({
      item: result.item,
      session: result.session,
      activeTimerConflict: Boolean(result.activeTimerConflict),
    });
  }));

  router.post('/items/:itemId/postpone', requireRole(pool, 'student'), asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.itemId);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid plan item ID.', code: 'VALIDATION_ERROR' });
      return;
    }
    const result = await respondToPlanItem(pool, req.auth!.user.id, idCheck.data, 'postponed');
    if (!result.ok) {
      res.status(404).json({ error: result.error, code: result.code });
      return;
    }
    res.status(200).json({ item: result.item });
  }));

  router.post('/items/:itemId/dismiss', requireRole(pool, 'student'), asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.itemId);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid plan item ID.', code: 'VALIDATION_ERROR' });
      return;
    }
    const result = await respondToPlanItem(pool, req.auth!.user.id, idCheck.data, 'dismissed');
    if (!result.ok) {
      res.status(404).json({ error: result.error, code: result.code });
      return;
    }
    res.status(200).json({ item: result.item });
  }));

  router.post('/suppressed/restore', requireRole(pool, 'student'), asyncHandler(async (req, res) => {
    const parsed = restoreSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid subjectKey.', code: 'VALIDATION_ERROR' });
      return;
    }
    const planDate = formatDoualaDateKey(Date.now());
    await restoreSuppressedSubject(pool, req.auth!.user.id, parsed.data.subjectKey, planDate);
    res.status(200).json({ ok: true });
  }));

  return router;
}
