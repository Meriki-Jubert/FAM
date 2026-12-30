import { Router } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { asyncHandler } from '../middleware/asyncHandler.js';
import { getClientIp, getUserAgent, type createAuthMiddleware } from '../middleware/auth.js';
import { recordAuditEvent } from '../modules/audit/audit.service.js';
import { notifyAppRepeatedFailedLogins } from '../modules/notifications/appNotifications.service.js';
import { verifyPassword } from '../modules/auth/password.js';
import type { LoginRateLimiter } from '../modules/auth/rateLimit.js';
import {
  clearSessionCookie,
  createSession,
  revokeSessionById,
  setSessionCookie,
} from '../modules/auth/session.js';
import {
  changeOwnPassword,
  findUserForLogin,
  getUserPasswordHash,
  markUserLoggedIn,
} from '../modules/users/users.service.js';

const loginSchema = z.object({
  username: z.string().trim().min(1, 'Username is required.').max(64),
  password: z.string().min(1, 'Password is required.').max(200),
  clientType: z.enum(['web', 'capacitor']).optional(),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required.').max(200),
  newPassword: z
    .string()
    .min(8, 'New password must be at least 8 characters.')
    .max(200, 'New password is too long.'),
});

export interface AuthRouterDeps {
  pool: pg.Pool;
  cookieName: string;
  sessionTtlHours: number;
  rateLimiter: LoginRateLimiter;
  requireAuth: ReturnType<typeof createAuthMiddleware>;
}

