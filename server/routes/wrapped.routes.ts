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
import { normalizeSelectableYear } from '../modules/academics/academicYearScope.js';
import { recordAuditEvent } from '../modules/audit/audit.service.js';
import { canViewerAccessStudent, listStudentsForViewer } from '../modules/users/users.service.js';
import {
  createWrappedPeriod,
  deleteWrappedPeriod,
  getWrappedPeriodById,
  getWrappedReportForPeriod,
  getYearlyWrappedReport,
  listWrappedAvailableAcademicYears,
  listWrappedPeriodsForStudent,
  updateWrappedPeriod,
} from '../modules/wrapped/wrapped.service.js';
import { FOCUS_TIMEZONE } from '../modules/focus/doualaTime.js';
import {
  canonicalSemesterName,
  normalizeAcademicYearKey,
} from '../modules/wrapped/wrappedEngine.js';

const uuidSchema = z.string().uuid();
const dateKeySchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must use YYYY-MM-DD format.');

const semesterEnumSchema = z.enum(['First Semester', 'Second Semester']);

const createPeriodSchema = z
  .object({
    studentId: uuidSchema,
    label: z.string().trim().min(1, 'Semester label is required.').max(120),
    startDate: dateKeySchema,
    endDate: dateKeySchema,
    academicYear: z.string().trim().min(4, 'Academic year is required (e.g. 2025/2026).').max(32),
    semesterName: semesterEnumSchema,
  })
  .refine((data) => data.endDate >= data.startDate, {
    message: 'End date must be on or after the start date.',
    path: ['endDate'],
  });

const updatePeriodSchema = z.object({
  label: z.string().trim().min(1, 'Semester label is required.').max(120).optional(),
  startDate: dateKeySchema.optional(),
  endDate: dateKeySchema.optional(),
  academicYear: z.string().trim().min(4).max(32).nullable().optional(),
  semesterName: semesterEnumSchema.nullable().optional(),
});

