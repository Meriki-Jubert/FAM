import fs from 'node:fs';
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
import {
  listAuditLogs,
  recordAuditEvent,
  type AuditOutcome,
} from '../modules/audit/audit.service.js';
import { getAiAvailabilitySummary, type AiEnvConfig } from '../modules/ai/aiService.js';
import { extractResultSlipAiFirst } from '../modules/ai/resultSlipAi.js';
import {
  getAssignedScaleForStudent,
  validateGradeAgainstScale,
} from '../modules/results/gradingScales.service.js';
import { extractResultFromPdfBuffer } from '../modules/results/pdfExtractor.js';
import {
  MAX_PDF_BYTES,
  sanitizeOriginalFilename,
  validatePdfBuffer,
} from '../modules/results/pdfValidation.js';
import {
  notifyAppComment,
  notifyAppNewResult,
  notifyAppResultEditedAfterVerify,
  notifyAppVerifiedResult,
} from '../modules/notifications/appNotifications.service.js';
import {
  notifyOnComment,
  notifyOnNewResult,
  notifyOnVerifiedResult,
} from '../modules/notifications/notifications.service.js';
import {
  createResultComment,
  getCommentById,
  listCommentsForResult,
} from '../modules/results/comments.service.js';
import { emitStudentDomainEvent } from '../modules/realtime/liveEvents.js';
import { autoAddCarryOversForNextYear } from '../modules/academics/academics.service.js';
import { getStudentGpaReport } from '../modules/gpa/gpa.service.js';
import { summarizeResitVerifyImpact } from '../modules/gpa/gpaEngine.js';
import {
  formatUnmatchedResitError,
  matchResitRowsToFailedAttempts,
} from '../modules/results/resitMatching.js';
import {
  addGradeEntry,
  createResultWithDocument,
  deleteGradeEntry,
  findActiveResultByTerm,
  findDuplicateActiveDocument,
  getDocumentForResult,
  getResultDetail,
  getStudentEarlierFailedAttempts,
  listResultsForViewer,
  replaceResultDocument,
  saveExtractionResult,
  softDeleteResult,
  updateGradeEntry,
  updateResultSummaryMetrics,
  upsertExtractedGradesBatch,
  verifyResult,
  type ResultStatus,
} from '../modules/results/results.service.js';
import {
  resolveSafeResultPath,
  savePdfToStorage,
  type StorageHandle,
} from '../modules/results/storage.js';
import { canViewerAccessStudent, listStudentsForViewer } from '../modules/users/users.service.js';

const uuidSchema = z.string().uuid();

const resultMetadataSchema = z.object({
  institution: z.string().trim().min(1, 'Institution is required.').max(160),
  academicYear: z.string().trim().min(1, 'Academic year is required.').max(32),
  semester: z.string().trim().min(1, 'Semester is required.').max(40),
  resultKind: z.enum(['regular', 'resit']).default('regular'),
});

const optionalNullableNumber = z.preprocess(
  (v) => (v === '' || v === null || v === undefined ? null : v),
  z.coerce.number().finite().min(0, 'Value cannot be negative.').max(10000).nullable(),
);

const gradeInputSchema = z.object({
  courseCode: z.string().trim().min(1, 'Course code is required.').max(32),
  courseName: z.string().trim().min(1, 'Course name is required.').max(160),
  creditValue: z.coerce
    .number()
    .finite()
    .min(0, 'Credit value cannot be negative.')
    .max(100, 'Credit value is too large.'),
  caMark: optionalNullableNumber.optional(),
  examMark: optionalNullableNumber.optional(),
  mark: optionalNullableNumber,
  grade: z.string().trim().min(1, 'Grade is required.').max(16),
  confirmDuplicate: z.boolean().optional(),
});

const summaryUpdateSchema = z.object({
  academicYear: z.string().trim().min(1).max(32).optional(),
  semester: z.string().trim().min(1).max(40).optional(),
  attemptedCredits: optionalNullableNumber.optional(),
  creditsEarned: optionalNullableNumber.optional(),
  printedGpaText: z.preprocess(
    (v) => (v === '' || v === null || v === undefined ? null : String(v).trim()),
    z.string().max(24).nullable(),
  ).optional(),
});

const commentInputSchema = z.object({
  body: z.string().trim().min(1, 'Comment text is required.').max(2000, 'Comment must be 2,000 characters or fewer.'),
  parentCommentId: z.string().uuid('Invalid parent comment ID.').optional().nullable(),
});

const pdfUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_PDF_BYTES,
    files: 1,
    fields: 10,
  },
});

function handleSinglePdfUpload(req: Request, res: Response, next: NextFunction): void {
  pdfUpload.single('pdf')(req, res, (err: unknown) => {
    if (!err) {
      next();
      return;
    }
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({
          error: 'PDF exceeds the maximum allowed size of 10 MB.',
          code: 'FILE_TOO_LARGE',
        });
        return;
      }
      res.status(400).json({
        error: `Upload error: ${err.message}`,
        code: 'UPLOAD_ERROR',
      });
      return;
    }
    res.status(400).json({
      error: 'Invalid multipart upload request.',
      code: 'UPLOAD_ERROR',
    });
  });
}

function isPgUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === '23505';
}

