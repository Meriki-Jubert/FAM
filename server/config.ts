import 'dotenv/config';
import path from 'node:path';

export interface AppConfig {
  nodeEnv: string;
  port: number;
  certsPath: string;
  storageDir: string;
  backupDir: string;
  staticDir: string;
  databaseUrl: string;
  sessionCookieName: string;
  sessionTtlHours: number;
  loginRateLimitWindowMs: number;
  loginRateLimitMaxAttempts: number;
  adminSeed: {
    username: string;
    password: string;
    displayName: string;
  };
  geminiApiKey: string | null;
  aiSecretKey: string | null;
}

function parsePositiveInt(raw: string | undefined, fallback: number, name: string): number {
  if (!raw || raw.trim() === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`Invalid integer value for ${name}: "${raw}"`);
  }
  return parsed;
}

export function buildDatabaseUrl(env: NodeJS.ProcessEnv): string {
  if (env.DATABASE_URL && env.DATABASE_URL.trim() !== '') {
    return env.DATABASE_URL.trim();
  }
  const user = env.POSTGRES_USER ?? 'fams_user';
  const password = env.POSTGRES_PASSWORD ?? '';
  const host = env.POSTGRES_HOST ?? 'database';
  const port = env.POSTGRES_PORT ?? '5432';
  const database = env.POSTGRES_DB ?? 'fams';
  if (!password) {
    throw new Error(
      'Database password is missing. Set POSTGRES_PASSWORD (or DATABASE_URL) in environment variables.',
    );
  }
  const encodedUser = encodeURIComponent(user);
  const encodedPassword = encodeURIComponent(password);
  const encodedDb = encodeURIComponent(database);
  return `postgresql://${encodedUser}:${encodedPassword}@${host}:${port}/${encodedDb}`;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const port = parsePositiveInt(env.APP_PORT ?? env.PORT, 8443, 'APP_PORT');
  const certsPath = path.resolve(env.CERTS_PATH || path.join(process.cwd(), 'certs'));
  const storageDir = path.resolve(env.STORAGE_DIR || path.join(process.cwd(), 'storage'));
  const backupDir = path.resolve(env.BACKUP_DIR_PATH || path.join(process.cwd(), 'backups'));
  const staticDir = path.resolve(env.STATIC_DIR || path.join(process.cwd(), 'dist'));
  const sessionTtlHours = parsePositiveInt(env.SESSION_TTL_HOURS, 168, 'SESSION_TTL_HOURS');
  const loginRateLimitWindowMinutes = parsePositiveInt(
    env.LOGIN_RATE_LIMIT_WINDOW_MINUTES,
    15,
    'LOGIN_RATE_LIMIT_WINDOW_MINUTES',
  );
  const loginRateLimitMaxAttempts = parsePositiveInt(
    env.LOGIN_RATE_LIMIT_MAX_ATTEMPTS,
    10,
    'LOGIN_RATE_LIMIT_MAX_ATTEMPTS',
  );

  return {
    nodeEnv: env.NODE_ENV ?? 'production',
    port,
    certsPath,
    storageDir,
    backupDir,
    staticDir,
    databaseUrl: buildDatabaseUrl(env),
    sessionCookieName: (env.SESSION_COOKIE_NAME || 'fams_session').trim(),
    sessionTtlHours,
    loginRateLimitWindowMs: loginRateLimitWindowMinutes * 60 * 1000,
    loginRateLimitMaxAttempts,
    adminSeed: {
      username: (env.ADMIN_USERNAME || 'admin').trim().toLowerCase(),
      password: env.ADMIN_PASSWORD ?? '',
      displayName: (env.ADMIN_DISPLAY_NAME || 'Family Administrator').trim(),
    },
    geminiApiKey: env.GEMINI_API_KEY?.trim() || null,
    aiSecretKey: env.AI_SECRET_KEY?.trim() || null,
  };
}
