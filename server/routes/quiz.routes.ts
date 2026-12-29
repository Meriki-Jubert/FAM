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
import { createReadOnlyYearGuard } from '../middleware/readOnlyYear.js';
import {
  getAiAvailabilitySummary,
  getUserAiUsage,
  hasUserAcknowledgedAiNotice,
  type AiEnvConfig,
} from '../modules/ai/aiService.js';
import { listStudyNotesForStudent } from '../modules/ai/companions.service.js';
import {
  deleteQuizForStudent,
  generateQuizFromNotes,
  getQuizForStudent,
  listQuizzesForStudent,
  listWeakTopicsForStudent,
  resolveWeakTopicForStudent,
  submitQuizAttempt,
} from '../modules/ai/quiz.service.js';
import { recordAuditEvent } from '../modules/audit/audit.service.js';

const uuidSchema = z.string().uuid();

const generateQuizSchema = z.object({
  mode: z.enum(['quick', 'timed', 'weak_topics']),
  noteIds: z.array(uuidSchema).max(5).optional().default([]),
  courseCode: z
    .string()
    .trim()
    .max(32)
    .optional()
    .transform((v) => (v && v.length > 0 ? v.toUpperCase() : null)),
});

const submitQuizSchema = z.object({
  answers: z.array(z.number().int().min(0).max(3).nullable()).max(20),
  durationSeconds: z.coerce.number().int().min(0).max(7200).optional().default(0),
});

export function createQuizRouter(
  pool: pg.Pool,
  requireAuth: ReturnType<typeof createAuthMiddleware>,
  env: AiEnvConfig,
): Router {
  const router = Router();
  router.use((req, res, next) => void requireAuth(req, res, next));
  // Strictly private to students — parents and admins receive 403
  router.use(requireRole(pool, 'student'));
  router.use(createReadOnlyYearGuard(pool));

  // GET /api/quiz — attempts history, weak topics, available notes, AI status
  router.get('/', asyncHandler(async (req, res) => {
    const studentId = req.auth!.user.id;
    const [quizzes, weakTopics, notes, availability, usage, noticeAcknowledged] =
      await Promise.all([
        listQuizzesForStudent(pool, studentId),
        listWeakTopicsForStudent(pool, studentId),
        listStudyNotesForStudent(pool, studentId),
        getAiAvailabilitySummary(pool, env),
        getUserAiUsage(pool, studentId, env),
        hasUserAcknowledgedAiNotice(pool, studentId),
      ]);

    res.status(200).json({
      quizzes,
      weakTopics,
      notes,
      availability,
      usage,
      noticeAcknowledged,
    });
  }));

  // POST /api/quiz/generate
  router.post('/generate', asyncHandler(async (req, res) => {
    const parsed = generateQuizSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid quiz request.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }

    const result = await generateQuizFromNotes(pool, req.auth!.user.id, env, {
      mode: parsed.data.mode,
      noteIds: parsed.data.noteIds,
      courseCode: parsed.data.courseCode,
    });

    if (!result.ok) {
      res.status(result.status).json({ error: result.error, code: result.code });
      return;
    }

    await recordAuditEvent(pool, {
      actorUserId: req.auth!.user.id,
      targetUserId: req.auth!.user.id,
      action: 'quiz.generated',
      outcome: 'success',
      details: {
        quizId: result.quiz.id,
        mode: result.quiz.mode,
        totalQuestions: result.quiz.totalQuestions,
        providerName: result.quiz.providerName,
      },
      ipAddress: getClientIp(req),
      userAgent: getUserAgent(req),
    });

    res.status(201).json({ quiz: result.quiz });
  }));

  // GET /api/quiz/:id — omits correctOption/explanation while in_progress
  router.get('/:id', asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid quiz ID.', code: 'VALIDATION_ERROR' });
      return;
    }
    const quiz = await getQuizForStudent(pool, req.auth!.user.id, idCheck.data);
    if (!quiz) {
      res.status(404).json({ error: 'Quiz not found.', code: 'NOT_FOUND' });
      return;
    }
    res.status(200).json({ quiz });
  }));

  // POST /api/quiz/:id/submit — server-side grading, weak topic updates, explanations returned
  router.post('/:id/submit', asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid quiz ID.', code: 'VALIDATION_ERROR' });
      return;
    }
    const parsed = submitQuizSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid quiz submission.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }

    const result = await submitQuizAttempt(
      pool,
      req.auth!.user.id,
      idCheck.data,
      parsed.data.answers,
      parsed.data.durationSeconds,
    );
    if (!result.ok) {
      res.status(result.status).json({ error: result.error, code: result.code });
      return;
    }

    await recordAuditEvent(pool, {
      actorUserId: req.auth!.user.id,
      targetUserId: req.auth!.user.id,
      action: 'quiz.submitted',
      outcome: 'success',
      details: {
        quizId: result.quiz.id,
        score: result.quiz.score,
        totalQuestions: result.quiz.totalQuestions,
        weakTopicCount: result.quiz.weakTopics.length,
      },
      ipAddress: getClientIp(req),
      userAgent: getUserAgent(req),
    });

    res.status(200).json({ quiz: result.quiz, weakTopics: result.weakTopics });
  }));

  router.delete('/:id', asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid quiz ID.', code: 'VALIDATION_ERROR' });
      return;
    }
    const deleted = await deleteQuizForStudent(pool, req.auth!.user.id, idCheck.data);
    if (!deleted) {
      res.status(404).json({ error: 'Quiz not found.', code: 'NOT_FOUND' });
      return;
    }
    res.status(200).json({ ok: true });
  }));

  router.post('/weak-topics/:id/resolve', asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid topic ID.', code: 'VALIDATION_ERROR' });
      return;
    }
    const updated = await resolveWeakTopicForStudent(pool, req.auth!.user.id, idCheck.data);
    if (!updated) {
      res.status(404).json({ error: 'Weak topic not found.', code: 'NOT_FOUND' });
      return;
    }
    res.status(200).json({ ok: true });
  }));

  return router;
}
