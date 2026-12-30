import fs from 'node:fs';
import path from 'node:path';
import cookieParser from 'cookie-parser';
import express, { type NextFunction, type Request, type Response } from 'express';
import type pg from 'pg';
import { capacitorCors, createAuthMiddleware, requireSameOrigin } from './middleware/auth.js';
import { LoginRateLimiter } from './modules/auth/rateLimit.js';
import { createAcademicsRouter } from './routes/academics.routes.js';
import { createAdminRouter } from './routes/admin.routes.js';
import { createAiRouter } from './routes/ai.routes.js';
import { createAppNotificationsRouter } from './routes/appNotifications.routes.js';
import { createAuthRouter } from './routes/auth.routes.js';
import { createDashboardRouter } from './routes/dashboard.routes.js';
import { createFocusRouter } from './routes/focus.routes.js';
import { createGpaRouter } from './routes/gpa.routes.js';
import { createHealthRouter } from './routes/health.routes.js';
import { createLeagueRouter } from './routes/league.routes.js';
import { createNotificationsRouter } from './routes/notifications.routes.js';
import { createPlannerRouter } from './routes/planner.routes.js';
import { createQuizRouter } from './routes/quiz.routes.js';
import { createReleasesRouter } from './routes/releases.routes.js';
import { createResultsRouter } from './routes/results.routes.js';
import { createStudentsRouter } from './routes/students.routes.js';
import { createToolsRouter } from './routes/tools.routes.js';
import { createToolSandboxRouter } from './routes/toolSandbox.routes.js';
import { createWrappedRouter } from './routes/wrapped.routes.js';
import { createLiveEventsRouter } from './modules/realtime/liveEvents.js';
import type { StorageHandle } from './modules/results/storage.js';

export interface CreateAppOptions {
  pool: pg.Pool;
  storage: StorageHandle;
  staticDir: string;
  sessionCookieName: string;
  sessionTtlHours: number;
  loginRateLimitWindowMs: number;
  loginRateLimitMaxAttempts: number;
  geminiApiKey?: string | null;
  aiSecretKey?: string | null;
  backupDir?: string;
  toolSigningSecret?: Buffer;
  toolSignedUrlTtlSeconds?: number;
}

export function createApp(options: CreateAppOptions): express.Express {
  const app = express();
  app.disable('x-powered-by');

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    // Sandboxed tools set their own strict CSP + SAMEORIGIN frame policy and no-referrer
    if (req.path.startsWith('/sandbox/t/')) {
      next();
      return;
    }
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; manifest-src 'self'; worker-src 'self'; frame-src 'self'; object-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
    );
    next();
  });

  // Strict origin-allowlisted CORS strictly for native Capacitor Android shells (never wildcard)
  app.use(capacitorCors);

  // Allow up to 600kb strictly on per-student tool storage saves; keep all other routes at 64kb
  app.use('/api/tools/:id/storage', express.json({ limit: '600kb' }));
  app.use(express.json({ limit: '64kb' }));
  app.use(cookieParser());

  // Health endpoint is accessible over LAN for container checks
  app.use(createHealthRouter(options.pool));

  // Protect cookie-authenticated state-changing requests against cross-origin forgery
  app.use('/api', requireSameOrigin);

  const requireAuth = createAuthMiddleware(options.pool, options.sessionCookieName);
  const rateLimiter = new LoginRateLimiter(
    options.loginRateLimitWindowMs,
    options.loginRateLimitMaxAttempts,
  );

  app.use(
    '/api/auth',
    createAuthRouter({
      pool: options.pool,
      cookieName: options.sessionCookieName,
      sessionTtlHours: options.sessionTtlHours,
      rateLimiter,
      requireAuth,
    }),
  );
  const backupDir = options.backupDir ?? path.join(process.cwd(), 'backups');

  const aiEnv = {
    geminiApiKey: options.geminiApiKey,
    aiSecretKey: options.aiSecretKey,
  };
  app.use('/api/app/releases', createReleasesRouter(options.pool, options.storage.baseDir, requireAuth));
  app.use('/api/app/notifications', createAppNotificationsRouter(options.pool, requireAuth, aiEnv));
  app.use('/api/live', createLiveEventsRouter(requireAuth));
  app.use('/api/dashboard', createDashboardRouter(options.pool, requireAuth, { backupDir }));
  app.use('/api/students', createStudentsRouter(options.pool, requireAuth));
  app.use(
    '/api/results',
    createResultsRouter(options.pool, options.storage, requireAuth, aiEnv),
  );
  app.use('/api/gpa', createGpaRouter(options.pool, requireAuth, options.storage));
  app.use('/api/focus', createFocusRouter(options.pool, requireAuth));
  app.use('/api/planner', createPlannerRouter(options.pool, requireAuth, aiEnv));
  app.use('/api/academics', createAcademicsRouter(options.pool, requireAuth, aiEnv));
  app.use('/api/league', createLeagueRouter(options.pool, requireAuth));
  app.use('/api/wrapped', createWrappedRouter(options.pool, requireAuth));
  app.use('/api/ai', createAiRouter(options.pool, options.storage, requireAuth, aiEnv));
  app.use('/api/quiz', createQuizRouter(options.pool, requireAuth, aiEnv));
  // Cookie-less signed-URL server for hostile sandboxed tools (outside /api, no cookies)
  app.use(
    '/sandbox/t',
    createToolSandboxRouter(options.pool, options.storage, {
      signingSecret: options.toolSigningSecret,
    }),
  );

  app.use('/api/notifications', createNotificationsRouter(options.pool, requireAuth));
  app.use(
    '/api/tools',
    createToolsRouter(options.pool, options.storage, requireAuth, {
      signingSecret: options.toolSigningSecret,
      signedUrlTtlSeconds: options.toolSignedUrlTtlSeconds,
    }),
  );
  app.use(
    '/api/admin',
    createAdminRouter(options.pool, requireAuth, { backupDir, storage: options.storage, aiEnv }),
  );

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API route not found.', code: 'NOT_FOUND' });
  });

  // Serve built React app and PWA assets locally (zero CDN)
  if (fs.existsSync(options.staticDir)) {
    app.use(
      express.static(options.staticDir, {
        index: false,
        setHeaders(res, filePath) {
          if (filePath.endsWith('sw.js') || filePath.endsWith('manifest.webmanifest')) {
            res.setHeader('Cache-Control', 'no-cache');
          } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          }
        },
      }),
    );

    const indexHtml = path.join(options.staticDir, 'index.html');
    app.get('*', (_req, res) => {
      if (fs.existsSync(indexHtml)) {
        res.setHeader('Cache-Control', 'no-cache');
        res.sendFile(indexHtml);
      } else {
        res.status(503).send('Frontend build not found. Run npm run build.');
      }
    });
  }

  // Centralized error handler without leaking stack traces
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof SyntaxError && 'body' in err) {
      res.status(400).json({ error: 'Malformed JSON request body.', code: 'INVALID_JSON' });
      return;
    }
    console.error('Unhandled server error:', err instanceof Error ? err.message : String(err));
    res.status(500).json({ error: 'An internal server error occurred.', code: 'INTERNAL_ERROR' });
  });

  return app;
}
