import crypto from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import type pg from 'pg';
import { z } from 'zod';
import { asyncHandler } from '../middleware/asyncHandler.js';
import {
  getClientIp,
  getUserAgent,
  requireRole,
  type createAuthMiddleware,
} from '../middleware/auth.js';
import { createReadOnlyYearGuard } from '../middleware/readOnlyYear.js';
import {
  getAiAvailabilitySummary,
  type AiEnvConfig,
} from '../modules/ai/aiService.js';
import {
  draftPlannerFromNaturalText,
  getCachedOrGeneratePlannerInsights,
} from '../modules/ai/plannerAi.service.js';
import { readExamTimetableFile } from '../modules/ai/timetableAi.service.js';
import { recordAuditEvent } from '../modules/audit/audit.service.js';
import { formatDoualaDateKey } from '../modules/focus/doualaTime.js';
import {
  notifyAppStudyStarted,
} from '../modules/notifications/appNotifications.service.js';
import {
  createPlannerDeadline,
  deletePlannerDeadline,
  editPlanItemTime,
  generateAndSaveTodayPlan,
  getParentPlannerView,
  getStudentPlannerView,
  respondToPlanItem,
  restoreSuppressedSubject,
  updatePlannerDeadline,
  upsertPlannerCheckin,
  upsertPlannerSettings,
} from '../modules/planner/planner.service.js';
import { emitStudentDomainEvent } from '../modules/realtime/liveEvents.js';
import { canViewerAccessStudent, listStudentsForViewer } from '../modules/users/users.service.js';

const MAX_TIMETABLE_BYTES = 10 * 1024 * 1024;
const timetableUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_TIMETABLE_BYTES,
    files: 1,
    fields: 4,
  },
});

function handleTimetableUpload(req: Request, res: Response, next: NextFunction): void {
  timetableUpload.single('file')(req, res, (err: unknown) => {
    if (!err) {
      next();
      return;
    }
    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
      res.status(413).json({ error: 'Timetable file exceeds 10 MB.', code: 'FILE_TOO_LARGE' });
      return;
    }
    res.status(400).json({ error: 'Invalid timetable upload request.', code: 'UPLOAD_ERROR' });
  });
}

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

const mealSchema = z.object({
  id: z.string().trim().min(1).max(64).optional(),
  label: z.string().trim().min(1, 'Meal name is required.').max(60),
  startTime: hhmmSchema,
  endTime: hhmmSchema,
});

const weekdaySchoolWindowSchema = z.object({
  enabled: z.boolean(),
  startTime: hhmmSchema,
  endTime: hhmmSchema,
});

const sessionWindowSchema = z.object({
  startTime: hhmmSchema,
  endTime: hhmmSchema,
});

const settingsSchema = z.object({
  usualLeaveTime: hhmmSchema,
  usualReturnTime: hhmmSchema,
  bedtime: hhmmSchema,
  wakeTime: hhmmSchema.optional(),
  weekdaySchoolHours: z.record(z.string(), weekdaySchoolWindowSchema).optional(),
  meals: z.array(mealSchema).max(6).optional(),
  preferredSessions: z.array(z.enum(['morning', 'afternoon', 'night'])).min(1).max(3).optional(),
  sessionWindows: z
    .object({
      morning: sessionWindowSchema.optional(),
      afternoon: sessionWindowSchema.optional(),
      night: sessionWindowSchema.optional(),
    })
    .optional(),
  preferredBlockMinutes: z.coerce.number().int().min(25).max(90).optional(),
  fixedCommitments: z.array(commitmentSchema).max(20).optional().default([]),
  relaxationActivities: z.array(relaxSchema).max(15).optional().default([]),
});

const checkinSchema = z.object({
  dayType: z.enum(['school_day', 'free_day', 'weekend', 'holiday']).optional(),
  isSchoolDay: z.boolean(),
  returnTime: hhmmSchema.nullable().optional(),
  energy: z.enum(['low', 'ok', 'high']),
  heavyDay: z.boolean().optional().default(false),
});

const generatePlanSchema = z.object({
  instruction: z.string().trim().max(300).nullable().optional(),
  refresh: z.boolean().optional().default(false),
});

