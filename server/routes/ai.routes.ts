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
import { buildCompactAcademicContextPrompt } from '../modules/academics/academicContext.service.js';
import {
  acknowledgeAiNotice,
  consumeDailyMessageSlot,
  getAiAvailabilitySummary,
  getEffectiveEnabledProviders,
  getUserAiUsage,
  hasUserAcknowledgedAiNotice,
  runWithProviderFallback,
  type AiEnvConfig,
} from '../modules/ai/aiService.js';
import {
  appendConversationMessage,
  buildParentCompanionContext,
  buildStudentTutorSystemPrompt,
  createConversation,
  createStudyNote,
  deleteConversationOwnedByUser,
  deleteMessageOwnedByUser,
  deleteStudyNote,
  getConversationOwnedByUser,
  getStudyNotesWithText,
  listConversationsForUser,
  listMessagesForConversation,
  listStudyNotesForStudent,
  saveStudyNotePdf,
  type TutorMode,
} from '../modules/ai/companions.service.js';
import {
  anonymizeParentText,
  buildChildAliases,
  buildClarificationPrompt,
  deanonymizeParentReply,
  findAmbiguousChildMentions,
  type ChildAlias,
} from '../modules/ai/parentAnonymizer.js';
import { extractPlainTextFromPdfBuffer } from '../modules/ai/pdfRedactor.js';
import { recordAuditEvent } from '../modules/audit/audit.service.js';
import { MAX_PDF_BYTES, validatePdfBuffer } from '../modules/results/pdfValidation.js';
import type { StorageHandle } from '../modules/results/storage.js';
import { listStudentsForViewer } from '../modules/users/users.service.js';

const uuidSchema = z.string().uuid();
const tutorModeSchema = z.enum(['teach', 'guide', 'show']);
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const ALLOWED_IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/webp']);

const noteUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_PDF_BYTES,
    files: 1,
    fields: 4,
  },
});

const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_IMAGE_BYTES,
    files: 1,
    fields: 8,
  },
});

function handleNoteUpload(req: Request, res: Response, next: NextFunction): void {
  noteUpload.single('pdf')(req, res, (err: unknown) => {
    if (!err) {
      next();
      return;
    }
    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
      res.status(413).json({ error: 'Study note PDF exceeds 10 MB.', code: 'FILE_TOO_LARGE' });
      return;
    }
    res.status(400).json({ error: 'Invalid PDF upload request.', code: 'UPLOAD_ERROR' });
  });
}

function handleOptionalImageUpload(req: Request, res: Response, next: NextFunction): void {
  const ct = req.headers['content-type'] ?? '';
  if (!ct.toLowerCase().startsWith('multipart/form-data')) {
    next();
    return;
  }
  imageUpload.single('image')(req, res, (err: unknown) => {
    if (!err) {
      next();
      return;
    }
    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
      res.status(413).json({ error: 'Homework photo exceeds 5 MB.', code: 'FILE_TOO_LARGE' });
      return;
    }
    res.status(400).json({ error: 'Invalid image upload request.', code: 'UPLOAD_ERROR' });
  });
}

function detectImageMime(buffer: Buffer): string | null {
  if (buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return 'image/png';
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

const createConversationSchema = z.object({
  title: z.string().trim().min(1).max(100).optional(),
  tutorMode: tutorModeSchema.optional(),
});

function parseNoteIds(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw
      .map((item) => String(item).trim())
      .filter((id) => uuidSchema.safeParse(id).success)
      .slice(0, 5);
  }
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed
          .map((item) => String(item).trim())
          .filter((id) => uuidSchema.safeParse(id).success)
          .slice(0, 5);
      }
    } catch {
      return raw
        .split(',')
        .map((id) => id.trim())
        .filter((id) => uuidSchema.safeParse(id).success)
        .slice(0, 5);
    }
  }
  return [];
}

