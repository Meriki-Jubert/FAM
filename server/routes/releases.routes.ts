import crypto from 'node:crypto';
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
import { recordAuditEvent } from '../modules/audit/audit.service.js';
import { notifyAppReleaseAvailable } from '../modules/notifications/appNotifications.service.js';
import {
  MAX_APK_UPLOAD_BYTES,
  apkFileExists,
  createAppRelease,
  deleteAppRelease,
  ensureReleasesDirs,
  getAppReleaseRecordById,
  getLatestActiveRelease,
  inspectAndFinalizeUploadedApk,
  listAppReleases,
  resolveSafeReleasePath,
  safeDeleteApkFile,
  sanitizeDownloadApkName,
  updateAppRelease,
  validateGitHubReleaseUrl,
} from '../modules/releases/releases.service.js';

const uuidSchema = z.string().uuid();

const versionNameSchema = z
  .string()
  .trim()
  .min(1, 'Version name is required (e.g. 1.0.0).')
  .max(64, 'Version name is too long.');

const versionCodeSchema = z.coerce
  .number()
  .int('Version code must be a whole number.')
  .min(1, 'Version code must be at least 1.')
  .max(2_000_000_000);

const releaseNotesSchema = z
  .string()
  .trim()
  .max(4000, 'Release notes are too long.')
  .nullable()
  .optional()
  .transform((v) => (v === undefined ? undefined : v === null || v === '' ? null : v));

const patchReleaseSchema = z.object({
  versionName: versionNameSchema.optional(),
  versionCode: versionCodeSchema.optional(),
  releaseNotes: releaseNotesSchema,
  githubReleaseUrl: z.string().max(500).nullable().optional(),
  isActive: z.boolean().optional(),
});

function parseBooleanFlag(value: unknown, defaultValue: boolean): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();
    if (lower === 'true' || lower === '1' || lower === 'yes' || lower === 'on') return true;
    if (lower === 'false' || lower === '0' || lower === 'no' || lower === 'off') return false;
  }
  return defaultValue;
}

