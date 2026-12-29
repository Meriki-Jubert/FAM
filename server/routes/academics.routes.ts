import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import type pg from 'pg';
import { z } from 'zod';
import { asyncHandler } from '../middleware/asyncHandler.js';
import {
  getClientIp,
  getUserAgent,
  type createAuthMiddleware,
} from '../middleware/auth.js';
import {
  createReadOnlyYearGuard,
  extractRequestedViewYear,
} from '../middleware/readOnlyYear.js';
import {
  buildAcademicContext,
  getOrGenerateAcademicOutlook,
  readAcademicOutlookReadOnly,
  type AcademicOutlookScope,
} from '../modules/academics/academicContext.service.js';
import {
  getYearScopedAcademicProfile,
  listStudentSelectableAcademicYears,
  normalizeSelectableYear,
  upsertAcademicYearHistory,
} from '../modules/academics/academicYearScope.js';
import {
  autoAddCarryOversForNextYear,
  autoMatchStudentResultDraft,
  deleteEnrolledCourse,
  extractRegistrationPdfDraft,
  getStudentAttemptHistory,
  listCourseCaHistory,
  listEnrolledCourses,
  moveEnrolledCourseSemester,
  updateCourseCaMark,
  updateEnrolledCourse,
  upsertEnrolledCourse,
  upsertEnrolledCoursesBatch,
  upsertStudentAcademicProfile,
} from '../modules/academics/academics.service.js';
import type { SemesterName } from '../modules/academics/academicsEngine.js';
import type { AiEnvConfig } from '../modules/ai/aiService.js';
import { recordAuditEvent } from '../modules/audit/audit.service.js';
import { canViewerAccessStudent, listStudentsForViewer } from '../modules/users/users.service.js';

const MAX_PDF_BYTES = 10 * 1024 * 1024;
const registrationUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_PDF_BYTES,
    files: 1,
    fields: 4,
  },
});

function handlePdfUpload(req: Request, res: Response, next: NextFunction): void {
  registrationUpload.single('file')(req, res, (err: unknown) => {
    if (!err) {
      next();
      return;
    }
    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
      res.status(413).json({ error: 'PDF exceeds 10 MB.', code: 'FILE_TOO_LARGE' });
      return;
    }
    res.status(400).json({ error: 'Invalid PDF upload request.', code: 'UPLOAD_ERROR' });
  });
}

const uuidSchema = z.string().uuid();
const dateKeySchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must use YYYY-MM-DD format.');
const optionalNullableText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((v) => (v === undefined ? undefined : v === null || v === '' ? null : v));

const profilePatchSchema = z.object({
  institution: optionalNullableText(160),
  faculty: optionalNullableText(160),
  department: optionalNullableText(160),
  programLevel: optionalNullableText(64),
  specialization: optionalNullableText(160),
  academicGoals: optionalNullableText(800),
  academicYear: optionalNullableText(32),
  semester: z.enum(['First Semester', 'Second Semester']).nullable().optional(),
  termStartDate: dateKeySchema.nullable().optional(),
  termEndDate: dateKeySchema.nullable().optional(),
  holidayModeOverride: z.enum(['auto', 'on', 'off']).optional(),
  holidayKindOverride: z.enum(['sem1_to_sem2', 'end_of_year']).nullable().optional(),
});

const enrolledCourseCreateSchema = z.object({
  academicYear: z.string().trim().min(4).max(32),
  semester: z.enum(['First Semester', 'Second Semester']),
  courseCode: z.string().trim().min(2).max(32),
  courseName: z.string().trim().min(2).max(160),
  creditValue: z.coerce.number().finite().min(0).max(30),
  enrollmentType: z.enum(['regular', 'resit', 'carry_over']).default('regular'),
  originSemesterLabel: optionalNullableText(80),
  source: z.enum(['manual', 'pdf']).optional().default('manual'),
  isUpcomingPreview: z.boolean().optional().default(false),
});

