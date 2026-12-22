import crypto from 'node:crypto';
import type pg from 'pg';
import { hashPassword } from '../modules/auth/password.js';

export interface AdminSeedOptions {
  username: string;
  password: string;
  displayName: string;
}

export async function ensureInitialAdmin(
  pool: pg.Pool,
  seed: AdminSeedOptions,
): Promise<{ created: boolean; username: string }> {
  const existing = await pool.query<{ count: string }>(
    "SELECT COUNT(*)::text AS count FROM users WHERE role = 'admin'",
  );
  const adminCount = Number.parseInt(existing.rows[0]?.count ?? '0', 10);
  if (adminCount > 0) {
    return { created: false, username: seed.username };
  }

  const normalizedUsername = seed.username.trim().toLowerCase();
  if (!/^[a-z0-9._-]{3,64}$/.test(normalizedUsername)) {
    throw new Error(
      'Invalid ADMIN_USERNAME. Use 3-64 characters (letters, numbers, dots, underscores, hyphens).',
    );
  }
  if (!seed.password || seed.password.length < 8) {
    throw new Error(
      'ADMIN_PASSWORD is missing or shorter than 8 characters. Set a strong initial admin password in your environment variables.',
    );
  }

  const passwordHash = await hashPassword(seed.password);
  const id = crypto.randomUUID();
  const displayName = seed.displayName.trim() || 'Family Administrator';

  await pool.query(
    `INSERT INTO users (id, username, display_name, role, password_hash, is_active, must_change_password)
     VALUES ($1, $2, $3, 'admin', $4, TRUE, FALSE)
     ON CONFLICT (username) DO NOTHING`,
    [id, normalizedUsername, displayName, passwordHash],
  );

  await pool.query(
    `INSERT INTO audit_logs (id, actor_user_id, target_user_id, action, outcome, details)
     VALUES ($1, NULL, $2, 'system.seed_admin', 'success', $3::jsonb)`,
    [crypto.randomUUID(), id, JSON.stringify({ username: normalizedUsername })],
  );

  return { created: true, username: normalizedUsername };
}
