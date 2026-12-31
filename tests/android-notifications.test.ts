import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import type pg from 'pg';
import { createApp } from '../server/app.js';
import { hashSessionToken } from '../server/modules/auth/session.js';
import { createStorageHandle } from '../server/modules/results/storage.js';
import { applyAndroidNotificationsConfig } from '../scripts/android-notifications-config.mjs';
import {
  DEFAULT_APP_NOTIFICATION_PREFERENCES,
  MAX_NON_ALARM_PER_DAY,
  buildAdminAiProvidersFailing,
  buildAdminBackupFailed,
  buildAdminBackupMissing2Days,
  buildAdminRepeatedFailedLogins,
  buildAdminStorageLow,
  buildAdminToolPendingApproval,
  buildAppCommentNotification,
  buildAppGpaChangeForParent,
  buildAppNewResultForParent,
  buildAppVerifiedResultForParent,
  buildAppVersionAvailable,
  buildBadgeEarnedForStudent,
  buildCaReminderForStudent,
  buildCourseFailedForParent,
  buildDailyStudySummaryForParent,
  buildDeadlineReminderForStudent,
  buildFamilyGoalReached,
  buildGentleNoStudy3DaysForParent,
  buildNoCoursesNewSemesterForStudent,
  buildPlannerReadyMorningForStudent,
  buildResitOrCarryOverUpcoming,
  buildResitPassedForParent,
  buildResultEditedAfterVerifyForParent,
  buildResultUnverified2dForStudent,
  buildStreakAtRiskForStudent,
  buildStreakMilestoneForStudent,
  buildStudyFinishedForParent,
  buildStudyStartedForParent,
  buildWeeklyChampionForStudent,
  buildWeeklySummaryForParent,
  buildWeeklyTargetNearlyReached,
  buildWrappedUnlockedForStudent,
  getDoualaClockParts,
  isEventAllowedForRecipient,
  isWithinQuietHours,
  normalizeHhmm,
  planNotificationDeliveryBatch,
  redactMarksAndGpa,
  type FeedNotificationItem,
} from '../server/modules/notifications/appNotificationRules.js';
import {
  BOOT_GRACE_MS,
  MIN_AWAY_FOR_ARRIVAL_MS,
  evaluateHomeArrival,
  getUsualReturnWindow,
  isWithinUsualReturnWindow,
  resolveAutoReturnApplyPlan,
  type AutoReturnRoutineSettings,
  type HomeArrivalState,
} from '../server/modules/notifications/autoReturnRules.js';
import { buildStudyAlarmSchedule, doualaLocalToUtcMs } from '../src/lib/androidNotifications.js';
import type { PlannerDayPlanDTO, PlannerSettingsDTO } from '../src/types.js';

