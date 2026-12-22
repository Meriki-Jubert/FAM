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

export function requireSameOrigin(req: Request, res: Response, next: NextFunction): void {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    next();
    return;
  }

  const origin = req.headers.origin;
  const host = req.headers.host;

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
    const rawToken = req.cookies?.[cookieName];
    if (typeof rawToken !== 'string' || rawToken.trim() === '') {
      res.status(401).json({ error: 'Authentication required.', code: 'UNAUTHORIZED' });
      return;
    }

    const auth = await findActiveSession(pool, rawToken);
    if (!auth) {
      clearSessionCookie(res, cookieName);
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
