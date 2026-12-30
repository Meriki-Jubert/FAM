import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
  listAuditLogs,
  recordAuditEvent,
  type AuditOutcome,
} from '../modules/audit/audit.service.js';
import { notifyAppBackupFailed } from '../modules/notifications/appNotifications.service.js';
import {
  createAiProvider,
  deleteAiProvider,
  getResolvedProviderById,
  listAiProvidersForAdmin,
  recordProviderTestResult,
  runWithProviderFallback,
  updateAiProvider,
  updateAiSettings,
  type AiEnvConfig,
} from '../modules/ai/aiService.js';
import { AI_PROVIDER_PRESETS } from '../modules/ai/presets.js';
import {
  BACKUP_RETENTION_LIMIT,
  BackupBusyError,
  BackupReadOnlyError,
  BackupValidationError,
  MAX_BACKUP_UPLOAD_BYTES,
  createBackupBuffer,
  createBackupOnDisk,
  deleteBackupArchive,
  generateBackupFilename,
  inspectBackupBuffer,
  inspectBackupFile,
  isBackupDirWritable,
  listBackupArchives,
  resetSystemData,
  resolveSafeBackupPath,
  restoreBackupBuffer,
  restoreBackupFile,
  withBackupLock,
} from '../modules/backup/backupManager.service.js';
import { getBackupStatus } from '../modules/backup/backupStatus.service.js';
import type { StorageHandle } from '../modules/results/storage.js';
import {
  assignGradingScaleToStudent,
  createGradingScale,
  getGradingScaleById,
  listGradingScales,
  listStudentScaleAssignments,
  updateGradingScale,
} from '../modules/results/gradingScales.service.js';
import { verifyPassword } from '../modules/auth/password.js';
import { getAppSettings, updateAppSettings } from '../modules/settings/settings.service.js';
import {
  createParentStudentLink,
  createUser,
  deleteParentStudentLink,
  getUserById,
  getUserPasswordHash,
  listParentStudentLinks,
  listUsers,
  resetUserPassword,
  setUserActiveStatus,
} from '../modules/users/users.service.js';

const createUserSchema = z.object({
  username: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9._-]{3,64}$/, 'Username must be 3-64 characters using letters, numbers, dots, underscores, or hyphens.'),
  displayName: z.string().trim().min(1, 'Display name is required.').max(120),
  role: z.enum(['admin', 'parent', 'student']),
  password: z.string().min(8, 'Password must be at least 8 characters.').max(200),
  mustChangePassword: z.boolean().optional().default(true),
});

const statusSchema = z.object({
  isActive: z.boolean(),
});

const resetPasswordSchema = z.object({
  temporaryPassword: z.string().min(8, 'Temporary password must be at least 8 characters.').max(200),
});

const createLinkSchema = z.object({
  parentId: z.string().uuid('Select a valid parent account.'),
  studentId: z.string().uuid('Select a valid student account.'),
  relationship: z.string().trim().min(1).max(40).optional().default('Parent'),
});

const uuidSchema = z.string().uuid();

const gradingScaleSchema = z
  .object({
    name: z.string().trim().min(1, 'Scale name is required.').max(80),
    scaleType: z.enum(['numeric', 'letter']),
    maxScore: z.preprocess(
      (v) => (v === '' || v === null || v === undefined ? null : v),
      z.coerce.number().finite().positive('Maximum score must be greater than 0.').max(10000).nullable(),
    ),
    letterGrades: z.array(z.string().trim().min(1).max(12)).max(40).optional().default([]),
    gradePoints: z.record(z.string().trim().min(1).max(12), z.coerce.number().finite().min(0).max(10)).optional().default({}),
    gradeEarnsCredit: z.record(z.string().trim().min(1).max(12), z.boolean()).optional().default({}),
    description: z.string().trim().max(240).optional().nullable(),
  })
  .superRefine((data, ctx) => {
    if (data.scaleType === 'numeric' && data.maxScore === null) {
      ctx.addIssue({
        code: 'custom',
        message: 'Numeric scales require a maximum score (for example 20 or 100).',
        path: ['maxScore'],
      });
    }
    if (data.scaleType === 'letter' && data.letterGrades.length === 0) {
      ctx.addIssue({
        code: 'custom',
        message: 'Letter scales require at least one allowed grade letter.',
        path: ['letterGrades'],
      });
    }
  });

