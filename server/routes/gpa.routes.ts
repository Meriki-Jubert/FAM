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
import {
  createReadOnlyYearGuard,
  extractRequestedViewYear,
} from '../middleware/readOnlyYear.js';
import { recordAuditEvent } from '../modules/audit/audit.service.js';
import {
  getStudentGpaReport,
  recordResitResult,
  upsertResitStatus,
} from '../modules/gpa/gpa.service.js';
import { calculateTargetGpa } from '../modules/gpa/gpaEngine.js';
import { notifyAppVerifiedResult } from '../modules/notifications/appNotifications.service.js';
import { notifyOnVerifiedResult } from '../modules/notifications/notifications.service.js';
import { MAX_PDF_BYTES, validatePdfBuffer } from '../modules/results/pdfValidation.js';
import type { StorageHandle } from '../modules/results/storage.js';
import { canViewerAccessStudent, listStudentsForViewer } from '../modules/users/users.service.js';

const uuidSchema = z.string().uuid();

const resitUpdateSchema = z.object({
  status: z.enum(['pending', 'registered']),
  note: z.string().trim().max(240).optional().nullable(),
});

const optionalNullableScore = z.preprocess(
  (v) => (v === '' || v === null || v === undefined ? null : v),
  z.coerce.number().finite().min(0, 'Mark cannot be negative.').max(10000).nullable(),
);

const optionalBoolean = z.preprocess(
  (v) => {
    if (v === undefined || v === null || v === '') return undefined;
    if (typeof v === 'boolean') return v;
    if (v === 'true' || v === '1') return true;
    if (v === 'false' || v === '0') return false;
    return v;
  },
  z.boolean().optional(),
);

const recordResitSchema = z.object({
  attemptType: z.enum(['resit', 'carry_over']).default('resit'),
  academicYear: z.string().trim().min(4, 'Academic year is required (e.g., 2025/2026).').max(32),
  semester: z.enum(['First Semester', 'Second Semester']),
  institution: z.string().trim().max(160).optional().nullable(),
  courseName: z.string().trim().max(160).optional().nullable(),
  creditValue: optionalNullableScore.optional(),
  caMark: optionalNullableScore.optional(),
  examMark: optionalNullableScore.optional(),
  mark: optionalNullableScore,
  grade: z.string().trim().min(1, 'Grade is required.').max(16),
  note: z.string().trim().max(240).optional().nullable(),
  verifyNow: optionalBoolean,
});

const optionalPdfUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_PDF_BYTES,
    files: 1,
    fields: 16,
  },
});

