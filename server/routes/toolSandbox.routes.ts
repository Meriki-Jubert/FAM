import fs from 'node:fs';
import { Router, type Request } from 'express';
import type pg from 'pg';
import { asyncHandler } from '../middleware/asyncHandler.js';
import type { StorageHandle } from '../modules/results/storage.js';
import {
  buildSandboxCspHeader,
  injectLocalStorageShim,
  verifyToolLaunchToken,
} from '../modules/tools/toolSigning.js';
import {
  getSafeToolMimeType,
  resolveSafeToolAssetPath,
} from '../modules/tools/toolStorage.js';
import {
  canUserLaunchVersion,
  getStudentToolStorage,
  getToolVersionInternal,
} from '../modules/tools/tools.service.js';
import { getUserById } from '../modules/users/users.service.js';
import { deriveBridgeId } from './tools.routes.js';

function getSafeSandboxPrefix(req: Request, token: string): string {
  const proto = req.protocol === 'http' ? 'http' : 'https';
  const rawHost = String(req.get('host') ?? '').trim();
  const safeHost = /^[A-Za-z0-9.\-:\[\]]+$/.test(rawHost) ? rawHost : '';
  if (!safeHost) {
    return `/sandbox/t/${token}/`;
  }
  return `${proto}://${safeHost}/sandbox/t/${token}/`;
}

export interface ToolSandboxRouterOptions {
  signingSecret?: Buffer;
}

/**
 * Cookie-less signed-URL asset server for sandboxed hostile tools.
 * Mounted outside /api so relative assets load seamlessly inside
 * <iframe sandbox="allow-scripts allow-downloads"> (opaque origin, no cookies, no app API access).
 */
export function createToolSandboxRouter(
  pool: pg.Pool,
  storage: StorageHandle,
  options: ToolSandboxRouterOptions = {},
): Router {
  const router = Router();

  const serveHandler = asyncHandler(async (req, res) => {
    const token = String(req.params.token ?? '');
    const verification = verifyToolLaunchToken(token, { secret: options.signingSecret });
    if (!verification.ok) {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res
        .status(verification.reason === 'expired' ? 403 : 401)
        .type('text/plain')
        .send(
          verification.reason === 'expired'
            ? 'This tool link has expired. Close and reopen the tool from Tool Centre.'
            : 'Invalid tool launch link.',
        );
      return;
    }

    const { toolId, versionId, userId } = verification.payload;

    // Verify account is still active and authorized for this version
    const [user, version] = await Promise.all([
      getUserById(pool, userId),
      getToolVersionInternal(pool, toolId, versionId),
    ]);
    if (!user || !user.isActive || !version || !canUserLaunchVersion(user, version)) {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.status(403).type('text/plain').send('Access to this tool version is no longer permitted.');
      return;
    }

    const rawRel = (req.params as Record<string, string | undefined>)[0] ?? '';
    const trimmedRel = rawRel.replace(/^\/+/, '');
    const requestedPath = trimmedRel === '' ? version.entryFile : trimmedRel;

    let absPath: string;
    try {
      absPath = resolveSafeToolAssetPath(storage, version.storageDirName, requestedPath);
    } catch {
      res.status(400).type('text/plain').send('Invalid asset path.');
      return;
    }

    if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) {
      res.status(404).type('text/plain').send('Tool file not found.');
      return;
    }

    const allowCapacitorParent = verification.payload.allowCapacitorParent === true;
    const sandboxPrefix = getSafeSandboxPrefix(req, token);
    const csp = buildSandboxCspHeader(sandboxPrefix, { allowCapacitorParent });
    const { mime, inlineAllowed } = getSafeToolMimeType(requestedPath);

    res.setHeader('Content-Security-Policy', csp);
    // Keep X-Frame-Options: SAMEORIGIN for web launches; Capacitor launches pin frame-ancestors to exact app origins.
    if (!allowCapacitorParent) {
      res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader(
      'Permissions-Policy',
      'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
    );

    if (!inlineAllowed) {
      res.setHeader('Content-Disposition', 'attachment');
    }

    const isEntryHtml =
      requestedPath.toLowerCase() === version.entryFile.toLowerCase() &&
      (requestedPath.toLowerCase().endsWith('.html') || requestedPath.toLowerCase().endsWith('.htm'));

    if (isEntryHtml) {
      const html = await fs.promises.readFile(absPath, 'utf8');
      const initialData =
        user.role === 'student'
          ? (await getStudentToolStorage(pool, toolId, user.id)).data
          : {};
      const injected = injectLocalStorageShim(html, {
        initialData,
        bridgeId: deriveBridgeId(token),
      });
      res.status(200).setHeader('Content-Type', 'text/html; charset=utf-8').send(injected);
      return;
    }

    const fileBytes = await fs.promises.readFile(absPath);
    res.status(200).setHeader('Content-Type', mime).send(fileBytes);
  });

  // Redirect bare /sandbox/t/:token (no trailing slash) to /sandbox/t/:token/ so relative assets resolve properly
  router.get('/:token', (req, res, next) => {
    // Express also matches "/:token/" here; let that fall through or it redirects to itself
    if (req.path.endsWith('/')) {
      next();
      return;
    }
    const token = String(req.params.token ?? '');
    if (!token || !/^[A-Za-z0-9._-]+$/.test(token)) {
      res.status(400).type('text/plain').send('Invalid tool launch link.');
      return;
    }
    res.redirect(302, `/sandbox/t/${token}/`);
  });

  router.get('/:token/', serveHandler);
  router.get('/:token/*', serveHandler);

  return router;
}
