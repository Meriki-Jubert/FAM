import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import zlib from 'node:zlib';
import pg from 'pg';
import { createApp } from '../server/app.js';
import { runMigrations } from '../server/db/migrate.js';
import { ensureInitialAdmin } from '../server/db/seed.js';
import { createStorageHandle, type StorageHandle } from '../server/modules/results/storage.js';
import { crc32 } from '../server/modules/tools/toolArchive.js';

const testDatabaseUrl = process.env.TEST_DATABASE_URL || '';

function makeMinimalValidPdf(tag: string): Buffer {
  return Buffer.from(
    [
      '%PDF-1.4',
      '1 0 obj',
      '<< /Type /Catalog /Pages 2 0 R >>',
      'endobj',
      '2 0 obj',
      `<< /Type /Pages /Count 0 /Kids [] /Comment (${tag}) >>`,
      'endobj',
      'trailer',
      '<< /Root 1 0 R >>',
      '%%EOF',
      '',
    ].join('\n'),
    'latin1',
  );
}

if (!testDatabaseUrl) {
  describe('PostgreSQL auth, RBAC, and Phase 2 results integration tests', { skip: 'Set TEST_DATABASE_URL to run PostgreSQL integration tests.' }, () => {
    it('requires a running PostgreSQL instance', () => {
      assert.ok(true);
    });
  });
} else {
  describe('PostgreSQL auth, RBAC, and Phase 2 results integration tests', () => {
    let pool: pg.Pool;
    let server: http.Server;
    let baseUrl: string;
    let storageDir: string;
    let storage: StorageHandle;

    const COOKIE_NAME = 'fams_test_session';

    async function api(
      routePath: string,
      options: {
        method?: string;
        cookie?: string;
        body?: Record<string, unknown>;
        formData?: FormData;
      } = {},
    ) {
      const headers: Record<string, string> = {};
      if (options.cookie) headers.cookie = options.cookie;
      let body: BodyInit | undefined;
      if (options.formData) {
        body = options.formData;
      } else if (options.body) {
        headers['content-type'] = 'application/json';
        body = JSON.stringify(options.body);
      }

      const res = await fetch(`${baseUrl}${routePath}`, {
        method: options.method ?? 'GET',
        headers,
        body,
      });

      const contentType = res.headers.get('content-type') ?? '';
      let json: Record<string, unknown> = {};
      let rawBuffer: Buffer | null = null;
      if (contentType.includes('application/pdf')) {
        rawBuffer = Buffer.from(await res.arrayBuffer());
      } else {
        const text = await res.text();
        try {
          json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
        } catch {
          json = {};
        }
      }
      const setCookie = res.headers.get('set-cookie') ?? '';
      return { status: res.status, json, rawBuffer, setCookie, headers: res.headers };
    }

    function extractCookiePair(setCookie: string): string {
      return setCookie.split(';')[0] ?? '';
    }

    before(async () => {
      storageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fams-int-storage-'));
      storage = createStorageHandle(storageDir);

      pool = new pg.Pool({ connectionString: testDatabaseUrl });
      await pool.query(
        'DROP TABLE IF EXISTS quiz_weak_topics, quiz_answers, quiz_sessions, ai_result_cache, ai_messages, ai_conversations, ai_study_notes, ai_usage_daily, ai_user_preferences, ai_settings, ai_providers, semester_wrapped_periods, planner_item_events, planner_plan_items, planner_day_plans, planner_deadlines, planner_checkins, planner_settings, tool_student_storage, tool_versions, tools, notifications, result_comments, league_weekly_champions, league_family_goal, focus_session_segments, focus_excluded_courses, focus_sessions, focus_goals, focus_courses, resit_statuses, app_settings, result_grades, result_documents, academic_results, student_grading_scales, grading_scales, audit_logs, sessions, parent_student_links, users, schema_migrations CASCADE',
      );
      await runMigrations(pool);
      await ensureInitialAdmin(pool, {
        username: 'admin',
        password: 'AdminPassword123!',
        displayName: 'Test Admin',
      });

      const app = createApp({
        pool,
        storage,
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
      if (storageDir) {
        fs.rmSync(storageDir, { recursive: true, force: true });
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

    it('enforces Phase 2 PDF validation, duplicates, grading scales, verification, retention, and RBAC', async () => {
      const adminLogin = await api('/api/auth/login', {
        method: 'POST',
        body: { username: 'admin', password: 'AdminPassword123!' },
      });
      const adminCookie = extractCookiePair(adminLogin.setCookie);

      const createUser = async (username: string, role: 'parent' | 'student', password: string) => {
        const res = await api('/api/admin/users', {
          method: 'POST',
          cookie: adminCookie,
          body: { username, displayName: username, role, password, mustChangePassword: false },
        });
        assert.equal(res.status, 201);
        return (res.json.user as { id: string }).id;
      };

      const p2StudentId = await createUser('p2student', 'student', 'P2StudentPass1!');
      const p2OtherStudentId = await createUser('p2other', 'student', 'P2OtherPass1!');
      const p2ParentId = await createUser('p2parent', 'parent', 'P2ParentPass1!');

      // Link p2parent ONLY to p2student
      assert.equal(
        (
          await api('/api/admin/links', {
            method: 'POST',
            cookie: adminCookie,
            body: { parentId: p2ParentId, studentId: p2StudentId, relationship: 'Father' },
          })
        ).status,
        201,
      );

      // Admin assigns Scale /20 to p2student
      const scalesRes = await api('/api/admin/grading-scales', { cookie: adminCookie });
      assert.equal(scalesRes.status, 200);
      const scale20 = (scalesRes.json.scales as Array<{ id: string; maxScore: number | null }>).find(
        (s) => s.maxScore === 20,
      );
      assert.ok(scale20, 'Expected seeded /20 grading scale');

      assert.equal(
        (
          await api(`/api/admin/students/${p2StudentId}/grading-scale`, {
            method: 'PUT',
            cookie: adminCookie,
            body: { gradingScaleId: scale20.id },
          })
        ).status,
        200,
      );

      const studentCookie = extractCookiePair(
        (
          await api('/api/auth/login', {
            method: 'POST',
            body: { username: 'p2student', password: 'P2StudentPass1!' },
          })
        ).setCookie,
      );
      const otherCookie = extractCookiePair(
        (
          await api('/api/auth/login', {
            method: 'POST',
            body: { username: 'p2other', password: 'P2OtherPass1!' },
          })
        ).setCookie,
      );
      const parentCookie = extractCookiePair(
        (
          await api('/api/auth/login', {
            method: 'POST',
            body: { username: 'p2parent', password: 'P2ParentPass1!' },
          })
        ).setCookie,
      );

      // Non-students cannot upload results
      const parentUpload = new FormData();
      parentUpload.append('institution', 'Test College');
      parentUpload.append('academicYear', '2025-2026');
      parentUpload.append('semester', 'Semester 1');
      parentUpload.append('pdf', new Blob([makeMinimalValidPdf('P')], { type: 'application/pdf' }), 'p.pdf');
      assert.equal(
        (await api('/api/results', { method: 'POST', cookie: parentCookie, formData: parentUpload })).status,
        403,
      );

      // Rejects fake PDF containing HTML
      const fakePdfForm = new FormData();
      fakePdfForm.append('institution', 'Test College');
      fakePdfForm.append('academicYear', '2025-2026');
      fakePdfForm.append('semester', 'Semester 1');
      fakePdfForm.append(
        'pdf',
        new Blob(['<html>not a real pdf</html>'], { type: 'application/pdf' }),
        'fake.pdf',
      );
      assert.equal(
        (await api('/api/results', { method: 'POST', cookie: studentCookie, formData: fakePdfForm })).status,
        400,
      );

      // Valid PDF upload succeeds
      const pdfV1 = makeMinimalValidPdf('Version 1');
      const uploadForm = new FormData();
      uploadForm.append('institution', 'National Polytechnic');
      uploadForm.append('academicYear', '2025-2026');
      uploadForm.append('semester', 'Semester 1');
      uploadForm.append('pdf', new Blob([pdfV1], { type: 'application/pdf' }), 'sem1.pdf');

      const uploadRes = await api('/api/results', {
        method: 'POST',
        cookie: studentCookie,
        formData: uploadForm,
      });
      assert.equal(uploadRes.status, 201);
      const createdResult = uploadRes.json.result as {
        id: string;
        status: string;
        documents: Array<{ id: string; versionNumber: number }>;
      };
      assert.equal(createdResult.status, 'unverified');
      const resultId = createdResult.id;
      const docV1Id = createdResult.documents[0].id;

      // Duplicate SHA-256 upload by same student is blocked with 409
      const dupForm = new FormData();
      dupForm.append('institution', 'National Polytechnic');
      dupForm.append('academicYear', '2025-2026');
      dupForm.append('semester', 'Semester 1');
      dupForm.append('pdf', new Blob([pdfV1], { type: 'application/pdf' }), 'copy.pdf');
      assert.equal(
        (await api('/api/results', { method: 'POST', cookie: studentCookie, formData: dupForm })).status,
        409,
      );

      // Unauthenticated and unlinked PDF access blocked
      assert.equal((await api(`/api/results/${resultId}/pdf`)).status, 401);
      assert.equal((await api(`/api/results/${resultId}`, { cookie: otherCookie })).status, 403);
      assert.equal((await api(`/api/results/${resultId}/pdf`, { cookie: otherCookie })).status, 403);

      // Grading scale rejects out-of-range mark (25 > 20)
      assert.equal(
        (
          await api(`/api/results/${resultId}/grades`, {
            method: 'POST',
            cookie: studentCookie,
            body: {
              courseCode: 'MTH101',
              courseName: 'Calculus I',
              creditValue: 4,
              mark: 25,
              grade: '25/20',
            },
          })
        ).status,
        400,
      );

      // Add valid grade
      const addGradeRes = await api(`/api/results/${resultId}/grades`, {
        method: 'POST',
        cookie: studentCookie,
        body: {
          courseCode: 'MTH101',
          courseName: 'Calculus I',
          creditValue: 4,
          mark: 15,
          grade: '15/20',
        },
      });
      assert.equal(addGradeRes.status, 201);
      const gradeId = (addGradeRes.json.grade as { id: string }).id;

      // Student verifies result
      const verifyRes = await api(`/api/results/${resultId}/verify`, {
        method: 'POST',
        cookie: studentCookie,
      });
      assert.equal(verifyRes.status, 200);
      assert.equal((verifyRes.json.result as { status: string }).status, 'verified');

      // Editing a verified grade returns result to unverified
      const editGradeRes = await api(`/api/results/${resultId}/grades/${gradeId}`, {
        method: 'PUT',
        cookie: studentCookie,
        body: {
          courseCode: 'MTH101',
          courseName: 'Calculus I',
          creditValue: 4,
          mark: 17.5,
          grade: '17.5/20',
        },
      });
      assert.equal(editGradeRes.status, 200);
      assert.equal((editGradeRes.json.result as { status: string }).status, 'unverified');

      // Re-verify
      assert.equal(
        (await api(`/api/results/${resultId}/verify`, { method: 'POST', cookie: studentCookie })).status,
        200,
      );

      // Replace PDF resets status to unverified and keeps old PDF readable
      const pdfV2 = makeMinimalValidPdf('Version 2');
      const replaceForm = new FormData();
      replaceForm.append('pdf', new Blob([pdfV2], { type: 'application/pdf' }), 'sem1-v2.pdf');
      const replaceRes = await api(`/api/results/${resultId}/replace-pdf`, {
        method: 'POST',
        cookie: studentCookie,
        formData: replaceForm,
      });
      assert.equal(replaceRes.status, 200);
      assert.equal((replaceRes.json.result as { status: string }).status, 'unverified');

      // Linked parent can download both old v1 and current v2 PDFs
      const v1Download = await api(`/api/results/${resultId}/documents/${docV1Id}/pdf?download=1`, {
        cookie: parentCookie,
      });
      assert.equal(v1Download.status, 200);
      assert.deepEqual(v1Download.rawBuffer, pdfV1);
      assert.match(v1Download.headers.get('content-disposition') ?? '', /attachment/i);

      const v2Stream = await api(`/api/results/${resultId}/pdf`, { cookie: parentCookie });
      assert.equal(v2Stream.status, 200);
      assert.deepEqual(v2Stream.rawBuffer, pdfV2);

      // Linked parent sees result audit logs including old/new values; student gets 403
      assert.equal((await api('/api/results/audit-logs', { cookie: studentCookie })).status, 403);
      assert.equal(
        (await api(`/api/results/audit-logs?studentId=${p2OtherStudentId}`, { cookie: parentCookie }))
          .status,
        403,
      );
      const parentAudit = await api(`/api/results/audit-logs?studentId=${p2StudentId}&limit=50`, {
        cookie: parentCookie,
      });
      assert.equal(parentAudit.status, 200);
      const auditItems = parentAudit.json.items as Array<{
        action: string;
        details?: { oldValues?: { mark?: number }; newValues?: { mark?: number } };
      }>;
      const gradeEditEvent = auditItems.find((i) => i.action === 'result.grade_updated');
      assert.ok(gradeEditEvent, 'Expected result.grade_updated audit entry');
      assert.equal(gradeEditEvent?.details?.oldValues?.mark, 15);
      assert.equal(gradeEditEvent?.details?.newValues?.mark, 17.5);

      // Soft-delete keeps PDF file accessible to linked parent/admin with includeDeleted=1
      assert.equal(
        (await api(`/api/results/${resultId}`, { method: 'DELETE', cookie: studentCookie })).status,
        200,
      );
      const studentActive = await api('/api/results', { cookie: studentCookie });
      assert.equal((studentActive.json.results as Array<unknown>).length, 0);

      const parentWithDeleted = await api('/api/results?includeDeleted=1', { cookie: parentCookie });
      assert.equal(parentWithDeleted.status, 200);
      assert.equal((parentWithDeleted.json.results as Array<{ id: string }>).length, 1);

      const deletedPdfStillServed = await api(`/api/results/${resultId}/pdf`, {
        cookie: parentCookie,
      });
      assert.equal(deletedPdfStillServed.status, 200);
      assert.deepEqual(deletedPdfStillServed.rawBuffer, pdfV2);

      // Phase 2.5 checks: UB /4.0 scale seeded, optional AI fallback disabled by default, CA/exam flags persisted
      const ubScale = (
        scalesRes.json.scales as Array<{ id: string; name: string; gradePoints?: Record<string, number> }>
      ).find((s) => s.name === 'UB /4.0');
      assert.ok(ubScale, 'Expected seeded UB /4.0 grading scale');
      assert.equal(ubScale.gradePoints?.A, 4);
      assert.equal(ubScale.gradePoints?.['B+'], 3.5);
      assert.equal(ubScale.gradePoints?.F, 0);

      const caps = await api('/api/results/extraction-capabilities', { cookie: studentCookie });
      assert.equal(caps.status, 200);
      assert.equal(caps.json.aiFallbackEnabled, false);

      const aiBlocked = await api(`/api/results/${resultId}/ai-extract`, {
        method: 'POST',
        cookie: studentCookie,
        body: { confirmed: true },
      });
      assert.equal(aiBlocked.status, 503);
      assert.equal(aiBlocked.json.code, 'AI_DISABLED');

      // Phase 3 checks: UB /4.0 gradeEarnsCredit defaults, admin settings, /api/gpa RBAC, parent read-only on resits
      const ubFull = (
        scalesRes.json.scales as Array<{
          id: string;
          name: string;
          gradeEarnsCredit?: Record<string, boolean>;
        }>
      ).find((s) => s.name === 'UB /4.0');
      assert.equal(ubFull?.gradeEarnsCredit?.A, true);
      assert.equal(ubFull?.gradeEarnsCredit?.C, true);
      assert.equal(ubFull?.gradeEarnsCredit?.['D+'], false);
      assert.equal(ubFull?.gradeEarnsCredit?.D, false);
      assert.equal(ubFull?.gradeEarnsCredit?.F, false);

      const defaultSettings = await api('/api/admin/settings', { cookie: adminCookie });
      assert.equal(defaultSettings.status, 200);
      assert.equal((defaultSettings.json.settings as { retakePolicy: string }).retakePolicy, 'all_attempts');

      const updateSettings = await api('/api/admin/settings', {
        method: 'PUT',
        cookie: adminCookie,
        body: { retakePolicy: 'latest_attempt', weakCourseThreshold: 55 },
      });
      assert.equal(updateSettings.status, 200);
      assert.equal((updateSettings.json.settings as { retakePolicy: string }).retakePolicy, 'latest_attempt');

      // GPA RBAC
      assert.equal((await api('/api/gpa')).status, 401);
      assert.equal((await api(`/api/gpa?studentId=${p2OtherStudentId}`, { cookie: studentCookie })).status, 403);
      assert.equal((await api(`/api/gpa?studentId=${p2OtherStudentId}`, { cookie: parentCookie })).status, 403);
      assert.equal((await api(`/api/gpa?studentId=${p2StudentId}`, { cookie: parentCookie })).status, 200);
      assert.equal((await api('/api/gpa', { cookie: studentCookie })).status, 200);

      // Resit updates are student-only (parents and admins are read-only)
      assert.equal(
        (
          await api('/api/gpa/resits/MTH101', {
            method: 'PUT',
            cookie: parentCookie,
            body: { status: 'registered' },
          })
        ).status,
        403,
      );
      assert.equal(
        (
          await api('/api/gpa/resits/MTH101', {
            method: 'PUT',
            cookie: adminCookie,
            body: { status: 'registered' },
          })
        ).status,
        403,
      );
      assert.equal(
        (
          await api('/api/gpa/resits/MTH101', {
            method: 'PUT',
            cookie: studentCookie,
            body: { status: 'registered', note: 'Exam in July' },
          })
        ).status,
        200,
      );

      // Phase 4 checks: Focus timer RBAC, custom course, single active timer, parent live status, no manual time, delete audit
      assert.equal((await api('/api/focus')).status, 401);
      assert.equal((await api(`/api/focus?studentId=${p2OtherStudentId}`, { cookie: studentCookie })).status, 403);
      assert.equal((await api(`/api/focus?studentId=${p2OtherStudentId}`, { cookie: parentCookie })).status, 403);
      assert.equal((await api(`/api/focus?studentId=${p2StudentId}`, { cookie: parentCookie })).status, 200);
      assert.equal((await api('/api/focus', { cookie: studentCookie })).status, 200);

      // Parents and admins are strictly read-only on focus mutations
      for (const roleCookie of [parentCookie, adminCookie]) {
        assert.equal(
          (
            await api('/api/focus/courses', {
              method: 'POST',
              cookie: roleCookie,
              body: { courseCode: 'CSC205', courseName: 'Operating Systems', creditValue: 4 },
            })
          ).status,
          403,
        );
        assert.equal(
          (
            await api('/api/focus/goals', {
              method: 'PUT',
              cookie: roleCookie,
              body: { dailyTargetMinutes: 90, weeklyTargetMinutes: 450 },
            })
          ).status,
          403,
        );
        assert.equal(
          (
            await api('/api/focus/sessions/start', {
              method: 'POST',
              cookie: roleCookie,
              body: { courseCode: 'CSC205', courseName: 'Operating Systems', creditValue: 4, source: 'custom' },
            })
          ).status,
          403,
        );
      }

      // Student adds custom course and starts timer (extra manual duration field is ignored)
      const addCourse = await api('/api/focus/courses', {
        method: 'POST',
        cookie: studentCookie,
        body: { courseCode: 'CSC205', courseName: 'Operating Systems', creditValue: 4 },
      });
      assert.equal(addCourse.status, 201);

      const startTimer = await api('/api/focus/sessions/start', {
        method: 'POST',
        cookie: studentCookie,
        body: {
          courseCode: 'CSC205',
          courseName: 'Operating Systems',
          creditValue: 4,
          source: 'custom',
          durationSeconds: 99999,
        },
      });
      assert.equal(startTimer.status, 201);
      const sessionObj = startTimer.json.session as { id: string; status: string; durationSeconds: number };
      assert.equal(sessionObj.status, 'running');
      assert.equal(sessionObj.durationSeconds, 0);

      // Second concurrent timer is blocked with 409 ACTIVE_TIMER_EXISTS
      const dupStart = await api('/api/focus/sessions/start', {
        method: 'POST',
        cookie: studentCookie,
        body: { courseCode: 'MTH101', courseName: 'Calculus I', creditValue: 4, source: 'result' },
      });
      assert.equal(dupStart.status, 409);
      assert.equal(dupStart.json.code, 'ACTIVE_TIMER_EXISTS');

      // Linked parent sees student as studying live
      const parentFocus = await api(`/api/focus?studentId=${p2StudentId}`, { cookie: parentCookie });
      assert.equal(parentFocus.status, 200);
      const liveStatuses = parentFocus.json.liveStatuses as Array<{ studentId: string; status: string; courseCode: string | null }>;
      const stuLive = liveStatuses.find((l) => l.studentId === p2StudentId);
      assert.equal(stuLive?.status, 'studying');
      assert.equal(stuLive?.courseCode, 'CSC205');

      // Pause, resume, stop, then delete (logged in audit_logs)
      assert.equal((await api(`/api/focus/sessions/${sessionObj.id}/pause`, { method: 'POST', cookie: studentCookie })).status, 200);
      assert.equal((await api(`/api/focus/sessions/${sessionObj.id}/resume`, { method: 'POST', cookie: studentCookie })).status, 200);
      assert.equal((await api(`/api/focus/sessions/${sessionObj.id}/stop`, { method: 'POST', cookie: studentCookie })).status, 200);

      // Parent cannot delete student session
      assert.equal((await api(`/api/focus/sessions/${sessionObj.id}`, { method: 'DELETE', cookie: parentCookie })).status, 403);
      assert.equal((await api(`/api/focus/sessions/${sessionObj.id}`, { method: 'DELETE', cookie: studentCookie })).status, 200);

      const adminAudit = await api('/api/admin/audit-logs?action=focus.session_deleted&limit=20', { cookie: adminCookie });
      assert.equal(adminAudit.status, 200);
      assert.ok((adminAudit.json.items as Array<{ action: string }>).some((i) => i.action === 'focus.session_deleted'));

      // Admin can change max weekly suggested hours; student can exclude/include courses (parents/admins blocked)
      const capRes = await api('/api/admin/settings', {
        method: 'PUT',
        cookie: adminCookie,
        body: { maxWeeklyStudyHours: 18 },
      });
      assert.equal(capRes.status, 200);
      assert.equal((capRes.json.settings as { maxWeeklyStudyHours: number }).maxWeeklyStudyHours, 18);

      assert.equal(
        (
          await api('/api/focus/courses/SPT101/exclude', {
            method: 'PUT',
            cookie: parentCookie,
            body: { excluded: true },
          })
        ).status,
        403,
      );
      assert.equal(
        (
          await api('/api/focus/courses/SPT101/exclude', {
            method: 'PUT',
            cookie: studentCookie,
            body: { excluded: true },
          })
        ).status,
        200,
      );
      const afterExclude = await api('/api/focus', { cookie: studentCookie });
      assert.equal(afterExclude.status, 200);
      assert.equal(
        ((afterExclude.json.data as { suggestionSummary: { maxWeeklyHours: number } }).suggestionSummary).maxWeeklyHours,
        18,
      );

      // Phase 5 checks: Family League RBAC, students-only boards, family goal permissions
      assert.equal((await api('/api/league')).status, 401);
      const studentLeague = await api('/api/league', { cookie: studentCookie });
      assert.equal(studentLeague.status, 200);
      const leagueProfiles = (studentLeague.json.data as { profiles: Array<{ username: string }> }).profiles;
      assert.ok(leagueProfiles.every((p) => p.username !== 'admin' && p.username !== 'p2parent'));

      const parentLeague = await api('/api/league', { cookie: parentCookie });
      assert.equal(parentLeague.status, 200);

      // Students cannot edit the shared family goal; parents and admins can
      assert.equal(
        (
          await api('/api/league/family-goal', {
            method: 'PUT',
            cookie: studentCookie,
            body: { weeklyHoursTarget: 40, rewardText: 'Ice cream' },
          })
        ).status,
        403,
      );
      const parentGoalRes = await api('/api/league/family-goal', {
        method: 'PUT',
        cookie: parentCookie,
        body: { weeklyHoursTarget: 30, rewardText: 'Family pizza night' },
      });
      assert.equal(parentGoalRes.status, 200);
      assert.equal((parentGoalRes.json.goal as { weeklyHoursTarget: number }).weeklyHoursTarget, 30);

      const adminGoalRes = await api('/api/league/family-goal', {
        method: 'PUT',
        cookie: adminCookie,
        body: { weeklyHoursTarget: 35, rewardText: 'Beach trip' },
      });
      assert.equal(adminGoalRes.status, 200);

      // Phase 6 checks: parent dashboard childCards, backup-status admin RBAC, result comments & notifications
      assert.equal((await api('/api/admin/backup-status')).status, 401);
      assert.equal((await api('/api/admin/backup-status', { cookie: parentCookie })).status, 403);
      assert.equal((await api('/api/admin/backup-status', { cookie: studentCookie })).status, 403);
      const adminBackup = await api('/api/admin/backup-status', { cookie: adminCookie });
      assert.equal(adminBackup.status, 200);
      assert.equal((adminBackup.json.backupStatus as { retentionLimit: number }).retentionLimit, 14);

      const adminDash = await api('/api/dashboard', { cookie: adminCookie });
      assert.equal(adminDash.status, 200);
      assert.ok(adminDash.json.backupStatus, 'Expected backupStatus on admin dashboard');

      const parentDash = await api('/api/dashboard', { cookie: parentCookie });
      assert.equal(parentDash.status, 200);
      const childCards = parentDash.json.childCards as Array<{
        studentId: string;
        study: { weekHours: number; weeklyTargetHours: number };
        streak: { currentStreak: number };
        weakCourses: unknown[];
        liveStatus: { status: string };
      }>;
      assert.equal(childCards.length, 1);
      assert.equal(childCards[0].studentId, p2StudentId);
      assert.ok(childCards[0].liveStatus);

      // Create a fresh active result for comment & notification RBAC checks
      const p6Form = new FormData();
      p6Form.append('institution', 'Phase 6 Institute');
      p6Form.append('academicYear', '2026-2027');
      p6Form.append('semester', 'Semester 1');
      p6Form.append('pdf', new Blob([makeMinimalValidPdf('Phase6')], { type: 'application/pdf' }), 'p6.pdf');
      const p6Upload = await api('/api/results', {
        method: 'POST',
        cookie: studentCookie,
        formData: p6Form,
      });
      assert.equal(p6Upload.status, 201);
      const p6ResultId = (p6Upload.json.result as { id: string }).id;

      // Linked parent should receive a result_new notification (not other student or duplicate)
      const parentNotifs = await api('/api/notifications', { cookie: parentCookie });
      assert.equal(parentNotifs.status, 200);
      const pNotifList = parentNotifs.json.notifications as Array<{ id: string; eventType: string; isRead: boolean }>;
      assert.ok(pNotifList.some((n) => n.eventType === 'result_new'));

      // Unlinked other student cannot read or post comments
      assert.equal((await api(`/api/results/${p6ResultId}/comments`, { cookie: otherCookie })).status, 403);
      assert.equal(
        (
          await api(`/api/results/${p6ResultId}/comments`, {
            method: 'POST',
            cookie: otherCookie,
            body: { body: 'Sneaky comment' },
          })
        ).status,
        403,
      );

      // Student cannot start a top-level comment (reply only); admin cannot post comments
      assert.equal(
        (
          await api(`/api/results/${p6ResultId}/comments`, {
            method: 'POST',
            cookie: studentCookie,
            body: { body: 'Top level by student' },
          })
        ).status,
        403,
      );
      assert.equal(
        (
          await api(`/api/results/${p6ResultId}/comments`, {
            method: 'POST',
            cookie: adminCookie,
            body: { body: 'Admin comment' },
          })
        ).status,
        403,
      );

      // Linked parent posts a comment -> student can reply -> audit log records both
      const parentCommentRes = await api(`/api/results/${p6ResultId}/comments`, {
        method: 'POST',
        cookie: parentCookie,
        body: { body: 'Nice work uploading this promptly!' },
      });
      assert.equal(parentCommentRes.status, 201);
      const parentCommentId = (parentCommentRes.json.comment as { id: string }).id;

      const studentReplyRes = await api(`/api/results/${p6ResultId}/comments`, {
        method: 'POST',
        cookie: studentCookie,
        body: { body: 'Thanks! Will enter grades tonight.', parentCommentId },
      });
      assert.equal(studentReplyRes.status, 201);

      const commentAudit = await api('/api/admin/audit-logs?action=result.comment_added&limit=10', {
        cookie: adminCookie,
      });
      assert.equal(commentAudit.status, 200);
      assert.ok((commentAudit.json.items as Array<unknown>).length >= 2);

      // Student notification scoped strictly to self (cannot mark parent notification read)
      const studentNotifs = await api('/api/notifications', { cookie: studentCookie });
      assert.equal(studentNotifs.status, 200);
      const stuNotifList = studentNotifs.json.notifications as Array<{ id: string; eventType: string }>;
      assert.ok(stuNotifList.some((n) => n.eventType === 'comment_new'));

      const parentOnlyNotif = pNotifList.find((n) => n.eventType === 'result_new')!;
      assert.equal(
        (await api(`/api/notifications/${parentOnlyNotif.id}/read`, { method: 'POST', cookie: studentCookie }))
          .status,
        404,
      );
      assert.equal(
        (await api(`/api/notifications/${parentOnlyNotif.id}/read`, { method: 'POST', cookie: parentCookie }))
          .status,
        200,
      );
      assert.equal((await api('/api/notifications/read-all', { method: 'POST', cookie: studentCookie })).status, 200);

      // Phase 7 small fix: parent must not see Auto-Read PDF Extraction capabilities or summary
      const parentCaps = await api('/api/results/extraction-capabilities', { cookie: parentCookie });
      assert.equal(parentCaps.status, 403);
      const parentResultsList = await api('/api/results', { cookie: parentCookie });
      assert.equal(parentResultsList.status, 200);
      const pListItems = parentResultsList.json.results as Array<{
        id: string;
        extractionStatus: string;
        extractionSource: string | null;
        extractionSummary: unknown;
      }>;
      const p6InParentList = pListItems.find((r) => r.id === p6ResultId);
      assert.ok(p6InParentList);
      assert.equal(p6InParentList.extractionStatus, 'none');
      assert.equal(p6InParentList.extractionSource, null);
      assert.equal(p6InParentList.extractionSummary, null);

      const parentDetail = await api(`/api/results/${p6ResultId}`, { cookie: parentCookie });
      assert.equal(parentDetail.status, 200);
      const p6Detail = parentDetail.json.result as {
        extractionStatus: string;
        extractionSource: string | null;
        extractionSummary: unknown;
      };
      assert.equal(p6Detail.extractionStatus, 'none');
      assert.equal(p6Detail.extractionSource, null);
      assert.equal(p6Detail.extractionSummary, null);

      // Phase 7 Tool Centre: private upload -> approve -> save work -> v2 update -> rollback keeps data -> signed URL sandbox
      const buildZip = (files: Array<{ name: string; content: string }>) => {
        const local: Buffer[] = [];
        const central: Buffer[] = [];
        let off = 0;
        for (const f of files) {
          const nameBuf = Buffer.from(f.name, 'utf8');
          const raw = Buffer.from(f.content, 'utf8');
          const comp = zlib.deflateRawSync(raw);
          const c = crc32(raw);
          const lh = Buffer.alloc(30);
          lh.writeUInt32LE(0x04034b50, 0);
          lh.writeUInt16LE(20, 4);
          lh.writeUInt16LE(8, 8);
          lh.writeUInt32LE(c, 14);
          lh.writeUInt32LE(comp.length, 18);
          lh.writeUInt32LE(raw.length, 22);
          lh.writeUInt16LE(nameBuf.length, 26);
          local.push(lh, nameBuf, comp);
          const ch = Buffer.alloc(46);
          ch.writeUInt32LE(0x02014b50, 0);
          ch.writeUInt16LE((3 << 8) | 20, 4);
          ch.writeUInt16LE(20, 6);
          ch.writeUInt16LE(8, 10);
          ch.writeUInt32LE(c, 16);
          ch.writeUInt32LE(comp.length, 20);
          ch.writeUInt32LE(raw.length, 24);
          ch.writeUInt16LE(nameBuf.length, 28);
          ch.writeUInt32LE((0o100644 << 16) >>> 0, 38);
          ch.writeUInt32LE(off, 42);
          central.push(ch, nameBuf);
          off += lh.length + nameBuf.length + comp.length;
        }
        const cd = Buffer.concat(central);
        const eocd = Buffer.alloc(22);
        eocd.writeUInt32LE(0x06054b50, 0);
        eocd.writeUInt16LE(files.length, 8);
        eocd.writeUInt16LE(files.length, 10);
        eocd.writeUInt32LE(cd.length, 12);
        eocd.writeUInt32LE(off, 16);
        return Buffer.concat([...local, cd, eocd]);
      };

      const v1Zip = buildZip([
        { name: 'manifest.json', content: JSON.stringify({ name: 'Flashcards', category: 'study' }) },
        { name: 'index.html', content: '<!doctype html><html><head></head><body><h1>V1</h1><script src="./app.js"></script></body></html>' },
        { name: 'app.js', content: 'window.__v = 1;' },
      ]);

      const toolForm = new FormData();
      toolForm.append('file', new Blob([v1Zip], { type: 'application/zip' }), 'flashcards.zip');
      toolForm.append('description', 'Simple study cards');
      const uploadToolRes = await api('/api/tools', {
        method: 'POST',
        cookie: studentCookie,
        formData: toolForm,
      });
      assert.equal(uploadToolRes.status, 201);
      const createdTool = uploadToolRes.json.tool as {
        id: string;
        approvalStatus: string;
        versions: Array<{ id: string }>;
      };
      assert.equal(createdTool.approvalStatus, 'pending');
      const toolId = createdTool.id;
      const v1Id = createdTool.versions[0].id;

      // Unapproved upload stays private from other student & parent
      assert.equal((await api(`/api/tools/${toolId}`, { cookie: otherCookie })).status, 403);
      assert.equal((await api(`/api/tools/${toolId}`, { cookie: parentCookie })).status, 403);
      assert.equal((await api(`/api/tools/${toolId}/launch`, { method: 'POST', cookie: otherCookie })).status, 403);
      // Only admin can approve
      assert.equal((await api(`/api/tools/${toolId}/approve`, { method: 'POST', cookie: parentCookie, body: {} })).status, 403);
      assert.equal((await api(`/api/tools/${toolId}/approve`, { method: 'POST', cookie: studentCookie, body: {} })).status, 403);

      // Admin approves v1
      const approveRes = await api(`/api/tools/${toolId}/approve`, {
        method: 'POST',
        cookie: adminCookie,
        body: { versionId: v1Id },
      });
      assert.equal(approveRes.status, 200);
      assert.equal((approveRes.json.tool as { approvalStatus: string }).approvalStatus, 'approved');

      // Student saves private work; parent/admin cannot PUT student storage
      assert.equal(
        (await api(`/api/tools/${toolId}/storage`, { method: 'PUT', cookie: parentCookie, body: { data: { a: '1' } } })).status,
        403,
      );
      assert.equal(
        (await api(`/api/tools/${toolId}/storage`, { method: 'PUT', cookie: adminCookie, body: { data: { a: '1' } } })).status,
        403,
      );
      const saveRes = await api(`/api/tools/${toolId}/storage`, {
        method: 'PUT',
        cookie: studentCookie,
        body: { data: { deck: 'biology', score: '95' } },
      });
      assert.equal(saveRes.status, 200);

      // Creator uploads v2 (stays pending while v1 remains active)
      const v2Form = new FormData();
      v2Form.append('file', new Blob(['<!doctype html><html><head></head><body><h1>V2</h1></body></html>'], { type: 'text/html' }), 'v2.html');
      const v2Res = await api(`/api/tools/${toolId}/versions`, {
        method: 'POST',
        cookie: studentCookie,
        formData: v2Form,
      });
      assert.equal(v2Res.status, 201);
      const v2Id = v2Res.json.versionId as string;

      // Other student cannot launch pending v2
      assert.equal(
        (await api(`/api/tools/${toolId}/launch`, { method: 'POST', cookie: otherCookie, body: { versionId: v2Id } })).status,
        403,
      );

      // Admin approves v2, then rolls back to v1 -> saved work preserved across both
      assert.equal(
        (await api(`/api/tools/${toolId}/approve`, { method: 'POST', cookie: adminCookie, body: { versionId: v2Id } })).status,
        200,
      );
      assert.equal(
        (await api(`/api/tools/${toolId}/rollback`, { method: 'POST', cookie: adminCookie, body: { versionId: v1Id } })).status,
        200,
      );
      const storedAfterRollback = await api(`/api/tools/${toolId}/storage`, { cookie: studentCookie });
      assert.equal(storedAfterRollback.status, 200);
      assert.deepEqual(storedAfterRollback.json.data, { deck: 'biology', score: '95' });

      // Signed URL serves entry HTML (with injected shim + strict CSP) and relative ./app.js WITHOUT cookies
      const launchRes = await api(`/api/tools/${toolId}/launch`, { method: 'POST', cookie: studentCookie, body: {} });
      assert.equal(launchRes.status, 200);
      const launchUrl = launchRes.json.launchUrl as string;
      const sandboxRes = await fetch(`${baseUrl}${launchUrl}`); // NO cookies
      assert.equal(sandboxRes.status, 200);
      const sandboxHtml = await sandboxRes.text();
      assert.ok(sandboxHtml.includes('fams-tool-storage'));
      assert.ok(sandboxHtml.includes('biology'));
      const csp = sandboxRes.headers.get('content-security-policy') ?? '';
      assert.match(csp, /sandbox allow-scripts allow-downloads/);
      assert.doesNotMatch(csp, /allow-same-origin/);
      assert.match(csp, /connect-src 'none'/);

      const assetRes = await fetch(`${baseUrl}${launchUrl}app.js`); // NO cookies
      assert.equal(assetRes.status, 200);
      assert.equal(await assetRes.text(), 'window.__v = 1;');

      // Tampered signed URL rejected without cookies
      const badSandbox = await fetch(`${baseUrl}/sandbox/t/tampered.token/`);
      assert.equal(badSandbox.status, 401);

      // Phase 8 checks: Adaptive Study Planner RBAC, private energy check-ins, accept starts Focus timer
      assert.equal((await api('/api/planner')).status, 401);
      assert.equal((await api(`/api/planner?studentId=${p2OtherStudentId}`, { cookie: studentCookie })).status, 403);
      assert.equal((await api(`/api/planner?studentId=${p2OtherStudentId}`, { cookie: parentCookie })).status, 403);

      // Student saves routine settings (with late bedtime so test runs reliably any time of day)
      const savePlannerSettings = await api('/api/planner/settings', {
        method: 'PUT',
        cookie: studentCookie,
        body: {
          usualLeaveTime: '07:30',
          usualReturnTime: '09:00',
          bedtime: '23:59',
          fixedCommitments: [],
          relaxationActivities: [{ label: 'Walk outside', durationMinutes: 20 }],
        },
      });
      assert.equal(savePlannerSettings.status, 200);

      // Student adds an upcoming exam
      const examRes = await api('/api/planner/exams', {
        method: 'POST',
        cookie: studentCookie,
        body: {
          courseCode: 'CSC205',
          courseName: 'Operating Systems',
          kind: 'exam',
          title: 'OS Midterm',
          dueDate: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
        },
      });
      assert.equal(examRes.status, 201);
      const examId = (examRes.json.deadline as { id: string }).id;

      // Student submits private energy check-in (also regenerates today's plan)
      const checkinRes = await api('/api/planner/checkin', {
        method: 'PUT',
        cookie: studentCookie,
        body: {
          isSchoolDay: false,
          energy: 'low',
          heavyDay: true,
        },
      });
      assert.equal(checkinRes.status, 200);
      assert.equal((checkinRes.json.checkin as { energy: string }).energy, 'low');

      const generatedPlan = checkinRes.json.plan as {
        items: Array<{ id: string; itemType: string; courseCode: string | null }>;
      };
      assert.ok(generatedPlan, 'Expected generated plan after check-in');

      // Ensure no leftover active focus timer before testing Accept -> start focus timer
      const focusBefore = await api('/api/focus', { cookie: studentCookie });
      const activeBefore = (focusBefore.json.data as { activeSession: { id: string } | null }).activeSession;
      if (activeBefore) {
        await api(`/api/focus/sessions/${activeBefore.id}/stop`, { method: 'POST', cookie: studentCookie });
      }

      const studyItem = generatedPlan.items.find((i) => i.itemType === 'study' && i.courseCode);
      if (studyItem) {
        // Parent cannot accept student plan items
        assert.equal(
          (await api(`/api/planner/items/${studyItem.id}/accept`, { method: 'POST', cookie: parentCookie })).status,
          403,
        );
        const acceptRes = await api(`/api/planner/items/${studyItem.id}/accept`, {
          method: 'POST',
          cookie: studentCookie,
        });
        assert.equal(acceptRes.status, 200);
        const startedSession = acceptRes.json.session as { id: string; courseCode: string } | null;
        assert.ok(startedSession, 'Expected accepting a study item to start a focus session');
        assert.equal(startedSession.courseCode, studyItem.courseCode);
        await api(`/api/focus/sessions/${startedSession.id}/stop`, { method: 'POST', cookie: studentCookie });
      }

      // Parent sees linked child's exams & adherence, NEVER energy check-ins or routine settings
      const parentPlanner = await api(`/api/planner?studentId=${p2StudentId}`, { cookie: parentCookie });
      assert.equal(parentPlanner.status, 200);
      assert.equal(parentPlanner.json.studentView, null);
      const pv = parentPlanner.json.parentView as Record<string, unknown>;
      assert.ok(Array.isArray(pv.deadlines));
      assert.ok((pv.deadlines as Array<{ id: string }>).some((d) => d.id === examId));
      assert.ok(pv.adherence);
      assert.equal('checkin' in pv, false);
      assert.equal('energy' in pv, false);
      assert.equal('heavyDay' in pv, false);
      assert.equal('settings' in pv, false);

      // Parent is strictly blocked from private check-in & all planner mutation routes
      assert.equal((await api('/api/planner/checkin', { cookie: parentCookie })).status, 403);
      assert.equal(
        (await api('/api/planner/checkin', {
          method: 'PUT',
          cookie: parentCookie,
          body: { isSchoolDay: true, energy: 'high', heavyDay: false },
        })).status,
        403,
      );
      assert.equal(
        (await api('/api/planner/settings', {
          method: 'PUT',
          cookie: parentCookie,
          body: { usualLeaveTime: '07:00', usualReturnTime: '15:00', bedtime: '22:00' },
        })).status,
        403,
      );
      assert.equal(
        (await api('/api/planner/exams', {
          method: 'POST',
          cookie: parentCookie,
          body: {
            courseCode: 'MTH101',
            courseName: 'Calculus',
            kind: 'exam',
            title: 'Blocked',
            dueDate: '2026-12-30',
          },
        })).status,
        403,
      );

      // Student dismisses an item if a second item exists, and can delete the exam
      const anotherItem = generatedPlan.items.find((i) => i.id !== studyItem?.id);
      if (anotherItem) {
        assert.equal(
          (await api(`/api/planner/items/${anotherItem.id}/dismiss`, { method: 'POST', cookie: studentCookie })).status,
          200,
        );
      }
      assert.equal((await api(`/api/planner/exams/${examId}`, { method: 'DELETE', cookie: studentCookie })).status, 200);

      // Phase 9 checks: Semester Wrapped RBAC, unlock gating, admin early preview
      assert.equal((await api('/api/wrapped')).status, 401);
      assert.equal(
        (await api('/api/wrapped/periods', {
          method: 'POST',
          cookie: studentCookie,
          body: {
            studentId: p2StudentId,
            label: 'Student Blocked',
            academicYear: '2025/2026',
            semesterName: 'First Semester',
            startDate: '2026-01-01',
            endDate: '2026-05-01',
          },
        })).status,
        403,
      );
      assert.equal(
        (await api('/api/wrapped/periods', {
          method: 'POST',
          cookie: parentCookie,
          body: {
            studentId: p2StudentId,
            label: 'Parent Blocked',
            academicYear: '2025/2026',
            semesterName: 'First Semester',
            startDate: '2026-01-01',
            endDate: '2026-05-01',
          },
        })).status,
        403,
      );

      // Admin creates a future-ending (locked) semester period for p2StudentId
      const futureEnd = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const pastStart = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const createWrappedRes = await api('/api/wrapped/periods', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          studentId: p2StudentId,
          label: 'Phase 9 Test Semester',
          academicYear: '2025/2026',
          semesterName: 'First Semester',
          startDate: pastStart,
          endDate: futureEnd,
        },
      });
      assert.equal(createWrappedRes.status, 201);
      const wrappedPeriodId = (createWrappedRes.json.period as { id: string }).id;

      // Student & linked parent see locked state and empty cards even if they pass ?preview=1
      const stuLocked = await api(`/api/wrapped?periodId=${wrappedPeriodId}&preview=1`, { cookie: studentCookie });
      assert.equal(stuLocked.status, 200);
      const stuLockedReport = stuLocked.json.report as { unlocked: boolean; isPreview: boolean; cards: unknown[] };
      assert.equal(stuLockedReport.unlocked, false);
      assert.equal(stuLockedReport.isPreview, false);
      assert.deepEqual(stuLockedReport.cards, []);

      const parentLocked = await api(`/api/wrapped?studentId=${p2StudentId}&periodId=${wrappedPeriodId}&preview=1`, {
        cookie: parentCookie,
      });
      assert.equal(parentLocked.status, 200);
      const parentLockedReport = parentLocked.json.report as { unlocked: boolean; isPreview: boolean; cards: unknown[] };
      assert.equal(parentLockedReport.unlocked, false);
      assert.equal(parentLockedReport.isPreview, false);
      assert.deepEqual(parentLockedReport.cards, []);

      // Unlinked student and unlinked parent cannot read p2OtherStudentId's Wrapped
      assert.equal((await api(`/api/wrapped?studentId=${p2OtherStudentId}`, { cookie: otherCookie })).status, 200);
      assert.equal((await api(`/api/wrapped?studentId=${p2OtherStudentId}`, { cookie: studentCookie })).status, 403);
      assert.equal((await api(`/api/wrapped?studentId=${p2OtherStudentId}`, { cookie: parentCookie })).status, 403);
      assert.equal((await api(`/api/wrapped?studentId=${p2StudentId}`, { cookie: otherCookie })).status, 403);

      // Admin sees locked state without preview=1, and early preview with preview=1
      const adminLocked = await api(`/api/wrapped?studentId=${p2StudentId}&periodId=${wrappedPeriodId}`, {
        cookie: adminCookie,
      });
      assert.equal(adminLocked.status, 200);
      const adminLockedReport = adminLocked.json.report as { unlocked: boolean; isPreview: boolean; cards: unknown[] };
      assert.equal(adminLockedReport.unlocked, false);
      assert.equal(adminLockedReport.isPreview, false);
      assert.deepEqual(adminLockedReport.cards, []);

      const adminPreview = await api(`/api/wrapped?studentId=${p2StudentId}&periodId=${wrappedPeriodId}&preview=1`, {
        cookie: adminCookie,
      });
      assert.equal(adminPreview.status, 200);
      const adminPreviewReport = adminPreview.json.report as { unlocked: boolean; isPreview: boolean };
      assert.equal(adminPreviewReport.isPreview, true);

      // Admin moves endDate into the past -> unlocks for student and linked parent
      const pastEnd = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const updateWrappedRes = await api(`/api/wrapped/periods/${wrappedPeriodId}`, {
        method: 'PUT',
        cookie: adminCookie,
        body: { endDate: pastEnd },
      });
      assert.equal(updateWrappedRes.status, 200);

      const stuUnlocked = await api(`/api/wrapped?periodId=${wrappedPeriodId}`, { cookie: studentCookie });
      assert.equal(stuUnlocked.status, 200);
      assert.equal((stuUnlocked.json.report as { unlocked: boolean }).unlocked, true);

      const parentUnlocked = await api(`/api/wrapped?studentId=${p2StudentId}&periodId=${wrappedPeriodId}`, {
        cookie: parentCookie,
      });
      assert.equal(parentUnlocked.status, 200);
      assert.equal((parentUnlocked.json.report as { unlocked: boolean }).unlocked, true);

      // Admin deletes the period
      assert.equal(
        (await api(`/api/wrapped/periods/${wrappedPeriodId}`, { method: 'DELETE', cookie: adminCookie })).status,
        200,
      );

      // Phase 10a checks: AI provider admin RBAC, private student chats, first-use notice gate
      assert.equal((await api('/api/admin/ai/providers', { cookie: studentCookie })).status, 403);
      assert.equal((await api('/api/admin/ai/providers', { cookie: parentCookie })).status, 403);
      assert.equal((await api('/api/admin/ai/providers', { cookie: adminCookie })).status, 200);

      // Student creates a private tutor conversation
      const stuChatRes = await api('/api/ai/conversations', {
        method: 'POST',
        cookie: studentCookie,
        body: { title: 'Private algebra chat', tutorMode: 'guide' },
      });
      assert.equal(stuChatRes.status, 201);
      const stuChatId = (stuChatRes.json.conversation as { id: string }).id;

      // Linked parent and other student CANNOT read or delete the student's private chat
      assert.equal((await api(`/api/ai/conversations/${stuChatId}`, { cookie: parentCookie })).status, 404);
      assert.equal((await api(`/api/ai/conversations/${stuChatId}`, { cookie: otherCookie })).status, 404);
      assert.equal(
        (await api(`/api/ai/conversations/${stuChatId}`, { method: 'DELETE', cookie: parentCookie })).status,
        404,
      );

      // Unacknowledged first-use notice blocks sending messages
      const blockedMsg = await api(`/api/ai/conversations/${stuChatId}/messages`, {
        method: 'POST',
        cookie: studentCookie,
        body: { message: 'Help me factor x^2 - 9' },
      });
      assert.equal(blockedMsg.status, 403);
      assert.equal(blockedMsg.json.code, 'AI_NOTICE_REQUIRED');

      // Student deletes their own private chat
      assert.equal(
        (await api(`/api/ai/conversations/${stuChatId}`, { method: 'DELETE', cookie: studentCookie })).status,
        200,
      );
      // Parents cannot upload student study notes
      assert.equal((await api('/api/ai/notes', { cookie: parentCookie })).status, 403);

      // Phase 10b checks: Quiz Room and AI planner/timetable routes are strictly student-only
      assert.equal((await api('/api/quiz', { cookie: parentCookie })).status, 403);
      assert.equal((await api('/api/quiz', { cookie: adminCookie })).status, 403);
      assert.equal((await api('/api/quiz', { cookie: studentCookie })).status, 200);

      assert.equal(
        (await api('/api/planner/ai-draft', {
          method: 'POST',
          cookie: parentCookie,
          body: { text: "I'm tired, test Friday" },
        })).status,
        403,
      );
      assert.equal(
        (await api('/api/planner/ai-insights', {
          method: 'POST',
          cookie: parentCookie,
          body: { refresh: false },
        })).status,
        403,
      );
      assert.equal(
        (await api('/api/planner/exams/batch', {
          method: 'POST',
          cookie: parentCookie,
          body: { exams: [] },
        })).status,
        403,
      );
      assert.equal(
        (await api('/api/planner/timetable/read', {
          method: 'POST',
          cookie: parentCookie,
        })).status,
        403,
      );

      // Parent planner view must never leak student check-ins or private AI summaries/topics
      const parentPlannerAfter = await api(`/api/planner?studentId=${p2StudentId}`, { cookie: parentCookie });
      assert.equal(parentPlannerAfter.status, 200);
      assert.equal('checkin' in (parentPlannerAfter.json.parentView as Record<string, unknown>), false);
      assert.equal('weakTopics' in (parentPlannerAfter.json.parentView as Record<string, unknown>), false);

      // Part 1 Integrity Cleanup checks:
      // 1) Student academicGoals is never returned to parents on /api/academics/students/:id/profile
      const saveGoals = await api(`/api/academics/students/${p2StudentId}/profile`, {
        method: 'PUT',
        cookie: studentCookie,
        body: { academicGoals: 'Private student goal: reach 3.80 GPA' },
      });
      assert.equal(saveGoals.status, 200);
      assert.equal(
        (saveGoals.json.profile as { academicGoals: string | null }).academicGoals,
        'Private student goal: reach 3.80 GPA',
      );
      const parentProfileView = await api(`/api/academics/students/${p2StudentId}/profile`, {
        cookie: parentCookie,
      });
      assert.equal(parentProfileView.status, 200);
      assert.equal((parentProfileView.json.profile as { academicGoals: string | null }).academicGoals, null);

      // 2) Manual 'passed' status on resit tracker is rejected
      const manualPassedRes = await api('/api/gpa/resits/MTH101', {
        method: 'PUT',
        cookie: studentCookie,
        body: { status: 'passed', note: 'Should fail' },
      });
      assert.equal(manualPassedRes.status, 400);

      // 3) System reset rejects missing or wrong currentPassword
      const resetMissingPwd = await api('/api/admin/reset-system', {
        method: 'POST',
        cookie: adminCookie,
        body: { confirmPhrase: 'RESET' },
      });
      assert.equal(resetMissingPwd.status, 400);
      const resetWrongPwd = await api('/api/admin/reset-system', {
        method: 'POST',
        cookie: adminCookie,
        body: { confirmPhrase: 'RESET', currentPassword: 'WrongPassword!123' },
      });
      assert.equal(resetWrongPwd.status, 401);

      // Part 3 checks: View a Past Academic Year, year history backfill & edits, year-scoped GPA, PAST_YEAR_READ_ONLY
      // Set student current profile to 2025/2026 Level 300 Computer Science
      assert.equal(
        (await api(`/api/academics/students/${p2StudentId}/profile`, {
          method: 'PUT',
          cookie: studentCookie,
          body: {
            academicYear: '2025/2026',
            semester: 'First Semester',
            programLevel: 'Level 300',
            department: 'Computer Science',
          },
        })).status,
        200,
      );

      // Save customized past-year history for 2023/2024
      const histPut = await api(`/api/academics/students/${p2StudentId}/year-history/2023-2024`, {
        method: 'PUT',
        cookie: studentCookie,
        body: { programLevel: 'Level 100', department: 'Mathematics' },
      });
      assert.equal(histPut.status, 200);
      assert.equal((histPut.json.record as { programLevel: string }).programLevel, 'Level 100');

      // While viewing CURRENT year, student uploads historical 2023/2024 result + verifies it
      const histPdfForm = new FormData();
      histPdfForm.append('institution', 'University of Buea');
      histPdfForm.append('academicYear', '2023/2024');
      histPdfForm.append('semester', 'First Semester');
      histPdfForm.append('pdf', new Blob([makeMinimalValidPdf('Hist2023')], { type: 'application/pdf' }), 'hist2023.pdf');
      const histRes = await api('/api/results', {
        method: 'POST',
        cookie: studentCookie,
        formData: histPdfForm,
      });
      assert.equal(histRes.status, 201);
      const histResultId = (histRes.json.result as { id: string }).id;
      assert.equal(
        (await api(`/api/results/${histResultId}/grades`, {
          method: 'POST',
          cookie: studentCookie,
          body: { courseCode: 'MAT101', courseName: 'Analysis I', creditValue: 4, mark: 16, grade: '16/20' },
        })).status,
        201,
      );
      assert.equal((await api(`/api/results/${histResultId}/verify`, { method: 'POST', cookie: studentCookie })).status, 200);

      // Also upload a verified 2025/2026 result
      const curPdfForm = new FormData();
      curPdfForm.append('institution', 'University of Buea');
      curPdfForm.append('academicYear', '2025/2026');
      curPdfForm.append('semester', 'First Semester');
      curPdfForm.append('pdf', new Blob([makeMinimalValidPdf('Cur2025')], { type: 'application/pdf' }), 'cur2025.pdf');
      const curRes = await api('/api/results', {
        method: 'POST',
        cookie: studentCookie,
        formData: curPdfForm,
      });
      assert.equal(curRes.status, 201);
      const curResultId = (curRes.json.result as { id: string }).id;
      assert.equal(
        (await api(`/api/results/${curResultId}/grades`, {
          method: 'POST',
          cookie: studentCookie,
          body: { courseCode: 'CSC301', courseName: 'Compilers', creditValue: 4, mark: 12, grade: '12/20' },
        })).status,
        201,
      );
      assert.equal((await api(`/api/results/${curResultId}/verify`, { method: 'POST', cookie: studentCookie })).status, 200);

      // Selectable years include 2015/2016..2025/2026 and mark 2023/2024 with records & customized level
      const yearsRes = await api(`/api/academics/students/${p2StudentId}/years`, { cookie: studentCookie });
      assert.equal(yearsRes.status, 200);
      const yearList = yearsRes.json.years as Array<{
        academicYear: string;
        hasRecords: boolean;
        programLevel: string | null;
        department: string | null;
      }>;
      assert.ok(yearList.some((y) => y.academicYear === '2015/2016'));
      const y2023 = yearList.find((y) => y.academicYear === '2023/2024');
      assert.ok(y2023);
      assert.equal(y2023.hasRecords, true);
      assert.equal(y2023.programLevel, 'Level 100');
      assert.equal(y2023.department, 'Mathematics');

      // GPA scoped to 2023/2024 excludes 2025/2026 result
      const gpaCurrent = await api('/api/gpa', { cookie: studentCookie });
      const gpaPast = await api('/api/gpa?viewYear=2023%2F2024', { cookie: studentCookie });
      assert.equal(gpaCurrent.status, 200);
      assert.equal(gpaPast.status, 200);
      const currentReports = (gpaCurrent.json.report as { reports: Array<{ semesters: unknown[] }> }).reports;
      const pastReports = (gpaPast.json.report as { reports: Array<{ semesters: Array<{ academicYear: string }> }> }).reports;
      assert.ok(currentReports[0].semesters.length >= 2);
      assert.equal(pastReports[0].semesters.length, 1);
      assert.equal(pastReports[0].semesters[0].academicYear, '2023/2024');

      // Past year view blocks mutations across routes with 403 PAST_YEAR_READ_ONLY
      const pastHeaderRes = await fetch(`${baseUrl}/api/academics/students/${p2StudentId}/courses`, {
        method: 'POST',
        headers: {
          cookie: studentCookie,
          'content-type': 'application/json',
          'x-fams-view-year': '2023/2024',
        },
        body: JSON.stringify({
          academicYear: '2023/2024',
          semester: 'First Semester',
          courseCode: 'CSC102',
          courseName: 'Blocked Past Edit',
          creditValue: 3,
        }),
      });
      assert.equal(pastHeaderRes.status, 403);
      const pastHeaderJson = (await pastHeaderRes.json()) as { code?: string };
      assert.equal(pastHeaderJson.code, 'PAST_YEAR_READ_ONLY');

      // Tools launch remains allowed in past-year view with canPersist: false
      const pastToolLaunch = await fetch(`${baseUrl}/api/tools/${toolId}/launch`, {
        method: 'POST',
        headers: {
          cookie: studentCookie,
          'content-type': 'application/json',
          'x-fams-view-year': '2023/2024',
        },
        body: JSON.stringify({}),
      });
      assert.equal(pastToolLaunch.status, 200);
      const pastToolLaunchJson = (await pastToolLaunch.json()) as { canPersist: boolean };
      assert.equal(pastToolLaunchJson.canPersist, false);
    });

    it('keeps repeated course codes on an official slip with confirmation and matches GPA 2.50', async () => {
      const adminLogin = await api('/api/auth/login', {
        method: 'POST',
        body: { username: 'admin', password: 'AdminPassword123!' },
      });
      const adminCookie = extractCookiePair(adminLogin.setCookie);

      const createStu = await api('/api/admin/users', {
        method: 'POST',
        cookie: adminCookie,
        body: {
          username: 'dupstudent',
          displayName: 'Duplicate Test Student',
          role: 'student',
          password: 'DupStudentPass1!',
          mustChangePassword: false,
        },
      });
      assert.equal(createStu.status, 201);
      const stuId = (createStu.json.user as { id: string }).id;

      const scalesRes = await api('/api/admin/grading-scales', { cookie: adminCookie });
      assert.equal(scalesRes.status, 200);
      const ubScale = (scalesRes.json.scales as Array<{ id: string; name: string }>).find((s) =>
        s.name.toLowerCase().includes('ub'),
      );
      assert.ok(ubScale, 'Expected seeded UB /4.0 scale');
      assert.equal(
        (
          await api(`/api/admin/students/${stuId}/grading-scale`, {
            method: 'PUT',
            cookie: adminCookie,
            body: { gradingScaleId: ubScale.id },
          })
        ).status,
        200,
      );

      const stuCookie = extractCookiePair(
        (
          await api('/api/auth/login', {
            method: 'POST',
            body: { username: 'dupstudent', password: 'DupStudentPass1!' },
          })
        ).setCookie,
      );

      const form = new FormData();
      form.append('institution', 'Example University');
      form.append('academicYear', '2025/2026');
      form.append('semester', 'First Semester');
      form.append(
        'pdf',
        new Blob([makeMinimalValidPdf('Repeated Course Slip')], { type: 'application/pdf' }),
        'repeated-slip.pdf',
      );
      const uploadRes = await api('/api/results', {
        method: 'POST',
        cookie: stuCookie,
        formData: form,
      });
      assert.equal(uploadRes.status, 201);
      const resultId = (uploadRes.json.result as { id: string }).id;

      const rows = [
        { courseCode: 'ENG101', courseName: 'Fake English', creditValue: 4, caMark: 20, examMark: 60, mark: 80, grade: 'A' },
        { courseCode: 'MTH101', courseName: 'Fake Calculus', creditValue: 4, caMark: 20, examMark: 55, mark: 75, grade: 'B+' },
        { courseCode: 'CSC101', courseName: 'Fake Computing', creditValue: 3, caMark: 20, examMark: 52, mark: 72, grade: 'B+' },
        { courseCode: 'PHY101', courseName: 'Fake Physics', creditValue: 6, caMark: 20, examMark: 45, mark: 65, grade: 'B' },
        { courseCode: 'CHM101', courseName: 'Fake Chemistry', creditValue: 6, caMark: 20, examMark: 38, mark: 58, grade: 'C+' },
        { courseCode: 'BIO101', courseName: 'Fake Biology', creditValue: 4, caMark: 20, examMark: 32, mark: 52, grade: 'C' },
        { courseCode: 'LAB102', courseName: 'Fake Lab', creditValue: 2, caMark: 20, examMark: 44, mark: 64, grade: 'B' },
        { courseCode: 'LAB102', courseName: 'Fake Lab', creditValue: 2, caMark: 20, examMark: 0, mark: 20, grade: 'F' },
        { courseCode: 'STA101', courseName: 'Fake Stats', creditValue: 4, caMark: 20, examMark: 10, mark: 30, grade: 'F' },
      ];

      // Without confirmation, batch import asks the student to confirm repeated rows
      const unconfirmedImport = await api(`/api/results/${resultId}/grades/import`, {
        method: 'POST',
        cookie: stuCookie,
        body: { rows },
      });
      assert.equal(unconfirmedImport.status, 409);
      assert.equal(unconfirmedImport.json.code, 'DUPLICATE_CONFIRMATION_REQUIRED');

      // With confirmation, every printed row is saved distinctly
      const confirmedImport = await api(`/api/results/${resultId}/grades/import`, {
        method: 'POST',
        cookie: stuCookie,
        body: { rows, confirmDuplicates: true },
      });
      assert.equal(confirmedImport.status, 200);
      assert.equal(confirmedImport.json.insertedCount, 9);
      const detail = confirmedImport.json.result as {
        grades: Array<{ courseCode: string; grade: string }>;
        duplicateGroups: Array<{ normalizedCode: string; rowNumbers: number[] }>;
        recomputedGpa: number | null;
      };
      assert.equal(detail.grades.length, 9);
      assert.equal(detail.duplicateGroups.length, 1);
      assert.equal(detail.recomputedGpa, 2.5);

      // Manual duplicate entry without confirmation is blocked with 409
      const unconfirmedManual = await api(`/api/results/${resultId}/grades`, {
        method: 'POST',
        cookie: stuCookie,
        body: {
          courseCode: 'ENG101',
          courseName: 'Fake English Repeat',
          creditValue: 2,
          caMark: 10,
          examMark: 10,
          mark: 20,
          grade: 'F',
        },
      });
      assert.equal(unconfirmedManual.status, 409);
      assert.equal(unconfirmedManual.json.code, 'DUPLICATE_COURSE');

      // Verifying repeated rows requires confirmation, then succeeds
      const unconfirmedVerify = await api(`/api/results/${resultId}/verify`, {
        method: 'POST',
        cookie: stuCookie,
      });
      assert.equal(unconfirmedVerify.status, 409);
      assert.equal(unconfirmedVerify.json.code, 'DUPLICATE_COURSE');

      const confirmedVerify = await api(`/api/results/${resultId}/verify`, {
        method: 'POST',
        cookie: stuCookie,
        body: { confirmDuplicates: true },
      });
      assert.equal(confirmedVerify.status, 200);
      assert.equal((confirmedVerify.json.result as { status: string }).status, 'verified');

      // GPA report matches printed slip (35 attempted, 29 earned, 87.5 points = 2.50)
      const gpaRes = await api('/api/gpa', { cookie: stuCookie });
      assert.equal(gpaRes.status, 200);
      const reportObj = gpaRes.json.report as {
        reports: Array<{
          cumulativeCreditsAttempted: number;
          cumulativeCreditsEarned: number;
          totalGradePoints: number;
          cumulativeGpa: number | null;
        }>;
      };
      const reports = reportObj.reports ?? [];
      assert.equal(reports.length, 1);
      assert.equal(reports[0].cumulativeCreditsAttempted, 35);
      assert.equal(reports[0].cumulativeCreditsEarned, 29);
      assert.equal(reports[0].totalGradePoints, 87.5);
      assert.equal(reports[0].cumulativeGpa, 2.5);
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