const editPlanItemTimeSchema = z.object({
  startTime: hhmmSchema,
  endTime: hhmmSchema,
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

const aiDraftSchema = z.object({
  text: z.string().trim().min(2, 'Type a short update first.').max(600),
});

const aiInsightsSchema = z.object({
  refresh: z.boolean().optional().default(false),
});

const batchCreateExamsSchema = z.object({
  exams: z.array(createDeadlineSchema).min(1).max(40),
});

export function createPlannerRouter(
  pool: pg.Pool,
  requireAuth: ReturnType<typeof createAuthMiddleware>,
  aiEnv: AiEnvConfig = {},
): Router {
  const router = Router();
  router.use((req, res, next) => void requireAuth(req, res, next));
  router.use(createReadOnlyYearGuard(pool));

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
      wakeTime: parsed.data.wakeTime,
      weekdaySchoolHours: parsed.data.weekdaySchoolHours,
      meals: parsed.data.meals?.map((m, idx) => ({
        id: m.id || `meal-${idx + 1}`,
        label: m.label,
        startTime: m.startTime,
        endTime: m.endTime,
      })),
      preferredSessions: parsed.data.preferredSessions,
      sessionWindows: parsed.data.sessionWindows,
      preferredBlockMinutes: parsed.data.preferredBlockMinutes,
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
        wakeTime: settings.wakeTime,
        preferredBlockMinutes: settings.preferredBlockMinutes,
        commitmentCount: settings.fixedCommitments.length,
        relaxationCount: settings.relaxationActivities.length,
      },
      ipAddress: getClientIp(req),
      userAgent: getUserAgent(req),
    });

    void emitStudentDomainEvent(
      pool,
      req.auth!.user.id,
      'planner:updated',
      { studentId: req.auth!.user.id, action: 'settings' },
      { studentOnly: true },
    ).catch(() => undefined);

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
    const dayType = parsed.data.dayType ?? (parsed.data.isSchoolDay ? 'school_day' : 'free_day');
    const isSchoolDay = dayType === 'school_day';
    const checkin = await upsertPlannerCheckin(pool, req.auth!.user.id, {
      planDate,
      dayType,
      isSchoolDay,
      returnTime: isSchoolDay ? parsed.data.returnTime ?? null : null,
      energy: parsed.data.energy,
      heavyDay: parsed.data.heavyDay,
    });

    // Automatically regenerate today's plan from the fresh check-in (using AI when enabled + fallback rules)
    const { plan, suppressed } = await generateAndSaveTodayPlan(pool, req.auth!.user.id, {
      overrideCheckin: checkin,
      aiEnv,
    });

    void emitStudentDomainEvent(
      pool,
      req.auth!.user.id,
      'planner:updated',
      { studentId: req.auth!.user.id, action: 'checkin' },
      { studentOnly: true },
    ).catch(() => undefined);

    res.status(200).json({ checkin, plan, suppressed });
  }));

  router.post('/generate', requireRole(pool, 'student'), asyncHandler(async (req, res) => {
    const parsed = generatePlanSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid generate options.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }
    const { plan, suppressed } = await generateAndSaveTodayPlan(pool, req.auth!.user.id, {
      aiEnv,
      instruction: parsed.data.instruction ?? null,
      refresh: parsed.data.refresh || Boolean(parsed.data.instruction),
    });
    void emitStudentDomainEvent(
      pool,
      req.auth!.user.id,
      'planner:updated',
      { studentId: req.auth!.user.id, action: 'generated' },
      { studentOnly: true },
    ).catch(() => undefined);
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

    void emitStudentDomainEvent(pool, req.auth!.user.id, 'planner:updated', {
      studentId: req.auth!.user.id,
      action: 'deadline',
    }).catch(() => undefined);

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
    void emitStudentDomainEvent(pool, req.auth!.user.id, 'planner:updated', {
      studentId: req.auth!.user.id,
      action: 'deadline',
    }).catch(() => undefined);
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
    void emitStudentDomainEvent(pool, req.auth!.user.id, 'planner:updated', {
      studentId: req.auth!.user.id,
      action: 'deadline',
    }).catch(() => undefined);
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
      void notifyAppStudyStarted(pool, {
        studentId: req.auth!.user.id,
        studentName: req.auth!.user.displayName,
        courseCode: result.session.courseCode,
        courseName: result.session.courseName,
      }).catch(() => undefined);
      void emitStudentDomainEvent(pool, req.auth!.user.id, 'focus:updated', {
        studentId: req.auth!.user.id,
        action: 'started',
        sessionId: result.session.id,
      }).catch(() => undefined);
      void emitStudentDomainEvent(pool, req.auth!.user.id, 'dashboard:updated', {
        studentId: req.auth!.user.id,
      }).catch(() => undefined);
    }
    void emitStudentDomainEvent(
      pool,
      req.auth!.user.id,
      'planner:updated',
      { studentId: req.auth!.user.id, action: 'item_accepted' },
      { studentOnly: true },
    ).catch(() => undefined);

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
    void emitStudentDomainEvent(
      pool,
      req.auth!.user.id,
      'planner:updated',
      { studentId: req.auth!.user.id, action: 'item_postponed' },
      { studentOnly: true },
    ).catch(() => undefined);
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
    void emitStudentDomainEvent(
      pool,
      req.auth!.user.id,
      'planner:updated',
      { studentId: req.auth!.user.id, action: 'item_dismissed' },
      { studentOnly: true },
    ).catch(() => undefined);
    res.status(200).json({ item: result.item });
  }));

  router.patch('/items/:itemId', requireRole(pool, 'student'), asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.itemId);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid plan item ID.', code: 'VALIDATION_ERROR' });
      return;
    }
    const parsed = editPlanItemTimeSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid start or end time.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }
    const result = await editPlanItemTime(
      pool,
      req.auth!.user.id,
      idCheck.data,
      parsed.data.startTime,
      parsed.data.endTime,
    );
    if (!result.ok) {
      res.status(result.code === 'NOT_FOUND' ? 404 : 400).json({ error: result.error, code: result.code });
      return;
    }
    void emitStudentDomainEvent(
      pool,
      req.auth!.user.id,
      'planner:updated',
      { studentId: req.auth!.user.id, action: 'item_edited' },
      { studentOnly: true },
    ).catch(() => undefined);
    res.status(200).json({ item: result.item, plannedStudyMinutes: result.plannedStudyMinutes });
  }));

  router.post('/suppressed/restore', requireRole(pool, 'student'), asyncHandler(async (req, res) => {
    const parsed = restoreSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid subjectKey.', code: 'VALIDATION_ERROR' });
      return;
    }
    const planDate = formatDoualaDateKey(Date.now());
    await restoreSuppressedSubject(pool, req.auth!.user.id, parsed.data.subjectKey, planDate);
    void emitStudentDomainEvent(
      pool,
      req.auth!.user.id,
      'planner:updated',
      { studentId: req.auth!.user.id, action: 'restored' },
      { studentOnly: true },
    ).catch(() => undefined);
    res.status(200).json({ ok: true });
  }));

  // ===== Phase 10b AI Planner Extras (strictly student-only) =====

  router.get('/ai-status', requireRole(pool, 'student'), asyncHandler(async (_req, res) => {
    const availability = await getAiAvailabilitySummary(pool, aiEnv);
    res.status(200).json({ availability });
  }));

  // Parses natural text like "I'm tired, test Friday" into a DRAFT only — never saves automatically
  router.post('/ai-draft', requireRole(pool, 'student'), asyncHandler(async (req, res) => {
    const parsed = aiDraftSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Please enter a short message.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }
    const studentView = await getStudentPlannerView(pool, req.auth!.user.id);
    const result = await draftPlannerFromNaturalText(pool, req.auth!.user.id, aiEnv, parsed.data.text, {
      todayDate: studentView.todayDate,
      courses: studentView.courses.map((c) => ({ courseCode: c.courseCode, courseName: c.courseName })),
    });
    if (!result.ok) {
      res.status(result.status).json({ error: result.error, code: result.code });
      return;
    }
    await recordAuditEvent(pool, {
      actorUserId: req.auth!.user.id,
      targetUserId: req.auth!.user.id,
      action: 'planner.ai_draft_parsed',
      outcome: 'success',
      details: {
        hasCheckin: Boolean(result.draft.checkin),
        examCount: result.draft.exams.length,
        providerName: result.provider.name,
      },
      ipAddress: getClientIp(req),
      userAgent: getUserAgent(req),
    });
    res.status(200).json({ draft: result.draft, provider: result.provider });
  }));

  // Cached short "why this plan" + suggested topic per course from notes & quiz mistakes
  router.post('/ai-insights', requireRole(pool, 'student'), asyncHandler(async (req, res) => {
    const parsed = aiInsightsSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid request.', code: 'VALIDATION_ERROR' });
      return;
    }
    const studentView = await getStudentPlannerView(pool, req.auth!.user.id);
    if (!studentView.plan) {
      res.status(400).json({
        error: "Build today's plan first before generating topic suggestions.",
        code: 'NO_PLAN',
      });
      return;
    }
    const insights = await getCachedOrGeneratePlannerInsights(
      pool,
      req.auth!.user.id,
      studentView.plan,
      aiEnv,
      { refresh: parsed.data.refresh },
    );
    res.status(200).json({ insights });
  }));

  // Exam timetable reader (PDF or photo). Photos/scanned PDFs require explicit consent first!
  router.post(
    '/timetable/read',
    requireRole(pool, 'student'),
    handleTimetableUpload,
    asyncHandler(async (req, res) => {
      const file = req.file;
      if (!file) {
        res.status(400).json({ error: 'Upload a PDF or image exam timetable.', code: 'MISSING_FILE' });
        return;
      }
      const consentRaw = req.body?.consentConfirmed;
      const consentConfirmed = consentRaw === true || consentRaw === 'true' || consentRaw === '1';
      const viewer = req.auth!.user;
      const todayDate = formatDoualaDateKey(Date.now());

      const outcome = await readExamTimetableFile(pool, viewer.id, aiEnv, {
        buffer: file.buffer,
        originalFilename: file.originalname,
        consentConfirmed,
        studentNames: [viewer.displayName],
        studentUsernames: [viewer.username],
        todayDate,
      });

      if (!outcome.ok) {
        res.status(outcome.status).json({ error: outcome.error, code: outcome.code });
        return;
      }
      if (outcome.requiresConsent) {
        res.status(200).json({
          requiresConsent: true,
          fileKind: outcome.fileKind,
          message: outcome.message,
        });
        return;
      }

      await recordAuditEvent(pool, {
        actorUserId: viewer.id,
        targetUserId: viewer.id,
        action: 'planner.timetable_read',
        outcome: 'success',
        details: {
          examCount: outcome.exams.length,
          cached: outcome.cached,
          redactionCount: outcome.redactionCount,
          providerName: outcome.provider.name,
        },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });

      res.status(200).json({
        requiresConsent: false,
        exams: outcome.exams,
        notes: outcome.notes,
        cached: outcome.cached,
        redactionCount: outcome.redactionCount,
        provider: outcome.provider,
      });
    }),
  );

  // Batch save confirmed exams from the timetable reader
  router.post('/exams/batch', requireRole(pool, 'student'), asyncHandler(async (req, res) => {
    const parsed = batchCreateExamsSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid exams list.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }
    const created = [];
    for (const item of parsed.data.exams) {
      created.push(await createPlannerDeadline(pool, req.auth!.user.id, item));
    }
    await recordAuditEvent(pool, {
      actorUserId: req.auth!.user.id,
      targetUserId: req.auth!.user.id,
      action: 'planner.timetable_imported',
      outcome: 'success',
      details: { count: created.length },
      ipAddress: getClientIp(req),
      userAgent: getUserAgent(req),
    });
    void emitStudentDomainEvent(pool, req.auth!.user.id, 'planner:updated', {
      studentId: req.auth!.user.id,
      action: 'deadline',
    }).catch(() => undefined);
    res.status(201).json({ deadlines: created });
  }));

  return router;
}
