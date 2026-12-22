import crypto from 'node:crypto';
import type pg from 'pg';
import type { PublicUser, UserRole } from '../../types.js';
import { hashPassword } from '../auth/password.js';
import { revokeAllUserSessions } from '../auth/session.js';

interface UserRow {
  id: string;
  username: string;
  display_name: string;
  role: UserRole;
  is_active: boolean;
  must_change_password: boolean;
  created_at: Date;
  updated_at: Date;
  last_login_at: Date | null;
}

interface UserAuthRow extends UserRow {
  password_hash: string;
}

export interface ParentStudentLinkRecord {
  id: string;
  parentId: string;
  parentUsername: string;
  parentDisplayName: string;
  studentId: string;
  studentUsername: string;
  studentDisplayName: string;
  relationship: string;
  createdAt: string;
}

export interface StudentSummary {
  id: string;
  username: string;
  displayName: string;
  isActive: boolean;
  lastLoginAt: string | null;
  relationship?: string;
}

export function mapPublicUser(row: UserRow): PublicUser {
  return {
    id: row.id,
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

export async function findUserForLogin(
  pool: pg.Pool,
  username: string,
): Promise<{ user: PublicUser; passwordHash: string } | null> {
  const normalized = username.trim().toLowerCase();
  const res = await pool.query<UserAuthRow>(
    `SELECT id, username, display_name, role, password_hash, is_active,
            must_change_password, created_at, updated_at, last_login_at
     FROM users
     WHERE LOWER(username) = $1
     LIMIT 1`,
    [normalized],
  );
  const row = res.rows[0];
  if (!row) return null;
  return { user: mapPublicUser(row), passwordHash: row.password_hash };
}

export async function getUserPasswordHash(pool: pg.Pool, userId: string): Promise<string | null> {
  const res = await pool.query<{ password_hash: string }>(
    'SELECT password_hash FROM users WHERE id = $1 LIMIT 1',
    [userId],
  );
  return res.rows[0]?.password_hash ?? null;
}

export async function markUserLoggedIn(pool: pg.Pool, userId: string): Promise<void> {
  await pool.query('UPDATE users SET last_login_at = NOW(), updated_at = NOW() WHERE id = $1', [
    userId,
  ]);
}

export async function listUsers(
  pool: pg.Pool,
  filters?: { role?: UserRole; active?: boolean; search?: string },
): Promise<PublicUser[]> {
  const conditions: string[] = [];
  const values: unknown[] = [];

  if (filters?.role) {
    values.push(filters.role);
    conditions.push(`role = $${values.length}`);
  }
  if (typeof filters?.active === 'boolean') {
    values.push(filters.active);
    conditions.push(`is_active = $${values.length}`);
  }
  if (filters?.search && filters.search.trim() !== '') {
    values.push(`%${filters.search.trim().toLowerCase()}%`);
    const idx = values.length;
    conditions.push(`(LOWER(username) LIKE $${idx} OR LOWER(display_name) LIKE $${idx})`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const res = await pool.query<UserRow>(
    `SELECT id, username, display_name, role, is_active, must_change_password,
            created_at, updated_at, last_login_at
     FROM users
     ${whereClause}
     ORDER BY role ASC, display_name ASC, username ASC`,
    values,
  );
  return res.rows.map(mapPublicUser);
}

export async function getUserById(pool: pg.Pool, userId: string): Promise<PublicUser | null> {
  const res = await pool.query<UserRow>(
    `SELECT id, username, display_name, role, is_active, must_change_password,
            created_at, updated_at, last_login_at
     FROM users
     WHERE id = $1
     LIMIT 1`,
    [userId],
  );
  const row = res.rows[0];
  return row ? mapPublicUser(row) : null;
}

export async function createUser(
  pool: pg.Pool,
  input: {
    username: string;
    displayName: string;
    role: UserRole;
    password: string;
    mustChangePassword: boolean;
  },
): Promise<PublicUser> {
  const id = crypto.randomUUID();
  const normalizedUsername = input.username.trim().toLowerCase();
  const passwordHash = await hashPassword(input.password);

  const res = await pool.query<UserRow>(
    `INSERT INTO users (id, username, display_name, role, password_hash, is_active, must_change_password)
     VALUES ($1, $2, $3, $4, $5, TRUE, $6)
     RETURNING id, username, display_name, role, is_active, must_change_password,
               created_at, updated_at, last_login_at`,
    [id, normalizedUsername, input.displayName.trim(), input.role, passwordHash, input.mustChangePassword],
  );
  return mapPublicUser(res.rows[0]);
}

export async function setUserActiveStatus(
  pool: pg.Pool,
  userId: string,
  isActive: boolean,
): Promise<{ user: PublicUser; revokedSessions: number } | null> {
  const res = await pool.query<UserRow>(
    `UPDATE users
     SET is_active = $2, updated_at = NOW()
     WHERE id = $1
     RETURNING id, username, display_name, role, is_active, must_change_password,
               created_at, updated_at, last_login_at`,
    [userId, isActive],
  );
  const row = res.rows[0];
  if (!row) return null;

  let revokedSessions = 0;
  if (!isActive) {
    revokedSessions = await revokeAllUserSessions(pool, userId);
  }
  return { user: mapPublicUser(row), revokedSessions };
}

export async function resetUserPassword(
  pool: pg.Pool,
  userId: string,
  temporaryPassword: string,
): Promise<{ user: PublicUser; revokedSessions: number } | null> {
  const passwordHash = await hashPassword(temporaryPassword);
  const res = await pool.query<UserRow>(
    `UPDATE users
     SET password_hash = $2, must_change_password = TRUE, updated_at = NOW()
     WHERE id = $1
     RETURNING id, username, display_name, role, is_active, must_change_password,
               created_at, updated_at, last_login_at`,
    [userId, passwordHash],
  );
  const row = res.rows[0];
  if (!row) return null;
  const revokedSessions = await revokeAllUserSessions(pool, userId);
  return { user: mapPublicUser(row), revokedSessions };
}

export async function changeOwnPassword(
  pool: pg.Pool,
  userId: string,
  newPassword: string,
  keepSessionId: string,
): Promise<PublicUser | null> {
  const passwordHash = await hashPassword(newPassword);
  const res = await pool.query<UserRow>(
    `UPDATE users
     SET password_hash = $2, must_change_password = FALSE, updated_at = NOW()
     WHERE id = $1
     RETURNING id, username, display_name, role, is_active, must_change_password,
               created_at, updated_at, last_login_at`,
    [userId, passwordHash],
  );
  const row = res.rows[0];
  if (!row) return null;
  await revokeAllUserSessions(pool, userId, keepSessionId);
  return mapPublicUser(row);
}

export async function listParentStudentLinks(pool: pg.Pool): Promise<ParentStudentLinkRecord[]> {
  const res = await pool.query<{
    id: string;
    parent_id: string;
    parent_username: string;
    parent_display_name: string;
    student_id: string;
    student_username: string;
    student_display_name: string;
    relationship: string;
    created_at: Date;
  }>(
    `SELECT
       l.id,
       l.parent_id,
       p.username AS parent_username,
       p.display_name AS parent_display_name,
       l.student_id,
       s.username AS student_username,
       s.display_name AS student_display_name,
       l.relationship,
       l.created_at
     FROM parent_student_links l
     INNER JOIN users p ON p.id = l.parent_id
     INNER JOIN users s ON s.id = l.student_id
     ORDER BY p.display_name ASC, s.display_name ASC`,
  );
  return res.rows.map((row) => ({
    id: row.id,
    parentId: row.parent_id,
    parentUsername: row.parent_username,
    parentDisplayName: row.parent_display_name,
    studentId: row.student_id,
    studentUsername: row.student_username,
    studentDisplayName: row.student_display_name,
    relationship: row.relationship,
    createdAt: row.created_at.toISOString(),
  }));
}

export async function createParentStudentLink(
  pool: pg.Pool,
  parentId: string,
  studentId: string,
  relationship: string,
): Promise<ParentStudentLinkRecord> {
  const id = crypto.randomUUID();
  await pool.query(
    `INSERT INTO parent_student_links (id, parent_id, student_id, relationship)
     VALUES ($1, $2, $3, $4)`,
    [id, parentId, studentId, relationship.trim() || 'Parent'],
  );

  const res = await pool.query<{
    id: string;
    parent_id: string;
    parent_username: string;
    parent_display_name: string;
    student_id: string;
    student_username: string;
    student_display_name: string;
    relationship: string;
    created_at: Date;
  }>(
    `SELECT
       l.id,
       l.parent_id,
       p.username AS parent_username,
       p.display_name AS parent_display_name,
       l.student_id,
       s.username AS student_username,
       s.display_name AS student_display_name,
       l.relationship,
       l.created_at
     FROM parent_student_links l
     INNER JOIN users p ON p.id = l.parent_id
     INNER JOIN users s ON s.id = l.student_id
     WHERE l.id = $1`,
    [id],
  );
  const row = res.rows[0];
  return {
    id: row.id,
    parentId: row.parent_id,
    parentUsername: row.parent_username,
    parentDisplayName: row.parent_display_name,
    studentId: row.student_id,
    studentUsername: row.student_username,
    studentDisplayName: row.student_display_name,
    relationship: row.relationship,
    createdAt: row.created_at.toISOString(),
  };
}

export async function deleteParentStudentLink(
  pool: pg.Pool,
  linkId: string,
): Promise<{ parentId: string; studentId: string; relationship: string } | null> {
  const res = await pool.query<{ parent_id: string; student_id: string; relationship: string }>(
    'DELETE FROM parent_student_links WHERE id = $1 RETURNING parent_id, student_id, relationship',
    [linkId],
  );
  const row = res.rows[0];
  if (!row) return null;
  return {
    parentId: row.parent_id,
    studentId: row.student_id,
    relationship: row.relationship,
  };
}

export async function listStudentsForViewer(
  pool: pg.Pool,
  viewer: PublicUser,
): Promise<StudentSummary[]> {
  if (viewer.role === 'admin') {
    const res = await pool.query<{
      id: string;
      username: string;
      display_name: string;
      is_active: boolean;
      last_login_at: Date | null;
    }>(
      `SELECT id, username, display_name, is_active, last_login_at
       FROM users
       WHERE role = 'student'
       ORDER BY display_name ASC, username ASC`,
    );
    return res.rows.map((r) => ({
      id: r.id,
      username: r.username,
      displayName: r.display_name,
      isActive: r.is_active,
      lastLoginAt: r.last_login_at ? r.last_login_at.toISOString() : null,
    }));
  }

  if (viewer.role === 'parent') {
    const res = await pool.query<{
      id: string;
      username: string;
      display_name: string;
      is_active: boolean;
      last_login_at: Date | null;
      relationship: string;
    }>(
      `SELECT u.id, u.username, u.display_name, u.is_active, u.last_login_at, l.relationship
       FROM parent_student_links l
       INNER JOIN users u ON u.id = l.student_id
       WHERE l.parent_id = $1 AND u.role = 'student'
       ORDER BY u.display_name ASC, u.username ASC`,
      [viewer.id],
    );
    return res.rows.map((r) => ({
      id: r.id,
      username: r.username,
      displayName: r.display_name,
      isActive: r.is_active,
      lastLoginAt: r.last_login_at ? r.last_login_at.toISOString() : null,
      relationship: r.relationship,
    }));
  }

  return [
    {
      id: viewer.id,
      username: viewer.username,
      displayName: viewer.displayName,
      isActive: viewer.isActive,
      lastLoginAt: viewer.lastLoginAt,
    },
  ];
}

export async function canViewerAccessStudent(
  pool: pg.Pool,
  viewer: PublicUser,
  studentId: string,
): Promise<boolean> {
  if (viewer.role === 'admin') return true;
  if (viewer.role === 'student') return viewer.id === studentId;
  const res = await pool.query<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM parent_student_links WHERE parent_id = $1 AND student_id = $2
     ) AS exists`,
    [viewer.id, studentId],
  );
  return Boolean(res.rows[0]?.exists);
}

export async function listParentsForStudent(
  pool: pg.Pool,
  studentId: string,
): Promise<Array<{ id: string; username: string; displayName: string; relationship: string }>> {
  const res = await pool.query<{
    id: string;
    username: string;
    display_name: string;
    relationship: string;
  }>(
    `SELECT u.id, u.username, u.display_name, l.relationship
     FROM parent_student_links l
     INNER JOIN users u ON u.id = l.parent_id
     WHERE l.student_id = $1 AND u.role = 'parent'
     ORDER BY u.display_name ASC`,
    [studentId],
  );
  return res.rows.map((r) => ({
    id: r.id,
    username: r.username,
    displayName: r.display_name,
    relationship: r.relationship,
  }));
}

export async function getAdminOverviewStats(pool: pg.Pool): Promise<{
  totalUsers: number;
  activeUsers: number;
  disabledUsers: number;
  admins: number;
  parents: number;
  students: number;
  familyLinks: number;
  activeSessions: number;
}> {
  const [userStats, linkStats, sessionStats] = await Promise.all([
    pool.query<{
      total: string;
      active: string;
      disabled: string;
      admins: string;
      parents: string;
      students: string;
    }>(`
      SELECT
        COUNT(*)::text AS total,
        COUNT(*) FILTER (WHERE is_active)::text AS active,
        COUNT(*) FILTER (WHERE NOT is_active)::text AS disabled,
        COUNT(*) FILTER (WHERE role = 'admin')::text AS admins,
        COUNT(*) FILTER (WHERE role = 'parent')::text AS parents,
        COUNT(*) FILTER (WHERE role = 'student')::text AS students
      FROM users
    `),
    pool.query<{ total: string }>('SELECT COUNT(*)::text AS total FROM parent_student_links'),
    pool.query<{ total: string }>(
      'SELECT COUNT(*)::text AS total FROM sessions WHERE revoked_at IS NULL AND expires_at > NOW()',
    ),
  ]);

  const u = userStats.rows[0];
  return {
    totalUsers: Number.parseInt(u?.total ?? '0', 10),
    activeUsers: Number.parseInt(u?.active ?? '0', 10),
    disabledUsers: Number.parseInt(u?.disabled ?? '0', 10),
    admins: Number.parseInt(u?.admins ?? '0', 10),
    parents: Number.parseInt(u?.parents ?? '0', 10),
    students: Number.parseInt(u?.students ?? '0', 10),
    familyLinks: Number.parseInt(linkStats.rows[0]?.total ?? '0', 10),
    activeSessions: Number.parseInt(sessionStats.rows[0]?.total ?? '0', 10),
  };
}
