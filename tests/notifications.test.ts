import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  BACKUP_RETENTION_LIMIT,
  getBackupStatus,
  parseBackupStatusJson,
} from '../server/modules/backup/backupStatus.service.js';
import {
  BIG_GPA_CHANGE_THRESHOLD_PCT,
  buildCommentNotification,
  buildNewResultNotification,
  buildVerifiedResultNotification,
  evaluateBigGpaChange,
  evaluateWeeklyTargetOutcome,
} from '../server/modules/notifications/notificationRules.js';

describe('Phase 6 notification rules (deterministic, deduplicated, no AI)', () => {
  it('builds deterministic dedupe keys for new results, verified results, and comments', () => {
    const newA = buildNewResultNotification({
      resultId: 'res-1',
      studentId: 'stu-1',
      studentName: 'Ama',
      institution: 'UB',
      academicYear: '2025-2026',
      semester: 'Semester 1',
    });
    const newB = buildNewResultNotification({
      resultId: 'res-1',
      studentId: 'stu-1',
      studentName: 'Ama',
      institution: 'UB',
      academicYear: '2025-2026',
      semester: 'Semester 1',
    });
    assert.equal(newA.eventType, 'result_new');
    assert.equal(newA.dedupeKey, newB.dedupeKey);
    assert.equal(newA.targetTab, 'results');

    const verA = buildVerifiedResultNotification({
      resultId: 'res-1',
      studentId: 'stu-1',
      studentName: 'Ama',
      academicYear: '2025-2026',
      semester: 'Semester 1',
      verificationStamp: '2026-12-24T08:15:30.123Z',
    });
    const verB = buildVerifiedResultNotification({
      resultId: 'res-1',
      studentId: 'stu-1',
      studentName: 'Ama',
      academicYear: '2025-2026',
      semester: 'Semester 1',
      verificationStamp: '2026-12-24T08:15:30.999Z',
    });
    assert.equal(verA.eventType, 'result_verified');
    assert.equal(verA.dedupeKey, verB.dedupeKey);

    const parentComment = buildCommentNotification({
      commentId: 'c-1',
      resultId: 'res-1',
      studentId: 'stu-1',
      authorName: 'Parent One',
      authorRole: 'parent',
      academicYear: '2025-2026',
      semester: 'Semester 1',
      body: '  Great improvement   in Calculus   this semester! ',
    });
    assert.equal(parentComment.eventType, 'comment_new');
    assert.equal(parentComment.dedupeKey, 'comment_new:c-1');
    assert.match(parentComment.title, /commented on/);
    assert.match(parentComment.message, /Great improvement in Calculus this semester!/);

    const studentReply = buildCommentNotification({
      commentId: 'c-2',
      resultId: 'res-1',
      studentId: 'stu-1',
      authorName: 'Ama',
      authorRole: 'student',
      academicYear: '2025-2026',
      semester: 'Semester 1',
      body: 'Thank you!',
    });
    assert.match(studentReply.title, /replied on/);
  });

  it('triggers big GPA change only at >= 10% of scale maximum', () => {
    assert.equal(BIG_GPA_CHANGE_THRESHOLD_PCT, 10);

    // 3.0 -> 3.3 on /4.0 scale is +7.5% -> below threshold
    const smallShift = evaluateBigGpaChange({
      studentId: 'stu-1',
      studentName: 'Ama',
      resultId: 'res-2',
      maxGpa: 4,
      prevSemesterLabel: 'Sem 1',
      prevGpa: 3.0,
      latestSemesterLabel: 'Sem 2',
      latestGpa: 3.3,
    });
    assert.equal(smallShift, null);

    // 3.0 -> 3.4 on /4.0 scale is +10.0% -> triggers "up"
    const bigUp = evaluateBigGpaChange({
      studentId: 'stu-1',
      studentName: 'Ama',
      resultId: 'res-2',
      maxGpa: 4,
      prevSemesterLabel: 'Sem 1',
      prevGpa: 3.0,
      latestSemesterLabel: 'Sem 2',
      latestGpa: 3.4,
    });
    assert.ok(bigUp);
    assert.equal(bigUp.eventType, 'gpa_change');
    assert.equal(bigUp.targetTab, 'gpa');
    assert.match(bigUp.title, /up/i);
    assert.match(bigUp.message, /\+10\.0%/);

    // 15 -> 12 on /20 scale is -15.0% -> triggers "down"
    const bigDown = evaluateBigGpaChange({
      studentId: 'stu-1',
      studentName: 'Ama',
      resultId: 'res-3',
      maxGpa: 20,
      prevSemesterLabel: 'Sem 1',
      prevGpa: 15,
      latestSemesterLabel: 'Sem 2',
      latestGpa: 12,
    });
    assert.ok(bigDown);
    assert.match(bigDown.title, /down/i);
    assert.match(bigDown.message, /-15\.0%/);

    // Invalid maxGpa returns null safely
    assert.equal(
      evaluateBigGpaChange({
        studentId: 'stu-1',
        studentName: 'Ama',
        resultId: 'res-4',
        maxGpa: 0,
        prevSemesterLabel: 'Sem 1',
        prevGpa: 2,
        latestSemesterLabel: 'Sem 2',
        latestGpa: 4,
      }),
      null,
    );
  });

  it('evaluates weekly target hit vs missed with stable per-week dedupe keys', () => {
    const hit = evaluateWeeklyTargetOutcome({
      studentId: 'stu-1',
      studentName: 'Ama',
      weekStart: '2026-12-14',
      weekEnd: '2026-12-20',
      weekMinutes: 600,
      weeklyTargetMinutes: 600,
    });
    assert.ok(hit);
    assert.equal(hit.eventType, 'weekly_target_hit');
    assert.equal(hit.dedupeKey, 'weekly_target:stu-1:2026-12-14:hit');
    assert.equal(hit.targetTab, 'focus');
    assert.match(hit.message, /10h vs 10h/);

    const missed = evaluateWeeklyTargetOutcome({
      studentId: 'stu-1',
      studentName: 'Ama',
      weekStart: '2026-12-14',
      weekEnd: '2026-12-20',
      weekMinutes: 450,
      weeklyTargetMinutes: 600,
    });
    assert.ok(missed);
    assert.equal(missed.eventType, 'weekly_target_missed');
    assert.equal(missed.dedupeKey, 'weekly_target:stu-1:2026-12-14:missed');
    assert.match(missed.message, /7\.5h of 10h/);

    assert.equal(
      evaluateWeeklyTargetOutcome({
        studentId: 'stu-1',
        studentName: 'Ama',
        weekStart: '2026-12-14',
        weekEnd: '2026-12-20',
        weekMinutes: 120,
        weeklyTargetMinutes: 0,
      }),
      null,
    );
  });
});