export function createReleasesRouter(
  pool: pg.Pool,
  baseStorageDir: string,
  requireAuth: ReturnType<typeof createAuthMiddleware>,
): Router {
  const router = Router();
  router.use((req, res, next) => void requireAuth(req, res, next));

  const apkStorage = multer.diskStorage({
    destination(_req, _file, cb) {
      try {
        const { tempDir } = ensureReleasesDirs(baseStorageDir);
        cb(null, tempDir);
      } catch (err) {
        cb(err instanceof Error ? err : new Error('Storage unavailable.'), '');
      }
    },
    filename(_req, _file, cb) {
      cb(null, `upload-${crypto.randomUUID()}.part`);
    },
  });

  const apkUpload = multer({
    storage: apkStorage,
    limits: {
      fileSize: MAX_APK_UPLOAD_BYTES,
      files: 1,
      fields: 10,
    },
    fileFilter(_req, file, cb) {
      const name = (file.originalname || '').toLowerCase();
      if (!name.endsWith('.apk')) {
        cb(new Error('Only Android .apk files can be uploaded.'));
        return;
      }
      cb(null, true);
    },
  });

  function handleApkUpload(req: Request, res: Response, next: NextFunction): void {
    apkUpload.single('apk')(req, res, (err: unknown) => {
      if (!err) {
        next();
        return;
      }
      if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({
          error: `APK exceeds the ${Math.round(MAX_APK_UPLOAD_BYTES / (1024 * 1024))} MB limit.`,
          code: 'FILE_TOO_LARGE',
        });
        return;
      }
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Invalid APK upload request.',
        code: 'UPLOAD_ERROR',
      });
    });
  }

  // GET /api/app/releases/latest — returns the active Android release for any signed-in user
  router.get('/latest', asyncHandler(async (_req, res) => {
    const release = await getLatestActiveRelease(pool);
    res.status(200).json({ release });
  }));

  // GET /api/app/releases — admins see all releases; students/parents see active ones
  router.get('/', asyncHandler(async (req, res) => {
    const isAdmin = req.auth!.user.role === 'admin';
    const releases = await listAppReleases(pool, { includeInactive: isAdmin });
    res.status(200).json({ releases });
  }));

  // GET /api/app/releases/:id/download — streams APK securely with path confinement check
  router.get('/:id/download', asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid release ID.', code: 'VALIDATION_ERROR' });
      return;
    }

    const record = await getAppReleaseRecordById(pool, idCheck.data);
    if (!record) {
      res.status(404).json({ error: 'Android release not found.', code: 'NOT_FOUND' });
      return;
    }
    if (!record.dto.isActive && req.auth!.user.role !== 'admin') {
      res.status(404).json({ error: 'Android release is not currently available.', code: 'NOT_FOUND' });
      return;
    }
    if (!record.storedFilename || !apkFileExists(baseStorageDir, record.storedFilename)) {
      res.status(404).json({
        error: 'APK file is not stored on this server. Try the GitHub Releases link instead.',
        code: 'APK_FILE_MISSING',
      });
      return;
    }

    const absolutePath = resolveSafeReleasePath(baseStorageDir, record.storedFilename);
    const stat = await fs.promises.stat(absolutePath);
    const downloadName = sanitizeDownloadApkName(record.dto.versionName);

    res.setHeader('Content-Type', 'application/vnd.android.package-archive');
    res.setHeader('Content-Disposition', `attachment; filename="${downloadName}"`);
    res.setHeader('Content-Length', String(stat.size));
    res.setHeader('Cache-Control', 'no-store');
    if (record.dto.sha256Checksum) {
      res.setHeader('X-Fams-Release-Sha256', record.dto.sha256Checksum);
    }

    const stream = fs.createReadStream(absolutePath);
    stream.on('error', (err) => {
      console.error('APK stream error:', err.message);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to stream APK file.', code: 'STREAM_ERROR' });
      } else {
        res.end();
      }
    });
    stream.pipe(res);
  }));

  // POST /api/app/releases — admin creates a release with an APK upload and/or GitHub release URL
  router.post(
    '/',
    requireRole(pool, 'admin'),
    handleApkUpload,
    asyncHandler(async (req, res) => {
      const tempPath = req.file?.path ?? null;
      let storedFilename: string | null = null;

      try {
        const versionNameCheck = versionNameSchema.safeParse(req.body?.versionName);
        if (!versionNameCheck.success) {
          res.status(400).json({
            error: versionNameCheck.error.issues[0]?.message ?? 'Invalid version name.',
            code: 'VALIDATION_ERROR',
          });
          return;
        }
        const versionCodeCheck = versionCodeSchema.safeParse(req.body?.versionCode);
        if (!versionCodeCheck.success) {
          res.status(400).json({
            error: versionCodeCheck.error.issues[0]?.message ?? 'Invalid version code.',
            code: 'VALIDATION_ERROR',
          });
          return;
        }
        const notesCheck = releaseNotesSchema.safeParse(req.body?.releaseNotes);
        if (!notesCheck.success) {
          res.status(400).json({
            error: notesCheck.error.issues[0]?.message ?? 'Invalid release notes.',
            code: 'VALIDATION_ERROR',
          });
          return;
        }

        let githubReleaseUrl: string | null = null;
        try {
          githubReleaseUrl = validateGitHubReleaseUrl(
            typeof req.body?.githubReleaseUrl === 'string' ? req.body.githubReleaseUrl : null,
          );
        } catch (err) {
          res.status(400).json({
            error: err instanceof Error ? err.message : 'Invalid GitHub release URL.',
            code: 'VALIDATION_ERROR',
          });
          return;
        }

        if (!req.file && !githubReleaseUrl) {
          res.status(400).json({
            error: 'Upload an .apk file or provide a valid https://github.com/ release URL.',
            code: 'MISSING_SOURCE',
          });
          return;
        }

        let originalFilename: string | null = null;
        let fileSizeBytes: number | null = null;
        let sha256Checksum: string | null = null;

        if (req.file) {
          const finalized = await inspectAndFinalizeUploadedApk(
            baseStorageDir,
            req.file.path,
            req.file.originalname,
          );
          storedFilename = finalized.storedFilename;
          originalFilename = finalized.originalFilename;
          fileSizeBytes = finalized.fileSizeBytes;
          sha256Checksum = finalized.sha256Checksum;
        }

        const isActive = parseBooleanFlag(req.body?.isActive, true);
        const release = await createAppRelease(pool, {
          versionName: versionNameCheck.data,
          versionCode: versionCodeCheck.data,
          releaseNotes: notesCheck.data ?? null,
          githubReleaseUrl,
          storedFilename,
          originalFilename,
          fileSizeBytes,
          sha256Checksum,
          isActive,
          uploadedBy: req.auth!.user.id,
        });

        await recordAuditEvent(pool, {
          actorUserId: req.auth!.user.id,
          action: 'app_release.created',
          outcome: 'success',
          details: {
            releaseId: release.id,
            versionName: release.versionName,
            versionCode: release.versionCode,
            hasServerApk: release.hasServerApk,
            hasGithubUrl: Boolean(release.githubReleaseUrl),
            isActive: release.isActive,
            sha256Checksum: release.sha256Checksum,
          },
          ipAddress: getClientIp(req),
          userAgent: getUserAgent(req),
        });

        if (release.isActive) {
          void notifyAppReleaseAvailable(pool, {
            releaseId: release.id,
            versionName: release.versionName,
            versionCode: release.versionCode,
          }).catch(() => undefined);
        }
        res.status(201).json({ release });
      } catch (err) {
        if (storedFilename) {
          await safeDeleteApkFile(baseStorageDir, storedFilename).catch(() => undefined);
        }
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to save Android release.',
          code: 'RELEASE_SAVE_ERROR',
        });
      } finally {
        if (tempPath) {
          await fs.promises.unlink(tempPath).catch(() => undefined);
        }
      }
    }),
  );

  // PATCH /api/app/releases/:id — admin updates metadata or switches the active release
  router.patch('/:id', requireRole(pool, 'admin'), asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid release ID.', code: 'VALIDATION_ERROR' });
      return;
    }

    const parsed = patchReleaseSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid release update payload.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }

    let validatedGithubUrl: string | null | undefined = undefined;
    if (parsed.data.githubReleaseUrl !== undefined) {
      try {
        validatedGithubUrl = validateGitHubReleaseUrl(parsed.data.githubReleaseUrl);
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Invalid GitHub release URL.',
          code: 'VALIDATION_ERROR',
        });
        return;
      }
    }

    try {
      const updated = await updateAppRelease(pool, idCheck.data, {
        versionName: parsed.data.versionName,
        versionCode: parsed.data.versionCode,
        releaseNotes: parsed.data.releaseNotes,
        githubReleaseUrl: validatedGithubUrl,
        isActive: parsed.data.isActive,
      });

      if (!updated) {
        res.status(404).json({ error: 'Android release not found.', code: 'NOT_FOUND' });
        return;
      }

      await recordAuditEvent(pool, {
        actorUserId: req.auth!.user.id,
        action: 'app_release.updated',
        outcome: 'success',
        details: {
          releaseId: updated.id,
          versionName: updated.versionName,
          versionCode: updated.versionCode,
          isActive: updated.isActive,
        },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });

      if (updated.isActive && parsed.data.isActive === true) {
        void notifyAppReleaseAvailable(pool, {
          releaseId: updated.id,
          versionName: updated.versionName,
          versionCode: updated.versionCode,
        }).catch(() => undefined);
      }
      res.status(200).json({ release: updated });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Could not update release.',
        code: 'RELEASE_UPDATE_ERROR',
      });
    }
  }));

  // DELETE /api/app/releases/:id — admin deletes release record and APK file safely
  router.delete('/:id', requireRole(pool, 'admin'), asyncHandler(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid release ID.', code: 'VALIDATION_ERROR' });
      return;
    }

    const deleted = await deleteAppRelease(pool, idCheck.data);
    if (!deleted) {
      res.status(404).json({ error: 'Android release not found.', code: 'NOT_FOUND' });
      return;
    }

    await safeDeleteApkFile(baseStorageDir, deleted.storedFilename);

    await recordAuditEvent(pool, {
      actorUserId: req.auth!.user.id,
      action: 'app_release.deleted',
      outcome: 'success',
      details: {
        releaseId: deleted.dto.id,
        versionName: deleted.dto.versionName,
        versionCode: deleted.dto.versionCode,
        hadServerApk: deleted.dto.hasServerApk,
      },
      ipAddress: getClientIp(req),
      userAgent: getUserAgent(req),
    });

    res.status(200).json({ ok: true, id: deleted.dto.id });
  }));

  return router;
}