function makeFeedItem(overrides: Partial<FeedNotificationItem>): FeedNotificationItem {
  return {
    id: overrides.id ?? '00000000-0000-4000-8000-000000000001',
    source: 'app',
    eventType: 'result_new',
    channel: 'results',
    groupKey: null,
    title: 'Sample update',
    message: 'Sample message',
    lockScreenTitle: 'FAMS update',
    lockScreenMessage: 'Open FAMS to view securely.',
    targetTab: 'home',
    relatedStudentId: null,
    relatedResultId: null,
    isRead: false,
    deliveredAt: null,
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

describe('Android-only notification rules', () => {
  it('blocks private student signals from parents and admin alerts from non-admins', () => {
    for (const priv of ['energy_checkin', 'quiz_result', 'quiz_attempt', 'ai_chat', 'companion_chat', 'mood_checkin']) {
      assert.equal(isEventAllowedForRecipient(priv, 'parent'), false, `${priv} must never reach parent`);
    }
    for (const adminEv of ['backup_failed', 'backup_missing_2d', 'storage_low', 'ai_providers_failing', 'tool_pending_approval', 'repeated_failed_logins']) {
      assert.equal(isEventAllowedForRecipient(adminEv, 'student'), false);
      assert.equal(isEventAllowedForRecipient(adminEv, 'parent'), false);
      assert.equal(isEventAllowedForRecipient(adminEv, 'admin'), true);
    }
  });

  it('hides marks, percentages, GPA values, and letter grades from lock-screen text', () => {
    const redacted = redactMarksAndGpa('GPA: 3.45 (82%) 16/20 grade A+');
    assert.ok(!/3\.45|82%|16\/20|grade A\+/i.test(redacted));

    const newRes = buildAppNewResultForParent({
      resultId: 'r-1',
      studentId: 's-1',
      studentName: 'Jordan',
      academicYear: '2026/2027',
      semester: 'First Semester',
    });
    assert.equal(newRes.lockScreenTitle, 'New result for Jordan');

    const gpa = buildAppGpaChangeForParent({
      resultId: 'r-1',
      studentId: 's-1',
      studentName: 'Jordan',
      direction: 'down',
      prevGpa: 3.6,
      latestGpa: 2.9,
      maxGpa: 4.0,
      latestSemesterLabel: '2026/2027 Sem 1',
    });
    assert.ok(!/3\.6|2\.9|4\.0/.test(gpa.lockScreenTitle + ' ' + gpa.lockScreenMessage));

    const failed = buildCourseFailedForParent({
      resultId: 'r-1',
      studentId: 's-1',
      studentName: 'Jordan',
      courseCode: 'CSC201',
      courseName: 'Algorithms',
    });
    assert.ok(!/fail|shame|lazy/i.test(failed.lockScreenTitle + ' ' + failed.lockScreenMessage));
  });

  it('throttles study-started alerts to at most 1 per child per hour in Africa/Douala', () => {
    const t1 = Date.parse('2026-10-12T15:05:00Z'); // 16:05 Douala
    const t2 = Date.parse('2026-10-12T15:55:00Z'); // 16:55 Douala (same hour)
    const t3 = Date.parse('2026-10-12T16:05:00Z'); // 17:05 Douala (next hour)

    const a = buildStudyStartedForParent({ studentId: 's-1', studentName: 'Jordan', courseCode: 'MAT101', courseName: 'Calculus', startedAtMs: t1 });
    const b = buildStudyStartedForParent({ studentId: 's-1', studentName: 'Jordan', courseCode: 'PHY102', courseName: 'Physics', startedAtMs: t2 });
    const c = buildStudyStartedForParent({ studentId: 's-1', studentName: 'Jordan', courseCode: 'PHY102', courseName: 'Physics', startedAtMs: t3 });

    assert.equal(a.dedupeKey, b.dedupeKey);
    assert.notEqual(b.dedupeKey, c.dedupeKey);
  });

  it('builds all required Phase 3 event drafts with valid channels and dedupe keys', () => {
    const all = [
      buildStudyFinishedForParent({ sessionId: 'fs1', studentId: 's1', studentName: 'A', courseCode: 'M1', durationSeconds: 2700 }),
      buildDailyStudySummaryForParent({ studentId: 's1', studentName: 'A', dateKey: '2026-10-12', totalMinutes: 90, sessionCount: 2 }),
      buildAppVerifiedResultForParent({ resultId: 'r1', studentId: 's1', studentName: 'A', academicYear: '2026/2027', semester: 'First Semester', verificationStamp: '2026-10-12T10:00:00Z' }),
      buildResultEditedAfterVerifyForParent({ resultId: 'r1', studentId: 's1', studentName: 'A', courseCode: 'M1', stamp: '2026-10-12T12:00:00Z' }),
      buildResitPassedForParent({ resultId: 'r1', studentId: 's1', studentName: 'A', courseCode: 'M1', courseName: 'Math' }),
      buildAppCommentNotification({ commentId: 'c1', resultId: 'r1', studentId: 's1', authorName: 'Parent', authorRole: 'parent', academicYear: '2026/2027', semester: 'First Semester', body: 'Proud of you!' }),
      buildWeeklySummaryForParent({ studentId: 's1', studentName: 'A', weekStart: '2026-10-12', weekMinutes: 300, weeklyTargetMinutes: 600, sessionCount: 5 }),
      buildGentleNoStudy3DaysForParent({ studentId: 's1', studentName: 'A', dateKey: '2026-10-12' }),
      buildResultUnverified2dForStudent({ resultId: 'r1', studentId: 's1', academicYear: '2026/2027', semester: 'First Semester' }),
      buildDeadlineReminderForStudent({ deadlineId: 'd1', studentId: 's1', kind: 'exam', courseCode: 'M1', title: 'Midterm', daysLeft: 7 }),
      buildDeadlineReminderForStudent({ deadlineId: 'd1', studentId: 's1', kind: 'assignment', courseCode: 'M1', title: 'Lab 2', daysLeft: 3 }),
      buildDeadlineReminderForStudent({ deadlineId: 'd1', studentId: 's1', kind: 'exam', courseCode: 'M1', title: 'Final', daysLeft: 1 }),
      buildCaReminderForStudent({ studentId: 's1', weekKey: '2026-W42', missingCount: 2 }),
      buildNoCoursesNewSemesterForStudent({ studentId: 's1', academicYear: '2026/2027', semester: 'Second Semester', weekKey: '2026-W42' }),
      buildStreakAtRiskForStudent({ studentId: 's1', dateKey: '2026-10-12', streakDays: 5 }),
      buildStreakMilestoneForStudent({ studentId: 's1', streakDays: 7 }),
      buildBadgeEarnedForStudent({ studentId: 's1', badgeKey: 'hours_10', badgeTitle: '10-Hour Scholar', badgeDescription: 'Nice work!' }),
      buildWeeklyChampionForStudent({ studentId: 's1', weekStart: '2026-10-05', weekLabel: 'Oct 5–11' }),
      buildFamilyGoalReached({ weekStart: '2026-10-12', targetHours: 25, rewardText: 'Pizza night', recipientId: 'u1' }),
      buildWrappedUnlockedForStudent({ studentId: 's1', periodId: 'p1', label: 'Sem 1' }),
      buildPlannerReadyMorningForStudent({ studentId: 's1', dateKey: '2026-10-12', blockCount: 3 }),
      buildWeeklyTargetNearlyReached({ studentId: 's1', weekStart: '2026-10-12', remainingMinutes: 45, pct: 85 }),
      buildResitOrCarryOverUpcoming({ studentId: 's1', kind: 'resit', courseCode: 'M1', courseName: 'Math', weekKey: '2026-W42' }),
      buildResitOrCarryOverUpcoming({ studentId: 's1', kind: 'carry_over', courseCode: 'M2', courseName: 'Stats', weekKey: '2026-W42' }),
      buildAdminBackupFailed('2026-10-12', 'disk full'),
      buildAdminBackupMissing2Days('2026-10-12', 3),
      buildAdminStorageLow('2026-10-12', 200, 5),
      buildAdminAiProvidersFailing('2026-10-12', 2),
      buildAdminToolPendingApproval({ toolId: 't1', toolName: 'Quiz Helper', versionNumber: 1 }),
      buildAdminRepeatedFailedLogins({ hourBucket: '2026-10-12T10', attemptCount: 6, usernameHint: 'test' }),
      buildAppVersionAvailable({ releaseId: 'rel1', versionName: '1.2.0', versionCode: 12 }),
    ];

    const validChannels = new Set(['study_alarms', 'results', 'parent_activity', 'achievements', 'deadlines', 'system']);
    for (const draft of all) {
      assert.ok(validChannels.has(draft.channel));
      assert.ok(draft.dedupeKey.startsWith('app:'));
      assert.ok(draft.title.length > 0 && draft.message.length > 0);
      assert.ok(draft.lockScreenTitle.length > 0 && draft.lockScreenMessage.length > 0);
    }
  });

  it('evaluates Africa/Douala quiet hours (default 22:00-06:00)', () => {
    assert.equal(isWithinQuietHours('22:00', '22:00', '06:00'), true);
    assert.equal(isWithinQuietHours('23:45', '22:00', '06:00'), true);
    assert.equal(isWithinQuietHours('05:59', '22:00', '06:00'), true);
    assert.equal(isWithinQuietHours('06:00', '22:00', '06:00'), false);
    assert.equal(isWithinQuietHours('14:30', '22:00', '06:00'), false);

    // 22:30 Douala == 21:30 UTC
    const clock = getDoualaClockParts(Date.parse('2026-10-12T21:30:00Z'));
    assert.equal(clock.hhmm, '22:30');
  });

  it('enforces max 5 non-alarm/day cap, grouping, quiet hours, and anti-burst stale suppression', () => {
    const noonUtc = Date.parse('2026-10-12T11:00:00Z'); // 12:00 Douala
    const staleIso = new Date(noonUtc - 24 * 60 * 60 * 1000).toISOString();
    const freshIso = new Date(noonUtc - 5 * 60 * 1000).toISOString();

    const items: FeedNotificationItem[] = [
      // Stale alert should NOT burst
      makeFeedItem({ id: 'stale-1', createdAt: staleIso, groupKey: 'g-stale' }),
      // 3 grouped alerts -> 1 notification counting as 1 toward cap
      makeFeedItem({ id: 'grp-1', createdAt: freshIso, groupKey: 'comments:r1', title: 'Comment 1' }),
      makeFeedItem({ id: 'grp-2', createdAt: freshIso, groupKey: 'comments:r1', title: 'Comment 2' }),
      makeFeedItem({ id: 'grp-3', createdAt: freshIso, groupKey: 'comments:r1', title: 'Comment 3' }),
      // 6 more distinct alerts -> only 4 more fit under cap of 5
      ...Array.from({ length: 6 }, (_, i) =>
        makeFeedItem({ id: `u-${i}`, createdAt: freshIso, groupKey: `uniq:${i}`, title: `Update ${i}` }),
      ),
    ];

    const plan = planNotificationDeliveryBatch(items, {
      nowMs: noonUtc,
      preferences: DEFAULT_APP_NOTIFICATION_PREFERENCES,
      alreadyPushedToday: 0,
    });

    assert.equal(plan.pushGroups.length, MAX_NON_ALARM_PER_DAY);
    assert.ok(plan.inboxOnlyIds.includes('stale-1'));
    const grouped = plan.pushGroups.find((g) => g.groupId === 'grp:comments:r1');
    assert.ok(grouped);
    assert.equal(grouped.count, 3);
    assert.equal(plan.remainingDailyBudget, 0);

    // During quiet hours (23:00 Douala), non-alarm items are held in inbox
    const nightUtc = Date.parse('2026-10-12T22:00:00Z');
    const nightPlan = planNotificationDeliveryBatch(
      [makeFeedItem({ id: 'n-1', createdAt: new Date(nightUtc - 60_000).toISOString() })],
      { nowMs: nightUtc, preferences: DEFAULT_APP_NOTIFICATION_PREFERENCES, alreadyPushedToday: 0 },
    );
    assert.equal(nightPlan.quietHoursActive, true);
    assert.equal(nightPlan.pushGroups.length, 0);
    assert.deepEqual(nightPlan.inboxOnlyIds, ['n-1']);
  });
});

describe('Study alarm scheduler (offline, Africa/Douala)', () => {
  it('schedules 10-min heads-up and start alarms for today+tomorrow while skipping school hours, bedtime, and dismissed/done blocks', () => {
    const nowMs = doualaLocalToUtcMs('2026-10-12', '12:00');
    const settings: PlannerSettingsDTO = {
      usualLeaveTime: '07:30',
      usualReturnTime: '15:30',
      bedtime: '22:00',
      wakeTime: '06:30',
      weekdaySchoolHours: {
        '1': { enabled: true, startTime: '07:30', endTime: '15:30' },
        '2': { enabled: true, startTime: '07:30', endTime: '15:30' },
      },
      meals: [],
      preferredSessions: ['afternoon', 'night'],
      sessionWindows: {
        morning: { startTime: '07:00', endTime: '12:00' },
        afternoon: { startTime: '12:00', endTime: '18:00' },
        night: { startTime: '18:00', endTime: '22:00' },
      },
      preferredBlockMinutes: 45,
      fixedCommitments: [],
      relaxationActivities: [],
      updatedAt: null,
    };

    const days: PlannerDayPlanDTO[] = [
      {
        id: 'plan-today',
        planDate: '2026-10-12',
        dayType: 'school_day',
        isSchoolDay: true,
        capMinutes: 180,
        plannedStudyMinutes: 90,
        summaryNote: '',
        planSource: 'rules',
        generatedAt: new Date(nowMs).toISOString(),
        items: [
          {
            id: 'school-overlap',
            planId: 'plan-today',
            sortOrder: 1,
            itemType: 'study',
            sessionPeriod: 'afternoon',
            subjectKey: 'MAT',
            courseCode: 'MAT101',
            courseName: 'Math',
            creditValue: 3,
            title: 'Math during school',
            startTime: '14:00',
            endTime: '14:45',
            durationMinutes: 45,
            priorityScore: 1,
            reason: '',
            status: 'accepted',
            focusSessionId: null,
            respondedAt: null,
          },
          {
            id: 'valid-today',
            planId: 'plan-today',
            sortOrder: 2,
            itemType: 'study',
            sessionPeriod: 'afternoon',
            subjectKey: 'PHY',
            courseCode: 'PHY102',
            courseName: 'Physics',
            creditValue: 3,
            title: 'Mechanics',
            startTime: '16:30',
            endTime: '17:15',
            durationMinutes: 45,
            priorityScore: 1,
            reason: '',
            status: 'accepted',
            focusSessionId: null,
            respondedAt: null,
          },
          {
            id: 'dismissed-item',
            planId: 'plan-today',
            sortOrder: 3,
            itemType: 'study',
            sessionPeriod: 'night',
            subjectKey: 'CSC',
            courseCode: 'CSC101',
            courseName: 'CS',
            creditValue: 3,
            title: 'Dismissed block',
            startTime: '19:00',
            endTime: '19:45',
            durationMinutes: 45,
            priorityScore: 1,
            reason: '',
            status: 'dismissed',
            focusSessionId: null,
            respondedAt: null,
          },
          {
            id: 'after-bedtime',
            planId: 'plan-today',
            sortOrder: 4,
            itemType: 'study',
            sessionPeriod: 'night',
            subjectKey: 'ENG',
            courseCode: 'ENG101',
            courseName: 'English',
            creditValue: 2,
            title: 'Too late',
            startTime: '22:15',
            endTime: '23:00',
            durationMinutes: 45,
            priorityScore: 1,
            reason: '',
            status: 'pending',
            focusSessionId: null,
            respondedAt: null,
          },
        ],
      },
      {
        id: 'plan-tomorrow',
        planDate: '2026-10-13',
        dayType: 'school_day',
        isSchoolDay: true,
        capMinutes: 120,
        plannedStudyMinutes: 45,
        summaryNote: '',
        planSource: 'rules',
        generatedAt: new Date(nowMs).toISOString(),
        items: [
          {
            id: 'valid-tomorrow',
            planId: 'plan-tomorrow',
            sortOrder: 1,
            itemType: 'study',
            sessionPeriod: 'night',
            subjectKey: 'CHE',
            courseCode: 'CHE101',
            courseName: 'Chemistry',
            creditValue: 3,
            title: 'Organic review',
            startTime: '18:00',
            endTime: '18:45',
            durationMinutes: 45,
            priorityScore: 1,
            reason: '',
            status: 'pending',
            focusSessionId: null,
            respondedAt: null,
          },
        ],
      },
    ];

    const alarms = buildStudyAlarmSchedule(days, settings, nowMs);
    assert.equal(alarms.length, 4); // 2 valid blocks x (heads_up + start)
    assert.deepEqual(
      alarms.map((a) => `${a.itemId}:${a.kind}`),
      [
        'valid-today:heads_up',
        'valid-today:start',
        'valid-tomorrow:heads_up',
        'valid-tomorrow:start',
      ],
    );
    assert.equal(alarms[1].triggerAtMs - alarms[0].triggerAtMs, 10 * 60 * 1000);
  });
});

describe('Android CI injection script & web bell isolation', () => {
  it('injects native plugin, manifest entries, and WorkManager idempotently while keeping network config', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fams-android-notif-'));
    try {
      const realRepo = process.cwd();
      const srcJava = path.join(realRepo, 'android-native', 'java', 'com', 'family', 'fams', 'notifications');
      const tmpSrcJava = path.join(tmp, 'android-native', 'java', 'com', 'family', 'fams', 'notifications');
      fs.mkdirSync(tmpSrcJava, { recursive: true });
      for (const f of fs.readdirSync(srcJava)) {
        fs.copyFileSync(path.join(srcJava, f), path.join(tmpSrcJava, f));
      }

      const mainDir = path.join(tmp, 'android', 'app', 'src', 'main', 'java', 'com', 'family', 'fams');
      fs.mkdirSync(mainDir, { recursive: true });
      fs.writeFileSync(
        path.join(mainDir, 'MainActivity.java'),
        'package com.family.fams;\nimport com.getcapacitor.BridgeActivity;\npublic class MainActivity extends BridgeActivity {}\n',
      );
      fs.writeFileSync(
        path.join(tmp, 'android', 'app', 'src', 'main', 'AndroidManifest.xml'),
        '<?xml version="1.0" encoding="utf-8"?>\n<manifest xmlns:android="http://schemas.android.com/apk/res/android">\n    <application android:networkSecurityConfig="@xml/network_security_config">\n    </application>\n</manifest>\n',
      );
      fs.writeFileSync(
        path.join(tmp, 'android', 'app', 'build.gradle'),
        'dependencies {\n    implementation project(":capacitor-android")\n}\n',
      );

      const first = applyAndroidNotificationsConfig(tmp);
      assert.equal(first.copiedJavaFiles, 12);
      applyAndroidNotificationsConfig(tmp); // second run must be idempotent

      const manifest = fs.readFileSync(path.join(tmp, 'android', 'app', 'src', 'main', 'AndroidManifest.xml'), 'utf8');
      assert.ok(manifest.includes('android:networkSecurityConfig="@xml/network_security_config"'));
      assert.equal((manifest.match(/POST_NOTIFICATIONS/g) ?? []).length, 1);
      assert.equal((manifest.match(/FamsBootReceiver/g) ?? []).length, 1);
      assert.equal((manifest.match(/FamsHomeArrivalReceiver/g) ?? []).length, 1);
      assert.equal((manifest.match(/FamsTimerService/g) ?? []).length, 1);
      assert.equal((manifest.match(/FamsInstantService/g) ?? []).length, 1);
      // Zero GPS or location permissions anywhere
      assert.ok(!manifest.includes('ACCESS_FINE_LOCATION'));
      assert.ok(!manifest.includes('ACCESS_COARSE_LOCATION'));
      assert.ok(!manifest.includes('ACCESS_BACKGROUND_LOCATION'));

      const mainActivity = fs.readFileSync(path.join(mainDir, 'MainActivity.java'), 'utf8');
      assert.equal((mainActivity.match(/registerPlugin\(FamsNotificationsPlugin\.class\)/g) ?? []).length, 1);

      const gradle = fs.readFileSync(path.join(tmp, 'android', 'app', 'build.gradle'), 'utf8');
      assert.equal((gradle.match(/androidx\.work:work-runtime/g) ?? []).length, 1);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('keeps legacy web bell route completely isolated from new Android-only events', () => {
    const webRoute = fs.readFileSync(path.join(process.cwd(), 'server', 'routes', 'notifications.routes.ts'), 'utf8');
    assert.ok(!webRoute.includes('app_notification_events'));
    const workflow = fs.readFileSync(path.join(process.cwd(), '.github', 'workflows', 'android-build.yml'), 'utf8');
    assert.ok(workflow.includes('node scripts/android-network-config.mjs'));
    assert.ok(workflow.includes('node scripts/android-notifications-config.mjs'));
  });
});

describe('Phase 5: Auto Return Time (Android app only, no GPS)', () => {
  const routine: AutoReturnRoutineSettings = {
    usualLeaveTime: '07:30',
    usualReturnTime: '15:30',
    bedtime: '22:00',
    weekdaySchoolHours: {
      '0': { enabled: false, startTime: '07:30', endTime: '15:30' },
      '1': { enabled: true, startTime: '07:30', endTime: '15:30' },
      '2': { enabled: true, startTime: '07:30', endTime: '15:30' },
      '3': { enabled: true, startTime: '07:30', endTime: '13:00' }, // Wednesday early finish
      '4': { enabled: true, startTime: '07:30', endTime: '15:30' },
      '5': { enabled: true, startTime: '07:30', endTime: '15:30' },
      '6': { enabled: false, startTime: '07:30', endTime: '15:30' },
    },
  };

  function emptyState(overrides: Partial<HomeArrivalState> = {}): HomeArrivalState {
    return {
      lastSeenAtHomeMs: 0,
      awaySinceMs: 0,
      lastBootAtMs: 0,
      lastAutoReturnDateKey: '',
      isCurrentlyAtHome: false,
      ...overrides,
    };
  }

  it('is off by default and strictly hidden from parents', () => {
    assert.equal(DEFAULT_APP_NOTIFICATION_PREFERENCES.autoReturnTimeEnabled, false);
    assert.equal(isEventAllowedForRecipient('auto_return_time', 'parent'), false);
    assert.equal(isEventAllowedForRecipient('home_arrival', 'parent'), false);
    assert.equal(isEventAllowedForRecipient('welcome_home', 'parent'), false);
  });

  it('blocks when disabled, for non-students, or when server unreachable / off Wi-Fi', () => {
    const mon1530 = doualaLocalToUtcMs('2026-10-12', '15:30');
    const leftAt0730 = doualaLocalToUtcMs('2026-10-12', '07:30');
    const awayState = emptyState({ lastSeenAtHomeMs: leftAt0730, awaySinceMs: leftAt0730 + 10 * 60_000, isCurrentlyAtHome: false });

    assert.equal(
      evaluateHomeArrival({
        nowMs: mon1530,
        elapsedRealtimeMs: 60 * 60_000,
        autoReturnEnabled: false,
        isStudent: true,
        isOnWifi: true,
        famsServerReachable: true,
        settings: routine,
        state: awayState,
      }).reason,
      'disabled',
    );
    assert.equal(
      evaluateHomeArrival({
        nowMs: mon1530,
        elapsedRealtimeMs: 60 * 60_000,
        autoReturnEnabled: true,
        isStudent: false,
        isOnWifi: true,
        famsServerReachable: true,
        settings: routine,
        state: awayState,
      }).reason,
      'not_student',
    );
    assert.equal(
      evaluateHomeArrival({
        nowMs: mon1530,
        elapsedRealtimeMs: 60 * 60_000,
        autoReturnEnabled: true,
        isStudent: true,
        isOnWifi: true,
        famsServerReachable: false, // foreign Wi-Fi (e.g., school Wi-Fi)
        settings: routine,
        state: awayState,
      }).reason,
      'server_unreachable',
    );
    assert.equal(
      evaluateHomeArrival({
        nowMs: mon1530,
        elapsedRealtimeMs: 60 * 60_000,
        autoReturnEnabled: true,
        isStudent: true,
        isOnWifi: false, // cellular data
        famsServerReachable: false,
        settings: routine,
        state: awayState,
      }).reason,
      'not_on_wifi',
    );
  });

  it('sets baseline on first run without triggering arrival', () => {
    const mon1530 = doualaLocalToUtcMs('2026-10-12', '15:30');
    const res = evaluateHomeArrival({
      nowMs: mon1530,
      elapsedRealtimeMs: 60 * 60_000,
      autoReturnEnabled: true,
      isStudent: true,
      isOnWifi: true,
      famsServerReachable: true,
      triggeredByWifiConnect: true,
      settings: routine,
      state: emptyState(),
    });
    assert.equal(res.shouldTrigger, false);
    assert.equal(res.reason, 'first_observation');
    assert.equal(res.nextState.lastSeenAtHomeMs, mon1530);
    assert.equal(res.nextState.isCurrentlyAtHome, true);
  });

  it('ignores short Wi-Fi drops (< 2h away) and Doze pauses while continuously on home Wi-Fi', () => {
    const mon1500 = doualaLocalToUtcMs('2026-10-12', '15:00');
    const mon1520 = doualaLocalToUtcMs('2026-10-12', '15:20');
    const dropRes = evaluateHomeArrival({
      nowMs: mon1520,
      elapsedRealtimeMs: 3 * 60 * 60_000,
      autoReturnEnabled: true,
      isStudent: true,
      isOnWifi: true,
      famsServerReachable: true,
      triggeredByWifiConnect: true,
      settings: routine,
      state: emptyState({ lastSeenAtHomeMs: mon1500, awaySinceMs: mon1500 + 5 * 60_000, isCurrentlyAtHome: false }),
    });
    assert.equal(dropRes.shouldTrigger, false);
    assert.equal(dropRes.reason, 'short_away_or_drop');

    // Doze paused periodic WorkManager for 3 hours while phone never disconnected from home Wi-Fi
    const mon1230 = doualaLocalToUtcMs('2026-10-12', '12:30');
    const mon1530 = doualaLocalToUtcMs('2026-10-12', '15:30');
    const dozeRes = evaluateHomeArrival({
      nowMs: mon1530,
      elapsedRealtimeMs: 5 * 60 * 60_000,
      autoReturnEnabled: true,
      isStudent: true,
      isOnWifi: true,
      famsServerReachable: true,
      triggeredByWifiConnect: false, // periodic backup, NOT a new Wi-Fi connect
      settings: routine,
      state: emptyState({ lastSeenAtHomeMs: mon1230, awaySinceMs: 0, isCurrentlyAtHome: true }),
    });
    assert.equal(dozeRes.shouldTrigger, false);
    assert.equal(dozeRes.reason, 'already_at_home');
  });

  it('ignores phone restarts even after 2+ hours powered off', () => {
    const mon1200 = doualaLocalToUtcMs('2026-10-12', '12:00');
    const mon1530 = doualaLocalToUtcMs('2026-10-12', '15:30');
    const byUptime = evaluateHomeArrival({
      nowMs: mon1530,
      elapsedRealtimeMs: BOOT_GRACE_MS - 1_000, // just rebooted
      autoReturnEnabled: true,
      isStudent: true,
      isOnWifi: true,
      famsServerReachable: true,
      triggeredByWifiConnect: true,
      settings: routine,
      state: emptyState({ lastSeenAtHomeMs: mon1200, awaySinceMs: mon1200 + 60_000, isCurrentlyAtHome: false }),
    });
    assert.equal(byUptime.shouldTrigger, false);
    assert.equal(byUptime.reason, 'recent_boot');

    const byBroadcast = evaluateHomeArrival({
      nowMs: mon1530,
      elapsedRealtimeMs: 5 * 60 * 60_000,
      autoReturnEnabled: true,
      isStudent: true,
      isOnWifi: true,
      famsServerReachable: true,
      triggeredByWifiConnect: true,
      settings: routine,
      state: emptyState({
        lastSeenAtHomeMs: mon1200,
        awaySinceMs: mon1200 + 60_000,
        lastBootAtMs: mon1530 - 5 * 60_000,
        isCurrentlyAtHome: false,
      }),
    });
    assert.equal(byBroadcast.shouldTrigger, false);
    assert.equal(byBroadcast.reason, 'recent_boot');
    // And after the boot grace expires, lastSeenAtHomeMs was refreshed so it still does NOT fire
    const afterGrace = evaluateHomeArrival({
      nowMs: mon1530 + 20 * 60_000,
      elapsedRealtimeMs: 25 * 60_000,
      autoReturnEnabled: true,
      isStudent: true,
      isOnWifi: true,
      famsServerReachable: true,
      triggeredByWifiConnect: true,
      settings: routine,
      state: byBroadcast.nextState,
    });
    assert.equal(afterGrace.shouldTrigger, false);
  });

  it('triggers once per day after 2+ hours away inside usual return hours (including offline/airplane mode trips)', () => {
    const mon0730 = doualaLocalToUtcMs('2026-10-12', '07:30');
    const mon1545 = doualaLocalToUtcMs('2026-10-12', '15:45');
    // Case A: came back from cellular/school Wi-Fi where awaySinceMs was recorded
    const arrived = evaluateHomeArrival({
      nowMs: mon1545,
      elapsedRealtimeMs: 8 * 60 * 60_000,
      autoReturnEnabled: true,
      isStudent: true,
      isOnWifi: true,
      famsServerReachable: true,
      triggeredByWifiConnect: true,
      settings: routine,
      state: emptyState({ lastSeenAtHomeMs: mon0730, awaySinceMs: mon0730 + 15 * 60_000, isCurrentlyAtHome: false }),
    });
    assert.equal(arrived.shouldTrigger, true);
    assert.equal(arrived.reason, 'arrived');
    assert.equal(arrived.detectedDateKey, '2026-10-12');
    assert.equal(arrived.detectedTimeHhmm, '15:45');
    assert.equal(arrived.nextState.lastAutoReturnDateKey, '2026-10-12');

    // Case B: left again for 2+ hours later the same evening and returned -> MUST NOT trigger a second time today
    const mon1800 = doualaLocalToUtcMs('2026-10-12', '18:00');
    const secondReturn = evaluateHomeArrival({
      nowMs: mon1800,
      elapsedRealtimeMs: 10 * 60 * 60_000,
      autoReturnEnabled: true,
      isStudent: true,
      isOnWifi: true,
      famsServerReachable: true,
      triggeredByWifiConnect: true,
      settings: routine,
      state: {
        ...arrived.nextState,
        lastSeenAtHomeMs: mon1800 - MIN_AWAY_FOR_ARRIVAL_MS - 10_000,
        awaySinceMs: mon1800 - MIN_AWAY_FOR_ARRIVAL_MS,
        isCurrentlyAtHome: false,
      },
    });
    assert.equal(secondReturn.shouldTrigger, false);
    assert.equal(secondReturn.reason, 'already_recorded_today');

    // Case C: phone was in Airplane mode all day (no awaySinceMs), then Wi-Fi connected on arrival
    const airplaneArrival = evaluateHomeArrival({
      nowMs: mon1545,
      elapsedRealtimeMs: 8 * 60 * 60_000,
      autoReturnEnabled: true,
      isStudent: true,
      isOnWifi: true,
      famsServerReachable: true,
      triggeredByWifiConnect: true,
      settings: routine,
      state: emptyState({ lastSeenAtHomeMs: mon0730, awaySinceMs: 0, isCurrentlyAtHome: true }),
    });
    assert.equal(airplaneArrival.shouldTrigger, true);
  });

  it('respects weekday Routine return hours and blocks weekends / too-early / late-night arrivals', () => {
    // Wednesday ends at 13:00 -> window is 11:30–15:30
    const wedWin = getUsualReturnWindow(routine, 3);
    assert.equal(wedWin.isSchoolDay, true);
    assert.equal(isWithinUsualReturnWindow('12:30', 3, routine).ok, true);
    assert.equal(isWithinUsualReturnWindow('09:30', 3, routine).ok, false);
    assert.equal(isWithinUsualReturnWindow('17:00', 3, routine).ok, false);
    // Saturday is disabled
    assert.equal(isWithinUsualReturnWindow('15:30', 6, routine).ok, false);
    assert.equal(isWithinUsualReturnWindow('15:30', 6, routine).reason, 'not_school_day');
    // Late night Monday is blocked
    assert.equal(isWithinUsualReturnWindow('22:15', 1, routine).ok, false);
  });

  it('never overwrites a manual return time entry and preserves the first auto time of the day', () => {
    // 1. Empty check-in -> insert auto (no plan until energy tapped)
    assert.deepEqual(resolveAutoReturnApplyPlan(null, { returnTime: '15:42' }), {
      action: 'insert_auto',
      returnTime: '15:42',
      energy: 'ok',
      shouldBuildPlan: false,
    });
    // 2. Manual entry exists + background arrival pre-fill -> skip!
    assert.deepEqual(
      resolveAutoReturnApplyPlan(
        { returnTime: '16:10', returnTimeSource: 'manual', energy: 'high' },
        { returnTime: '15:42' },
      ),
      { action: 'skip_manual', reason: 'manual_entry_exists' },
    );
    // 3. Manual entry exists + student tapped energy button -> keep manual time, update energy & rebuild plan
    assert.deepEqual(
      resolveAutoReturnApplyPlan(
        { returnTime: '16:10', returnTimeSource: 'manual', energy: 'ok' },
        { returnTime: '15:42', energy: 'low', buildPlan: true },
      ),
      { action: 'update_energy_keep_manual', energy: 'low', shouldBuildPlan: true },
    );
    // 4. Auto entry exists + duplicate ping -> keep first auto time
    assert.deepEqual(
      resolveAutoReturnApplyPlan(
        { returnTime: '15:42', returnTimeSource: 'auto', energy: 'ok' },
        { returnTime: '16:05' },
      ),
      { action: 'skip_duplicate_auto', reason: 'already_auto_filled' },
    );
    // 5. Auto entry exists + student tapped Low/OK/High -> keep auto time, update energy & rebuild plan
    assert.deepEqual(
      resolveAutoReturnApplyPlan(
        { returnTime: '15:42', returnTimeSource: 'auto', energy: 'ok' },
        { returnTime: '16:05', energy: 'high', buildPlan: true },
      ),
      { action: 'update_energy_keep_auto', energy: 'high', shouldBuildPlan: true },
    );
  });
});

describe('Capacitor notification preferences API round-trip & time normalization', () => {
  it('normalizes HH:MM, H:MM, and HH:MM:SS formats cleanly and rejects invalid times', () => {
    assert.equal(normalizeHhmm('22:00'), '22:00');
    assert.equal(normalizeHhmm('7:05'), '07:05');
    assert.equal(normalizeHhmm('21:30:00'), '21:30');
    assert.equal(normalizeHhmm(''), null);
    assert.equal(normalizeHhmm('25:00'), null);
    assert.equal(normalizeHhmm('12:75'), null);
  });

  it('persists toggles and quiet hours (including HH:MM:SS) over Capacitor CORS + Bearer auth', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fams-prefs-test-'));
    const rawToken = 'capacitor-test-token-with-at-least-thirty-two-chars';
    const tokenHash = hashSessionToken(rawToken);
    const prefsByUser = new Map<string, Record<string, unknown>>();

    const fakePool = {
      query: async (sql: string, params: unknown[] = []) => {
        if (sql.includes('FROM sessions s') && sql.includes('INNER JOIN users u')) {
          if (params[0] !== tokenHash) return { rows: [] };
          return {
            rows: [
              {
                session_id: 'sess-1',
                session_expires_at: new Date(Date.now() + 3600_000),
                user_id: 'parent-1',
                username: 'parent1',
                display_name: 'Parent One',
                role: 'parent',
                is_active: true,
                must_change_password: false,
                created_at: new Date(),
                updated_at: new Date(),
                last_login_at: new Date(),
              },
            ],
          };
        }
        if (sql.includes('FROM app_notification_preferences')) {
          const existing = prefsByUser.get(String(params[0]));
          return { rows: existing ? [existing] : [] };
        }
        if (sql.includes('INSERT INTO app_notification_preferences')) {
          const [
            userId,
            studyAlarmsEnabled,
            resultsEnabled,
            parentActivityEnabled,
            achievementsEnabled,
            deadlinesEnabled,
            systemEnabled,
            quietHoursEnabled,
            quietStart,
            quietEnd,
            alarmSoundMode,
            dailyStudySummaryEnabled,
            instantModeEnabled,
            autoReturnTimeEnabled,
          ] = params;
          const row = {
            study_alarms_enabled: studyAlarmsEnabled,
            results_enabled: resultsEnabled,
            parent_activity_enabled: parentActivityEnabled,
            achievements_enabled: achievementsEnabled,
            deadlines_enabled: deadlinesEnabled,
            system_enabled: systemEnabled,
            quiet_hours_enabled: quietHoursEnabled,
            quiet_start: String(quietStart).padEnd(5, ' '),
            quiet_end: String(quietEnd).padEnd(5, ' '),
            alarm_sound_mode: alarmSoundMode,
            daily_study_summary_enabled: dailyStudySummaryEnabled,
            instant_mode_enabled: instantModeEnabled,
            auto_return_time_enabled: autoReturnTimeEnabled,
            updated_at: new Date(),
          };
          prefsByUser.set(String(userId), row);
          return { rows: [row] };
        }
        return { rows: [] };
      },
    } as unknown as pg.Pool;

    const app = createApp({
      pool: fakePool,
      storage: createStorageHandle(tmpDir),
      staticDir: path.join(tmpDir, 'nonexistent-dist'),
      sessionCookieName: 'fams_session',
      sessionTtlHours: 24,
      loginRateLimitWindowMs: 60_000,
      loginRateLimitMaxAttempts: 5,
    });

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const capHeaders = {
        Origin: 'https://localhost',
        Authorization: `Bearer ${rawToken}`,
        'X-Fams-Client': 'capacitor',
      };

      // Preflight OPTIONS check
      const optRes = await fetch(`${baseUrl}/api/app/notifications/preferences`, {
        method: 'OPTIONS',
        headers: {
          Origin: 'https://localhost',
          'Access-Control-Request-Method': 'PUT',
          'Access-Control-Request-Headers': 'Authorization, Content-Type, X-Fams-Client',
        },
      });
      assert.equal(optRes.status, 204);
      assert.equal(optRes.headers.get('access-control-allow-origin'), 'https://localhost');

      // Initial GET returns defaults
      const get1 = await fetch(`${baseUrl}/api/app/notifications/preferences`, {
        headers: capHeaders,
      });
      assert.equal(get1.status, 200);
      const body1 = (await get1.json()) as { preferences: typeof DEFAULT_APP_NOTIFICATION_PREFERENCES };
      assert.equal(body1.preferences.dailyStudySummaryEnabled, true);
      assert.equal(body1.preferences.instantModeEnabled, false);

      // PUT toggles + Android WebView HH:MM:SS quiet hours
      const put1 = await fetch(`${baseUrl}/api/app/notifications/preferences`, {
        method: 'PUT',
        headers: { ...capHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dailyStudySummaryEnabled: false,
          instantModeEnabled: true,
          quietStart: '21:30:00',
          quietEnd: '7:15',
        }),
      });
      assert.equal(put1.status, 200);
      const putBody = (await put1.json()) as { preferences: typeof DEFAULT_APP_NOTIFICATION_PREFERENCES };
      assert.equal(putBody.preferences.dailyStudySummaryEnabled, false);
      assert.equal(putBody.preferences.instantModeEnabled, true);
      assert.equal(putBody.preferences.quietStart, '21:30');
      assert.equal(putBody.preferences.quietEnd, '07:15');

      // Subsequent GET returns persisted state
      const get2 = await fetch(`${baseUrl}/api/app/notifications/preferences`, {
        headers: capHeaders,
      });
      assert.equal(get2.status, 200);
      const body2 = (await get2.json()) as { preferences: typeof DEFAULT_APP_NOTIFICATION_PREFERENCES };
      assert.equal(body2.preferences.dailyStudySummaryEnabled, false);
      assert.equal(body2.preferences.instantModeEnabled, true);
      assert.equal(body2.preferences.quietStart, '21:30');
      assert.equal(body2.preferences.quietEnd, '07:15');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