function handleOptionalPdfUpload(req: Request, res: Response, next: NextFunction): void {
  const contentType = req.headers['content-type'] ?? '';
  if (!contentType.includes('multipart/form-data')) {
    next();
    return;
  }
  optionalPdfUpload.single('pdf')(req, res, (err: unknown) => {
    if (!err) {
      next();
      return;
    }
    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
      res.status(413).json({
        error: 'PDF exceeds the maximum allowed size of 10 MB.',
        code: 'FILE_TOO_LARGE',
      });
      return;
    }
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Invalid upload request.',
      code: 'UPLOAD_ERROR',
    });
  });
}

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
  storage?: StorageHandle | null,
): Router {
  const router = Router();
  router.use((req, res, next) => void requireAuth(req, res, next));
  router.use(createReadOnlyYearGuard(pool, { allowPaths: [/^\/target$/] }));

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

    const maxAcademicYear = extractRequestedViewYear(req) ?? undefined;
    const report = await getStudentGpaReport(pool, targetStudentId, {
      weakThreshold,
      maxAcademicYear,
    });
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

  // PUT /api/gpa/resits/:courseCode — student updates own resit preparation status (never 'passed')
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

  // POST /api/gpa/resits/:courseCode/record — student records a resit or carry-over attempt with marks, grade, optional PDF, and immediate verify
  router.post(
    '/resits/:courseCode/record',
    requireRole(pool, 'student'),
    handleOptionalPdfUpload,
    asyncHandler(async (req, res) => {
      const rawCode = String(req.params.courseCode ?? '').trim().toUpperCase();
      if (!rawCode || rawCode.length > 32 || !/^[A-Z0-9 ._-]+$/.test(rawCode)) {
        res.status(400).json({ error: 'Invalid course code.', code: 'VALIDATION_ERROR' });
        return;
      }

      const parsed = recordResitSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({
          error: parsed.error.issues[0]?.message ?? 'Invalid resit result input.',
          code: 'VALIDATION_ERROR',
        });
        return;
      }

      let pdfInput: {
        buffer: Buffer;
        originalFilename: string;
        sha256Hash: string;
        sizeBytes: number;
      } | null = null;

      if (req.file) {
        const validation = validatePdfBuffer(req.file.buffer, req.file.originalname);
        if (!validation.ok) {
          res.status(validation.code === 'FILE_TOO_LARGE' ? 413 : 400).json({
            error: validation.error,
            code: validation.code,
          });
          return;
        }
        pdfInput = {
          buffer: req.file.buffer,
          originalFilename: validation.sanitizedOriginalName,
          sha256Hash: validation.sha256,
          sizeBytes: validation.sizeBytes,
        };
      }

      const outcome = await recordResitResult(pool, storage, {
        studentId: req.auth!.user.id,
        actorUserId: req.auth!.user.id,
        courseCode: rawCode,
        courseName: parsed.data.courseName,
        creditValue: parsed.data.creditValue,
        attemptType: parsed.data.attemptType,
        academicYear: parsed.data.academicYear,
        semester: parsed.data.semester,
        institution: parsed.data.institution,
        caMark: parsed.data.caMark ?? null,
        examMark: parsed.data.examMark ?? null,
        mark: parsed.data.mark ?? null,
        grade: parsed.data.grade,
        note: parsed.data.note,
        verifyNow: parsed.data.verifyNow,
        pdf: pdfInput,
      });

      if (!outcome.ok) {
        res.status(outcome.status).json({
          error: outcome.error,
          code: outcome.code,
        });
        return;
      }

      if (outcome.wasVerifiedExisting) {
        await recordAuditEvent(pool, {
          actorUserId: req.auth!.user.id,
          targetUserId: req.auth!.user.id,
          action: 'result.unverified',
          outcome: 'success',
          details: { resultId: outcome.resultId, reason: 'resit_result_added' },
          ipAddress: getClientIp(req),
          userAgent: getUserAgent(req),
        });
      }

      if (outcome.documentId && pdfInput) {
        await recordAuditEvent(pool, {
          actorUserId: req.auth!.user.id,
          targetUserId: req.auth!.user.id,
          action: 'result.uploaded',
          outcome: 'success',
          details: {
            resultId: outcome.resultId,
            documentId: outcome.documentId,
            academicYear: outcome.academicYear,
            semester: outcome.semester,
            filename: pdfInput.originalFilename,
            sha256: pdfInput.sha256Hash,
          },
          ipAddress: getClientIp(req),
          userAgent: getUserAgent(req),
        });
      }

      await recordAuditEvent(pool, {
        actorUserId: req.auth!.user.id,
        targetUserId: req.auth!.user.id,
        action: 'gpa.resit_result_recorded',
        outcome: 'success',
        details: {
          courseCode: outcome.courseCode,
          attemptType: outcome.attemptType,
          resultId: outcome.resultId,
          academicYear: outcome.academicYear,
          semester: outcome.semester,
          verified: outcome.verified,
          gpaBefore: outcome.gpaBefore,
          gpaAfter: outcome.gpaAfter,
        },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });

      if (outcome.verified) {
        await recordAuditEvent(pool, {
          actorUserId: req.auth!.user.id,
          targetUserId: req.auth!.user.id,
          action: 'result.verified',
          outcome: 'success',
          details: {
            resultId: outcome.resultId,
            academicYear: outcome.academicYear,
            semester: outcome.semester,
            source: 'resit_result_recorded',
          },
          ipAddress: getClientIp(req),
          userAgent: getUserAgent(req),
        });

        await notifyOnVerifiedResult(pool, {
          resultId: outcome.resultId,
          studentId: req.auth!.user.id,
          studentName: req.auth!.user.displayName,
          academicYear: outcome.academicYear,
          semester: outcome.semester,
          verifiedAtIso: outcome.result?.verifiedAt ?? new Date().toISOString(),
        }).catch((err) => {
          console.error('Resit verify notification error:', err instanceof Error ? err.message : String(err));
        });
        void notifyAppVerifiedResult(pool, {
          resultId: outcome.resultId,
          studentId: req.auth!.user.id,
          studentName: req.auth!.user.displayName,
          academicYear: outcome.academicYear,
          semester: outcome.semester,
          verifiedAtIso: outcome.result?.verifiedAt ?? new Date().toISOString(),
          isResit: true,
        }).catch(() => undefined);
      }

      res.status(201).json({
        resultId: outcome.resultId,
        courseCode: outcome.courseCode,
        academicYear: outcome.academicYear,
        semester: outcome.semester,
        attemptType: outcome.attemptType,
        verified: outcome.verified,
        gpaBefore: outcome.gpaBefore,
        gpaAfter: outcome.gpaAfter,
        result: outcome.result,
        report: outcome.report,
      });
    }),
  );

  return router;
}
