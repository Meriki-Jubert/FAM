import crypto from 'node:crypto';
import { type NextFunction, type Request, type Response, Router } from 'express';
import multer from 'multer';
import type pg from 'pg';
import { z } from 'zod';
import { asyncHandler } from '../middleware/asyncHandler.js';
import {
  extractBearerToken,
  getClientIp,
  getUserAgent,
  isAllowedCapacitorOrigin,
  requireRole,
  type createAuthMiddleware,
} from '../middleware/auth.js';
import {
  createReadOnlyYearGuard,
  extractRequestedViewYear,
} from '../middleware/readOnlyYear.js';
import { checkStudentViewYearState } from '../modules/academics/academicYearScope.js';
import { recordAuditEvent } from '../modules/audit/audit.service.js';
import { notifyAppToolPendingApproval } from '../modules/notifications/appNotifications.service.js';
import type { StorageHandle } from '../modules/results/storage.js';
import {
  TOOL_CATEGORIES,
  TOOL_MAX_UPLOAD_BYTES,
  validateToolUpload,
  type ToolCategory,
} from '../modules/tools/toolArchive.js';
import { createToolLaunchToken } from '../modules/tools/toolSigning.js';
import {
  deleteToolFilesFromStorage,
  saveToolFilesToStorage,
} from '../modules/tools/toolStorage.js';
import {
  addToolVersion,
  approveToolVersion,
  canUserAccessTool,
  canUserLaunchVersion,
  createToolWithFirstVersion,
  deleteToolRecord,
  getStudentToolStorage,
  getToolDetail,
  getToolVersionInternal,
  listToolsForViewer,
  rejectToolVersion,
  rollbackToolToVersion,
  saveStudentToolStorage,
  validateToolStorageData,
  type ToolApprovalStatus,
} from '../modules/tools/tools.service.js';
import { canViewerAccessStudent } from '../modules/users/users.service.js';

const uuidSchema = z.string().uuid();
const categorySchema = z.enum(TOOL_CATEGORIES);

const uploadFieldsSchema = z.object({
  name: z.string().trim().min(1, 'Tool name is required.').max(120),
  description: z.string().trim().max(600).optional().default(''),
  category: categorySchema.optional().default('study'),
  notes: z.string().trim().max(400).optional(),
});

const versionNotesSchema = z.object({
  notes: z.string().trim().max(400).optional(),
});

const approveSchema = z.object({
  versionId: z.string().uuid().optional(),
});

const rejectSchema = z.object({
  versionId: z.string().uuid().optional(),
  reason: z.string().trim().max(400).optional(),
});

const rollbackSchema = z.object({
  versionId: z.string().uuid('Select a valid version to roll back to.'),
});

const launchSchema = z.object({
  versionId: z.string().uuid().optional(),
});

const toolUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: TOOL_MAX_UPLOAD_BYTES,
    files: 1,
    fields: 10,
  },
});

function handleSingleToolUpload(req: Request, res: Response, next: NextFunction): void {
  toolUpload.single('file')(req, res, (err: unknown) => {
    if (!err) {
      next();
      return;
    }
    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
      res.status(413).json({
        error: 'Tool package exceeds the 20 MB maximum upload size.',
        code: 'FILE_TOO_LARGE',
      });
      return;
    }
    res.status(400).json({
      error: 'Invalid file upload request.',
      code: 'UPLOAD_ERROR',
    });
  });
}

export function deriveBridgeId(token: string): string {
  return crypto.createHash('sha256').update(`bridge:${token}`).digest('hex').slice(0, 32);
}

export interface ToolsRouterOptions {
  signingSecret?: Buffer;
  signedUrlTtlSeconds?: number;
}

