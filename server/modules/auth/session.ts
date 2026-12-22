import crypto from 'node:crypto';
import type { Response } from 'express';
import type pg from 'pg';
import type { AuthContext, PublicUser, UserRole } from '../../types.js';

export function generateSessionToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function setSessionCookie(
  res: Response,
  cookieName: string,
  token: string,
  ttlHours: number,
): void {
  const maxAgeSeconds = Math.floor(ttlHours * 3600);
  const expires = new Date(Date.now() + maxAgeSeconds * 1000).toUTCString();
  res.append(
    'Set-Cookie',
    `${cookieName}=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSeconds}; Expires=${expires}`,
  );
}

export function clearSessionCookie(res: Response, cookieName: string): void {
  res.append(
    'Set-Cookie',
    `${cookieName}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT`,
  );
}

interface SessionLookupRow {
  session_id: string;
  session_expires_at: Date;
  user_id: string;
  username: string;
  display_name: string;
  role: UserRole;
  is_active: boolean;
  must_change_password: boolean;
  created_at: Date;
  updated_at: Date;
  last_login_at: Date | null;
}

function mapUser(row: SessionLookupRow): PublicUser {
  return {
    id: row.user_id,
    username: row.username,
    displayName: row.display_name,
    role: row.role,
    isActive: row.is_active,
    mustChangePassword: row.must_change_password,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    lastLoginAt: row.last_login_at ? row.last_login_at.toISOString() : null,
  };
}

export async function createSession(
  pool: pg.Pool,
  params: {
    userId: string;
    ttlHours: number;
    ipAddress: string | null;
    userAgent: string | null;
  },
): Promise<{ token: string; id: string; expiresAt: Date }> {
  const token = generateSessionToken();
  const tokenHash = hashSessionToken(token);
  const id = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + params.ttlHours * 3600 * 1000);

  await pool.query(
    `INSERT INTO sessions (id, token_hash, user_id, expires_at, ip_address, user_agent)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [id, tokenHash, params.userId, expiresAt, params.ipAddress, params.userAgent],
  );

  return { token, id, expiresAt };
}

export async function findActiveSession(
  pool: pg.Pool,
  rawToken: string,
): Promise<AuthContext | null> {
  if (!rawToken || rawToken.length < 20) return null;
  const tokenHash = hashSessionToken(rawToken);
  const result = await pool.query<SessionLookupRow>(
    `SELECT
       s.id AS session_id,
       s.expires_at AS session_expires_at,
       u.id AS user_id,
       u.username,
       u.display_name,
       u.role,
       u.is_active,
       u.must_change_password,
       u.created_at,
       u.updated_at,
       u.last_login_at
     FROM sessions s
     INNER JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1
       AND s.revoked_at IS NULL
       AND s.expires_at > NOW()
       AND u.is_active = TRUE
     LIMIT 1`,
    [tokenHash],
  );

  const row = result.rows[0];
  if (!row) return null;

  return {
    user: mapUser(row),
    session: {
      id: row.session_id,
      userId: row.user_id,
      expiresAt: row.session_expires_at.toISOString(),
    },
  };
}

export async function revokeSessionById(pool: pg.Pool, sessionId: string): Promise<void> {
  await pool.query(
    'UPDATE sessions SET revoked_at = NOW() WHERE id = $1 AND revoked_at IS NULL',
    [sessionId],
  );
}

export async function revokeAllUserSessions(
  pool: pg.Pool,
  userId: string,
  exceptSessionId?: string,
): Promise<number> {
  if (exceptSessionId) {
    const res = await pool.query(
      'UPDATE sessions SET revoked_at = NOW() WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL',
      [userId, exceptSessionId],
    );
    return res.rowCount ?? 0;
  }
  const res = await pool.query(
    'UPDATE sessions SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL',
    [userId],
  );
  return res.rowCount ?? 0;
}

export async function purgeExpiredSessions(pool: pg.Pool): Promise<number> {
  const res = await pool.query(
    "DELETE FROM sessions WHERE expires_at < NOW() - INTERVAL '1 day' OR revoked_at < NOW() - INTERVAL '1 day'",
  );
  return res.rowCount ?? 0;
}