export function createAuthRouter(deps: AuthRouterDeps): Router {
  const { pool, cookieName, sessionTtlHours, rateLimiter, requireAuth } = deps;
  const router = Router();

  router.post('/login', asyncHandler(async (req, res) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid login payload.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }

    const ip = getClientIp(req);
    const userAgent = getUserAgent(req);
    const username = parsed.data.username.toLowerCase();

    const rateDecision = rateLimiter.check(ip, username);
    if (!rateDecision.allowed) {
      await recordAuditEvent(pool, {
        actorUserId: null,
        action: 'auth.login_rate_limited',
        outcome: 'denied',
        details: { username, retryAfterSeconds: rateDecision.retryAfterSeconds },
        ipAddress: ip,
        userAgent,
      });
      res.setHeader('Retry-After', String(rateDecision.retryAfterSeconds));
      res.status(429).json({
        error: `Too many failed sign-in attempts. Try again in ${rateDecision.retryAfterSeconds} seconds.`,
        code: 'RATE_LIMITED',
        retryAfterSeconds: rateDecision.retryAfterSeconds,
      });
      return;
    }

    const found = await findUserForLogin(pool, username);
    if (!found) {
      rateLimiter.recordFailure(ip, username);
      await recordAuditEvent(pool, {
        actorUserId: null,
        action: 'auth.login_failed',
        outcome: 'failure',
        details: { username, reason: 'unknown_user' },
        ipAddress: ip,
        userAgent,
      });
      void notifyAppRepeatedFailedLogins(pool, username).catch(() => undefined);
      res.status(401).json({ error: 'Invalid username or password.', code: 'INVALID_CREDENTIALS' });
      return;
    }

    const passwordValid = await verifyPassword(parsed.data.password, found.passwordHash);
    if (!passwordValid) {
      rateLimiter.recordFailure(ip, username);
      await recordAuditEvent(pool, {
        actorUserId: found.user.id,
        targetUserId: found.user.id,
        action: 'auth.login_failed',
        outcome: 'failure',
        details: { username, reason: 'wrong_password' },
        ipAddress: ip,
        userAgent,
      });
      void notifyAppRepeatedFailedLogins(pool, username).catch(() => undefined);
      res.status(401).json({ error: 'Invalid username or password.', code: 'INVALID_CREDENTIALS' });
      return;
    }

    if (!found.user.isActive) {
      rateLimiter.recordFailure(ip, username);
      await recordAuditEvent(pool, {
        actorUserId: found.user.id,
        targetUserId: found.user.id,
        action: 'auth.login_blocked_disabled',
        outcome: 'denied',
        details: { username },
        ipAddress: ip,
        userAgent,
      });
      res.status(403).json({
        error: 'This account is disabled. Contact the family administrator.',
        code: 'ACCOUNT_DISABLED',
      });
      return;
    }

    rateLimiter.recordSuccess(ip, username);
    const session = await createSession(pool, {
      userId: found.user.id,
      ttlHours: sessionTtlHours,
      ipAddress: ip,
      userAgent,
    });
    await markUserLoggedIn(pool, found.user.id);
    const clientHeader = req.headers['x-fams-client'];
    const isCapacitorClient =
      parsed.data.clientType === 'capacitor' ||
      (typeof clientHeader === 'string' && clientHeader.trim().toLowerCase() === 'capacitor');

    if (!isCapacitorClient) {
      setSessionCookie(res, cookieName, session.token, sessionTtlHours);
    }

    await recordAuditEvent(pool, {
      actorUserId: found.user.id,
      targetUserId: found.user.id,
      action: 'auth.login_success',
      outcome: 'success',
      details: {
        username,
        mustChangePassword: found.user.mustChangePassword,
        clientType: isCapacitorClient ? 'capacitor' : 'web',
      },
      ipAddress: ip,
      userAgent,
    });

    res.status(200).json({
      user: {
        ...found.user,
        lastLoginAt: new Date().toISOString(),
      },
      sessionExpiresAt: session.expiresAt.toISOString(),
      ...(isCapacitorClient ? { mobileToken: session.token } : {}),
    });
  }));

  router.get(
    '/me',
    (req, res, next) => void requireAuth(req, res, next, { allowPasswordChangeRequired: true }),
    (req, res) => {
      res.status(200).json({
        user: req.auth!.user,
        sessionExpiresAt: req.auth!.session.expiresAt,
      });
    },
  );

  router.post(
    '/logout',
    (req, res, next) => void requireAuth(req, res, next, { allowPasswordChangeRequired: true }),
    asyncHandler(async (req, res) => {
      const auth = req.auth!;
      await revokeSessionById(pool, auth.session.id);
      clearSessionCookie(res, cookieName);
      await recordAuditEvent(pool, {
        actorUserId: auth.user.id,
        targetUserId: auth.user.id,
        action: 'auth.logout',
        outcome: 'success',
        details: { username: auth.user.username },
        ipAddress: getClientIp(req),
        userAgent: getUserAgent(req),
      });
      res.status(200).json({ ok: true });
    }),
  );

  router.post(
    '/change-password',
    (req, res, next) => void requireAuth(req, res, next, { allowPasswordChangeRequired: true }),
    asyncHandler(async (req, res) => {
      const parsed = changePasswordSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: parsed.error.issues[0]?.message ?? 'Invalid password change request.',
          code: 'VALIDATION_ERROR',
        });
        return;
      }

      const auth = req.auth!;
      const ip = getClientIp(req);
      const userAgent = getUserAgent(req);

      if (parsed.data.currentPassword === parsed.data.newPassword) {
        res.status(400).json({
          error: 'New password must be different from your current password.',
          code: 'PASSWORD_UNCHANGED',
        });
        return;
      }

      const currentHash = await getUserPasswordHash(pool, auth.user.id);
      const valid = currentHash ? await verifyPassword(parsed.data.currentPassword, currentHash) : false;
      if (!valid) {
        await recordAuditEvent(pool, {
          actorUserId: auth.user.id,
          targetUserId: auth.user.id,
          action: 'auth.password_change_failed',
          outcome: 'failure',
          details: { reason: 'wrong_current_password' },
          ipAddress: ip,
          userAgent,
        });
        res.status(401).json({
          error: 'Current password is incorrect.',
          code: 'INVALID_CURRENT_PASSWORD',
        });
        return;
      }

      const updatedUser = await changeOwnPassword(
        pool,
        auth.user.id,
        parsed.data.newPassword,
        auth.session.id,
      );

      await recordAuditEvent(pool, {
        actorUserId: auth.user.id,
        targetUserId: auth.user.id,
        action: 'auth.password_changed',
        outcome: 'success',
        details: { wasForced: auth.user.mustChangePassword },
        ipAddress: ip,
        userAgent,
      });

      res.status(200).json({ user: updatedUser });
    }),
  );

  return router;
}
