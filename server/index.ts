import https from 'node:https';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { runMigrations } from './db/migrate.js';
import { createPool, waitForDatabase } from './db/pool.js';
import { ensureInitialAdmin } from './db/seed.js';
import { purgeExpiredSessions } from './modules/auth/session.js';
import { reconcileRunningSessions } from './modules/focus/focus.service.js';
import { finalizePastWeeklyChampions } from './modules/league/league.service.js';
import { sweepAppNotifications } from './modules/notifications/appNotifications.service.js';
import { sweepCompletedWeeklyTargetNotifications } from './modules/notifications/notifications.service.js';
import { createStorageHandle, ensureStorageWritable } from './modules/results/storage.js';
import { syncAllP12RecordsOnce } from './modules/results/results.service.js';
import { loadTlsCredentials } from './tls.js';

async function main(): Promise<void> {
  const config = loadConfig();

  // Fail fast immediately if TLS certificates are missing or invalid. Never fall back to HTTP.
  const tls = loadTlsCredentials(config.certsPath);

  // Confirm fams_storage volume is writable by the running container user (node).
  const storage = createStorageHandle(config.storageDir);
  ensureStorageWritable(storage);

  const pool = createPool(config.databaseUrl);
  await waitForDatabase(pool);

  const applied = await runMigrations(pool);
  if (applied.length > 0) {
    console.log(`Applied database migrations: ${applied.join(', ')}`);
  }

  const seedResult = await ensureInitialAdmin(pool, config.adminSeed);
  if (seedResult.created) {
    console.log(`Created initial administrator account: ${seedResult.username}`);
  }

  await syncAllP12RecordsOnce(pool).catch((err) => {
    console.error('One-time P12 backfill error:', err instanceof Error ? err.message : String(err));
  });

  await purgeExpiredSessions(pool);
  const cleanupTimer = setInterval(() => {
    purgeExpiredSessions(pool).catch((err) => {
      console.error('Session cleanup error:', err instanceof Error ? err.message : String(err));
    });
  }, 60 * 60 * 1000);
  cleanupTimer.unref();

  await reconcileRunningSessions(pool).catch((err) => {
    console.error('Initial focus timer sweep error:', err instanceof Error ? err.message : String(err));
  });
  const focusSweepTimer = setInterval(() => {
    reconcileRunningSessions(pool).catch((err) => {
      console.error('Focus timer sweep error:', err instanceof Error ? err.message : String(err));
    });
  }, 60 * 1000);
  focusSweepTimer.unref();

  await finalizePastWeeklyChampions(pool).catch((err) => {
    console.error('Initial league champion sweep error:', err instanceof Error ? err.message : String(err));
  });
  await sweepCompletedWeeklyTargetNotifications(pool).catch((err) => {
    console.error('Initial weekly target notification sweep error:', err instanceof Error ? err.message : String(err));
  });
  const leagueSweepTimer = setInterval(() => {
    finalizePastWeeklyChampions(pool).catch((err) => {
      console.error('League champion sweep error:', err instanceof Error ? err.message : String(err));
    });
    sweepCompletedWeeklyTargetNotifications(pool).catch((err) => {
      console.error('Weekly target notification sweep error:', err instanceof Error ? err.message : String(err));
    });
  }, 60 * 60 * 1000);
  leagueSweepTimer.unref();

  await sweepAppNotifications(pool, {
    backupDir: config.backupDir,
    storageDir: config.storageDir,
  }).catch((err) => {
    console.error('Initial app notification sweep error:', err instanceof Error ? err.message : String(err));
  });
  const appNotifSweepTimer = setInterval(() => {
    sweepAppNotifications(pool, {
      backupDir: config.backupDir,
      storageDir: config.storageDir,
    }).catch((err) => {
      console.error('App notification sweep error:', err instanceof Error ? err.message : String(err));
    });
  }, 15 * 60 * 1000);
  appNotifSweepTimer.unref();

  const app = createApp({
    pool,
    storage,
    staticDir: config.staticDir,
    sessionCookieName: config.sessionCookieName,
    sessionTtlHours: config.sessionTtlHours,
    loginRateLimitWindowMs: config.loginRateLimitWindowMs,
    loginRateLimitMaxAttempts: config.loginRateLimitMaxAttempts,
    geminiApiKey: config.geminiApiKey,
    aiSecretKey: config.aiSecretKey,
    backupDir: config.backupDir,
  });

  const server = https.createServer(
    {
      cert: tls.cert,
      key: tls.key,
      minVersion: 'TLSv1.2',
    },
    app,
  );

  server.listen(config.port, '0.0.0.0', () => {
    console.log(`FAMS HTTPS server listening on https://0.0.0.0:${config.port}`);
  });

  const shutdown = (signal: string) => {
    console.log(`Received ${signal}, shutting down FAMS gracefully...`);
    clearInterval(cleanupTimer);
    clearInterval(focusSweepTimer);
    clearInterval(leagueSweepTimer);
    clearInterval(appNotifSweepTimer);
    server.close(() => {
      pool
        .end()
        .then(() => process.exit(0))
        .catch(() => process.exit(1));
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('FAMS startup aborted:');
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