const enrolledCourseBatchSchema = z.object({
  academicYear: z.string().trim().min(4).max(32),
  semester: z.enum(['First Semester', 'Second Semester']),
  source: z.enum(['manual', 'pdf']).default('pdf'),
  isUpcomingPreview: z.boolean().optional().default(false),
  courses: z
    .array(
      z.object({
        courseCode: z.string().trim().min(2).max(32),
        courseName: z.string().trim().min(2).max(160),
        creditValue: z.coerce.number().finite().min(0).max(30),
        enrollmentType: z.enum(['regular', 'resit', 'carry_over']).default('regular'),
        originSemesterLabel: optionalNullableText(80),
      }),
    )
    .min(1)
    .max(40),
});

const enrolledCourseUpdateSchema = z.object({
  courseName: z.string().trim().min(2).max(160).optional(),
  creditValue: z.coerce.number().finite().min(0).max(30).optional(),
  enrollmentType: z.enum(['regular', 'resit', 'carry_over']).optional(),
  originSemesterLabel: optionalNullableText(80),
  isUpcomingPreview: z.boolean().optional(),
});

const moveSemesterSchema = z.object({
  targetSemester: z.enum(['First Semester', 'Second Semester']),
});

const caUpdateSchema = z.object({
  caMark: z.coerce.number().finite().min(0).max(100).nullable(),
  caMaxMark: z.coerce.number().finite().min(1).max(100).default(30),
  note: optionalNullableText(300),
});

const matchResultSchema = z.object({
  academicYear: z.string().trim().max(32).optional(),
  semester: z.enum(['First Semester', 'Second Semester']).optional(),
  rows: z
    .array(
      z.object({
        courseCode: z.string().trim().min(1).max(32),
        courseName: z.string().trim().max(160).nullable().optional(),
        creditValue: z.coerce.number().finite().min(0).max(30).nullable().optional(),
        caMark: z.coerce.number().finite().min(0).max(100).nullable().optional(),
        examMark: z.coerce.number().finite().min(0).max(100).nullable().optional(),
        mark: z.coerce.number().finite().min(0).max(100).nullable().optional(),
        grade: z.string().trim().max(12).nullable().optional(),
      }),
    )
    .min(1)
    .max(40),
});

const outlookRequestSchema = z.object({
  scope: z.enum(['term_outlook', 'sem2_prep', 'end_of_year_review', 'parent_brief']).optional(),
  refresh: z.boolean().optional().default(false),
});

const yearHistoryPatchSchema = z.object({
  institution: optionalNullableText(160),
  faculty: optionalNullableText(160),
  department: optionalNullableText(160),
  programLevel: optionalNullableText(64),
  specialization: optionalNullableText(160),
});