export function createAiRouter(
  pool: pg.Pool,
  storage: StorageHandle,
  requireAuth: ReturnType<typeof createAuthMiddleware>,
  env: AiEnvConfig,
): Router {
  const router = Router();
  router.use((req, res, next) => void requireAuth(req, res, next));
  router.use(createReadOnlyYearGuard(pool));

  // Status, first-use notice, daily usage, and available providers (never exposes keys)
  router.get('/status', requireRole(pool, 'student', 'parent', 'admin'), asyncHandler(async (req, res) => {
    const viewer = req.auth!.user;
    const [availability, usage, noticeAcknowledged] = await Promise.all([
      getAiAvailabilitySummary(pool, env),
      getUserAiUsage(pool, viewer.id, env),
      hasUserAcknowledgedAiNotice(pool, viewer.id),
    ]);

    let childLegend: Array<{ label: string; studentId: string; displayName: string; firstName: string }> = [];
    if (viewer.role === 'parent') {
      const linked = await listStudentsForViewer(pool, viewer);
      const aliases = buildChildAliases(linked);
      childLegend = aliases.map((a) => ({
        label: a.label,
        studentId: a.studentId,
        displayName: a.displayName,
        firstName: a.firstName,
      }));
    }

    res.status(200).json({
      availability,
      usage,
      noticeAcknowledged,
      childLegend,
    });
  }));

  // First-use privacy notice acknowledgement
  router.post('/acknowledge-notice', requireRole(pool, 'student', 'parent', 'admin'), asyncHandler(async (req, res) => {
    const acknowledgedAt = await acknowledgeAiNotice(pool, req.auth!.user.id);
    await recordAuditEvent(pool, {
      actorUserId: req.auth!.user.id,
      action: 'ai.notice_acknowledged',
      outcome: 'success',
      details: { acknowledgedAt },
      ipAddress: getClientIp(req),
      userAgent: getUserAgent(req),
    });
    res.status(200).json({ noticeAcknowledged: true, acknowledgedAt });
  }));

  // ===== Study Notes PDFs (student only, private) =====
  router.get('/notes', requireRole(pool, 'student'), asyncHandler(async (req, res) => {
    const notes = await listStudyNotesForStudent(pool, req.auth!.user.id);
    res.status(200).json({ notes });
  }));

  router.post('/notes', requireRole(pool, 'student'), handleNoteUpload, asyncHandler(async (req, res) => {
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

    let extracted = { text: '', pageCount: 0, extractedCharCount: 0, isScanned: false };
    try {
      extracted = await extractPlainTextFromPdfBuffer(file.buffer);
    } catch {
      res.status(400).json({
        error: 'Could not read text from this PDF study note. Make sure it is a valid text-based PDF.',
        code: 'PDF_READ_ERROR',
      });
      return;
    }

    if (extracted.isScanned || extracted.extractedCharCount < 10) {
      res.status(400).json({
        error: 'This study note PDF appears to be scanned or empty (no readable text found).',
        code: 'SCANNED_NOTE',
      });
      return;
    }

    const titleRaw = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    const title = titleRaw || validation.sanitizedOriginalName.replace(/\.pdf$/i, '').slice(0, 100);
    const saved = await saveStudyNotePdf(storage, file.buffer);

    const note = await createStudyNote(pool, {
      studentId: req.auth!.user.id,
      title,
      originalFilename: validation.sanitizedOriginalName,
      storedFilename: saved.storedFilename,
      fileSizeBytes: validation.sizeBytes,
      sha256Hash: validation.sha256,
      pageCount: extracted.pageCount,
      extractedText: extracted.text,
    });

    await recordAuditEvent(pool, {
      actorUserId: req.auth!.user.id,
      targetUserId: req.auth!.user.id,
      action: 'ai.study_note_uploaded',
      outcome: 'success',
      details: { noteId: note.id, title: note.title, pageCount: note.pageCount },
      ipAddress: getClientIp(req),
      userAgent: getUserAgent(req),
    });

    res.status(201).json({ note });
  }));

  router.delete('/notes/:id', requireRole(pool, 'student'), asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid note ID.', code: 'VALIDATION_ERROR' });
      return;
    }
    const deleted = await deleteStudyNote(pool, storage, req.auth!.user.id, idCheck.data);
    if (!deleted) {
      res.status(404).json({ error: 'Study note not found.', code: 'NOT_FOUND' });
      return;
    }
    res.status(200).json({ ok: true });
  }));

  // ===== Private Conversations (student tutor & parent companion; strictly private to owner) =====
  router.get('/conversations', requireRole(pool, 'student', 'parent'), asyncHandler(async (req, res) => {
    const viewer = req.auth!.user;
    const role = viewer.role === 'student' ? 'student' : 'parent';
    const conversations = await listConversationsForUser(pool, viewer.id, role);
    res.status(200).json({ conversations });
  }));

  router.post('/conversations', requireRole(pool, 'student', 'parent'), asyncHandler(async (req, res) => {
    const parsed = createConversationSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid conversation options.', code: 'VALIDATION_ERROR' });
      return;
    }
    const viewer = req.auth!.user;
    const role = viewer.role === 'student' ? 'student' : 'parent';
    const title =
      parsed.data.title ||
      (role === 'student' ? 'New study chat' : 'Family progress question');
    const tutorMode: TutorMode | null = role === 'student' ? (parsed.data.tutorMode ?? 'teach') : null;
    const conversation = await createConversation(pool, {
      userId: viewer.id,
      role,
      title,
      tutorMode,
    });
    res.status(201).json({ conversation });
  }));

  router.get('/conversations/:id', requireRole(pool, 'student', 'parent'), asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid conversation ID.', code: 'VALIDATION_ERROR' });
      return;
    }
    const owned = await getConversationOwnedByUser(pool, idCheck.data, req.auth!.user.id);
    if (!owned) {
      res.status(404).json({ error: 'Conversation not found.', code: 'NOT_FOUND' });
      return;
    }
    const messages = await listMessagesForConversation(pool, idCheck.data, req.auth!.user.id);
    res.status(200).json({ conversation: owned, messages: messages ?? [] });
  }));

  router.delete('/conversations/:id', requireRole(pool, 'student', 'parent'), asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid conversation ID.', code: 'VALIDATION_ERROR' });
      return;
    }
    const deleted = await deleteConversationOwnedByUser(pool, idCheck.data, req.auth!.user.id);
    if (!deleted) {
      res.status(404).json({ error: 'Conversation not found.', code: 'NOT_FOUND' });
      return;
    }
    await recordAuditEvent(pool, {
      actorUserId: req.auth!.user.id,
      action: 'ai.chat_deleted',
      outcome: 'success',
      details: { conversationId: idCheck.data },
      ipAddress: getClientIp(req),
      userAgent: getUserAgent(req),
    });
    res.status(200).json({ ok: true });
  }));

  router.delete('/messages/:id', requireRole(pool, 'student', 'parent'), asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid message ID.', code: 'VALIDATION_ERROR' });
      return;
    }
    const deleted = await deleteMessageOwnedByUser(pool, idCheck.data, req.auth!.user.id);
    if (!deleted) {
      res.status(404).json({ error: 'Message not found.', code: 'NOT_FOUND' });
      return;
    }
    res.status(200).json({ ok: true });
  }));

  // Send a message to Student Tutor or Parent Companion
  router.post(
    '/conversations/:id/messages',
    requireRole(pool, 'student', 'parent'),
    handleOptionalImageUpload,
    asyncHandler(async (req, res) => {
      const viewer = req.auth!.user;
      const role = viewer.role === 'student' ? 'student' : 'parent';

      const idCheck = uuidSchema.safeParse(req.params.id);
      if (!idCheck.success) {
        res.status(400).json({ error: 'Invalid conversation ID.', code: 'VALIDATION_ERROR' });
        return;
      }

      const acknowledged = await hasUserAcknowledgedAiNotice(pool, viewer.id);
      if (!acknowledged) {
        res.status(403).json({
          error: 'Please review and accept the first-use AI data notice before sending messages.',
          code: 'AI_NOTICE_REQUIRED',
        });
        return;
      }

      const conversation = await getConversationOwnedByUser(pool, idCheck.data, viewer.id);
      if (!conversation || conversation.role !== role) {
        res.status(404).json({ error: 'Conversation not found.', code: 'NOT_FOUND' });
        return;
      }

      const messageText = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
      if (!messageText || messageText.length > 4000) {
        res.status(400).json({
          error: 'Message must be between 1 and 4,000 characters.',
          code: 'VALIDATION_ERROR',
        });
        return;
      }

      const hasImage = Boolean(req.file);
      let imageMedia: { type: 'image'; mimeType: string; base64Data: string } | null = null;
      if (req.file) {
        if (role !== 'student') {
          res.status(403).json({
            error: 'Homework photo uploads are only available in the Student Tutor.',
            code: 'FORBIDDEN',
          });
          return;
        }
        const detectedMime = detectImageMime(req.file.buffer);
        if (!detectedMime || !ALLOWED_IMAGE_MIME.has(detectedMime)) {
          res.status(400).json({
            error: 'Only valid PNG, JPEG, or WebP homework photos are supported.',
            code: 'INVALID_IMAGE',
          });
          return;
        }
        imageMedia = {
          type: 'image',
          mimeType: detectedMime,
          base64Data: req.file.buffer.toString('base64'),
        };
      }

      let parentAliases: ChildAlias[] = [];
      let linkedStudents: Awaited<ReturnType<typeof listStudentsForViewer>> = [];
      if (role === 'parent') {
        linkedStudents = await listStudentsForViewer(pool, viewer);
        // Optional filter check if parent passes studentId query/body
        if (typeof req.body?.studentId === 'string' && req.body.studentId.trim()) {
          const targetId = req.body.studentId.trim();
          const linkedIds = new Set(linkedStudents.map((s) => s.id));
          if (!linkedIds.has(targetId)) {
            res.status(403).json({
              error: 'You can only ask about your linked children.',
              code: 'FORBIDDEN',
            });
            return;
          }
        }
        parentAliases = buildChildAliases(linkedStudents);

        // If the parent's message matches more than one linked child ambiguously,
        // ask which child they mean locally — do NOT send to provider and do NOT charge daily quota.
        const ambiguities = findAmbiguousChildMentions(messageText, parentAliases);
        if (ambiguities.length > 0) {
          const priorForTitle = (await listMessagesForConversation(pool, conversation.id, viewer.id)) ?? [];
          const userMessage = await appendConversationMessage(pool, {
            conversationId: conversation.id,
            sender: 'user',
            content: messageText,
            tutorMode: null,
            hasImage: false,
            noteIds: [],
          });
          if (priorForTitle.length === 0) {
            const smartTitle = messageText.replace(/\s+/g, ' ').slice(0, 60);
            await pool.query(
              `UPDATE ai_conversations SET title = $2, updated_at = NOW() WHERE id = $1`,
              [conversation.id, smartTitle],
            );
          }
          const assistantMessage = await appendConversationMessage(pool, {
            conversationId: conversation.id,
            sender: 'assistant',
            content: buildClarificationPrompt(ambiguities),
            tutorMode: null,
            isAiGenerated: false,
          });
          const usage = await getUserAiUsage(pool, viewer.id, env);
          res.status(200).json({
            userMessage,
            assistantMessage,
            usage,
            provider: null,
            needsClarification: true,
            childLegend: parentAliases.map((a) => ({
              label: a.label,
              studentId: a.studentId,
              displayName: a.displayName,
              firstName: a.firstName,
            })),
          });
          return;
        }
      }

      const providers = await getEffectiveEnabledProviders(pool, env);
      if (providers.length === 0) {
        res.status(503).json({
          error: 'No AI providers are currently enabled. Ask an administrator to configure a provider.',
          code: 'AI_DISABLED',
        });
        return;
      }
      if (hasImage && !providers.some((p) => p.supportsVision)) {
        res.status(400).json({
          error: 'No vision-capable AI provider is enabled for homework photos. Ask an admin to enable a vision provider.',
          code: 'NO_VISION_PROVIDER',
        });
        return;
      }

      const usageCheck = await consumeDailyMessageSlot(pool, viewer.id, env);
      if (!usageCheck.allowed) {
        res.status(429).json({
          error: `You have reached today's AI message limit (${usageCheck.usage.dailyLimit}). Try again tomorrow.`,
          code: 'DAILY_LIMIT_REACHED',
          usage: usageCheck.usage,
        });
        return;
      }

      const requestedModeRaw = typeof req.body?.tutorMode === 'string' ? req.body.tutorMode : conversation.tutorMode ?? 'teach';
      const tutorMode: TutorMode | null =
        role === 'student'
          ? tutorModeSchema.safeParse(requestedModeRaw).success
            ? (requestedModeRaw as TutorMode)
            : 'teach'
          : null;

      const noteIds = role === 'student' ? parseNoteIds(req.body?.noteIds) : [];
      const attachedNotes =
        role === 'student' && noteIds.length > 0
          ? await getStudyNotesWithText(pool, viewer.id, noteIds)
          : [];

      let systemInstruction: string;
      let childLegend: Array<{ label: string; studentId: string; displayName: string; firstName?: string }> = [];
      if (role === 'student') {
        const academicContextLine = await buildCompactAcademicContextPrompt(pool, viewer.id, 'student');
        systemInstruction = buildStudentTutorSystemPrompt(
          tutorMode ?? 'teach',
          attachedNotes,
          academicContextLine,
        );
      } else {
        const ctx = await buildParentCompanionContext(pool, linkedStudents);
        systemInstruction = ctx.systemInstruction;
        childLegend = parentAliases.map((a) => ({
          label: a.label,
          studentId: a.studentId,
          displayName: a.displayName,
          firstName: a.firstName,
        }));
      }

      // Build concise history window (strictly from this user's private conversation)
      // For parents, swap real names in BOTH chat history AND the new message to "Child 1", "Child 2"
      // before anything leaves the server.
      const priorMessages = (await listMessagesForConversation(pool, conversation.id, viewer.id)) ?? [];
      const historyWindow = priorMessages.slice(-10).map((m) => ({
        role: m.sender,
        text: role === 'parent' ? anonymizeParentText(m.content, parentAliases) : m.content,
      }));
      const outgoingUserText =
        role === 'parent' ? anonymizeParentText(messageText, parentAliases) : messageText;
      const messagesPayload = [...historyWindow, { role: 'user' as const, text: outgoingUserText }];

      const userMessage = await appendConversationMessage(pool, {
        conversationId: conversation.id,
        sender: 'user',
        content: messageText,
        tutorMode,
        hasImage,
        noteIds: attachedNotes.map((n) => n.id),
      });

      // Auto-title first message
      if (priorMessages.length === 0) {
        const smartTitle = messageText.replace(/\s+/g, ' ').slice(0, 60);
        await pool.query(
          `UPDATE ai_conversations SET title = $2, tutor_mode = COALESCE($3, tutor_mode), updated_at = NOW() WHERE id = $1`,
          [conversation.id, smartTitle, tutorMode],
        );
      }

      try {
        const aiResult = await runWithProviderFallback(
          providers,
          {
            systemInstruction,
            messages: messagesPayload,
            media: imageMedia ? [imageMedia] : undefined,
          },
          { requireVision: hasImage },
        );

        const displayReply =
          role === 'parent' ? deanonymizeParentReply(aiResult.text, parentAliases) : aiResult.text;

        const assistantMessage = await appendConversationMessage(pool, {
          conversationId: conversation.id,
          sender: 'assistant',
          content: displayReply,
          tutorMode,
          providerName: aiResult.providerName,
          providerType: aiResult.providerType,
          model: aiResult.model,
          usedFallback: aiResult.usedFallback,
          isAiGenerated: true,
        });

        await recordAuditEvent(pool, {
          actorUserId: viewer.id,
          action: role === 'student' ? 'ai.tutor_reply' : 'ai.parent_reply',
          outcome: 'success',
          details: {
            providerName: aiResult.providerName,
            providerType: aiResult.providerType,
            model: aiResult.model,
            usedFallback: aiResult.usedFallback,
            hasImage,
            attachedNoteCount: attachedNotes.length,
          },
          ipAddress: getClientIp(req),
          userAgent: getUserAgent(req),
        });

        res.status(200).json({
          userMessage,
          assistantMessage,
          usage: usageCheck.usage,
          provider: {
            name: aiResult.providerName,
            type: aiResult.providerType,
            model: aiResult.model,
            usedFallback: aiResult.usedFallback,
          },
          childLegend,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'All AI providers failed.';
        res.status(502).json({
          error: msg,
          code: 'AI_PROVIDER_ERROR',
          usage: usageCheck.usage,
        });
      }
    }),
  );

  return router;
}