describe('Phase 6 backup status parsing and safe file reading', () => {
  it('parses valid ok and failed status JSON while stripping unsafe archive paths', () => {
    const ok = parseBackupStatusJson(
      JSON.stringify({
        status: 'ok',
        lastSuccessAt: '2026-12-24T04:00:00Z',
        lastAttemptAt: '2026-12-24T04:00:00Z',
        lastArchiveName: '../../etc/fams_backup_2026-12-24T04-00-00Z.tar.gz',
        lastArchiveSizeBytes: 123456,
        archiveCount: 5,
        lastError: null,
      }),
    );
    assert.equal(ok.available, true);
    assert.equal(ok.status, 'ok');
    assert.equal(ok.lastArchiveName, 'fams_backup_2026-12-24T04-00-00Z.tar.gz');
    assert.equal(ok.lastArchiveSizeBytes, 123456);
    assert.equal(ok.archiveCount, 5);
    assert.equal(ok.retentionLimit, BACKUP_RETENTION_LIMIT);

    const failed = parseBackupStatusJson(
      JSON.stringify({
        status: 'failed',
        lastSuccessAt: '2026-12-23T04:00:00Z',
        lastAttemptAt: '2026-12-24T04:00:00Z',
        lastArchiveName: 'fams_backup_2026-12-23T04-00-00Z.tar.gz',
        lastArchiveSizeBytes: 98765,
        archiveCount: 14,
        lastError: 'pg_dump failed: connection refused',
      }),
    );
    assert.equal(failed.status, 'failed');
    assert.equal(failed.lastSuccessAt, '2026-12-23T04:00:00Z');
    assert.equal(failed.lastError, 'pg_dump failed: connection refused');

    const malformed = parseBackupStatusJson('{not-json');
    assert.equal(malformed.available, false);
    assert.equal(malformed.status, 'failed');
  });

  it('reads last_backup.json safely and handles missing directory', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fams-backup-test-'));
    try {
      const missing = getBackupStatus(tmpDir);
      assert.equal(missing.available, false);
      assert.equal(missing.status, 'none');

      fs.writeFileSync(
        path.join(tmpDir, 'last_backup.json'),
        JSON.stringify({
          status: 'ok',
          lastSuccessAt: '2026-12-24T02:00:00Z',
          lastAttemptAt: '2026-12-24T02:00:00Z',
          lastArchiveName: 'fams_backup_2026-12-24T02-00-00Z.tar.gz',
          lastArchiveSizeBytes: 4096,
          archiveCount: 1,
          lastError: null,
        }),
        'utf8',
      );
      const present = getBackupStatus(tmpDir);
      assert.equal(present.available, true);
      assert.equal(present.status, 'ok');
      assert.equal(present.archiveCount, 1);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