export function createToolsRouter(
  pool: pg.Pool,
  storage: StorageHandle,
  requireAuth: ReturnType<typeof createAuthMiddleware>,
  options: ToolsRouterOptions = {},
): Router {
  const router = Router();

  router.use((req, res, next) => void requireAuth(req, res, next));
  router.use(createReadOnlyYearGuard(pool, { allowPaths: [/\/launch$/] }));

  // List tools visible to the current user (admin: all; parent/student: approved + own uploads)
  router.get('/', asyncHandler(async (req, res) => {
    const categoryRaw = typeof req.query.category === 'string' ? req.query.category.trim().toLowerCase() : undefined;
    const category = categoryRaw && categoryRaw !== 'all' && (TOOL_CATEGORIES as readonly string[]).includes(categoryRaw)
      ? categoryRaw
      : undefined;
    const statusRaw = typeof req.query.status === 'string' ? req.query.status.trim().toLowerCase() : undefined;
    const status: ToolApprovalStatus | undefined =
      statusRaw === 'pending' || statusRaw === 'approved' || statusRaw === 'rejected'
        ? statusRaw
        : undefined;

    const tools = await listToolsForViewer(pool, req.auth!.user, { category, status });
    res.status(200).json({ tools });
  }));

  // Upload a new tool (.html or .zip with manifest.json + index.html). Starts pending approval.
  router.post(
    '/',
    handleSingleToolUpload,
    asyncHandler(async (req, res) => {
      const file = req.file;
      if (!file) {
        res.status(400).json({
          error: 'Upload a .html file or a .zip package containing manifest.json and index.html.',
          code: 'MISSING_FILE',
        });
        return;
      }

      const validation = validateToolUpload(file.buffer, file.originalname);
      if (!validation.ok) {
        res.status(validation.code === 'FILE_TOO_LARGE' ? 413 : 400).json({
          error: validation.error,
          code: validation.code,
        });
        return;
      }

      // Allow manifest.json values to supply defaults when form fields are omitted
      const rawName =
        typeof req.body?.name === 'string' && req.body.name.trim()
          ? req.body.name
          : validation.manifest?.name ?? '';
      const rawDesc =
        typeof req.body?.description === 'string' && req.body.description.trim()
          ? req.body.description
          : validation.manifest?.description ?? '';
      const rawCategory =
        typeof req.body?.category === 'string' && req.body.category.trim()
          ? req.body.category.trim().toLowerCase()
          : validation.manifest?.category ?? 'study';
      const rawNotes = typeof req.body?.notes === 'string' ? req.body.notes : undefined;

      const parsed = uploadFieldsSchema.safeParse({
        name: rawName,
        description: rawDesc,
        category: rawCategory as ToolCategory,
        notes: rawNotes,
      });
      if (!parsed.success) {
        res.status(400).json({
          error: parsed.error.issues[0]?.message ?? 'Invalid tool metadata.',
          code: 'VALIDATION_ERROR',
        });
        return;
      }

      const saved = await saveToolFilesToStorage(storage, validation.files);
      try {
        const created = await createToolWithFirstVersion(pool, {
          name: parsed.data.name,
          description: parsed.data.description,
          category: parsed.data.category,
          createdBy: req.auth!.user.id,
          packageType: validation.packageType,
          entryFile: validation.entryFile,
          storageDirName: saved.storageDirName,
          originalFilename: validation.sanitizedFilename,
          fileCount: validation.files.length,
          totalBytes: validation.totalBytes,
          sha256Hash: validation.sha256,
          manifest: validation.manifest,
          notes: parsed.data.notes ?? null,
        });

        await recordAuditEvent(pool, {
          actorUserId: req.auth!.user.id,
          action: 'tool.uploaded',
          outcome: 'success',
          details: {
            toolId: created.toolId,
            versionId: created.versionId,
            name: parsed.data.name,
            category: parsed.data.category,
            packageType: validation.packageType,
            fileCount: validation.files.length,
            totalBytes: validation.totalBytes,
          },
          ipAddress: getClientIp(req),
          userAgent: getUserAgent(req),
        });

        const detail = await getToolDetail(pool, created.toolId, req.auth!.user);
        if (detail && detail.approvalStatus === 'pending') {
          void notifyAppToolPendingApproval(pool, {
            toolId: detail.id,
            toolName: detail.name,
            versionNumber: 1,
          }).catch(() => undefined);
        }
        res.status(201).json({ tool: detail });
      } catch (err) {
        await deleteToolFilesFromStorage(storage, [saved.storageDirName]);
        throw err;
      }
    }),
  );

  // Get single tool details + visible version history
  router.get('/:id', asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid tool ID.', code: 'VALIDATION_ERROR' });
      return;
    }

    const detail = await getToolDetail(pool, idCheck.data, req.auth!.user);
    if (!detail) {
      res.status(404).json({ error: 'Tool not found.', code: 'NOT_FOUND' });
      return;
    }

    if (!canUserAccessTool(req.auth!.user, detail)) {
      await recordAuditEvent(pool, {
        actorUserId: req.auth!.user.id,
        action: 'authz.denied',
        outcome: 'denied',
        details: { path: req.originalUrl, toolId: detail.id, reason: 'unapproved_tool_access' },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });
      res.status(403).json({ error: 'This tool is waiting for administrator approval.', code: 'FORBIDDEN' });
      return;
    }

    res.status(200).json({ tool: detail });
  }));

  // Upload a new version of an existing tool (creator or admin). Saved student work is preserved.
  router.post(
    '/:id/versions',
    handleSingleToolUpload,
    asyncHandler(async (req, res) => {
      const idCheck = uuidSchema.safeParse(req.params.id);
      if (!idCheck.success) {
        res.status(400).json({ error: 'Invalid tool ID.', code: 'VALIDATION_ERROR' });
        return;
      }

      const existing = await getToolDetail(pool, idCheck.data, req.auth!.user);
      if (!existing) {
        res.status(404).json({ error: 'Tool not found.', code: 'NOT_FOUND' });
        return;
      }

      const actor = req.auth!.user;
      if (actor.role !== 'admin' && existing.createdBy !== actor.id) {
        await recordAuditEvent(pool, {
          actorUserId: actor.id,
          action: 'authz.denied',
          outcome: 'denied',
          details: { path: req.originalUrl, toolId: existing.id, reason: 'tool_version_upload_forbidden' },
          ipAddress: getClientIp(req),
          userAgent: getUserAgent(req),
        });
        res.status(403).json({ error: 'Only the tool uploader or an administrator can upload new versions.', code: 'FORBIDDEN' });
        return;
      }

      const file = req.file;
      if (!file) {
        res.status(400).json({ error: 'A .html or .zip file is required.', code: 'MISSING_FILE' });
        return;
      }

      const notesCheck = versionNotesSchema.safeParse({
        notes: typeof req.body?.notes === 'string' ? req.body.notes : undefined,
      });
      const validation = validateToolUpload(file.buffer, file.originalname);
      if (!validation.ok) {
        res.status(validation.code === 'FILE_TOO_LARGE' ? 413 : 400).json({
          error: validation.error,
          code: validation.code,
        });
        return;
      }

      const saved = await saveToolFilesToStorage(storage, validation.files);
      try {
        const added = await addToolVersion(pool, {
          toolId: existing.id,
          uploadedBy: actor.id,
          packageType: validation.packageType,
          entryFile: validation.entryFile,
          storageDirName: saved.storageDirName,
          originalFilename: validation.sanitizedFilename,
          fileCount: validation.files.length,
          totalBytes: validation.totalBytes,
          sha256Hash: validation.sha256,
          manifest: validation.manifest,
          notes: notesCheck.success ? notesCheck.data.notes ?? null : null,
        });

        await recordAuditEvent(pool, {
          actorUserId: actor.id,
          action: 'tool.version_uploaded',
          outcome: 'success',
          details: {
            toolId: existing.id,
            versionId: added.versionId,
            versionNumber: added.versionNumber,
            packageType: validation.packageType,
            totalBytes: validation.totalBytes,
          },
          ipAddress: getClientIp(req),
          userAgent: getUserAgent(req),
        });

        const updated = await getToolDetail(pool, existing.id, actor);
        if (actor.role !== 'admin') {
          void notifyAppToolPendingApproval(pool, {
            toolId: existing.id,
            toolName: existing.name,
            versionNumber: added.versionNumber,
          }).catch(() => undefined);
        }
        res.status(201).json({ tool: updated, versionId: added.versionId, versionNumber: added.versionNumber });
      } catch (err) {
        await deleteToolFilesFromStorage(storage, [saved.storageDirName]);
        throw err;
      }
    }),
  );

  // Admin approves a tool (or specific version) for the whole family
  router.post('/:id/approve', requireRole(pool, 'admin'), asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid tool ID.', code: 'VALIDATION_ERROR' });
      return;
    }
    const parsed = approveSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid approval payload.', code: 'VALIDATION_ERROR' });
      return;
    }

    const result = await approveToolVersion(pool, idCheck.data, parsed.data.versionId, req.auth!.user.id);
    if (!result.ok) {
      res.status(404).json({ error: result.error, code: 'NOT_FOUND' });
      return;
    }

    await recordAuditEvent(pool, {
      actorUserId: req.auth!.user.id,
      action: 'tool.approved',
      outcome: 'success',
      details: {
        toolId: idCheck.data,
        versionId: result.versionId,
        versionNumber: result.versionNumber,
      },
      ipAddress: getClientIp(req),
      userAgent: getUserAgent(req),
    });

    const updated = await getToolDetail(pool, idCheck.data, req.auth!.user);
    res.status(200).json({ tool: updated });
  }));

  // Admin rejects a tool version
  router.post('/:id/reject', requireRole(pool, 'admin'), asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid tool ID.', code: 'VALIDATION_ERROR' });
      return;
    }
    const parsed = rejectSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid rejection payload.', code: 'VALIDATION_ERROR' });
      return;
    }

    const result = await rejectToolVersion(
      pool,
      idCheck.data,
      parsed.data.versionId,
      parsed.data.reason ?? null,
    );
    if (!result.ok) {
      res.status(404).json({ error: result.error, code: 'NOT_FOUND' });
      return;
    }

    await recordAuditEvent(pool, {
      actorUserId: req.auth!.user.id,
      action: 'tool.rejected',
      outcome: 'success',
      details: {
        toolId: idCheck.data,
        versionId: result.versionId,
        versionNumber: result.versionNumber,
        reason: parsed.data.reason ?? null,
      },
      ipAddress: getClientIp(req),
      userAgent: getUserAgent(req),
    });

    const updated = await getToolDetail(pool, idCheck.data, req.auth!.user);
    res.status(200).json({ tool: updated });
  }));

  // Admin rolls back active version to an earlier version (student saved work stays intact)
  router.post('/:id/rollback', requireRole(pool, 'admin'), asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid tool ID.', code: 'VALIDATION_ERROR' });
      return;
    }
    const parsed = rollbackSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Valid versionId required.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }

    const result = await rollbackToolToVersion(pool, idCheck.data, parsed.data.versionId, req.auth!.user.id);
    if (!result.ok) {
      res.status(404).json({ error: result.error, code: 'NOT_FOUND' });
      return;
    }

    await recordAuditEvent(pool, {
      actorUserId: req.auth!.user.id,
      action: 'tool.rolled_back',
      outcome: 'success',
      details: {
        toolId: idCheck.data,
        versionId: result.versionId,
        versionNumber: result.versionNumber,
      },
      ipAddress: getClientIp(req),
      userAgent: getUserAgent(req),
    });

    const updated = await getToolDetail(pool, idCheck.data, req.auth!.user);
    res.status(200).json({ tool: updated });
  }));

  // Delete a tool (admin anytime, or creator while still pending)
  router.delete('/:id', asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid tool ID.', code: 'VALIDATION_ERROR' });
      return;
    }

    const existing = await getToolDetail(pool, idCheck.data, req.auth!.user);
    if (!existing) {
      res.status(404).json({ error: 'Tool not found.', code: 'NOT_FOUND' });
      return;
    }

    const actor = req.auth!.user;
    const isOwnerPending = existing.createdBy === actor.id && existing.approvalStatus !== 'approved';
    if (actor.role !== 'admin' && !isOwnerPending) {
      res.status(403).json({
        error: 'Only an administrator can delete approved tools.',
        code: 'FORBIDDEN',
      });
      return;
    }

    const deleted = await deleteToolRecord(pool, existing.id);
    if (deleted) {
      await deleteToolFilesFromStorage(storage, deleted.storageDirNames);
      await recordAuditEvent(pool, {
        actorUserId: actor.id,
        action: 'tool.deleted',
        outcome: 'success',
        details: { toolId: existing.id, name: deleted.name },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });
    }

    res.status(200).json({ ok: true });
  }));

  // Issue a short-lived signed URL path so sandboxed iframe loads relative assets without cookies
  router.post('/:id/launch', asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid tool ID.', code: 'VALIDATION_ERROR' });
      return;
    }
    const parsed = launchSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid launch payload.', code: 'VALIDATION_ERROR' });
      return;
    }

    const viewer = req.auth!.user;
    const detail = await getToolDetail(pool, idCheck.data, viewer);
    if (!detail) {
      res.status(404).json({ error: 'Tool not found.', code: 'NOT_FOUND' });
      return;
    }
    if (!canUserAccessTool(viewer, detail)) {
      await recordAuditEvent(pool, {
        actorUserId: viewer.id,
        action: 'authz.denied',
        outcome: 'denied',
        details: { path: req.originalUrl, toolId: detail.id, reason: 'launch_unapproved_tool' },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });
      res.status(403).json({ error: 'You cannot launch this tool until an admin approves it.', code: 'FORBIDDEN' });
      return;
    }

    const targetVersionId =
      parsed.data.versionId ?? detail.activeVersionId ?? detail.latestVersionId;
    if (!targetVersionId) {
      res.status(404).json({ error: 'No version available to launch.', code: 'NOT_FOUND' });
      return;
    }

    const version = await getToolVersionInternal(pool, detail.id, targetVersionId);
    if (!version) {
      res.status(404).json({ error: 'Tool version not found.', code: 'NOT_FOUND' });
      return;
    }

    if (!canUserLaunchVersion(viewer, version)) {
      await recordAuditEvent(pool, {
        actorUserId: viewer.id,
        action: 'authz.denied',
        outcome: 'denied',
        details: {
          path: req.originalUrl,
          toolId: detail.id,
          versionId: version.id,
          reason: 'launch_unapproved_version',
        },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });
      res.status(403).json({ error: 'You cannot launch an unapproved tool version.', code: 'FORBIDDEN' });
      return;
    }

    const originHeader = req.headers.origin;
    const clientFlag = req.headers['x-fams-client'];
    const isCapacitorClient =
      isAllowedCapacitorOrigin(originHeader) &&
      (Boolean(extractBearerToken(req)) ||
        (typeof clientFlag === 'string' && clientFlag.trim().toLowerCase() === 'capacitor'));

    const { token, expiresAt } = createToolLaunchToken(
      {
        toolId: detail.id,
        versionId: version.id,
        userId: viewer.id,
        allowCapacitorParent: isCapacitorClient,
      },
      {
        secret: options.signingSecret,
        ttlSeconds: options.signedUrlTtlSeconds,
      },
    );
    const bridgeId = deriveBridgeId(token);

    const rawViewYear = extractRequestedViewYear(req);
    const yearState = rawViewYear
      ? await checkStudentViewYearState(
          pool,
          viewer.role === 'student' ? viewer.id : null,
          rawViewYear,
        )
      : null;
    const isPastYear = Boolean(yearState?.isPast);

    res.status(200).json({
      launchUrl: `/sandbox/t/${token}/`,
      bridgeId,
      expiresAt,
      versionId: version.id,
      versionNumber: version.versionNumber,
      canPersist: viewer.role === 'student' && !isPastYear,
    });
  }));

  // Read saved per-student tool data (student: self only; linked parent/admin: optional studentId read-only)
  router.get('/:id/storage', asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid tool ID.', code: 'VALIDATION_ERROR' });
      return;
    }

    const viewer = req.auth!.user;
    let targetStudentId = viewer.id;
    if (typeof req.query.studentId === 'string' && req.query.studentId.trim() !== '') {
      const stuCheck = uuidSchema.safeParse(req.query.studentId);
      if (!stuCheck.success) {
        res.status(400).json({ error: 'Invalid studentId.', code: 'VALIDATION_ERROR' });
        return;
      }
      targetStudentId = stuCheck.data;
      const allowed = await canViewerAccessStudent(pool, viewer, targetStudentId);
      if (!allowed) {
        res.status(403).json({ error: 'You do not have permission to view this student\'s saved tool work.', code: 'FORBIDDEN' });
        return;
      }
    }

    const saved = await getStudentToolStorage(pool, idCheck.data, targetStudentId);
    res.status(200).json(saved);
  }));

  // Save per-student tool data (student only, strictly scoped to req.auth.user.id, size-limited)
  router.put('/:id/storage', requireRole(pool, 'student'), asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid tool ID.', code: 'VALIDATION_ERROR' });
      return;
    }

    const viewer = req.auth!.user;
    const detail = await getToolDetail(pool, idCheck.data, viewer);
    if (!detail || !canUserAccessTool(viewer, detail)) {
      res.status(403).json({ error: 'You cannot save data for this tool.', code: 'FORBIDDEN' });
      return;
    }

    const check = validateToolStorageData(req.body?.data);
    if (!check.ok) {
      res.status(400).json({ error: check.error, code: 'STORAGE_VALIDATION_ERROR' });
      return;
    }

    const saved = await saveStudentToolStorage(pool, detail.id, viewer.id, check.data, check.byteSize);
    res.status(200).json({ ok: true, ...saved });
  }));

  return router;
}
