import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import pg from 'pg';
import { createApp } from '../server/app.js';
import { runMigrations } from '../server/db/migrate.js';
import { ensureInitialAdmin } from '../server/db/seed.js';

const testDatabaseUrl = process.env.TEST_DATABASE_URL || '';

if (!testDatabaseUrl) {
  describe('PostgreSQL auth and RBAC integration tests', { skip: 'Set TEST_DATABASE_URL to run PostgreSQL integration tests.' }, () => {
    it('requires a running PostgreSQL instance', () => {
      assert.ok(true);
    });
  });
} else {
  describe('PostgreSQL auth and RBAC integration tests', () => {
    let pool: pg.Pool;
    let server: http.Server;
    let baseUrl: string;

    const COOKIE_NAME = 'fams_test_session';

    async function api(
      path: string,
      options: {
        method?: string;
        cookie?: string;
        body?: Record<string, unknown>;
      } = {},
    ) {
      const headers: Record<string, string> = {};
      if (options.cookie) headers.cookie = options.cookie;
      if (options.body) headers['content-type'] = 'application/json';

      const res = await fetch(`${baseUrl}${path}`, {
        method: options.method ?? 'GET',
        headers,
        body: options.body ? JSON.stringify(options.body) : undefined,
      });

      const text = await res.text();
      let json: Record<string, unknown> = {};
      try {
        json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
      } catch {
        json = {};
      }
      const setCookie = res.headers.get('set-cookie') ?? '';
      return { status: res.status, json, setCookie, headers: res.headers };
    }

    function extractCookiePair(setCookie: string): string {
      return setCookie.split(';')[0] ?? '';
    }

    before(async () => {
      pool = new pg.Pool({ connectionString: testDatabaseUrl });
      await pool.query('DROP TABLE IF EXISTS audit_logs, sessions, parent_student_links, users, schema_migrations CASCADE');
      await runMigrations(pool);
      await ensureInitialAdmin(pool, {
        username: 'admin',
        password: 'AdminPassword123!',
        displayName: 'Test Admin',
      });

      const app = createApp({
        pool,
        staticDir: '/nonexistent-static-dir',
        sessionCookieName: COOKIE_NAME,
        sessionTtlHours: 24,
        loginRateLimitWindowMs: 60_000,
        loginRateLimitMaxAttempts: 5,
      });

      await new Promise<void>((resolve) => {
        server = http.createServer(app);
        server.listen(0, '127.0.0.1', () => {
          const addr = server.address() as AddressInfo;
          baseUrl = `http://127.0.0.1:${addr.port}`;
          resolve();
        });
      });
    });

    after(async () => {
      if (server) {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
      if (pool) {
        await pool.end();
      }
    });

    it('reports healthy database connectivity on /health', async () => {
      const res = await api('/health');
      assert.equal(res.status, 200);
      assert.equal(res.json.status, 'ok');
      assert.equal(res.json.database, 'connected');
    });

    it('enforces login cookies, admin RBAC, forced password change, linking, and deactivation', async () => {
      // Unauthenticated requests are rejected
      const unauth = await api('/api/dashboard');
      assert.equal(unauth.status, 401);

      // Admin login succeeds with Secure, HttpOnly, SameSite cookie
      const adminLogin = await api('/api/auth/login', {
        method: 'POST',
        body: { username: 'admin', password: 'AdminPassword123!' },
      });
      assert.equal(adminLogin.status, 200);
      assert.match(adminLogin.setCookie, /HttpOnly/i);
      assert.match(adminLogin.setCookie, /Secure/i);
      assert.match(adminLogin.setCookie, /SameSite=Lax/i);
      const adminCookie = extractCookiePair(adminLogin.setCookie);
      const adminUser = adminLogin.json.user as { id: string };

      // Admin cannot disable self
      const selfDisable = await api(`/api/admin/users/${adminUser.id}/status`, {
        method: 'PATCH',
        cookie: adminCookie,
        body: { isActive: false },
      });
      assert.equal(selfDisable.status, 400);

      // Admin creates parent1, studentA (no force change), studentB (force change)
      const parent1Res = await api('/api/admin/users', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          username: 'parent1',
          displayName: 'Parent One',
          role: 'parent',
          password: 'ParentPassword1!',
          mustChangePassword: false,
        },
      });
      assert.equal(parent1Res.status, 201);
      const parent1Id = (parent1Res.json.user as { id: string }).id;

      const studentARes = await api('/api/admin/users', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          username: 'studenta',
          displayName: 'Student A',
          role: 'student',
          password: 'StudentAPassword1!',
          mustChangePassword: false,
        },
      });
      assert.equal(studentARes.status, 201);
      const studentAId = (studentARes.json.user as { id: string }).id;

      const studentBRes = await api('/api/admin/users', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          username: 'studentb',
          displayName: 'Student B',
          role: 'student',
          password: 'TempPasswordB1!',
          mustChangePassword: true,
        },
      });
      assert.equal(studentBRes.status, 201);
      const studentBId = (studentBRes.json.user as { id: string }).id;

      // Link parent1 ONLY to studentA
      const linkRes = await api('/api/admin/links', {
        method: 'POST',
        cookie: adminCookie,
        body: { parentId: parent1Id, studentId: studentAId, relationship: 'Mother' },
      });
      assert.equal(linkRes.status, 201);
      const linkId = (linkRes.json.link as { id: string }).id;

      // Parent1 logs in: sees only studentA, denied studentB and admin routes
      const parentLogin = await api('/api/auth/login', {
        method: 'POST',
        body: { username: 'parent1', password: 'ParentPassword1!' },
      });
      const parentCookie = extractCookiePair(parentLogin.setCookie);

      const parentStudents = await api('/api/students', { cookie: parentCookie });
      assert.equal(parentStudents.status, 200);
      const listedIds = (parentStudents.json.students as Array<{ id: string }>).map((s) => s.id);
      assert.deepEqual(listedIds, [studentAId]);

      assert.equal((await api(`/api/students/${studentAId}`, { cookie: parentCookie })).status, 200);
      assert.equal((await api(`/api/students/${studentBId}`, { cookie: parentCookie })).status, 403);
      assert.equal((await api('/api/admin/users', { cookie: parentCookie })).status, 403);

      // StudentA logs in: sees only self, denied studentB and admin routes
      const studentALogin = await api('/api/auth/login', {
        method: 'POST',
        body: { username: 'studenta', password: 'StudentAPassword1!' },
      });
      const studentACookie = extractCookiePair(studentALogin.setCookie);
      assert.equal((await api(`/api/students/${studentAId}`, { cookie: studentACookie })).status, 200);
      assert.equal((await api(`/api/students/${studentBId}`, { cookie: studentACookie })).status, 403);
      assert.equal((await api('/api/admin/audit-logs', { cookie: studentACookie })).status, 403);

      // StudentB logs in with temporary password -> blocked until changed
      const studentBLogin = await api('/api/auth/login', {
        method: 'POST',
        body: { username: 'studentb', password: 'TempPasswordB1!' },
      });
      assert.equal(studentBLogin.status, 200);
      assert.equal((studentBLogin.json.user as { mustChangePassword: boolean }).mustChangePassword, true);
      const studentBCookie = extractCookiePair(studentBLogin.setCookie);

      const blockedDash = await api('/api/dashboard', { cookie: studentBCookie });
      assert.equal(blockedDash.status, 403);
      assert.equal(blockedDash.json.code, 'PASSWORD_CHANGE_REQUIRED');

      const changePass = await api('/api/auth/change-password', {
        method: 'POST',
        cookie: studentBCookie,
        body: { currentPassword: 'TempPasswordB1!', newPassword: 'NewStrongPasswordB2!' },
      });
      assert.equal(changePass.status, 200);
      assert.equal((await api('/api/dashboard', { cookie: studentBCookie })).status, 200);

      // Admin resets studentA password -> forces change & invalidates old session
      const resetRes = await api(`/api/admin/users/${studentAId}/reset-password`, {
        method: 'POST',
        cookie: adminCookie,
        body: { temporaryPassword: 'ResetTempPasswordA9!' },
      });
      assert.equal(resetRes.status, 200);
      assert.equal((await api('/api/auth/me', { cookie: studentACookie })).status, 401);

      // Admin unlinks parent1 -> studentA -> parent1 immediately loses access
      assert.equal((await api(`/api/admin/links/${linkId}`, { method: 'DELETE', cookie: adminCookie })).status, 200);
      assert.equal((await api(`/api/students/${studentAId}`, { cookie: parentCookie })).status, 403);

      // Admin disables parent1 -> active session revoked & login denied
      const disableRes = await api(`/api/admin/users/${parent1Id}/status`, {
        method: 'PATCH',
        cookie: adminCookie,
        body: { isActive: false },
      });
      assert.equal(disableRes.status, 200);
      assert.equal((await api('/api/auth/me', { cookie: parentCookie })).status, 401);
      const blockedLogin = await api('/api/auth/login', {
        method: 'POST',
        body: { username: 'parent1', password: 'ParentPassword1!' },
      });
      assert.equal(blockedLogin.status, 403);

      // Audit logs captured actions
      const auditRes = await api('/api/admin/audit-logs?limit=50', { cookie: adminCookie });
      assert.equal(auditRes.status, 200);
      const actions = (auditRes.json.items as Array<{ action: string }>).map((i) => i.action);
      assert.ok(actions.includes('auth.login_success'));
      assert.ok(actions.includes('authz.denied'));
      assert.ok(actions.includes('admin.password_reset'));
      assert.ok(actions.includes('admin.user_disabled'));
      assert.ok(actions.includes('admin.link_created'));
      assert.ok(actions.includes('admin.link_removed'));
    });

    it('rate limits repeated failed login attempts', async () => {
      for (let i = 0; i < 5; i += 1) {
        const res = await api('/api/auth/login', {
          method: 'POST',
          body: { username: 'nobody', password: 'WrongPassword!' },
        });
        assert.equal(res.status, 401);
      }
      const limited = await api('/api/auth/login', {
        method: 'POST',
        body: { username: 'nobody', password: 'WrongPassword!' },
      });
      assert.equal(limited.status, 429);
      assert.ok(limited.headers.get('retry-after'));
    });
  });
}