export function createAcademicsRouter(
  pool: pg.Pool,
  requireAuth: ReturnType<typeof createAuthMiddleware>,
  aiEnv: AiEnvConfig = {},
): Router {
  const router = Router();
  router.use((req, res, next) => void requireAuth(req, res, next));
  router.use(createReadOnlyYearGuard(pool, { allowPaths: [/\/match-result$/] }));

  async function ensureStudentRead(
    req: Request,
    res: Response,
    studentId: string,
  ): Promise<boolean> {
    const idCheck = uuidSchema.safeParse(studentId);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid studentId.', code: 'VALIDATION_ERROR' });
      return false;
    }
    const viewer = req.auth!.user;
    const allowed = await canViewerAccessStudent(pool, viewer, idCheck.data);
    if (!allowed) {
      await recordAuditEvent(pool, {
        actorUserId: viewer.id,
        targetUserId: idCheck.data,
        action: 'authz.denied',
        outcome: 'denied',
        details: { path: req.originalUrl, reason: 'academics_read_denied' },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });
      res.status(403).json({
        error: 'You do not have permission to view this student\'s academics.',
        code: 'FORBIDDEN',
      });
      return false;
    }
    return true;
  }

  async function ensureStudentWrite(
    req: Request,
    res: Response,
    studentId: string,
  ): Promise<boolean> {
    const viewer = req.auth!.user;
    const idCheck = uuidSchema.safeParse(studentId);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid studentId.', code: 'VALIDATION_ERROR' });
      return false;
    }
    if (viewer.role === 'parent') {
      await recordAuditEvent(pool, {
        actorUserId: viewer.id,
        targetUserId: idCheck.data,
        action: 'authz.denied',
        outcome: 'denied',
        details: { path: req.originalUrl, reason: 'parent_academics_write_denied' },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });
      res.status(403).json({ error: 'Parents have read-only access to academics.', code: 'FORBIDDEN' });
      return false;
    }
    if (viewer.role === 'student' && viewer.id !== idCheck.data) {
      res.status(403).json({ error: 'You can only edit your own academic record.', code: 'FORBIDDEN' });
      return false;
    }
    return true;
  }

  // GET /api/academics/students — selector list for admin/parent/student
  router.get('/students', asyncHandler(async (req, res) => {
    const viewer = req.auth!.user;
    if (viewer.role === 'student') {
      res.status(200).json({
        students: [
          {
            id: viewer.id,
            displayName: viewer.displayName,
            username: viewer.username,
          },
        ],
      });
      return;
    }
    const students = await listStudentsForViewer(pool, viewer);
    res.status(200).json({ students });
  }));

  // GET /api/academics/students/:studentId/years — 2015/2016..current selectable years + history
  router.get('/students/:studentId/years', asyncHandler(async (req, res) => {
    const { studentId } = req.params;
    if (!(await ensureStudentRead(req, res, studentId))) return;
    const summary = await listStudentSelectableAcademicYears(pool, studentId);
    res.status(200).json(summary);
  }));

  // PUT /api/academics/students/:studentId/year-history/:academicYear — edit a year's level/department metadata
  router.put('/students/:studentId/year-history/:academicYear', asyncHandler(async (req, res) => {
    const { studentId, academicYear } = req.params;
    if (!(await ensureStudentWrite(req, res, studentId))) return;
    const parsed = yearHistoryPatchSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid academic year details.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }
    try {
      const record = await upsertAcademicYearHistory(
        pool,
        studentId,
        academicYear,
        req.auth!.user.id,
        parsed.data,
      );
      await recordAuditEvent(pool, {
        actorUserId: req.auth!.user.id,
        targetUserId: studentId,
        action: 'academics.year_history_updated',
        outcome: 'success',
        details: {
          academicYear: record.academicYear,
          programLevel: record.programLevel,
          department: record.department,
        },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });
      res.status(200).json({ record });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Could not update year history.',
        code: 'VALIDATION_ERROR',
      });
    }
  }));

  // GET /api/academics/students/:studentId/profile
  router.get('/students/:studentId/profile', asyncHandler(async (req, res) => {
    const { studentId } = req.params;
    if (!(await ensureStudentRead(req, res, studentId))) return;
    const viewYear = extractRequestedViewYear(req);
    const scoped = await getYearScopedAcademicProfile(pool, studentId, viewYear);
    const safeProfile =
      req.auth!.user.role === 'parent'
        ? { ...scoped.profile, academicGoals: null }
        : scoped.profile;
    res.status(200).json({
      profile: safeProfile,
      viewYear: scoped.viewYear,
      currentAcademicYear: scoped.currentAcademicYear,
      isPastYearView: scoped.isPastYearView,
    });
  }));

  // PUT /api/academics/students/:studentId/profile
  router.put('/students/:studentId/profile', asyncHandler(async (req, res) => {
    const { studentId } = req.params;
    if (!(await ensureStudentWrite(req, res, studentId))) return;

    const parsed = profilePatchSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid academic profile fields.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }

    const viewer = req.auth!.user;
    const actorRole = viewer.role === 'admin' ? 'admin' : 'student';
    try {
      const profile = await upsertStudentAcademicProfile(
        pool,
        studentId,
        viewer.id,
        actorRole,
        parsed.data,
      );

      const isTermOverride =
        actorRole === 'admin' &&
        (parsed.data.academicYear !== undefined ||
          parsed.data.semester !== undefined ||
          parsed.data.termStartDate !== undefined ||
          parsed.data.termEndDate !== undefined ||
          parsed.data.holidayModeOverride !== undefined);

      await recordAuditEvent(pool, {
        actorUserId: viewer.id,
        targetUserId: studentId,
        action: isTermOverride ? 'academics.term_overridden' : 'academics.profile_updated',
        outcome: 'success',
        details: {
          department: profile.department,
          programLevel: profile.programLevel,
          academicYear: profile.academicYear,
          semester: profile.semester,
          holidayModeOverride: profile.holidayModeOverride,
        },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });

      res.status(200).json({ profile });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Could not save academic profile.',
        code: 'VALIDATION_ERROR',
      });
    }
  }));

  // GET /api/academics/students/:studentId/courses
  router.get('/students/:studentId/courses', asyncHandler(async (req, res) => {
    const { studentId } = req.params;
    if (!(await ensureStudentRead(req, res, studentId))) return;

    const requestedViewYear = normalizeSelectableYear(extractRequestedViewYear(req));
    const explicitYear = typeof req.query.academicYear === 'string' ? req.query.academicYear : undefined;
    const academicYear = explicitYear ?? requestedViewYear ?? undefined;
    const semesterRaw = typeof req.query.semester === 'string' ? req.query.semester : undefined;
    const semester: SemesterName | undefined =
      semesterRaw === 'First Semester' || semesterRaw === 'Second Semester' ? semesterRaw : undefined;

    const courses = await listEnrolledCourses(pool, studentId, { academicYear, semester });
    res.status(200).json({ courses });
  }));

  // POST /api/academics/students/:studentId/courses
  router.post('/students/:studentId/courses', asyncHandler(async (req, res) => {
    const { studentId } = req.params;
    if (!(await ensureStudentWrite(req, res, studentId))) return;

    const parsed = enrolledCourseCreateSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid course details.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }

    const { course, sync } = await upsertEnrolledCourse(pool, studentId, parsed.data);
    await recordAuditEvent(pool, {
      actorUserId: req.auth!.user.id,
      targetUserId: studentId,
      action: 'academics.courses_saved',
      outcome: 'success',
      details: {
        courseCode: course.courseCode,
        academicYear: course.academicYear,
        semester: course.semester,
        enrollmentType: course.enrollmentType,
        source: course.source,
      },
      ipAddress: getClientIp(req),
      userAgent: getUserAgent(req),
    });

    if (sync?.wasVerified && sync.resultId) {
      await recordAuditEvent(pool, {
        actorUserId: req.auth!.user.id,
        targetUserId: studentId,
        action: 'result.unverified',
        outcome: 'success',
        details: { resultId: sync.resultId, reason: sync.reason ?? 'course_synced' },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });
    }

    res.status(201).json({ course });
  }));

  // POST /api/academics/students/:studentId/courses/batch
  router.post('/students/:studentId/courses/batch', asyncHandler(async (req, res) => {
    const { studentId } = req.params;
    if (!(await ensureStudentWrite(req, res, studentId))) return;

    const parsed = enrolledCourseBatchSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid batch course payload.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }

    const { courses, syncResets } = await upsertEnrolledCoursesBatch(pool, studentId, parsed.data);
    await recordAuditEvent(pool, {
      actorUserId: req.auth!.user.id,
      targetUserId: studentId,
      action: 'academics.courses_saved',
      outcome: 'success',
      details: {
        count: courses.length,
        academicYear: parsed.data.academicYear,
        semester: parsed.data.semester,
        source: parsed.data.source,
        isUpcomingPreview: parsed.data.isUpcomingPreview,
      },
      ipAddress: getClientIp(req),
      userAgent: getUserAgent(req),
    });

    for (const reset of syncResets) {
      await recordAuditEvent(pool, {
        actorUserId: req.auth!.user.id,
        targetUserId: studentId,
        action: 'result.unverified',
        outcome: 'success',
        details: { resultId: reset.resultId, reason: reset.reason ?? 'course_synced' },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });
    }

    res.status(201).json({ courses });
  }));

  // PUT /api/academics/students/:studentId/courses/:courseId
  router.put('/students/:studentId/courses/:courseId', asyncHandler(async (req, res) => {
    const { studentId, courseId } = req.params;
    if (!(await ensureStudentWrite(req, res, studentId))) return;
    if (!uuidSchema.safeParse(courseId).success) {
      res.status(400).json({ error: 'Invalid courseId.', code: 'VALIDATION_ERROR' });
      return;
    }
    const parsed = enrolledCourseUpdateSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid course update.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }
    const updated = await updateEnrolledCourse(pool, studentId, courseId, parsed.data);
    if (!updated) {
      res.status(404).json({ error: 'Enrolled course not found.', code: 'NOT_FOUND' });
      return;
    }
    if (updated.sync?.wasVerified && updated.sync.resultId) {
      await recordAuditEvent(pool, {
        actorUserId: req.auth!.user.id,
        targetUserId: studentId,
        action: 'result.unverified',
        outcome: 'success',
        details: { resultId: updated.sync.resultId, reason: updated.sync.reason ?? 'course_synced' },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });
    }
    res.status(200).json({ course: updated.course });
  }));

  // POST /api/academics/students/:studentId/courses/:courseId/move-semester
  router.post('/students/:studentId/courses/:courseId/move-semester', asyncHandler(async (req, res) => {
    const { studentId, courseId } = req.params;
    if (!(await ensureStudentWrite(req, res, studentId))) return;
    if (!uuidSchema.safeParse(courseId).success) {
      res.status(400).json({ error: 'Invalid courseId.', code: 'VALIDATION_ERROR' });
      return;
    }
    const parsed = moveSemesterSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid target semester.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }
    const outcome = await moveEnrolledCourseSemester(pool, studentId, courseId, parsed.data.targetSemester);
    if (!outcome.ok) {
      const status = outcome.code === 'NOT_FOUND' ? 404 : outcome.code === 'DUPLICATE_COURSE' ? 409 : 400;
      res.status(status).json({ error: outcome.error, code: outcome.code });
      return;
    }
    await recordAuditEvent(pool, {
      actorUserId: req.auth!.user.id,
      targetUserId: studentId,
      action: 'academics.course_moved_semester',
      outcome: 'success',
      details: {
        courseCode: outcome.course.courseCode,
        academicYear: outcome.course.academicYear,
        previousSemester: outcome.previousSemester,
        targetSemester: outcome.targetSemester,
        enrollmentType: outcome.course.enrollmentType,
      },
      ipAddress: getClientIp(req),
      userAgent: getUserAgent(req),
    });
    for (const reset of outcome.syncResets) {
      await recordAuditEvent(pool, {
        actorUserId: req.auth!.user.id,
        targetUserId: studentId,
        action: 'result.unverified',
        outcome: 'success',
        details: { resultId: reset.resultId, reason: reset.reason ?? 'course_synced' },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });
    }
    res.status(200).json({
      course: outcome.course,
      previousSemester: outcome.previousSemester,
      targetSemester: outcome.targetSemester,
    });
  }));

  // POST /api/academics/students/:studentId/carry-overs/sync
  router.post('/students/:studentId/carry-overs/sync', asyncHandler(async (req, res) => {
    const { studentId } = req.params;
    if (!(await ensureStudentWrite(req, res, studentId))) return;
    const { added } = await autoAddCarryOversForNextYear(pool, studentId, req.auth!.user.id);
    if (added.length > 0) {
      await recordAuditEvent(pool, {
        actorUserId: req.auth!.user.id,
        targetUserId: studentId,
        action: 'academics.carry_overs_synced',
        outcome: 'success',
        details: {
          count: added.length,
          courses: added.map((a) => ({
            courseCode: a.courseCode,
            targetAcademicYear: a.targetAcademicYear,
            targetSemester: a.targetSemester,
          })),
        },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });
    }
    res.status(200).json({ added });
  }));

  // DELETE /api/academics/students/:studentId/courses/:courseId
  router.delete('/students/:studentId/courses/:courseId', asyncHandler(async (req, res) => {
    const { studentId, courseId } = req.params;
    if (!(await ensureStudentWrite(req, res, studentId))) return;
    if (!uuidSchema.safeParse(courseId).success) {
      res.status(400).json({ error: 'Invalid courseId.', code: 'VALIDATION_ERROR' });
      return;
    }
    const outcome = await deleteEnrolledCourse(pool, studentId, courseId);
    if (!outcome.deleted) {
      res.status(404).json({ error: 'Enrolled course not found.', code: 'NOT_FOUND' });
      return;
    }
    if (outcome.sync?.wasVerified && outcome.sync.resultId) {
      await recordAuditEvent(pool, {
        actorUserId: req.auth!.user.id,
        targetUserId: studentId,
        action: 'result.unverified',
        outcome: 'success',
        details: { resultId: outcome.sync.resultId, reason: outcome.sync.reason ?? 'course_deleted' },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });
    }
    res.status(200).json({ ok: true });
  }));

  // PUT /api/academics/students/:studentId/courses/:courseId/ca
  router.put('/students/:studentId/courses/:courseId/ca', asyncHandler(async (req, res) => {
    const { studentId, courseId } = req.params;
    if (!(await ensureStudentWrite(req, res, studentId))) return;
    if (!uuidSchema.safeParse(courseId).success) {
      res.status(400).json({ error: 'Invalid courseId.', code: 'VALIDATION_ERROR' });
      return;
    }
    const parsed = caUpdateSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid CA mark.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }

    try {
      const outcome = await updateCourseCaMark(pool, studentId, courseId, req.auth!.user.id, parsed.data);
      if (!outcome) {
        res.status(404).json({ error: 'Enrolled course not found.', code: 'NOT_FOUND' });
        return;
      }

      await recordAuditEvent(pool, {
        actorUserId: req.auth!.user.id,
        targetUserId: studentId,
        action: 'academics.ca_updated',
        outcome: 'success',
        details: {
          courseCode: outcome.course.courseCode,
          caMark: outcome.course.caMark,
          caMaxMark: outcome.course.caMaxMark,
        },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });

      if (outcome.sync?.wasVerified && outcome.sync.resultId) {
        await recordAuditEvent(pool, {
          actorUserId: req.auth!.user.id,
          targetUserId: studentId,
          action: 'result.unverified',
          outcome: 'success',
          details: { resultId: outcome.sync.resultId, reason: outcome.sync.reason ?? 'ca_synced' },
          ipAddress: getClientIp(req),
          userAgent: getUserAgent(req),
        });
      }

      res.status(200).json({ course: outcome.course });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Could not update CA mark.',
        code: 'VALIDATION_ERROR',
      });
    }
  }));

  // GET /api/academics/students/:studentId/courses/:courseId/ca-history
  router.get('/students/:studentId/courses/:courseId/ca-history', asyncHandler(async (req, res) => {
    const { studentId, courseId } = req.params;
    if (!(await ensureStudentRead(req, res, studentId))) return;
    if (!uuidSchema.safeParse(courseId).success) {
      res.status(400).json({ error: 'Invalid courseId.', code: 'VALIDATION_ERROR' });
      return;
    }
    const history = await listCourseCaHistory(pool, studentId, courseId);
    res.status(200).json({ history });
  }));

  // POST /api/academics/students/:studentId/courses/extract-pdf
  router.post(
    '/students/:studentId/courses/extract-pdf',
    handlePdfUpload,
    asyncHandler(async (req, res) => {
      const { studentId } = req.params;
      if (!(await ensureStudentWrite(req, res, studentId))) return;
      if (!req.file) {
        res.status(400).json({ error: 'Upload a Form B / course registration PDF.', code: 'MISSING_FILE' });
        return;
      }
      const consentRaw = req.body?.consentConfirmed;
      const consentConfirmed = consentRaw === true || consentRaw === 'true' || consentRaw === '1';

      const targetUserRes = await pool.query<{ display_name: string; username: string }>(
        `SELECT display_name, username FROM users WHERE id = $1`,
        [studentId],
      );
      const targetNames = targetUserRes.rows[0]?.display_name ? [targetUserRes.rows[0].display_name] : [];
      const targetUsernames = targetUserRes.rows[0]?.username ? [targetUserRes.rows[0].username] : [];

      const outcome = await extractRegistrationPdfDraft(pool, req.auth!.user.id, aiEnv, {
        buffer: req.file.buffer,
        originalFilename: req.file.originalname,
        consentConfirmed,
        studentNames: targetNames,
        studentUsernames: targetUsernames,
      });

      if (!outcome.ok) {
        res.status(outcome.status).json({ error: outcome.error, code: outcome.code });
        return;
      }
      if (outcome.requiresConsent) {
        res.status(200).json({
          requiresConsent: true,
          message: outcome.message,
        });
        return;
      }

      await recordAuditEvent(pool, {
        actorUserId: req.auth!.user.id,
        targetUserId: studentId,
        action: 'academics.registration_pdf_read',
        outcome: 'success',
        details: {
          courseCount: outcome.courses.length,
          parser: outcome.parser,
          providerName: outcome.providerName,
          redactionCount: outcome.redactionCount,
        },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });

      res.status(200).json({
        requiresConsent: false,
        courses: outcome.courses,
        parser: outcome.parser,
        providerName: outcome.providerName,
        redactionCount: outcome.redactionCount,
        notice: outcome.notice,
      });
    }),
  );

  // POST /api/academics/students/:studentId/match-result
  router.post('/students/:studentId/match-result', asyncHandler(async (req, res) => {
    const { studentId } = req.params;
    if (!(await ensureStudentRead(req, res, studentId))) return;
    const parsed = matchResultSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid result rows.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }
    const summary = await autoMatchStudentResultDraft(pool, studentId, parsed.data.rows, {
      academicYear: parsed.data.academicYear,
      semester: parsed.data.semester,
    });
    res.status(200).json({ match: summary });
  }));

  // GET /api/academics/students/:studentId/attempt-history
  router.get('/students/:studentId/attempt-history', asyncHandler(async (req, res) => {
    const { studentId } = req.params;
    if (!(await ensureStudentRead(req, res, studentId))) return;
    const viewYear = extractRequestedViewYear(req);
    const history = await getStudentAttemptHistory(pool, studentId, viewYear);
    res.status(200).json({ history });
  }));

  // GET /api/academics/students/:studentId/ai-context-summary
  router.get('/students/:studentId/ai-context-summary', asyncHandler(async (req, res) => {
    const { studentId } = req.params;
    if (!(await ensureStudentRead(req, res, studentId))) return;
    const mode = req.auth!.user.role === 'parent' ? 'parent' : 'student';
    const ctx = await buildAcademicContext(pool, studentId, mode);
    res.status(200).json({
      sourcesSummary: ctx.sourcesSummary,
      profileReady: Boolean(ctx.profile.department && ctx.profile.programLevel),
      activeCourseCount: ctx.enrolledCourses.filter((c) => !c.isUpcomingPreview).length,
      mode,
    });
  }));

  // GET /api/academics/students/:studentId/ai-outlook (strictly read-only; no DB writes)
  router.get('/students/:studentId/ai-outlook', asyncHandler(async (req, res) => {
    const { studentId } = req.params;
    if (!(await ensureStudentRead(req, res, studentId))) return;
    const viewer = req.auth!.user;
    const requestedScope = typeof req.query.scope === 'string' ? req.query.scope : '';
    let scope: AcademicOutlookScope;
    if (viewer.role === 'parent') {
      scope = 'parent_brief';
    } else if (
      requestedScope === 'term_outlook' ||
      requestedScope === 'sem2_prep' ||
      requestedScope === 'end_of_year_review' ||
      requestedScope === 'parent_brief'
    ) {
      scope = requestedScope;
    } else {
      scope = 'term_outlook';
    }

    const outlook = await readAcademicOutlookReadOnly(pool, studentId, scope);
    res.status(200).json({ outlook });
  }));

  // POST /api/academics/students/:studentId/ai-outlook
  router.post('/students/:studentId/ai-outlook', asyncHandler(async (req, res) => {
    const { studentId } = req.params;
    if (!(await ensureStudentRead(req, res, studentId))) return;
    const parsed = outlookRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid outlook request.', code: 'VALIDATION_ERROR' });
      return;
    }
    const viewer = req.auth!.user;
    const scope: AcademicOutlookScope =
      viewer.role === 'parent' ? 'parent_brief' : (parsed.data.scope ?? 'term_outlook');

    const outlook = await getOrGenerateAcademicOutlook(pool, aiEnv, {
      studentId,
      actorUserId: viewer.id,
      scope,
      forceRefresh: parsed.data.refresh,
    });
    res.status(200).json({ outlook });
  }));

  return router;
}
