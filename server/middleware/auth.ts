import type { NextFunction, Request, Response } from 'express';
import type pg from 'pg';
import type { UserRole } from '../types.js';
import { recordAuditEvent } from '../modules/audit/audit.service.js';
import { clearSessionCookie, findActiveSession } from '../modules/auth/session.js';

export function getClientIp(req: Request): string {
  const remote = req.socket?.remoteAddress || req.ip || 'unknown';
  return remote.replace(/^::ffff:/, '');
}

export function getUserAgent(req: Request): string | null {
  const ua = req.headers['user-agent'];
  return typeof ua === 'string' && ua.trim() !== '' ? ua.slice(0, 512) : null;
}

export const CAPACITOR_ALLOWED_ORIGINS = new Set([
  'https://localhost',
  'capacitor://localhost',
]);

export function isAllowedCapacitorOrigin(origin: string | undefined): boolean {
  if (!origin) return false;
  return CAPACITOR_ALLOWED_ORIGINS.has(origin.trim().toLowerCase());
}

export function extractBearerToken(req: Request): string | null {
  const authHeader = req.headers?.authorization;
  if (typeof authHeader !== 'string') return null;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!match) return null;
  const token = match[1].trim();
  return token.length > 0 ? token : null;
}

export function capacitorCors(req: Request, res: Response, next: NextFunction): void {
  const origin = req.headers.origin;
  if (isAllowedCapacitorOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin!);
    res.setHeader('Vary', 'Origin');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Authorization, Content-Type, X-Fams-View-Year, X-Fams-Client',
    );
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader(
      'Access-Control-Expose-Headers',
      'Content-Disposition, Content-Length, X-Fams-Release-Sha256',
    );
    if (req.method.toUpperCase() === 'OPTIONS') {
      res.status(204).end();
      return;
    }
  }
  next();
}

export function requireSameOrigin(req: Request, res: Response, next: NextFunction): void {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    next();
    return;
  }

  const origin = req.headers.origin;
  const host = req.headers.host;

  // Native Capacitor apps authenticate using an explicit Bearer session token (never ambient browser cookies).
  // Allow only exact Capacitor origins when using Bearer auth or the explicit mobile login endpoint.
  if (isAllowedCapacitorOrigin(origin)) {
    const bearer = extractBearerToken(req);
    const clientFlag = req.headers['x-fams-client'];
    const isMobileClientHeader =
      typeof clientFlag === 'string' && clientFlag.trim().toLowerCase() === 'capacitor';
    if (bearer || isMobileClientHeader) {
      next();
      return;
    }
  }

  if (origin && host) {
    try {
      const originHost = new URL(origin).host.toLowerCase();
      if (originHost !== host.toLowerCase()) {
        res.status(403).json({
          error: 'Cross-origin state-changing requests are not allowed.',
          code: 'CSRF_ORIGIN_MISMATCH',
        });
        return;
      }
    } catch {
      res.status(403).json({ error: 'Invalid request origin.', code: 'CSRF_INVALID_ORIGIN' });
      return;
    }
  }

  next();
}

export function createAuthMiddleware(pool: pg.Pool, cookieName: string) {
  return async (
    req: Request,
    res: Response,
    next: NextFunction,
    options?: { allowPasswordChangeRequired?: boolean },
  ): Promise<void> => {
    const bearerToken = extractBearerToken(req);
    const rawToken = bearerToken ?? req.cookies?.[cookieName];
    const usedBearer = Boolean(bearerToken);

    if (typeof rawToken !== 'string' || rawToken.trim() === '') {
      res.status(401).json({ error: 'Authentication required.', code: 'UNAUTHORIZED' });
      return;
    }

    const auth = await findActiveSession(pool, rawToken);
    if (!auth) {
      if (!usedBearer) {
        clearSessionCookie(res, cookieName);
      }
      res.status(401).json({ error: 'Session is invalid or expired.', code: 'SESSION_EXPIRED' });
      return;
    }

    if (auth.user.mustChangePassword && !options?.allowPasswordChangeRequired) {
      res.status(403).json({
        error: 'You must change your temporary password before continuing.',
        code: 'PASSWORD_CHANGE_REQUIRED',
      });
      return;
    }

    req.auth = auth;
    next();
  };
}

export function requireRole(pool: pg.Pool, ...allowedRoles: UserRole[]) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (!req.auth) {
      res.status(401).json({ error: 'Authentication required.', code: 'UNAUTHORIZED' });
      return;
    }

    if (!allowedRoles.includes(req.auth.user.role)) {
      await recordAuditEvent(pool, {
        actorUserId: req.auth.user.id,
        action: 'authz.denied',
        outcome: 'denied',
        details: {
          method: req.method,
          path: req.originalUrl,
          role: req.auth.user.role,
          requiredRoles: allowedRoles,
        },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });
      res.status(403).json({ error: 'You do not have permission to perform this action.', code: 'FORBIDDEN' });
      return;
    }

    next();
  };
}