const assignScaleSchema = z.object({
  gradingScaleId: z.string().uuid('Select a valid grading scale.'),
});

const appSettingsSchema = z.object({
  retakePolicy: z.enum(['all_attempts', 'latest_attempt']).optional(),
  weakCourseThreshold: z.coerce.number().finite().min(0).max(100).optional(),
  maxWeeklyStudyHours: z.coerce.number().finite().min(1).max(84).optional(),
});

function isPgUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === '23505';
}

const restoreRequestSchema = z.object({
  confirmText: z.literal('RESTORE', {
    message: 'Type RESTORE in capital letters to confirm.',
  }),
  createSafetyBackup: z.boolean().optional().default(true),
  keepCurrentSession: z.boolean().optional().default(true),
});

const resetSystemSchema = z.object({
  confirmText: z.literal('RESET', {
    message: 'Type RESET in capital letters to confirm.',
  }),
  currentPassword: z.string().min(1, 'Your current administrator password is required to reset the system.'),
  keepAiProviders: z.boolean().optional().default(true),
  keepGradingScales: z.boolean().optional().default(true),
});

function parseFormBool(value: unknown, fallback: boolean): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();
    if (lower === 'true' || lower === '1' || lower === 'on') return true;
    if (lower === 'false' || lower === '0' || lower === 'off') return false;
  }
  return fallback;
}

function handleBackupError(res: Response, err: unknown): boolean {
  if (
    err instanceof BackupBusyError ||
    err instanceof BackupReadOnlyError ||
    err instanceof BackupValidationError
  ) {
    res.status(err.status).json({ error: err.message, code: err.code });
    return true;
  }
  return false;
}

const backupUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      cb(null, os.tmpdir());
    },
    filename: (_req, _file, cb) => {
      const rand = `${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
      cb(null, `fams-restore-upload-${rand}.tar.gz`);
    },
  }),
  limits: {
    fileSize: MAX_BACKUP_UPLOAD_BYTES,
    files: 1,
  },
  fileFilter: (_req, file, cb) => {
    const name = (file.originalname || '').toLowerCase();
    if (!name.endsWith('.tar.gz') && !name.endsWith('.tgz')) {
      cb(new BackupValidationError('Please upload a .tar.gz backup archive.'));
      return;
    }
    cb(null, true);
  },
});

function runBackupUpload(req: Request, res: Response, next: NextFunction): void {
  backupUpload.single('file')(req, res, (err: unknown) => {
    if (!err) {
      next();
      return;
    }
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({
          error: 'Backup file exceeds the 100 MB upload limit.',
          code: 'FILE_TOO_LARGE',
        });
        return;
      }
      res.status(400).json({ error: err.message, code: 'UPLOAD_ERROR' });
      return;
    }
    if (handleBackupError(res, err)) return;
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Unable to upload backup file.',
      code: 'UPLOAD_ERROR',
    });
  });
}

function cleanupTempFile(filePath: string | undefined): void {
  if (!filePath) return;
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
    // Ignore temp file cleanup error
  }
}

export function createAdminRouter(
  pool: pg.Pool,
  requireAuth: ReturnType<typeof createAuthMiddleware>,
  options: { backupDir?: string; storage?: StorageHandle; aiEnv?: AiEnvConfig } = {},
): Router {
  const router = Router();
  const backupDir = options.backupDir ?? path.join(process.cwd(), 'backups');
  const storageDir = options.storage?.baseDir ?? process.env.STORAGE_DIR ?? path.join(process.cwd(), 'storage');
  const aiEnv: AiEnvConfig = options.aiEnv ?? {};

  router.use((req, res, next) => void requireAuth(req, res, next));
  router.use(requireRole(pool, 'admin'));

  router.get('/backup-status', asyncHandler(async (_req, res) => {
    const backupStatus = getBackupStatus(backupDir);
    res.status(200).json({ backupStatus });
  }));

  router.get('/backups', asyncHandler(async (_req, res) => {
    const backupStatus = getBackupStatus(backupDir);
    const archives = listBackupArchives(backupDir);
    const isWritable = isBackupDirWritable(backupDir);
    res.status(200).json({
      backupStatus,
      isWritable,
      retentionLimit: BACKUP_RETENTION_LIMIT,
      maxUploadBytes: MAX_BACKUP_UPLOAD_BYTES,
      archives,
    });
  }));

  router.post('/backups', asyncHandler(async (req, res) => {
    try {
      const result = await createBackupOnDisk(pool, storageDir, backupDir);
      await recordAuditEvent(pool, {
        actorUserId: req.auth!.user.id,
        action: 'admin.backup_created',
        outcome: 'success',
        details: {
          filename: result.archive.filename,
          sizeBytes: result.archive.sizeBytes,
          tableCount: result.tableCount,
          totalRowCount: result.totalRowCount,
          storageFileCount: result.storageFileCount,
        },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });
      res.status(201).json({
        archive: result.archive,
        backupStatus: result.backupStatus,
        tableCount: result.tableCount,
        totalRowCount: result.totalRowCount,
        storageFileCount: result.storageFileCount,
      });
    } catch (err) {
      void notifyAppBackupFailed(
        pool,
        err instanceof Error ? err.message : 'Backup creation failed',
      ).catch(() => undefined);
      if (handleBackupError(res, err)) return;
      throw err;
    }
  }));

  router.post('/backups/export', asyncHandler(async (req, res) => {
    try {
      const created = await withBackupLock(() => createBackupBuffer(pool, storageDir));
      const filename = generateBackupFilename('manual', new Date(created.createdAt));
      await recordAuditEvent(pool, {
        actorUserId: req.auth!.user.id,
        action: 'admin.backup_exported',
        outcome: 'success',
        details: {
          filename,
          sizeBytes: created.buffer.length,
          tableCount: created.tableCount,
          totalRowCount: created.totalRowCount,
          storageFileCount: created.storageFileCount,
        },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });
      res.setHeader('Content-Type', 'application/gzip');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Length', String(created.buffer.length));
      res.status(200).send(created.buffer);
    } catch (err) {
      if (handleBackupError(res, err)) return;
      throw err;
    }
  }));

  router.get('/backups/:filename/download', asyncHandler(async (req, res) => {
    const filename = req.params.filename;
    const safePath = resolveSafeBackupPath(backupDir, filename);
    if (!safePath || !fs.existsSync(safePath)) {
      res.status(404).json({ error: 'Backup archive not found.', code: 'NOT_FOUND' });
      return;
    }
    const stat = fs.statSync(safePath);
    res.setHeader('Content-Type', 'application/gzip');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Length', String(stat.size));
    const stream = fs.createReadStream(safePath);
    stream.on('error', () => {
      if (!res.headersSent) {
        res.status(500).json({ error: 'Unable to read backup archive.', code: 'INTERNAL_ERROR' });
      }
    });
    stream.pipe(res);
  }));

  router.delete('/backups/:filename', asyncHandler(async (req, res) => {
    const filename = req.params.filename;
    try {
      const result = deleteBackupArchive(backupDir, filename);
      if (!result.deleted) {
        res.status(404).json({ error: 'Backup archive not found.', code: 'NOT_FOUND' });
        return;
      }
      await recordAuditEvent(pool, {
        actorUserId: req.auth!.user.id,
        action: 'admin.backup_deleted',
        outcome: 'success',
        details: { filename },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });
      res.status(200).json({ ok: true, backupStatus: result.backupStatus });
    } catch (err) {
      if (handleBackupError(res, err)) return;
      throw err;
    }
  }));

  router.post('/backups/:filename/inspect', asyncHandler(async (req, res) => {
    const filename = req.params.filename;
    try {
      const inspection = inspectBackupFile(backupDir, filename);
      res.status(200).json({ filename, inspection });
    } catch (err) {
      if (handleBackupError(res, err)) return;
      throw err;
    }
  }));

  router.post('/backups/inspect-upload', runBackupUpload, asyncHandler(async (req, res) => {
    const file = req.file;
    if (!file) {
      res.status(400).json({ error: 'Please select a .tar.gz backup archive.', code: 'MISSING_FILE' });
      return;
    }
    try {
      const buffer = fs.readFileSync(file.path);
      const inspection = inspectBackupBuffer(buffer);
      res.status(200).json({ filename: path.basename(file.originalname), inspection });
    } catch (err) {
      if (handleBackupError(res, err)) return;
      throw err;
    } finally {
      cleanupTempFile(file.path);
    }
  }));

  router.post('/backups/:filename/restore', asyncHandler(async (req, res) => {
    const filename = req.params.filename;
    const parsed = restoreRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Type RESTORE to confirm.',
        code: 'CONFIRMATION_REQUIRED',
      });
      return;
    }

    try {
      const result = await restoreBackupFile({
        pool,
        storageDir,
        backupDir,
        filename,
        createSafetyBackup: parsed.data.createSafetyBackup,
        keepCurrentSession: parsed.data.keepCurrentSession,
        currentSessionId: req.auth!.session.id,
      });

      await recordAuditEvent(pool, {
        actorUserId: req.auth!.user.id,
        action: 'admin.backup_restored',
        outcome: 'success',
        details: {
          source: 'stored',
          filename,
          format: result.format,
          tablesRestored: result.tablesRestored,
          rowsRestored: result.rowsRestored,
          storageFilesRestored: result.storageFilesRestored,
          safetyBackupFilename: result.safetyBackupFilename,
        },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });

      res.status(200).json({
        result,
        backupStatus: getBackupStatus(backupDir),
      });
    } catch (err) {
      if (handleBackupError(res, err)) return;
      throw err;
    }
  }));

  router.post('/backups/restore-upload', runBackupUpload, asyncHandler(async (req, res) => {
    const file = req.file;
    if (!file) {
      res.status(400).json({ error: 'Please select a .tar.gz backup archive.', code: 'MISSING_FILE' });
      return;
    }
    try {
      const confirmText = typeof req.body?.confirmText === 'string' ? req.body.confirmText : '';
      if (confirmText !== 'RESTORE') {
        res.status(400).json({
          error: 'Type RESTORE in capital letters to confirm.',
          code: 'CONFIRMATION_REQUIRED',
        });
        return;
      }
      const createSafetyBackup = parseFormBool(req.body?.createSafetyBackup, true);
      const keepCurrentSession = parseFormBool(req.body?.keepCurrentSession, true);
      const buffer = fs.readFileSync(file.path);

      const result = await restoreBackupBuffer({
        pool,
        storageDir,
        backupDir,
        gzipBuffer: buffer,
        createSafetyBackup,
        keepCurrentSession,
        currentSessionId: req.auth!.session.id,
      });

      await recordAuditEvent(pool, {
        actorUserId: req.auth!.user.id,
        action: 'admin.backup_restored',
        outcome: 'success',
        details: {
          source: 'upload',
          filename: path.basename(file.originalname).slice(0, 120),
          format: result.format,
          tablesRestored: result.tablesRestored,
          rowsRestored: result.rowsRestored,
          storageFilesRestored: result.storageFilesRestored,
          safetyBackupFilename: result.safetyBackupFilename,
        },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });

      res.status(200).json({
        result,
        backupStatus: getBackupStatus(backupDir),
      });
    } catch (err) {
      if (handleBackupError(res, err)) return;
      throw err;
    } finally {
      cleanupTempFile(file.path);
    }
  }));

  router.post('/reset-system', asyncHandler(async (req, res) => {
    const parsed = resetSystemSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Type RESET in capital letters and enter your password to confirm.',
        code: 'CONFIRMATION_REQUIRED',
      });
      return;
    }

    const passwordHash = await getUserPasswordHash(pool, req.auth!.user.id);
    const passwordOk = passwordHash ? await verifyPassword(parsed.data.currentPassword, passwordHash) : false;
    if (!passwordOk) {
      await recordAuditEvent(pool, {
        actorUserId: req.auth!.user.id,
        action: 'admin.system_reset_denied',
        outcome: 'denied',
        details: { reason: 'invalid_current_password' },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });
      res.status(401).json({
        error: 'Current administrator password is incorrect.',
        code: 'INVALID_PASSWORD',
      });
      return;
    }

    try {
      const result = await resetSystemData({
        pool,
        storageDir,
        backupDir,
        currentAdminUserId: req.auth!.user.id,
        currentSessionId: req.auth!.session.id,
        keepAiProviders: parsed.data.keepAiProviders,
        keepGradingScales: parsed.data.keepGradingScales,
      });

      await recordAuditEvent(pool, {
        actorUserId: req.auth!.user.id,
        action: 'admin.system_reset',
        outcome: 'success',
        details: {
          safetyBackupFilename: result.safetyBackupFilename,
          preservedAdminCount: result.preservedAdminCount,
          tablesCleared: result.tablesCleared,
          storageFilesRemoved: result.storageFilesRemoved,
          keptAiProviders: result.keptAiProviders,
          keptGradingScales: result.keptGradingScales,
        },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });

      res.status(200).json({
        result,
        backupStatus: getBackupStatus(backupDir),
      });
    } catch (err) {
      if (handleBackupError(res, err)) return;
      throw err;
    }
  }));

  router.get('/users', asyncHandler(async (req, res) => {
    const roleRaw = typeof req.query.role === 'string' ? req.query.role : undefined;
    const role = roleRaw === 'admin' || roleRaw === 'parent' || roleRaw === 'student' ? roleRaw : undefined;
    const statusRaw = typeof req.query.status === 'string' ? req.query.status : undefined;
    const active = statusRaw === 'active' ? true : statusRaw === 'disabled' ? false : undefined;
    const search = typeof req.query.search === 'string' ? req.query.search : undefined;

    const users = await listUsers(pool, { role, active, search });
    res.status(200).json({ users });
  }));

  router.post('/users', asyncHandler(async (req, res) => {
    const parsed = createUserSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid user details.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }

    try {
      const user = await createUser(pool, parsed.data);
      await recordAuditEvent(pool, {
        actorUserId: req.auth!.user.id,
        targetUserId: user.id,
        action: 'admin.user_created',
        outcome: 'success',
        details: {
          username: user.username,
          role: user.role,
          mustChangePassword: user.mustChangePassword,
        },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });
      res.status(201).json({ user });
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        res.status(409).json({ error: 'That username is already taken.', code: 'USERNAME_TAKEN' });
        return;
      }
      throw err;
    }
  }));

  router.patch('/users/:id/status', asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid user ID.', code: 'VALIDATION_ERROR' });
      return;
    }
    const parsed = statusSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'isActive boolean is required.', code: 'VALIDATION_ERROR' });
      return;
    }

    const targetId = idCheck.data;
    if (targetId === req.auth!.user.id && !parsed.data.isActive) {
      res.status(400).json({
        error: 'You cannot disable your own administrator account.',
        code: 'CANNOT_DISABLE_SELF',
      });
      return;
    }

    const result = await setUserActiveStatus(pool, targetId, parsed.data.isActive);
    if (!result) {
      res.status(404).json({ error: 'User not found.', code: 'NOT_FOUND' });
      return;
    }

    await recordAuditEvent(pool, {
      actorUserId: req.auth!.user.id,
      targetUserId: result.user.id,
      action: parsed.data.isActive ? 'admin.user_reactivated' : 'admin.user_disabled',
      outcome: 'success',
      details: {
        username: result.user.username,
        revokedSessions: result.revokedSessions,
      },
      ipAddress: getClientIp(req),
      userAgent: getUserAgent(req),
    });

    res.status(200).json({ user: result.user, revokedSessions: result.revokedSessions });
  }));

  router.post('/users/:id/reset-password', asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid user ID.', code: 'VALIDATION_ERROR' });
      return;
    }
    const parsed = resetPasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid password reset request.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }

    const result = await resetUserPassword(pool, idCheck.data, parsed.data.temporaryPassword);
    if (!result) {
      res.status(404).json({ error: 'User not found.', code: 'NOT_FOUND' });
      return;
    }

    await recordAuditEvent(pool, {
      actorUserId: req.auth!.user.id,
      targetUserId: result.user.id,
      action: 'admin.password_reset',
      outcome: 'success',
      details: {
        username: result.user.username,
        mustChangePassword: true,
        revokedSessions: result.revokedSessions,
      },
      ipAddress: getClientIp(req),
      userAgent: getUserAgent(req),
    });

    res.status(200).json({
      user: result.user,
      revokedSessions: result.revokedSessions,
    });
  }));

  router.get('/links', asyncHandler(async (_req, res) => {
    const links = await listParentStudentLinks(pool);
    res.status(200).json({ links });
  }));

  router.post('/links', asyncHandler(async (req, res) => {
    const parsed = createLinkSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid link payload.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }

    const [parent, student] = await Promise.all([
      getUserById(pool, parsed.data.parentId),
      getUserById(pool, parsed.data.studentId),
    ]);

    if (!parent || parent.role !== 'parent') {
      res.status(400).json({ error: 'Selected parent account must exist with the parent role.', code: 'INVALID_PARENT' });
      return;
    }
    if (!student || student.role !== 'student') {
      res.status(400).json({ error: 'Selected student account must exist with the student role.', code: 'INVALID_STUDENT' });
      return;
    }

    try {
      const link = await createParentStudentLink(
        pool,
        parent.id,
        student.id,
        parsed.data.relationship,
      );
      await recordAuditEvent(pool, {
        actorUserId: req.auth!.user.id,
        targetUserId: student.id,
        action: 'admin.link_created',
        outcome: 'success',
        details: {
          parentUsername: parent.username,
          studentUsername: student.username,
          relationship: link.relationship,
        },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });
      res.status(201).json({ link });
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        res.status(409).json({
          error: 'This parent is already linked to that student.',
          code: 'LINK_EXISTS',
        });
        return;
      }
      throw err;
    }
  }));

  router.delete('/links/:id', asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid link ID.', code: 'VALIDATION_ERROR' });
      return;
    }

    const removed = await deleteParentStudentLink(pool, idCheck.data);
    if (!removed) {
      res.status(404).json({ error: 'Family link not found.', code: 'NOT_FOUND' });
      return;
    }

    await recordAuditEvent(pool, {
      actorUserId: req.auth!.user.id,
      targetUserId: removed.studentId,
      action: 'admin.link_removed',
      outcome: 'success',
      details: {
        parentId: removed.parentId,
        studentId: removed.studentId,
        relationship: removed.relationship,
      },
      ipAddress: getClientIp(req),
      userAgent: getUserAgent(req),
    });

    res.status(200).json({ ok: true });
  }));

  router.get('/audit-logs', asyncHandler(async (req, res) => {
    const limitRaw = typeof req.query.limit === 'string' ? Number.parseInt(req.query.limit, 10) : 25;
    const offsetRaw = typeof req.query.offset === 'string' ? Number.parseInt(req.query.offset, 10) : 0;
    const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), 100) : 25;
    const offset = Number.isFinite(offsetRaw) ? Math.max(offsetRaw, 0) : 0;
    const action = typeof req.query.action === 'string' ? req.query.action : undefined;
    const outcomeRaw = typeof req.query.outcome === 'string' ? req.query.outcome : undefined;
    const outcome: AuditOutcome | undefined =
      outcomeRaw === 'success' || outcomeRaw === 'failure' || outcomeRaw === 'denied'
        ? outcomeRaw
        : undefined;
    const query = typeof req.query.query === 'string' ? req.query.query : undefined;

    const result = await listAuditLogs(pool, { limit, offset, action, outcome, query });
    res.status(200).json({ ...result, limit, offset });
  }));

  router.get('/grading-scales', asyncHandler(async (_req, res) => {
    const scales = await listGradingScales(pool);
    res.status(200).json({ scales });
  }));

  router.post('/grading-scales', asyncHandler(async (req, res) => {
    const parsed = gradingScaleSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid grading scale.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }

    try {
      const scale = await createGradingScale(pool, {
        ...parsed.data,
        createdBy: req.auth!.user.id,
      });
      await recordAuditEvent(pool, {
        actorUserId: req.auth!.user.id,
        action: 'admin.grading_scale_created',
        outcome: 'success',
        details: {
          scaleId: scale.id,
          name: scale.name,
          scaleType: scale.scaleType,
          maxScore: scale.maxScore,
          letterGrades: scale.letterGrades,
        },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });
      res.status(201).json({ scale });
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        res.status(409).json({
          error: 'A grading scale with that name already exists.',
          code: 'SCALE_EXISTS',
        });
        return;
      }
      throw err;
    }
  }));

  router.put('/grading-scales/:id', asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid grading scale ID.', code: 'VALIDATION_ERROR' });
      return;
    }
    const parsed = gradingScaleSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid grading scale.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }

    try {
      const scale = await updateGradingScale(pool, idCheck.data, parsed.data);
      if (!scale) {
        res.status(404).json({ error: 'Grading scale not found.', code: 'NOT_FOUND' });
        return;
      }
      await recordAuditEvent(pool, {
        actorUserId: req.auth!.user.id,
        action: 'admin.grading_scale_updated',
        outcome: 'success',
        details: {
          scaleId: scale.id,
          name: scale.name,
          scaleType: scale.scaleType,
          maxScore: scale.maxScore,
          letterGrades: scale.letterGrades,
        },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });
      res.status(200).json({ scale });
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        res.status(409).json({
          error: 'A grading scale with that name already exists.',
          code: 'SCALE_EXISTS',
        });
        return;
      }
      throw err;
    }
  }));

  router.get('/student-scales', asyncHandler(async (_req, res) => {
    const assignments = await listStudentScaleAssignments(pool);
    res.status(200).json({ assignments });
  }));

  router.put('/students/:id/grading-scale', asyncHandler(async (req, res) => {
    const studentIdCheck = uuidSchema.safeParse(req.params.id);
    if (!studentIdCheck.success) {
      res.status(400).json({ error: 'Invalid student ID.', code: 'VALIDATION_ERROR' });
      return;
    }
    const parsed = assignScaleSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid grading scale assignment.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }

    const [student, scale] = await Promise.all([
      getUserById(pool, studentIdCheck.data),
      getGradingScaleById(pool, parsed.data.gradingScaleId),
    ]);
    if (!student || student.role !== 'student') {
      res.status(404).json({ error: 'Student account not found.', code: 'NOT_FOUND' });
      return;
    }
    if (!scale) {
      res.status(404).json({ error: 'Grading scale not found.', code: 'NOT_FOUND' });
      return;
    }

    const assignment = await assignGradingScaleToStudent(
      pool,
      student.id,
      scale.id,
      req.auth!.user.id,
    );

    await recordAuditEvent(pool, {
      actorUserId: req.auth!.user.id,
      targetUserId: student.id,
      action: 'admin.grading_scale_assigned',
      outcome: 'success',
      details: {
        studentUsername: student.username,
        gradingScaleId: scale.id,
        gradingScaleName: scale.name,
      },
      ipAddress: getClientIp(req),
      userAgent: getUserAgent(req),
    });

    res.status(200).json({ assignment, scale });
  }));

  router.get('/settings', asyncHandler(async (_req, res) => {
    const settings = await getAppSettings(pool);
    res.status(200).json({ settings });
  }));

  router.put('/settings', asyncHandler(async (req, res) => {
    const parsed = appSettingsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid settings payload.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }

    const settings = await updateAppSettings(pool, parsed.data, req.auth!.user.id);
    await recordAuditEvent(pool, {
      actorUserId: req.auth!.user.id,
      action: 'admin.settings_updated',
      outcome: 'success',
      details: {
        retakePolicy: settings.retakePolicy,
        weakCourseThreshold: settings.weakCourseThreshold,
        maxWeeklyStudyHours: settings.maxWeeklyStudyHours,
      },
      ipAddress: getClientIp(req),
      userAgent: getUserAgent(req),
    });

    res.status(200).json({ settings });
  }));

  // ===== Phase 10a: Admin AI Providers (strict presets, encrypted keys, last 4 chars only) =====
  const providerTypeSchema = z.enum(['gemini', 'huggingface', 'groq', 'openrouter']);
  const createAiProviderSchema = z.object({
    name: z.string().trim().min(1, 'Provider name is required.').max(80),
    providerType: providerTypeSchema,
    model: z.string().trim().min(1, 'Model name is required.').max(120),
    apiKey: z.string().trim().min(6, 'API key looks too short.').max(400),
    isEnabled: z.boolean().optional().default(true),
    supportsVision: z.boolean().optional().default(false),
    priority: z.coerce.number().int().min(1).max(9999).optional().default(100),
  });

  const updateAiProviderSchema = z.object({
    name: z.string().trim().min(1).max(80).optional(),
    model: z.string().trim().min(1).max(120).optional(),
    apiKey: z.string().trim().min(6).max(400).optional(),
    isEnabled: z.boolean().optional(),
    supportsVision: z.boolean().optional(),
    priority: z.coerce.number().int().min(1).max(9999).optional(),
  });

  const aiSettingsUpdateSchema = z.object({
    dailyMessageLimit: z.coerce.number().int().min(1).max(500).optional(),
    envGeminiEnabled: z.boolean().optional(),
    envGeminiModel: z.string().trim().min(1).max(120).optional(),
    envGeminiPriority: z.coerce.number().int().min(1).max(9999).optional(),
  });

  router.get('/ai/providers', asyncHandler(async (_req, res) => {
    const data = await listAiProvidersForAdmin(pool, aiEnv);
    res.status(200).json({
      ...data,
      presets: Object.values(AI_PROVIDER_PRESETS),
    });
  }));

  router.post('/ai/providers', asyncHandler(async (req, res) => {
    const parsed = createAiProviderSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid AI provider configuration.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }

    try {
      const provider = await createAiProvider(
        pool,
        {
          ...parsed.data,
          createdBy: req.auth!.user.id,
        },
        aiEnv,
      );
      await recordAuditEvent(pool, {
        actorUserId: req.auth!.user.id,
        action: 'admin.ai_provider_added',
        outcome: 'success',
        details: {
          providerId: provider.id,
          name: provider.name,
          providerType: provider.providerType,
          model: provider.model,
          keyLast4: provider.keyLast4,
          priority: provider.priority,
        },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });
      res.status(201).json({ provider });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to save AI provider.',
        code: 'AI_CONFIG_ERROR',
      });
    }
  }));

  router.put('/ai/providers/:id', asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid provider ID.', code: 'VALIDATION_ERROR' });
      return;
    }
    const parsed = updateAiProviderSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid AI provider update.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }

    try {
      const provider = await updateAiProvider(pool, idCheck.data, parsed.data, aiEnv);
      if (!provider) {
        res.status(404).json({ error: 'AI provider not found.', code: 'NOT_FOUND' });
        return;
      }
      await recordAuditEvent(pool, {
        actorUserId: req.auth!.user.id,
        action: 'admin.ai_provider_updated',
        outcome: 'success',
        details: {
          providerId: provider.id,
          name: provider.name,
          model: provider.model,
          isEnabled: provider.isEnabled,
          priority: provider.priority,
          supportsVision: provider.supportsVision,
          keyRotated: Boolean(parsed.data.apiKey),
        },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });
      res.status(200).json({ provider });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to update AI provider.',
        code: 'AI_CONFIG_ERROR',
      });
    }
  }));

  router.delete('/ai/providers/:id', asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid provider ID.', code: 'VALIDATION_ERROR' });
      return;
    }
    const deleted = await deleteAiProvider(pool, idCheck.data);
    if (!deleted) {
      res.status(404).json({ error: 'AI provider not found.', code: 'NOT_FOUND' });
      return;
    }
    await recordAuditEvent(pool, {
      actorUserId: req.auth!.user.id,
      action: 'admin.ai_provider_removed',
      outcome: 'success',
      details: {
        providerId: deleted.id,
        name: deleted.name,
        providerType: deleted.providerType,
      },
      ipAddress: getClientIp(req),
      userAgent: getUserAgent(req),
    });
    res.status(200).json({ ok: true });
  }));

  router.post('/ai/providers/:id/test', asyncHandler(async (req, res) => {
    const rawId = req.params.id;
    if (rawId !== 'env-gemini' && !uuidSchema.safeParse(rawId).success) {
      res.status(400).json({ error: 'Invalid provider ID.', code: 'VALIDATION_ERROR' });
      return;
    }
    let resolved;
    try {
      resolved = await getResolvedProviderById(pool, rawId, aiEnv);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Cannot decrypt provider key.',
        code: 'AI_CONFIG_ERROR',
      });
      return;
    }
    if (!resolved) {
      res.status(404).json({ error: 'AI provider not found.', code: 'NOT_FOUND' });
      return;
    }

    const startedAt = Date.now();
    try {
      const result = await runWithProviderFallback([resolved], {
        systemInstruction: 'Reply with the single word OK.',
        messages: [{ role: 'user', text: 'Connection check: reply with OK.' }],
        maxTokens: 16,
        timeoutMs: 15_000,
      });
      const latencyMs = Date.now() - startedAt;
      const msg = `Connected in ${latencyMs}ms (${result.model}).`;
      if (resolved.source === 'db') {
        await recordProviderTestResult(pool, resolved.id, 'ok', msg);
      }
      res.status(200).json({ ok: true, message: msg, latencyMs, reply: result.text.slice(0, 60) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Connection failed.';
      if (resolved.source === 'db') {
        await recordProviderTestResult(pool, resolved.id, 'error', msg);
      }
      res.status(200).json({ ok: false, message: msg });
    }
  }));

  router.put('/ai/settings', asyncHandler(async (req, res) => {
    const parsed = aiSettingsUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid AI settings.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }
    const settings = await updateAiSettings(pool, req.auth!.user.id, parsed.data, aiEnv);
    await recordAuditEvent(pool, {
      actorUserId: req.auth!.user.id,
      action: 'admin.ai_settings_updated',
      outcome: 'success',
      details: {
        dailyMessageLimit: settings.dailyMessageLimit,
        envGeminiEnabled: settings.envGeminiEnabled,
        envGeminiModel: settings.envGeminiModel,
        envGeminiPriority: settings.envGeminiPriority,
      },
      ipAddress: getClientIp(req),
      userAgent: getUserAgent(req),
    });
    res.status(200).json({ settings });
  }));

  return router;
}