export function createResultsRouter(
  pool: pg.Pool,
  storage: StorageHandle,
  requireAuth: ReturnType<typeof createAuthMiddleware>,
  options: { geminiApiKey?: string | null; aiSecretKey?: string | null } = {},
): Router {
  const router = Router();
  const aiEnv: AiEnvConfig = {
    geminiApiKey: options.geminiApiKey?.trim() || null,
    aiSecretKey: options.aiSecretKey?.trim() || null,
  };

  router.use((req, res, next) => void requireAuth(req, res, next));
  router.use(createReadOnlyYearGuard(pool));

  function redactExtractionForViewer<
    T extends {
      extractionStatus: unknown;
      extractionSource: unknown;
      extractionSummary: unknown;
    },
  >(item: T, role: string): T {
    if (role !== 'parent') return item;
    return {
      ...item,
      extractionStatus: 'none',
      extractionSource: null,
      extractionSummary: null,
    };
  }

  // Reports whether AI PDF reading is enabled on the server (never exposes keys; blocked for parents)
  router.get('/extraction-capabilities', requireRole(pool, 'student', 'admin'), asyncHandler(async (_req, res) => {
    const availability = await getAiAvailabilitySummary(pool, aiEnv);
    res.status(200).json({
      aiFallbackEnabled: availability.available,
      hasPdfCapable: availability.hasPdfCapable,
      providerCount: availability.providerCount,
    });
  }));

  // Student's currently assigned grading scale (used by grade entry form)
  router.get('/my-scale', requireRole(pool, 'student'), asyncHandler(async (req, res) => {
    const scale = await getAssignedScaleForStudent(pool, req.auth!.user.id);
    res.status(200).json({ scale });
  }));

  // Result audit log: strictly visible to admin (all students) and parent (linked students only)
  router.get('/audit-logs', requireRole(pool, 'admin', 'parent'), asyncHandler(async (req, res) => {
    const viewer = req.auth!.user;
    const limitRaw = typeof req.query.limit === 'string' ? Number.parseInt(req.query.limit, 10) : 25;
    const offsetRaw = typeof req.query.offset === 'string' ? Number.parseInt(req.query.offset, 10) : 0;
    const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), 100) : 25;
    const offset = Number.isFinite(offsetRaw) ? Math.max(offsetRaw, 0) : 0;
    const action = typeof req.query.action === 'string' && req.query.action !== 'all' ? req.query.action : undefined;
    const outcomeRaw = typeof req.query.outcome === 'string' ? req.query.outcome : undefined;
    const outcome: AuditOutcome | undefined =
      outcomeRaw === 'success' || outcomeRaw === 'failure' || outcomeRaw === 'denied'
        ? outcomeRaw
        : undefined;
    const query = typeof req.query.query === 'string' ? req.query.query : undefined;
    const studentIdFilter = typeof req.query.studentId === 'string' && req.query.studentId !== 'all'
      ? req.query.studentId
      : undefined;

    if (studentIdFilter) {
      const idCheck = uuidSchema.safeParse(studentIdFilter);
      if (!idCheck.success) {
        res.status(400).json({ error: 'Invalid studentId filter.', code: 'VALIDATION_ERROR' });
        return;
      }
      if (viewer.role === 'parent') {
        const allowed = await canViewerAccessStudent(pool, viewer, idCheck.data);
        if (!allowed) {
          await recordAuditEvent(pool, {
            actorUserId: viewer.id,
            targetUserId: idCheck.data,
            action: 'authz.denied',
            outcome: 'denied',
            details: { path: req.originalUrl, reason: 'unlinked_student_audit' },
            ipAddress: getClientIp(req),
            userAgent: getUserAgent(req),
          });
          res.status(403).json({
            error: 'You do not have permission to view audit logs for this student.',
            code: 'FORBIDDEN',
          });
          return;
        }
      }
    }

    let targetUserIds: string[] | undefined;
    if (viewer.role === 'parent') {
      if (studentIdFilter) {
        targetUserIds = [studentIdFilter];
      } else {
        const linked = await listStudentsForViewer(pool, viewer);
        targetUserIds = linked.map((s) => s.id);
      }
    } else if (studentIdFilter) {
      targetUserIds = [studentIdFilter];
    }

    const result = await listAuditLogs(pool, {
      limit,
      offset,
      action,
      actionPrefix: 'result.',
      targetUserIds,
      outcome,
      query,
    });
    res.status(200).json({ ...result, limit, offset });
  }));

  // List results scoped strictly to viewer's permissions
  router.get('/', asyncHandler(async (req, res) => {
    const viewer = req.auth!.user;
    const studentIdRaw = typeof req.query.studentId === 'string' && req.query.studentId !== 'all'
      ? req.query.studentId
      : undefined;

    if (studentIdRaw) {
      const idCheck = uuidSchema.safeParse(studentIdRaw);
      if (!idCheck.success) {
        res.status(400).json({ error: 'Invalid studentId filter.', code: 'VALIDATION_ERROR' });
        return;
      }
      const allowed = await canViewerAccessStudent(pool, viewer, idCheck.data);
      if (!allowed) {
        await recordAuditEvent(pool, {
          actorUserId: viewer.id,
          targetUserId: idCheck.data,
          action: 'authz.denied',
          outcome: 'denied',
          details: { path: req.originalUrl, reason: 'unauthorized_student_results_filter' },
          ipAddress: getClientIp(req),
          userAgent: getUserAgent(req),
        });
        res.status(403).json({
          error: 'You do not have permission to view results for this student.',
          code: 'FORBIDDEN',
        });
        return;
      }
    }

    const requestedViewYear = extractRequestedViewYear(req);
    const explicitYear = typeof req.query.academicYear === 'string' ? req.query.academicYear : undefined;
    const academicYear =
      explicitYear && explicitYear !== 'all'
        ? explicitYear
        : requestedViewYear ?? explicitYear;
    const semester = typeof req.query.semester === 'string' ? req.query.semester : undefined;
    const statusRaw = typeof req.query.status === 'string' ? req.query.status : undefined;
    const status: ResultStatus | undefined =
      statusRaw === 'verified' || statusRaw === 'unverified' ? statusRaw : undefined;
    const includeDeleted = req.query.includeDeleted === '1' || req.query.includeDeleted === 'true';

    const results = await listResultsForViewer(pool, viewer, {
      studentId: studentIdRaw,
      academicYear,
      semester,
      status,
      includeDeleted,
    });

    res.status(200).json({
      results: results.map((item) => redactExtractionForViewer(item, viewer.role)),
    });
  }));

  // Upload a new result PDF (student only)
  router.post(
    '/',
    requireRole(pool, 'student'),
    handleSinglePdfUpload,
    asyncHandler(async (req, res) => {
      const metaCheck = resultMetadataSchema.safeParse(req.body);
      if (!metaCheck.success) {
        res.status(400).json({
          error: metaCheck.error.issues[0]?.message ?? 'Invalid result metadata.',
          code: 'VALIDATION_ERROR',
        });
        return;
      }

      const file = req.file;
      if (!file) {
        res.status(400).json({ error: 'A PDF file is required.', code: 'MISSING_FILE' });
        return;
      }

      const validation = validatePdfBuffer(file.buffer, file.originalname);
      if (!validation.ok) {
        res.status(validation.code === 'FILE_TOO_LARGE' ? 413 : 400).json({
          error: validation.error,
          code: validation.code,
        });
        return;
      }

      const studentId = req.auth!.user.id;
      const duplicate = await findDuplicateActiveDocument(pool, studentId, validation.sha256);
      if (duplicate) {
        res.status(409).json({
          error: `This exact PDF was already uploaded for ${duplicate.institution} (${duplicate.academicYear}, ${duplicate.semester}).`,
          code: 'DUPLICATE_PDF',
          existingResultId: duplicate.resultId,
        });
        return;
      }

      const assignedScale = await getAssignedScaleForStudent(pool, studentId);
      const saved = await savePdfToStorage(storage, file.buffer);

      try {
        const isResitUpload = metaCheck.data.resultKind === 'resit';
        // Regular uploads attach onto an existing synced Academics shell (no PDF yet).
        // Resit uploads ALWAYS create a separate result slip so original attempts are never overwritten.
        const existingSynced = isResitUpload
          ? null
          : await findActiveResultByTerm(
              pool,
              studentId,
              metaCheck.data.academicYear,
              metaCheck.data.semester,
              { resultKind: 'regular' },
            );

        let resultId: string;
        let documentId: string;
        let attachedWasVerified = false;

        if (existingSynced && existingSynced.currentDocumentId === null) {
          const attached = await replaceResultDocument(pool, {
            resultId: existingSynced.id,
            studentId,
            uploadedBy: req.auth!.user.id,
            originalFilename: validation.sanitizedOriginalName,
            storedFilename: saved.storedFilename,
            fileSizeBytes: validation.sizeBytes,
            sha256Hash: validation.sha256,
          });
          resultId = existingSynced.id;
          documentId = attached.newDocumentId;
          attachedWasVerified = attached.wasVerified;
        } else {
          const created = await createResultWithDocument(pool, {
            studentId,
            uploadedBy: req.auth!.user.id,
            institution: metaCheck.data.institution,
            academicYear: metaCheck.data.academicYear,
            semester: metaCheck.data.semester,
            resultKind: metaCheck.data.resultKind,
            gradingScaleId: assignedScale?.id ?? null,
            originalFilename: validation.sanitizedOriginalName,
            storedFilename: saved.storedFilename,
            fileSizeBytes: validation.sizeBytes,
            sha256Hash: validation.sha256,
          });
          resultId = created.resultId;
          documentId = created.documentId;
        }
        const created = { resultId, documentId };

        // AI-first for digital PDFs (name & matricule redacted on server first);
        // local PDF parser runs automatically if AI is off/offline/over-limit or if PDF is scanned.
        const { extraction, meta: aiMeta } = await extractResultSlipAiFirst(pool, file.buffer, {
          userId: req.auth!.user.id,
          studentNames: [req.auth!.user.displayName],
          studentUsernames: [req.auth!.user.username],
          gradePoints: assignedScale?.gradePoints,
          env: aiEnv,
          allowRawScannedSend: false,
        });
        const extractionSave = await saveExtractionResult(pool, created.resultId, extraction, {
          applySummaryMetrics: true,
        });

        await recordAuditEvent(pool, {
          actorUserId: req.auth!.user.id,
          targetUserId: studentId,
          action: 'result.uploaded',
          outcome: 'success',
          details: {
            resultId: created.resultId,
            documentId: created.documentId,
            institution: metaCheck.data.institution,
            academicYear: metaCheck.data.academicYear,
            semester: metaCheck.data.semester,
            resultKind: metaCheck.data.resultKind,
            filename: validation.sanitizedOriginalName,
            fileSizeBytes: validation.sizeBytes,
            sha256: validation.sha256,
          },
          ipAddress: getClientIp(req),
          userAgent: getUserAgent(req),
        });

        if (attachedWasVerified || extractionSave.wasVerified) {
          await recordAuditEvent(pool, {
            actorUserId: req.auth!.user.id,
            targetUserId: studentId,
            action: 'result.unverified',
            outcome: 'success',
            details: {
              resultId: created.resultId,
              reason: attachedWasVerified ? 'pdf_merged' : 'extraction_summary_updated',
            },
            ipAddress: getClientIp(req),
            userAgent: getUserAgent(req),
          });
        }

        await recordAuditEvent(pool, {
          actorUserId: req.auth!.user.id,
          targetUserId: studentId,
          action: 'result.auto_extracted',
          outcome: extraction.status === 'failed' ? 'failure' : 'success',
          details: {
            resultId: created.resultId,
            source: extraction.source,
            extractionStatus: extraction.status,
            rowCount: extraction.rows.length,
            flagCount:
              extraction.flags.length +
              extraction.rows.reduce((sum, r) => sum + r.flags.length, 0),
          },
          ipAddress: getClientIp(req),
          userAgent: getUserAgent(req),
        });

        await notifyOnNewResult(pool, {
          resultId: created.resultId,
          studentId,
          studentName: req.auth!.user.displayName,
          institution: metaCheck.data.institution,
          academicYear: metaCheck.data.academicYear,
          semester: metaCheck.data.semester,
        }).catch((err) => {
          console.error('New result notification error:', err instanceof Error ? err.message : String(err));
        });
        void notifyAppNewResult(pool, {
          resultId: created.resultId,
          studentId,
          studentName: req.auth!.user.displayName,
          academicYear: metaCheck.data.academicYear,
          semester: metaCheck.data.semester,
        }).catch(() => undefined);

        const detail = await getResultDetail(pool, created.resultId);
        const availability = await getAiAvailabilitySummary(pool, aiEnv);
        void emitStudentDomainEvent(pool, studentId, 'results:updated', {
          studentId,
          resultId: created.resultId,
          action: 'uploaded',
        }).catch(() => undefined);
        void emitStudentDomainEvent(pool, studentId, 'dashboard:updated', {
          studentId,
        }).catch(() => undefined);
        res.status(201).json({
          result: detail,
          aiFallbackEnabled: availability.available,
          aiExtraction: aiMeta,
        });
      } catch (err) {
        if (isPgUniqueViolation(err)) {
          res.status(409).json({
            error: 'Duplicate PDF upload blocked.',
            code: 'DUPLICATE_PDF',
          });
          return;
        }
        throw err;
      }
    }),
  );

  // Get single result with grades and full PDF version history
  router.get('/:id', asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid result ID.', code: 'VALIDATION_ERROR' });
      return;
    }

    const detail = await getResultDetail(pool, idCheck.data);
    if (!detail) {
      res.status(404).json({ error: 'Result not found.', code: 'NOT_FOUND' });
      return;
    }

    const viewer = req.auth!.user;
    const allowed = await canViewerAccessStudent(pool, viewer, detail.studentId);
    if (!allowed || (viewer.role === 'student' && detail.deletedAt !== null)) {
      await recordAuditEvent(pool, {
        actorUserId: viewer.id,
        targetUserId: detail.studentId,
        action: 'authz.denied',
        outcome: 'denied',
        details: { path: req.originalUrl, resultId: detail.id, reason: 'unauthorized_result_read' },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });
      res.status(403).json({ error: 'You do not have permission to view this result.', code: 'FORBIDDEN' });
      return;
    }

    const availability = viewer.role === 'parent' ? null : await getAiAvailabilitySummary(pool, aiEnv);
    res.status(200).json({
      result: redactExtractionForViewer(detail, viewer.role),
      aiFallbackEnabled: availability ? availability.available : false,
      aiHasPdfCapable: availability ? availability.hasPdfCapable : false,
    });
  }));

  // Stream PDF file through authenticated, permission-checked route (current or archived version)
  const servePdfHandler = asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid result ID.', code: 'VALIDATION_ERROR' });
      return;
    }

    const docIdRaw = req.params.docId;
    if (docIdRaw) {
      const docCheck = uuidSchema.safeParse(docIdRaw);
      if (!docCheck.success) {
        res.status(400).json({ error: 'Invalid document ID.', code: 'VALIDATION_ERROR' });
        return;
      }
    }

    const doc = await getDocumentForResult(pool, idCheck.data, docIdRaw);
    if (!doc) {
      res.status(404).json({ error: 'PDF document not found.', code: 'NOT_FOUND' });
      return;
    }

    const viewer = req.auth!.user;
    const allowed = await canViewerAccessStudent(pool, viewer, doc.studentId);
    if (!allowed) {
      await recordAuditEvent(pool, {
        actorUserId: viewer.id,
        targetUserId: doc.studentId,
        action: 'authz.denied',
        outcome: 'denied',
        details: { path: req.originalUrl, resultId: doc.resultId, documentId: doc.id, reason: 'unauthorized_pdf_access' },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });
      res.status(403).json({ error: 'You do not have permission to access this PDF.', code: 'FORBIDDEN' });
      return;
    }

    let absolutePath: string;
    try {
      absolutePath = resolveSafeResultPath(storage, doc.storedFilename);
    } catch {
      res.status(500).json({ error: 'Stored PDF path is invalid.', code: 'STORAGE_ERROR' });
      return;
    }

    if (!fs.existsSync(absolutePath)) {
      res.status(404).json({ error: 'PDF file is missing from server storage.', code: 'FILE_MISSING' });
      return;
    }

    const isDownload = req.query.download === '1' || req.query.download === 'true';
    const safeFilename = sanitizeOriginalFilename(doc.originalFilename);

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Length', String(doc.fileSizeBytes));
    res.setHeader(
      'Content-Disposition',
      `${isDownload ? 'attachment' : 'inline'}; filename="${safeFilename}"`,
    );
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // Allow same-origin iframe PDF viewing while blocking cross-origin framing
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'self'");

    const stream = fs.createReadStream(absolutePath);
    stream.on('error', () => {
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to stream PDF file.', code: 'STORAGE_ERROR' });
      } else {
        res.end();
      }
    });
    stream.pipe(res);
  });

  router.get('/:id/pdf', servePdfHandler);
  router.get('/:id/documents/:docId/pdf', servePdfHandler);

  // Replace PDF on an existing result (keeps previous PDF on disk; auto-unverifies if verified)
  router.post(
    '/:id/replace-pdf',
    requireRole(pool, 'student'),
    handleSinglePdfUpload,
    asyncHandler(async (req, res) => {
      const idCheck = uuidSchema.safeParse(req.params.id);
      if (!idCheck.success) {
        res.status(400).json({ error: 'Invalid result ID.', code: 'VALIDATION_ERROR' });
        return;
      }

      const existing = await getResultDetail(pool, idCheck.data);
      if (!existing || existing.deletedAt !== null) {
        res.status(404).json({ error: 'Result not found.', code: 'NOT_FOUND' });
        return;
      }
      if (existing.studentId !== req.auth!.user.id) {
        await recordAuditEvent(pool, {
          actorUserId: req.auth!.user.id,
          targetUserId: existing.studentId,
          action: 'authz.denied',
          outcome: 'denied',
          details: { path: req.originalUrl, resultId: existing.id, reason: 'replace_other_student_pdf' },
          ipAddress: getClientIp(req),
          userAgent: getUserAgent(req),
        });
        res.status(403).json({ error: 'You can only replace PDFs on your own results.', code: 'FORBIDDEN' });
        return;
      }

      const file = req.file;
      if (!file) {
        res.status(400).json({ error: 'A PDF file is required.', code: 'MISSING_FILE' });
        return;
      }
      const validation = validatePdfBuffer(file.buffer, file.originalname);
      if (!validation.ok) {
        res.status(validation.code === 'FILE_TOO_LARGE' ? 413 : 400).json({
          error: validation.error,
          code: validation.code,
        });
        return;
      }

      if (existing.currentDocument && existing.currentDocument.sha256Hash === validation.sha256) {
        res.status(409).json({
          error: 'This PDF is identical to the current uploaded document.',
          code: 'DUPLICATE_PDF',
        });
        return;
      }

      const duplicate = await findDuplicateActiveDocument(
        pool,
        req.auth!.user.id,
        validation.sha256,
        existing.id,
      );
      if (duplicate) {
        res.status(409).json({
          error: `This exact PDF was already uploaded for ${duplicate.institution} (${duplicate.academicYear}, ${duplicate.semester}).`,
          code: 'DUPLICATE_PDF',
          existingResultId: duplicate.resultId,
        });
        return;
      }

      const saved = await savePdfToStorage(storage, file.buffer);
      const replaced = await replaceResultDocument(pool, {
        resultId: existing.id,
        studentId: existing.studentId,
        uploadedBy: req.auth!.user.id,
        originalFilename: validation.sanitizedOriginalName,
        storedFilename: saved.storedFilename,
        fileSizeBytes: validation.sizeBytes,
        sha256Hash: validation.sha256,
      });

      const { extraction } = await extractResultSlipAiFirst(pool, file.buffer, {
        userId: req.auth!.user.id,
        studentNames: [req.auth!.user.displayName],
        studentUsernames: [req.auth!.user.username],
        gradePoints: existing.gradingScaleGradePoints,
        env: aiEnv,
        allowRawScannedSend: false,
      });
      await saveExtractionResult(pool, existing.id, extraction, {
        applySummaryMetrics: true,
      });

      await recordAuditEvent(pool, {
        actorUserId: req.auth!.user.id,
        targetUserId: existing.studentId,
        action: 'result.replaced',
        outcome: 'success',
        details: {
          resultId: existing.id,
          institution: existing.institution,
          academicYear: existing.academicYear,
          semester: existing.semester,
          oldDocument: replaced.previousDocument,
          newDocument: {
            id: replaced.newDocumentId,
            filename: validation.sanitizedOriginalName,
            sha256: validation.sha256,
            versionNumber: replaced.versionNumber,
          },
        },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });

      await recordAuditEvent(pool, {
        actorUserId: req.auth!.user.id,
        targetUserId: existing.studentId,
        action: 'result.auto_extracted',
        outcome: extraction.status === 'failed' ? 'failure' : 'success',
        details: {
          resultId: existing.id,
          source: extraction.source,
          extractionStatus: extraction.status,
          rowCount: extraction.rows.length,
        },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });

      if (replaced.wasVerified) {
        await recordAuditEvent(pool, {
          actorUserId: req.auth!.user.id,
          targetUserId: existing.studentId,
          action: 'result.unverified',
          outcome: 'success',
          details: {
            resultId: existing.id,
            reason: 'document_replaced',
          },
          ipAddress: getClientIp(req),
          userAgent: getUserAgent(req),
        });
      }

      const updated = await getResultDetail(pool, existing.id);
      void emitStudentDomainEvent(pool, existing.studentId, 'results:updated', {
        studentId: existing.studentId,
        resultId: existing.id,
        action: 'replaced',
      }).catch(() => undefined);
      void emitStudentDomainEvent(pool, existing.studentId, 'dashboard:updated', {
        studentId: existing.studentId,
      }).catch(() => undefined);
      res.status(200).json({ result: updated });
    }),
  );

  // Re-run local pdfjs extraction on the current PDF (student owner only, no cloud)
  router.post('/:id/re-extract', requireRole(pool, 'student'), asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid result ID.', code: 'VALIDATION_ERROR' });
      return;
    }

    const existing = await getResultDetail(pool, idCheck.data);
    if (!existing || existing.deletedAt !== null) {
      res.status(404).json({ error: 'Result not found.', code: 'NOT_FOUND' });
      return;
    }
    if (existing.studentId !== req.auth!.user.id) {
      res.status(403).json({ error: 'You can only re-extract your own results.', code: 'FORBIDDEN' });
      return;
    }

    const doc = await getDocumentForResult(pool, existing.id);
    if (!doc) {
      res.status(404).json({ error: 'PDF document not found.', code: 'NOT_FOUND' });
      return;
    }

    const absPath = resolveSafeResultPath(storage, doc.storedFilename);
    if (!fs.existsSync(absPath)) {
      res.status(404).json({ error: 'PDF file is missing from server storage.', code: 'FILE_MISSING' });
      return;
    }

    const buffer = await fs.promises.readFile(absPath);
    const extraction = await extractResultFromPdfBuffer(buffer, {
      gradePoints: existing.gradingScaleGradePoints,
    });
    const extractionSave = await saveExtractionResult(pool, existing.id, extraction, {
      applySummaryMetrics: true,
    });

    await recordAuditEvent(pool, {
      actorUserId: req.auth!.user.id,
      targetUserId: existing.studentId,
      action: 'result.auto_extracted',
      outcome: extraction.status === 'failed' ? 'failure' : 'success',
      details: {
        resultId: existing.id,
        source: extraction.source,
        extractionStatus: extraction.status,
        rowCount: extraction.rows.length,
      },
      ipAddress: getClientIp(req),
      userAgent: getUserAgent(req),
    });

    if (extractionSave.wasVerified) {
      await recordAuditEvent(pool, {
        actorUserId: req.auth!.user.id,
        targetUserId: existing.studentId,
        action: 'result.unverified',
        outcome: 'success',
        details: { resultId: existing.id, reason: 'extraction_summary_updated' },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });
    }

    const updated = await getResultDetail(pool, existing.id);
    void emitStudentDomainEvent(pool, existing.studentId, 'results:updated', {
      studentId: existing.studentId,
      resultId: existing.id,
      action: 'extracted',
    }).catch(() => undefined);
    res.status(200).json({ result: updated });
  }));

  // Manual AI reading / retry (digital PDFs are redacted first; scanned PDFs require explicit consent)
  router.post('/:id/ai-extract', requireRole(pool, 'student'), asyncHandler(async (req, res) => {
    const availability = await getAiAvailabilitySummary(pool, aiEnv);
    if (!availability.available) {
      res.status(503).json({
        error: 'AI reading is disabled because no AI providers are enabled on this server.',
        code: 'AI_DISABLED',
      });
      return;
    }

    if (req.body?.confirmed !== true) {
      res.status(400).json({
        error: 'Explicit confirmation is required before sending a PDF to the AI provider.',
        code: 'CONSENT_REQUIRED',
      });
      return;
    }

    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid result ID.', code: 'VALIDATION_ERROR' });
      return;
    }

    const existing = await getResultDetail(pool, idCheck.data);
    if (!existing || existing.deletedAt !== null) {
      res.status(404).json({ error: 'Result not found.', code: 'NOT_FOUND' });
      return;
    }
    if (existing.studentId !== req.auth!.user.id) {
      res.status(403).json({ error: 'You can only run AI reading on your own results.', code: 'FORBIDDEN' });
      return;
    }

    const doc = await getDocumentForResult(pool, existing.id);
    if (!doc) {
      res.status(404).json({ error: 'PDF document not found.', code: 'NOT_FOUND' });
      return;
    }

    const absPath = resolveSafeResultPath(storage, doc.storedFilename);
    if (!fs.existsSync(absPath)) {
      res.status(404).json({ error: 'PDF file is missing from server storage.', code: 'FILE_MISSING' });
      return;
    }

    const buffer = await fs.promises.readFile(absPath);
    try {
      const { extraction, meta } = await extractResultSlipAiFirst(pool, buffer, {
        userId: req.auth!.user.id,
        studentNames: [req.auth!.user.displayName],
        studentUsernames: [req.auth!.user.username],
        gradePoints: existing.gradingScaleGradePoints,
        env: aiEnv,
        allowRawScannedSend: true,
      });
      const extractionSave = await saveExtractionResult(pool, existing.id, extraction, {
        applySummaryMetrics: true,
      });

      await recordAuditEvent(pool, {
        actorUserId: req.auth!.user.id,
        targetUserId: existing.studentId,
        action: 'result.ai_extracted',
        outcome: meta.usedLocalBackup ? 'failure' : 'success',
        details: {
          resultId: existing.id,
          source: extraction.source,
          providerName: meta.providerName,
          model: meta.model,
          usedFallback: meta.usedFallback,
          usedLocalBackup: meta.usedLocalBackup,
          redactionCount: meta.redactionCount,
          rowCount: extraction.rows.length,
          flagCount:
            extraction.flags.length +
            extraction.rows.reduce((sum, r) => sum + r.flags.length, 0),
        },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });

      if (extractionSave.wasVerified) {
        await recordAuditEvent(pool, {
          actorUserId: req.auth!.user.id,
          targetUserId: existing.studentId,
          action: 'result.unverified',
          outcome: 'success',
          details: { resultId: existing.id, reason: 'extraction_summary_updated' },
          ipAddress: getClientIp(req),
          userAgent: getUserAgent(req),
        });
      }

      const updated = await getResultDetail(pool, existing.id);
      void emitStudentDomainEvent(pool, existing.studentId, 'results:updated', {
        studentId: existing.studentId,
        resultId: existing.id,
        action: 'extracted',
      }).catch(() => undefined);
      res.status(200).json({ result: updated, aiExtraction: meta });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI extraction failed.';
      await recordAuditEvent(pool, {
        actorUserId: req.auth!.user.id,
        targetUserId: existing.studentId,
        action: 'result.ai_extracted',
        outcome: 'failure',
        details: { resultId: existing.id, error: msg.slice(0, 200) },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });
      res.status(502).json({
        error: `AI extraction failed: ${msg}`,
        code: 'AI_EXTRACTION_FAILED',
      });
    }
  }));

  // Update printed GPA, credits attempted/earned, academic year, or semester (auto-unverifies if verified)
  router.patch('/:id/summary', requireRole(pool, 'student'), asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid result ID.', code: 'VALIDATION_ERROR' });
      return;
    }

    const existing = await getResultDetail(pool, idCheck.data);
    if (!existing || existing.deletedAt !== null) {
      res.status(404).json({ error: 'Result not found.', code: 'NOT_FOUND' });
      return;
    }
    if (existing.studentId !== req.auth!.user.id) {
      res.status(403).json({ error: 'You can only edit your own results.', code: 'FORBIDDEN' });
      return;
    }

    const parsed = summaryUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid summary fields.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }

    let printedGpa: number | null | undefined;
    let printedGpaText: string | null | undefined;
    if (parsed.data.printedGpaText !== undefined) {
      printedGpaText = parsed.data.printedGpaText;
      if (printedGpaText === null) {
        printedGpa = null;
      } else {
        const num = Number(printedGpaText);
        if (!Number.isFinite(num) || num < 0 || num > 10) {
          res.status(400).json({
            error: 'Printed GPA must be a number between 0 and 10.',
            code: 'VALIDATION_ERROR',
          });
          return;
        }
        printedGpa = num;
      }
    }

    const outcome = await updateResultSummaryMetrics(pool, existing.id, {
      academicYear: parsed.data.academicYear,
      semester: parsed.data.semester,
      attemptedCredits: parsed.data.attemptedCredits,
      creditsEarned: parsed.data.creditsEarned,
      printedGpa,
      printedGpaText,
    });

    if (!outcome) {
      res.status(404).json({ error: 'Result not found.', code: 'NOT_FOUND' });
      return;
    }

    if (outcome.wasVerified) {
      await recordAuditEvent(pool, {
        actorUserId: req.auth!.user.id,
        targetUserId: existing.studentId,
        action: 'result.unverified',
        outcome: 'success',
        details: { resultId: existing.id, reason: 'summary_updated' },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });
    }

    const updated = await getResultDetail(pool, existing.id);
    void emitStudentDomainEvent(pool, existing.studentId, 'results:updated', {
      studentId: existing.studentId,
      resultId: existing.id,
      action: 'summary_updated',
    }).catch(() => undefined);
    void emitStudentDomainEvent(pool, existing.studentId, 'dashboard:updated', {
      studentId: existing.studentId,
    }).catch(() => undefined);
    res.status(200).json({ result: updated });
  }));

  // Soft-delete result (keeps PDF files on disk and preserves audit trail)
  router.delete('/:id', requireRole(pool, 'student'), asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid result ID.', code: 'VALIDATION_ERROR' });
      return;
    }

    const existing = await getResultDetail(pool, idCheck.data);
    if (!existing || existing.deletedAt !== null) {
      res.status(404).json({ error: 'Result not found.', code: 'NOT_FOUND' });
      return;
    }
    if (existing.studentId !== req.auth!.user.id) {
      await recordAuditEvent(pool, {
        actorUserId: req.auth!.user.id,
        targetUserId: existing.studentId,
        action: 'authz.denied',
        outcome: 'denied',
        details: { path: req.originalUrl, resultId: existing.id, reason: 'delete_other_student_result' },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });
      res.status(403).json({ error: 'You can only delete your own results.', code: 'FORBIDDEN' });
      return;
    }

    const deleted = await softDeleteResult(pool, existing.id, req.auth!.user.id);
    if (!deleted) {
      res.status(404).json({ error: 'Result not found.', code: 'NOT_FOUND' });
      return;
    }

    await recordAuditEvent(pool, {
      actorUserId: req.auth!.user.id,
      targetUserId: existing.studentId,
      action: 'result.deleted',
      outcome: 'success',
      details: {
        resultId: deleted.id,
        institution: deleted.institution,
        academicYear: deleted.academicYear,
        semester: deleted.semester,
        previousStatus: deleted.status,
        retainedDocumentCount: deleted.documentCount,
      },
      ipAddress: getClientIp(req),
      userAgent: getUserAgent(req),
    });

    void emitStudentDomainEvent(pool, existing.studentId, 'results:updated', {
      studentId: existing.studentId,
      resultId: deleted.id,
      action: 'deleted',
    }).catch(() => undefined);
    void emitStudentDomainEvent(pool, existing.studentId, 'dashboard:updated', {
      studentId: existing.studentId,
    }).catch(() => undefined);

    res.status(200).json({ ok: true });
  }));

  // Batch import extracted PDF rows, overwriting CA/exam/final/grade onto existing courses
  // in the same semester (matched by normalized course code) and inserting new ones.
  router.post('/:id/grades/import', requireRole(pool, 'student'), asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid result ID.', code: 'VALIDATION_ERROR' });
      return;
    }

    const existing = await getResultDetail(pool, idCheck.data);
    if (!existing || existing.deletedAt !== null) {
      res.status(404).json({ error: 'Result not found.', code: 'NOT_FOUND' });
      return;
    }
    if (existing.studentId !== req.auth!.user.id) {
      await recordAuditEvent(pool, {
        actorUserId: req.auth!.user.id,
        targetUserId: existing.studentId,
        action: 'authz.denied',
        outcome: 'denied',
        details: { path: req.originalUrl, resultId: existing.id, reason: 'import_grades_other_student' },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });
      res.status(403).json({ error: 'You can only import grades into your own results.', code: 'FORBIDDEN' });
      return;
    }

    const batchSchema = z.object({
      rows: z.array(gradeInputSchema).min(1, 'Select at least one row to import.').max(60),
      confirmDuplicates: z.boolean().optional(),
      confirmUnmatchedResits: z.boolean().optional(),
    });
    const parsed = batchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid import rows.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }

    const scale = await getAssignedScaleForStudent(pool, existing.studentId);
    const validatedRows = [];
    for (let i = 0; i < parsed.data.rows.length; i += 1) {
      const r = parsed.data.rows[i];
      const scaleCheck = validateGradeAgainstScale(scale, {
        mark: r.mark,
        grade: r.grade,
      });
      if (!scaleCheck.ok) {
        res.status(400).json({
          error: `Row ${i + 1} (${r.courseCode}): ${scaleCheck.error}`,
          code: 'SCALE_VALIDATION_ERROR',
        });
        return;
      }
      validatedRows.push({
        courseCode: r.courseCode,
        courseName: r.courseName,
        creditValue: r.creditValue,
        caMark: r.caMark ?? null,
        examMark: r.examMark ?? null,
        mark: scaleCheck.mark,
        grade: scaleCheck.grade,
      });
    }

    if (existing.resultKind === 'resit' && parsed.data.confirmUnmatchedResits !== true) {
      const failedAttempts = await getStudentEarlierFailedAttempts(
        pool,
        existing.studentId,
        existing.id,
      );
      const matchPlan = matchResitRowsToFailedAttempts(validatedRows, failedAttempts);
      if (matchPlan.unmatchedRows.length > 0) {
        res.status(409).json({
          error: formatUnmatchedResitError(matchPlan.unmatchedRows),
          code: 'UNMATCHED_RESIT_COURSES',
          unmatchedResitRows: matchPlan.unmatchedRows,
        });
        return;
      }
    }

    const outcome = await upsertExtractedGradesBatch(pool, existing.id, validatedRows, {
      confirmDuplicates: parsed.data.confirmDuplicates === true,
    });
    if (!outcome.ok) {
      res.status(outcome.code === 'NOT_FOUND' ? 404 : outcome.code === 'MISSING_CODE' ? 400 : 409).json({
        error: outcome.error,
        code: outcome.code,
        ...(outcome.duplicateGroups ? { duplicateGroups: outcome.duplicateGroups } : {}),
      });
      return;
    }

    await recordAuditEvent(pool, {
      actorUserId: req.auth!.user.id,
      targetUserId: existing.studentId,
      action: 'result.grades_imported',
      outcome: 'success',
      details: {
        resultId: existing.id,
        updatedCount: outcome.updatedCount,
        insertedCount: outcome.insertedCount,
        duplicatesConfirmed: outcome.duplicatesConfirmed,
        duplicateGroups: outcome.duplicateGroups,
        institution: existing.institution,
        academicYear: existing.academicYear,
        semester: existing.semester,
      },
      ipAddress: getClientIp(req),
      userAgent: getUserAgent(req),
    });

    if (outcome.wasVerified) {
      await recordAuditEvent(pool, {
        actorUserId: req.auth!.user.id,
        targetUserId: existing.studentId,
        action: 'result.unverified',
        outcome: 'success',
        details: { resultId: existing.id, reason: 'grades_imported' },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });
    }

    const updated = await getResultDetail(pool, existing.id);
    void emitStudentDomainEvent(pool, existing.studentId, 'results:updated', {
      studentId: existing.studentId,
      resultId: existing.id,
      action: 'grades_updated',
    }).catch(() => undefined);
    void emitStudentDomainEvent(pool, existing.studentId, 'dashboard:updated', {
      studentId: existing.studentId,
    }).catch(() => undefined);
    res.status(200).json({
      result: updated,
      updatedCount: outcome.updatedCount,
      insertedCount: outcome.insertedCount,
    });
  }));

  // Add a grade row (student only; returns verified result to unverified)
  router.post('/:id/grades', requireRole(pool, 'student'), asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid result ID.', code: 'VALIDATION_ERROR' });
      return;
    }

    const existing = await getResultDetail(pool, idCheck.data);
    if (!existing || existing.deletedAt !== null) {
      res.status(404).json({ error: 'Result not found.', code: 'NOT_FOUND' });
      return;
    }
    if (existing.studentId !== req.auth!.user.id) {
      await recordAuditEvent(pool, {
        actorUserId: req.auth!.user.id,
        targetUserId: existing.studentId,
        action: 'authz.denied',
        outcome: 'denied',
        details: { path: req.originalUrl, resultId: existing.id, reason: 'add_grade_other_student' },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });
      res.status(403).json({ error: 'You can only edit grades on your own results.', code: 'FORBIDDEN' });
      return;
    }

    const parsed = gradeInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid grade entry.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }

    const scale = await getAssignedScaleForStudent(pool, existing.studentId);
    const scaleCheck = validateGradeAgainstScale(scale, {
      mark: parsed.data.mark,
      grade: parsed.data.grade,
    });
    if (!scaleCheck.ok) {
      res.status(400).json({ error: scaleCheck.error, code: 'SCALE_VALIDATION_ERROR' });
      return;
    }

    const added = await addGradeEntry(
      pool,
      existing.id,
      {
        courseCode: parsed.data.courseCode,
        courseName: parsed.data.courseName,
        creditValue: parsed.data.creditValue,
        caMark: parsed.data.caMark ?? null,
        examMark: parsed.data.examMark ?? null,
        mark: scaleCheck.mark,
        grade: scaleCheck.grade,
      },
      { confirmDuplicate: parsed.data.confirmDuplicate === true },
    );
    if (!added.ok) {
      res.status(409).json({ error: added.error, code: added.code });
      return;
    }

    await recordAuditEvent(pool, {
      actorUserId: req.auth!.user.id,
      targetUserId: existing.studentId,
      action: 'result.grade_added',
      outcome: 'success',
      details: {
        resultId: existing.id,
        gradeId: added.grade.id,
        institution: existing.institution,
        academicYear: existing.academicYear,
        semester: existing.semester,
        duplicateConfirmed: added.duplicateConfirmed,
        newValues: {
          courseCode: added.grade.courseCode,
          courseName: added.grade.courseName,
          creditValue: added.grade.creditValue,
          caMark: added.grade.caMark,
          examMark: added.grade.examMark,
          mark: added.grade.mark,
          grade: added.grade.grade,
        },
      },
      ipAddress: getClientIp(req),
      userAgent: getUserAgent(req),
    });

    if (added.wasVerified) {
      await recordAuditEvent(pool, {
        actorUserId: req.auth!.user.id,
        targetUserId: existing.studentId,
        action: 'result.unverified',
        outcome: 'success',
        details: { resultId: existing.id, reason: 'grade_added' },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });
    }

    const updated = await getResultDetail(pool, existing.id);
    void emitStudentDomainEvent(pool, existing.studentId, 'results:updated', {
      studentId: existing.studentId,
      resultId: existing.id,
      action: 'grades_updated',
    }).catch(() => undefined);
    void emitStudentDomainEvent(pool, existing.studentId, 'dashboard:updated', {
      studentId: existing.studentId,
    }).catch(() => undefined);
    res.status(201).json({ result: updated, grade: added.grade });
  }));

  // Update a grade row (student only; records old & new values; auto-unverifies if verified)
  router.put('/:id/grades/:gradeId', requireRole(pool, 'student'), asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    const gradeIdCheck = uuidSchema.safeParse(req.params.gradeId);
    if (!idCheck.success || !gradeIdCheck.success) {
      res.status(400).json({ error: 'Invalid result or grade ID.', code: 'VALIDATION_ERROR' });
      return;
    }

    const existing = await getResultDetail(pool, idCheck.data);
    if (!existing || existing.deletedAt !== null) {
      res.status(404).json({ error: 'Result not found.', code: 'NOT_FOUND' });
      return;
    }
    if (existing.studentId !== req.auth!.user.id) {
      await recordAuditEvent(pool, {
        actorUserId: req.auth!.user.id,
        targetUserId: existing.studentId,
        action: 'authz.denied',
        outcome: 'denied',
        details: { path: req.originalUrl, resultId: existing.id, reason: 'edit_grade_other_student' },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });
      res.status(403).json({ error: 'You can only edit grades on your own results.', code: 'FORBIDDEN' });
      return;
    }

    const parsed = gradeInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid grade entry.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }

    const scale = await getAssignedScaleForStudent(pool, existing.studentId);
    const scaleCheck = validateGradeAgainstScale(scale, {
      mark: parsed.data.mark,
      grade: parsed.data.grade,
    });
    if (!scaleCheck.ok) {
      res.status(400).json({ error: scaleCheck.error, code: 'SCALE_VALIDATION_ERROR' });
      return;
    }

    const changed = await updateGradeEntry(
      pool,
      existing.id,
      gradeIdCheck.data,
      {
        courseCode: parsed.data.courseCode,
        courseName: parsed.data.courseName,
        creditValue: parsed.data.creditValue,
        caMark: parsed.data.caMark ?? null,
        examMark: parsed.data.examMark ?? null,
        mark: scaleCheck.mark,
        grade: scaleCheck.grade,
      },
      { confirmDuplicate: parsed.data.confirmDuplicate === true },
    );
    if (!changed.ok) {
      res.status(changed.code === 'NOT_FOUND' ? 404 : 409).json({
        error: changed.error,
        code: changed.code,
      });
      return;
    }

    await recordAuditEvent(pool, {
      actorUserId: req.auth!.user.id,
      targetUserId: existing.studentId,
      action: 'result.grade_updated',
      outcome: 'success',
      details: {
        resultId: existing.id,
        gradeId: gradeIdCheck.data,
        institution: existing.institution,
        academicYear: existing.academicYear,
        semester: existing.semester,
        duplicateConfirmed: changed.duplicateConfirmed,
        oldValues: {
          courseCode: changed.oldValues.courseCode,
          courseName: changed.oldValues.courseName,
          creditValue: changed.oldValues.creditValue,
          caMark: changed.oldValues.caMark,
          examMark: changed.oldValues.examMark,
          mark: changed.oldValues.mark,
          grade: changed.oldValues.grade,
        },
        newValues: {
          courseCode: changed.newValues.courseCode,
          courseName: changed.newValues.courseName,
          creditValue: changed.newValues.creditValue,
          caMark: changed.newValues.caMark,
          examMark: changed.newValues.examMark,
          mark: changed.newValues.mark,
          grade: changed.newValues.grade,
        },
      },
      ipAddress: getClientIp(req),
      userAgent: getUserAgent(req),
    });

    if (changed.wasVerified) {
      await recordAuditEvent(pool, {
        actorUserId: req.auth!.user.id,
        targetUserId: existing.studentId,
        action: 'result.unverified',
        outcome: 'success',
        details: { resultId: existing.id, reason: 'grade_updated' },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });
      void notifyAppResultEditedAfterVerify(pool, {
        resultId: existing.id,
        studentId: existing.studentId,
        studentName: existing.studentDisplayName,
        courseCode: changed.newValues.courseCode,
      }).catch(() => undefined);
    }

    const updated = await getResultDetail(pool, existing.id);
    void emitStudentDomainEvent(pool, existing.studentId, 'results:updated', {
      studentId: existing.studentId,
      resultId: existing.id,
      action: 'grades_updated',
    }).catch(() => undefined);
    void emitStudentDomainEvent(pool, existing.studentId, 'dashboard:updated', {
      studentId: existing.studentId,
    }).catch(() => undefined);
    res.status(200).json({ result: updated, grade: changed.newValues });
  }));

  // Delete a grade row (student only; auto-unverifies if verified)
  router.delete('/:id/grades/:gradeId', requireRole(pool, 'student'), asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    const gradeIdCheck = uuidSchema.safeParse(req.params.gradeId);
    if (!idCheck.success || !gradeIdCheck.success) {
      res.status(400).json({ error: 'Invalid result or grade ID.', code: 'VALIDATION_ERROR' });
      return;
    }

    const existing = await getResultDetail(pool, idCheck.data);
    if (!existing || existing.deletedAt !== null) {
      res.status(404).json({ error: 'Result not found.', code: 'NOT_FOUND' });
      return;
    }
    if (existing.studentId !== req.auth!.user.id) {
      await recordAuditEvent(pool, {
        actorUserId: req.auth!.user.id,
        targetUserId: existing.studentId,
        action: 'authz.denied',
        outcome: 'denied',
        details: { path: req.originalUrl, resultId: existing.id, reason: 'delete_grade_other_student' },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });
      res.status(403).json({ error: 'You can only edit grades on your own results.', code: 'FORBIDDEN' });
      return;
    }

    const removed = await deleteGradeEntry(pool, existing.id, gradeIdCheck.data);
    if (!removed) {
      res.status(404).json({ error: 'Grade entry not found.', code: 'NOT_FOUND' });
      return;
    }

    await recordAuditEvent(pool, {
      actorUserId: req.auth!.user.id,
      targetUserId: existing.studentId,
      action: 'result.grade_deleted',
      outcome: 'success',
      details: {
        resultId: existing.id,
        gradeId: gradeIdCheck.data,
        institution: existing.institution,
        academicYear: existing.academicYear,
        semester: existing.semester,
        oldValues: {
          courseCode: removed.deleted.courseCode,
          courseName: removed.deleted.courseName,
          creditValue: removed.deleted.creditValue,
          mark: removed.deleted.mark,
          grade: removed.deleted.grade,
        },
      },
      ipAddress: getClientIp(req),
      userAgent: getUserAgent(req),
    });

    if (removed.wasVerified) {
      await recordAuditEvent(pool, {
        actorUserId: req.auth!.user.id,
        targetUserId: existing.studentId,
        action: 'result.unverified',
        outcome: 'success',
        details: { resultId: existing.id, reason: 'grade_deleted' },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });
    }

    const updated = await getResultDetail(pool, existing.id);
    void emitStudentDomainEvent(pool, existing.studentId, 'results:updated', {
      studentId: existing.studentId,
      resultId: existing.id,
      action: 'grades_updated',
    }).catch(() => undefined);
    void emitStudentDomainEvent(pool, existing.studentId, 'dashboard:updated', {
      studentId: existing.studentId,
    }).catch(() => undefined);
    res.status(200).json({ result: updated });
  }));

  // Verify grades on a result to mark them official (student only)
  router.post('/:id/verify', requireRole(pool, 'student'), asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid result ID.', code: 'VALIDATION_ERROR' });
      return;
    }

    const existing = await getResultDetail(pool, idCheck.data);
    if (!existing || existing.deletedAt !== null) {
      res.status(404).json({ error: 'Result not found.', code: 'NOT_FOUND' });
      return;
    }
    if (existing.studentId !== req.auth!.user.id) {
      await recordAuditEvent(pool, {
        actorUserId: req.auth!.user.id,
        targetUserId: existing.studentId,
        action: 'authz.denied',
        outcome: 'denied',
        details: { path: req.originalUrl, resultId: existing.id, reason: 'verify_other_student_result' },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });
      res.status(403).json({ error: 'You can only verify your own results.', code: 'FORBIDDEN' });
      return;
    }

    const confirmDuplicates = req.body?.confirmDuplicates === true;
    const confirmUnmatchedResits = req.body?.confirmUnmatchedResits === true;
    const isResit = existing.resultKind === 'resit';
    const beforeReport = isResit ? await getStudentGpaReport(pool, existing.studentId) : null;

    const outcome = await verifyResult(pool, existing.id, req.auth!.user.id, {
      confirmDuplicates,
      confirmUnmatchedResits,
    });
    if (!outcome.ok) {
      const status =
        outcome.code === 'NOT_FOUND'
          ? 404
          : outcome.code === 'DUPLICATE_COURSE' || outcome.code === 'UNMATCHED_RESIT_COURSES'
            ? 409
            : 400;
      res.status(status).json({
        error: outcome.error,
        code: outcome.code,
        ...(outcome.duplicateGroups ? { duplicateGroups: outcome.duplicateGroups } : {}),
        ...(outcome.unmatchedResitRows ? { unmatchedResitRows: outcome.unmatchedResitRows } : {}),
      });
      return;
    }

    const afterReport = isResit ? await getStudentGpaReport(pool, existing.studentId) : null;
    const resitImpact =
      isResit && afterReport
        ? summarizeResitVerifyImpact(
            beforeReport?.reports[0] ?? null,
            afterReport.reports[0] ?? null,
            afterReport.retakePolicy,
            existing.grades.map((g) => g.courseCode),
          )
        : null;

    await recordAuditEvent(pool, {
      actorUserId: req.auth!.user.id,
      targetUserId: existing.studentId,
      action: 'result.verified',
      outcome: 'success',
      details: {
        resultId: existing.id,
        institution: existing.institution,
        academicYear: existing.academicYear,
        semester: existing.semester,
        resultKind: existing.resultKind,
        gradeCount: outcome.gradeCount,
        duplicatesConfirmed: outcome.duplicatesConfirmed,
        duplicateGroups: outcome.duplicateGroups,
        unmatchedResitsConfirmed: outcome.unmatchedResitsConfirmed,
        ...(resitImpact ? { resitImpact } : {}),
      },
      ipAddress: getClientIp(req),
      userAgent: getUserAgent(req),
    });

    const updated = await getResultDetail(pool, existing.id);

    let autoAddedCarryOvers: Array<{
      courseCode: string;
      courseName: string;
      targetAcademicYear: string;
      targetSemester: string;
    }> = [];
    try {
      const carryRes = await autoAddCarryOversForNextYear(pool, existing.studentId, req.auth!.user.id);
      autoAddedCarryOvers = carryRes.added.map((a) => ({
        courseCode: a.courseCode,
        courseName: a.courseName,
        targetAcademicYear: a.targetAcademicYear,
        targetSemester: a.targetSemester,
      }));
      if (autoAddedCarryOvers.length > 0) {
        await recordAuditEvent(pool, {
          actorUserId: req.auth!.user.id,
          targetUserId: existing.studentId,
          action: 'academics.carry_overs_auto_added',
          outcome: 'success',
          details: { resultId: existing.id, added: autoAddedCarryOvers },
          ipAddress: getClientIp(req),
          userAgent: getUserAgent(req),
        });
      }
    } catch (err) {
      console.error('Carry-over auto-add error:', err instanceof Error ? err.message : String(err));
    }

    await notifyOnVerifiedResult(pool, {
      resultId: existing.id,
      studentId: existing.studentId,
      studentName: existing.studentDisplayName,
      academicYear: existing.academicYear,
      semester: existing.semester,
      verifiedAtIso: updated?.verifiedAt ?? new Date().toISOString(),
    }).catch((err) => {
      console.error('Verify notification error:', err instanceof Error ? err.message : String(err));
    });
    void notifyAppVerifiedResult(pool, {
      resultId: existing.id,
      studentId: existing.studentId,
      studentName: existing.studentDisplayName,
      academicYear: existing.academicYear,
      semester: existing.semester,
      verifiedAtIso: updated?.verifiedAt ?? new Date().toISOString(),
      isResit,
    }).catch(() => undefined);

    void emitStudentDomainEvent(pool, existing.studentId, 'results:updated', {
      studentId: existing.studentId,
      resultId: existing.id,
      action: 'verified',
    }).catch(() => undefined);
    void emitStudentDomainEvent(pool, existing.studentId, 'dashboard:updated', {
      studentId: existing.studentId,
    }).catch(() => undefined);

    res.status(200).json({
      result: updated,
      ...(resitImpact ? { resitImpact } : {}),
      ...(autoAddedCarryOvers.length > 0 ? { autoAddedCarryOvers } : {}),
    });
  }));

  // List comments on a result (admin, owning student, or linked parent only)
  router.get('/:id/comments', asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid result ID.', code: 'VALIDATION_ERROR' });
      return;
    }

    const existing = await getResultDetail(pool, idCheck.data);
    if (!existing) {
      res.status(404).json({ error: 'Result not found.', code: 'NOT_FOUND' });
      return;
    }

    const viewer = req.auth!.user;
    const allowed = await canViewerAccessStudent(pool, viewer, existing.studentId);
    if (!allowed || (viewer.role === 'student' && existing.deletedAt !== null)) {
      await recordAuditEvent(pool, {
        actorUserId: viewer.id,
        targetUserId: existing.studentId,
        action: 'authz.denied',
        outcome: 'denied',
        details: { path: req.originalUrl, resultId: existing.id, reason: 'unauthorized_comment_read' },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });
      res.status(403).json({ error: 'You do not have permission to view comments for this result.', code: 'FORBIDDEN' });
      return;
    }

    const comments = await listCommentsForResult(pool, existing.id);
    res.status(200).json({ comments });
  }));

  // Post a comment (linked parent) or reply (owning student) on a result. Audit logged.
  router.post('/:id/comments', requireRole(pool, 'parent', 'student'), asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid result ID.', code: 'VALIDATION_ERROR' });
      return;
    }

    const parsed = commentInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid comment.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }

    const existing = await getResultDetail(pool, idCheck.data);
    if (!existing || existing.deletedAt !== null) {
      res.status(404).json({ error: 'Result not found.', code: 'NOT_FOUND' });
      return;
    }

    const actor = req.auth!.user;
    const allowed = await canViewerAccessStudent(pool, actor, existing.studentId);
    if (!allowed) {
      await recordAuditEvent(pool, {
        actorUserId: actor.id,
        targetUserId: existing.studentId,
        action: 'authz.denied',
        outcome: 'denied',
        details: { path: req.originalUrl, resultId: existing.id, reason: 'unauthorized_comment_post' },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });
      res.status(403).json({ error: 'You do not have permission to comment on this result.', code: 'FORBIDDEN' });
      return;
    }

    const parentCommentId = parsed.data.parentCommentId ?? null;
    if (actor.role === 'student' && !parentCommentId) {
      res.status(403).json({
        error: 'Students can reply to a parent comment on their result.',
        code: 'REPLY_REQUIRED',
      });
      return;
    }

    if (parentCommentId) {
      const parentComment = await getCommentById(pool, parentCommentId);
      if (!parentComment || parentComment.resultId !== existing.id) {
        res.status(404).json({ error: 'Comment being replied to was not found on this result.', code: 'NOT_FOUND' });
        return;
      }
    }

    const comment = await createResultComment(pool, {
      resultId: existing.id,
      studentId: existing.studentId,
      parentCommentId,
      authorUserId: actor.id,
      authorRole: actor.role === 'parent' ? 'parent' : 'student',
      body: parsed.data.body,
    });

    await recordAuditEvent(pool, {
      actorUserId: actor.id,
      targetUserId: existing.studentId,
      action: 'result.comment_added',
      outcome: 'success',
      details: {
        resultId: existing.id,
        commentId: comment.id,
        parentCommentId: comment.parentCommentId,
        authorRole: comment.authorRole,
        academicYear: existing.academicYear,
        semester: existing.semester,
        excerpt: comment.body.slice(0, 120),
      },
      ipAddress: getClientIp(req),
      userAgent: getUserAgent(req),
    });

    await notifyOnComment(pool, {
      commentId: comment.id,
      resultId: existing.id,
      studentId: existing.studentId,
      authorUserId: actor.id,
      authorName: actor.displayName,
      authorRole: comment.authorRole,
      academicYear: existing.academicYear,
      semester: existing.semester,
      body: comment.body,
    }).catch((err) => {
      console.error('Comment notification error:', err instanceof Error ? err.message : String(err));
    });
    void notifyAppComment(pool, {
      commentId: comment.id,
      resultId: existing.id,
      studentId: existing.studentId,
      authorUserId: actor.id,
      authorName: actor.displayName,
      authorRole: comment.authorRole,
      academicYear: existing.academicYear,
      semester: existing.semester,
      body: comment.body,
    }).catch(() => undefined);

    void emitStudentDomainEvent(pool, existing.studentId, 'results:updated', {
      studentId: existing.studentId,
      resultId: existing.id,
      action: 'comment_added',
    }).catch(() => undefined);

    res.status(201).json({ comment });
  }));

  return router;
}