export function createWrappedRouter(
  pool: pg.Pool,
  requireAuth: ReturnType<typeof createAuthMiddleware>,
): Router {
  const router = Router();
  router.use((req, res, next) => void requireAuth(req, res, next));
  router.use(createReadOnlyYearGuard(pool));

  // GET /api/wrapped?studentId=<uuid>&periodId=<uuid>&preview=1
  router.get('/', asyncHandler(async (req, res) => {
    const viewer = req.auth!.user;
    const rawStudentId =
      typeof req.query.studentId === 'string' && req.query.studentId !== 'all'
        ? req.query.studentId
        : undefined;
    const rawPeriodId =
      typeof req.query.periodId === 'string' && req.query.periodId.trim()
        ? req.query.periodId.trim()
        : undefined;
    const wantsPreview = req.query.preview === '1' || req.query.preview === 'true';

    let targetStudentId: string | null = null;
    let students: Awaited<ReturnType<typeof listStudentsForViewer>> = [];

    if (viewer.role === 'student') {
      if (rawStudentId && rawStudentId !== viewer.id) {
        await recordAuditEvent(pool, {
          actorUserId: viewer.id,
          targetUserId: rawStudentId,
          action: 'authz.denied',
          outcome: 'denied',
          details: { path: req.originalUrl, reason: 'student_other_wrapped_read' },
          ipAddress: getClientIp(req),
          userAgent: getUserAgent(req),
        });
        res.status(403).json({
          error: 'You can only view your own Semester Wrapped.',
          code: 'FORBIDDEN',
        });
        return;
      }
      targetStudentId = viewer.id;
    } else {
      students = await listStudentsForViewer(pool, viewer);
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
            details: { path: req.originalUrl, reason: 'unauthorized_wrapped_read' },
            ipAddress: getClientIp(req),
            userAgent: getUserAgent(req),
          });
          res.status(403).json({
            error: 'You do not have permission to view this student\'s Semester Wrapped.',
            code: 'FORBIDDEN',
          });
          return;
        }
        targetStudentId = idCheck.data;
      } else {
        targetStudentId = students[0]?.id ?? null;
      }
    }

    if (!targetStudentId) {
      res.status(200).json({
        role: viewer.role,
        timezone: FOCUS_TIMEZONE,
        students,
        selectedStudentId: null,
        availableAcademicYears: [],
        periods: [],
        report: null,
      });
      return;
    }

    // Auto-sync any active semester dates saved in Academics if that semester isn't in Wrapped yet
    const allPeriods = await listWrappedPeriodsForStudent(pool, targetStudentId);
    const availableAcademicYears = await listWrappedAvailableAcademicYears(
      pool,
      targetStudentId,
      allPeriods,
    );

    const viewYearFilter = normalizeSelectableYear(extractRequestedViewYear(req));
    const periods = viewYearFilter
      ? allPeriods.filter((p) => normalizeAcademicYearKey(p.academicYear) === viewYearFilter)
      : allPeriods;

    const rawAcademicYear =
      typeof req.query.academicYear === 'string' && req.query.academicYear.trim()
        ? normalizeAcademicYearKey(req.query.academicYear)
        : viewYearFilter;
    const rawSemester =
      typeof req.query.semester === 'string' && req.query.semester.trim()
        ? canonicalSemesterName(req.query.semester)
        : null;

    let selectedPeriod: (typeof periods)[number] | null = periods[0] ?? null;
    if (rawPeriodId) {
      const pidCheck = uuidSchema.safeParse(rawPeriodId);
      if (!pidCheck.success) {
        res.status(400).json({ error: 'Invalid periodId.', code: 'VALIDATION_ERROR' });
        return;
      }
      const matched = periods.find((p) => p.id === pidCheck.data);
      if (!matched) {
        res.status(404).json({ error: 'Semester period not found for this student.', code: 'NOT_FOUND' });
        return;
      }
      selectedPeriod = matched;
    } else if (rawAcademicYear && rawSemester) {
      selectedPeriod =
        periods.find(
          (p) =>
            normalizeAcademicYearKey(p.academicYear) === rawAcademicYear &&
            canonicalSemesterName(p.semesterName) === rawSemester,
        ) ?? null;
    } else if (rawAcademicYear) {
      const inYear = periods.filter((p) => normalizeAcademicYearKey(p.academicYear) === rawAcademicYear);
      selectedPeriod = inYear[0] ?? null;
    }

    const allowEarlyPreview = viewer.role === 'admin' && wantsPreview;
    const report = selectedPeriod
      ? await getWrappedReportForPeriod(pool, selectedPeriod, { allowEarlyPreview })
      : null;

    res.status(200).json({
      role: viewer.role,
      timezone: FOCUS_TIMEZONE,
      students,
      selectedStudentId: targetStudentId,
      availableAcademicYears: viewYearFilter ? [viewYearFilter] : availableAcademicYears,
      periods,
      report,
    });
  }));

  // GET /api/wrapped/yearly?studentId=<uuid>&academicYear=<year>&preview=1
  router.get('/yearly', asyncHandler(async (req, res) => {
    const viewer = req.auth!.user;
    const rawStudentId =
      typeof req.query.studentId === 'string' && req.query.studentId !== 'all'
        ? req.query.studentId
        : undefined;
    const wantsPreview = req.query.preview === '1' || req.query.preview === 'true';

    let targetStudentId: string | null = null;
    let students: Awaited<ReturnType<typeof listStudentsForViewer>> = [];

    if (viewer.role === 'student') {
      if (rawStudentId && rawStudentId !== viewer.id) {
        await recordAuditEvent(pool, {
          actorUserId: viewer.id,
          targetUserId: rawStudentId,
          action: 'authz.denied',
          outcome: 'denied',
          details: { path: req.originalUrl, reason: 'student_other_yearly_wrapped_read' },
          ipAddress: getClientIp(req),
          userAgent: getUserAgent(req),
        });
        res.status(403).json({
          error: 'You can only view your own Yearly Wrapped.',
          code: 'FORBIDDEN',
        });
        return;
      }
      targetStudentId = viewer.id;
    } else {
      students = await listStudentsForViewer(pool, viewer);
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
            details: { path: req.originalUrl, reason: 'unauthorized_yearly_wrapped_read' },
            ipAddress: getClientIp(req),
            userAgent: getUserAgent(req),
          });
          res.status(403).json({
            error: 'You do not have permission to view this student\'s Yearly Wrapped.',
            code: 'FORBIDDEN',
          });
          return;
        }
        targetStudentId = idCheck.data;
      } else {
        targetStudentId = students[0]?.id ?? null;
      }
    }

    if (!targetStudentId) {
      res.status(200).json({
        role: viewer.role,
        timezone: FOCUS_TIMEZONE,
        students,
        selectedStudentId: null,
        availableAcademicYears: [],
        report: null,
      });
      return;
    }

    const allPeriods = await listWrappedPeriodsForStudent(pool, targetStudentId);
    const availableAcademicYears = await listWrappedAvailableAcademicYears(
      pool,
      targetStudentId,
      allPeriods,
    );

    const viewYearFilter = normalizeSelectableYear(extractRequestedViewYear(req));
    const rawAcademicYear =
      viewYearFilter ??
      (typeof req.query.academicYear === 'string' && req.query.academicYear.trim()
        ? normalizeAcademicYearKey(req.query.academicYear)
        : null) ??
      availableAcademicYears[0] ??
      null;

    if (!rawAcademicYear) {
      res.status(200).json({
        role: viewer.role,
        timezone: FOCUS_TIMEZONE,
        students,
        selectedStudentId: targetStudentId,
        availableAcademicYears,
        report: null,
      });
      return;
    }

    const allowEarlyPreview = viewer.role === 'admin' && wantsPreview;
    const report = await getYearlyWrappedReport(pool, targetStudentId, rawAcademicYear, {
      allowEarlyPreview,
    });

    res.status(200).json({
      role: viewer.role,
      timezone: FOCUS_TIMEZONE,
      students,
      selectedStudentId: targetStudentId,
      availableAcademicYears: viewYearFilter ? [viewYearFilter] : availableAcademicYears,
      report,
    });
  }));

  // Admin-only period management (create/update/delete semester start & end dates per student)
  router.post('/periods', requireRole(pool, 'admin'), asyncHandler(async (req, res) => {
    const parsed = createPeriodSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid semester period.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }

    const stuRes = await pool.query<{ id: string; role: string }>(
      `SELECT id, role FROM users WHERE id = $1`,
      [parsed.data.studentId],
    );
    if (stuRes.rows.length === 0 || stuRes.rows[0].role !== 'student') {
      res.status(400).json({ error: 'Selected user must be a student.', code: 'INVALID_STUDENT' });
      return;
    }

    let period;
    try {
      period = await createWrappedPeriod(pool, {
        ...parsed.data,
        createdBy: req.auth!.user.id,
      });
    } catch (err) {
      const code = (err as { code?: string }).code;
      res.status(code === 'DUPLICATE_PERIOD' ? 409 : 400).json({
        error: err instanceof Error ? err.message : 'Unable to create semester period.',
        code: code ?? 'VALIDATION_ERROR',
      });
      return;
    }

    await recordAuditEvent(pool, {
      actorUserId: req.auth!.user.id,
      targetUserId: parsed.data.studentId,
      action: 'wrapped.period_created',
      outcome: 'success',
      details: {
        periodId: period.id,
        label: period.label,
        startDate: period.startDate,
        endDate: period.endDate,
        academicYear: period.academicYear,
        semesterName: period.semesterName,
      },
      ipAddress: getClientIp(req),
      userAgent: getUserAgent(req),
    });

    res.status(201).json({ period });
  }));

  router.put('/periods/:id', requireRole(pool, 'admin'), asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid period ID.', code: 'VALIDATION_ERROR' });
      return;
    }
    const parsed = updatePeriodSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid semester period update.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }

    try {
      const period = await updateWrappedPeriod(pool, idCheck.data, parsed.data);
      if (!period) {
        res.status(404).json({ error: 'Semester period not found.', code: 'NOT_FOUND' });
        return;
      }

      await recordAuditEvent(pool, {
        actorUserId: req.auth!.user.id,
        targetUserId: period.studentId,
        action: 'wrapped.period_updated',
        outcome: 'success',
        details: {
          periodId: period.id,
          label: period.label,
          startDate: period.startDate,
          endDate: period.endDate,
          academicYear: period.academicYear,
          semesterName: period.semesterName,
        },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });

      res.status(200).json({ period });
    } catch (err) {
      const code = (err as { code?: string }).code;
      res.status(code === 'DUPLICATE_PERIOD' ? 409 : 400).json({
        error: err instanceof Error ? err.message : 'Invalid semester date range.',
        code: code ?? 'VALIDATION_ERROR',
      });
    }
  }));

  router.delete('/periods/:id', requireRole(pool, 'admin'), asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid period ID.', code: 'VALIDATION_ERROR' });
      return;
    }
    const existing = await getWrappedPeriodById(pool, idCheck.data);
    if (!existing) {
      res.status(404).json({ error: 'Semester period not found.', code: 'NOT_FOUND' });
      return;
    }
    await deleteWrappedPeriod(pool, idCheck.data);

    await recordAuditEvent(pool, {
      actorUserId: req.auth!.user.id,
      targetUserId: existing.studentId,
      action: 'wrapped.period_deleted',
      outcome: 'success',
      details: {
        periodId: existing.id,
        label: existing.label,
      },
      ipAddress: getClientIp(req),
      userAgent: getUserAgent(req),
    });

    res.status(200).json({ ok: true });
  }));

  return router;
}
