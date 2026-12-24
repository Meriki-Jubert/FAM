import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  FOCUS_TIMEZONE,
  formatDoualaDateKey,
  getCurrentSemesterLabel,
  getDoualaDayBounds,
  getDoualaMonthBounds,
  getDoualaWeekBounds,
} from '../server/modules/focus/doualaTime.js';
import {
  aggregateFocusReports,
  CHECKIN_GRACE_SECONDS,
  CHECKIN_INTERVAL_SECONDS,
  computeBankedSecondsOnAction,
  computeSuggestedWeeklyHours,
  MAX_SESSION_SECONDS,
  reconcileTimerState,
  type FocusSessionStateInput,
} from '../server/modules/focus/timerEngine.js';

function makeSession(overrides: Partial<FocusSessionStateInput> = {}): FocusSessionStateInput {
  const startMs = Date.parse('2026-12-21T08:00:00Z'); // Monday 09:00 Africa/Douala
  return {
    id: 'sess-1',
    studentId: 'stu-1',
    courseCode: 'MTH101',
    courseName: 'Calculus I',
    creditValue: 4,
    source: 'result',
    status: 'running',
    startedAtMs: startMs,
    lastResumedAtMs: startMs,
    accumulatedSeconds: 0,
    lastCheckinAtMs: startMs,
    checkinPromptedAtMs: null,
    pauseReason: null,
    endedAtMs: null,
    endReason: null,
    durationSeconds: 0,
    ...overrides,
  };
}

describe('Phase 4 Africa/Douala timezone & Monday-week boundaries', () => {
  it('uses Africa/Douala (UTC+1) for calendar day rollover', () => {
    assert.equal(FOCUS_TIMEZONE, 'Africa/Douala');
    // 23:30 UTC on Dec 23 is already 00:30 on Dec 24 in Africa/Douala
    const lateUtc = Date.parse('2026-12-23T23:30:00Z');
    assert.equal(formatDoualaDateKey(lateUtc), '2026-12-24');

    const day = getDoualaDayBounds(lateUtc);
    assert.equal(day.label, '2026-12-24');
    assert.equal(day.startMs, Date.parse('2026-12-23T23:00:00Z'));
    assert.equal(day.endMs, Date.parse('2026-12-24T23:00:00Z'));
  });

  it('starts weeks on Monday at 00:00 Africa/Douala', () => {
    // Sunday 22:30 UTC = Sunday 23:30 WAT (still previous week)
    const sundayLateWat = Date.parse('2026-12-20T22:30:00Z');
    const prevWeek = getDoualaWeekBounds(sundayLateWat);
    assert.equal(prevWeek.label, '2026-12-14 to 2026-12-20');

    // Sunday 23:30 UTC = Monday 00:30 WAT (new week already started)
    const mondayEarlyWat = Date.parse('2026-12-20T23:30:00Z');
    const newWeek = getDoualaWeekBounds(mondayEarlyWat);
    assert.equal(newWeek.label, '2026-12-21 to 2026-12-27');
    assert.equal(newWeek.startMs, Date.parse('2026-12-20T23:00:00Z'));
    assert.equal(newWeek.endMs, Date.parse('2026-12-27T23:00:00Z'));
  });

  it('handles December to January month rollover in Africa/Douala', () => {
    const dec31LateUtc = Date.parse('2026-12-31T23:15:00Z'); // Jan 1, 2027 00:15 WAT
    const janBounds = getDoualaMonthBounds(dec31LateUtc);
    assert.equal(janBounds.label, '2027-01');
    assert.equal(janBounds.startMs, Date.parse('2026-12-31T23:00:00Z'));
    assert.equal(janBounds.endMs, Date.parse('2027-01-31T23:00:00Z'));

    const sem = getCurrentSemesterLabel(dec31LateUtc);
    assert.equal(sem, '2026-2027 · First Semester');
  });
});

describe('Phase 4 server timer engine & anti-cheat rules', () => {
  it('computes live elapsed time across running and paused/resumed segments', () => {
    const startMs = Date.parse('2026-12-21T08:00:00Z');
    const s1 = makeSession({ startedAtMs: startMs, lastResumedAtMs: startMs, lastCheckinAtMs: startMs });

    // Pause after 20 minutes
    const pauseAtMs = startMs + 20 * 60 * 1000;
    const pausedBank = computeBankedSecondsOnAction(s1, pauseAtMs);
    assert.equal(pausedBank.accumulatedSeconds, 1200);
    assert.equal(pausedBank.cappedBy3h, false);

    // Resume 2 hours later, check after 10 more minutes (total 30 min = 1800 s)
    const resumeAtMs = pauseAtMs + 2 * 60 * 60 * 1000;
    const s2 = makeSession({
      startedAtMs: startMs,
      lastResumedAtMs: resumeAtMs,
      lastCheckinAtMs: resumeAtMs,
      accumulatedSeconds: pausedBank.accumulatedSeconds,
    });
    const rec = reconcileTimerState(s2, resumeAtMs + 10 * 60 * 1000);
    assert.equal(rec.status, 'running');
    assert.equal(rec.liveElapsedSeconds, 1800);
    assert.equal(rec.checkinPending, false);
    assert.equal(rec.event, null);
  });

  it('triggers "Still studying?" prompt at 45 minutes and clears after check-in', () => {
    const startMs = Date.parse('2026-12-21T08:00:00Z');
    const s = makeSession({ startedAtMs: startMs, lastResumedAtMs: startMs, lastCheckinAtMs: startMs });

    const promptAtMs = startMs + CHECKIN_INTERVAL_SECONDS * 1000;
    const atPrompt = reconcileTimerState(s, promptAtMs);
    assert.equal(atPrompt.status, 'running');
    assert.equal(atPrompt.checkinPending, true);
    assert.equal(atPrompt.checkinPromptedAtMs, promptAtMs);
    assert.equal(atPrompt.checkinDeadlineAtMs, promptAtMs + CHECKIN_GRACE_SECONDS * 1000);
    assert.equal(atPrompt.event, 'checkin_prompted');
    assert.equal(atPrompt.liveElapsedSeconds, 2700);

    // Student replies 2 min into grace window -> anchor resets, prompt clears, time kept
    const replyMs = promptAtMs + 2 * 60 * 1000;
    const afterReply = reconcileTimerState(
      { ...s, lastCheckinAtMs: replyMs, checkinPromptedAtMs: null },
      replyMs + 30 * 1000,
    );
    assert.equal(afterReply.status, 'running');
    assert.equal(afterReply.checkinPending, false);
    assert.equal(afterReply.liveElapsedSeconds, 2700 + 150);
    assert.equal(afterReply.nextCheckinAtMs, replyMs + CHECKIN_INTERVAL_SECONDS * 1000);
  });

  it('auto-pauses after 5 min unanswered prompt and counts time ONLY up to the prompt', () => {
    const startMs = Date.parse('2026-12-21T08:00:00Z');
    const promptAtMs = startMs + CHECKIN_INTERVAL_SECONDS * 1000;
    const deadlineAtMs = promptAtMs + CHECKIN_GRACE_SECONDS * 1000;
    const s = makeSession({
      startedAtMs: startMs,
      lastResumedAtMs: startMs,
      lastCheckinAtMs: startMs,
      checkinPromptedAtMs: promptAtMs,
    });

    // Check right at deadline (50 min after start) and much later (2 hours after start)
    for (const nowMs of [deadlineAtMs, startMs + 2 * 60 * 60 * 1000]) {
      const rec = reconcileTimerState(s, nowMs);
      assert.equal(rec.changed, true);
      assert.equal(rec.status, 'paused');
      assert.equal(rec.pauseReason, 'checkin_timeout');
      assert.equal(rec.event, 'checkin_timeout');
      // Must be strictly 45 min (2700 s), NOT 50 min (3000 s) or 2 hours
      assert.equal(rec.accumulatedSeconds, CHECKIN_INTERVAL_SECONDS);
      assert.equal(rec.durationSeconds, CHECKIN_INTERVAL_SECONDS);
      assert.equal(rec.liveElapsedSeconds, CHECKIN_INTERVAL_SECONDS);
      assert.equal(rec.lastResumedAtMs, null);
    }
  });

  it('auto-stops at exactly 3 hours (10,800 s) even when checked 6 hours later', () => {
    const startMs = Date.parse('2026-12-21T08:00:00Z');
    // Already banked 2h30m (9000 s), resumed 30m left before 3h cap (before next 45m check-in)
    const resumeMs = startMs + 3 * 60 * 60 * 1000;
    const s = makeSession({
      startedAtMs: startMs,
      lastResumedAtMs: resumeMs,
      lastCheckinAtMs: resumeMs,
      accumulatedSeconds: 9000,
    });

    const rec = reconcileTimerState(s, resumeMs + 6 * 60 * 60 * 1000);
    assert.equal(rec.changed, true);
    assert.equal(rec.status, 'completed');
    assert.equal(rec.endReason, 'auto_3h');
    assert.equal(rec.event, 'auto_3h');
    assert.equal(rec.durationSeconds, MAX_SESSION_SECONDS);
    assert.equal(rec.liveElapsedSeconds, MAX_SESSION_SECONDS);
    assert.equal(rec.endedAtMs, resumeMs + 1800 * 1000);
  });

  it('caps manual pause/stop cleanly at 3 hours', () => {
    const startMs = Date.parse('2026-12-21T08:00:00Z');
    const s = makeSession({
      startedAtMs: startMs,
      lastResumedAtMs: startMs,
      lastCheckinAtMs: startMs,
      accumulatedSeconds: 10000,
    });

    const banked = computeBankedSecondsOnAction(s, startMs + 3600 * 1000);
    assert.equal(banked.cappedBy3h, true);
    assert.equal(banked.accumulatedSeconds, MAX_SESSION_SECONDS);
    assert.equal(banked.endedAtMs, startMs + 800 * 1000);
  });
});

describe('Phase 4 reports and suggested weekly hours', () => {
  it('aggregates today, Monday-start week, and month per course in Africa/Douala', () => {
    // Now: Monday 2026-12-21 10:00 WAT (09:00 UTC)
    const nowMs = Date.parse('2026-12-21T09:00:00Z');
    const totals = aggregateFocusReports(
      [
        // Sunday 23:30 UTC = Monday 00:30 WAT -> counts in TODAY, THIS WEEK, and MONTH
        {
          courseCode: 'MTH101',
          courseName: 'Calculus I',
          startedAtMs: Date.parse('2026-12-20T23:30:00Z'),
          countedSeconds: 3600,
        },
        // Sunday 22:00 UTC = Sunday 23:00 WAT -> previous week, SAME month only
        {
          courseCode: 'CSC102',
          courseName: 'Algorithms',
          startedAtMs: Date.parse('2026-12-20T22:00:00Z'),
          countedSeconds: 1800,
        },
        // November 2026 -> outside month
        {
          courseCode: 'PHY101',
          courseName: 'Physics',
          startedAtMs: Date.parse('2026-11-28T10:00:00Z'),
          countedSeconds: 5000,
        },
      ],
      nowMs,
    );

    assert.equal(totals.dayLabel, '2026-12-21');
    assert.equal(totals.weekLabel, '2026-12-21 to 2026-12-27');
    assert.equal(totals.monthLabel, '2026-12');
    assert.equal(totals.todaySeconds, 3600);
    assert.equal(totals.weekSeconds, 3600);
    assert.equal(totals.monthSeconds, 5400);
    assert.equal(totals.courses.length, 2);
    assert.equal(totals.courses[0].courseCode, 'MTH101');
    assert.equal(totals.courses[0].weekSeconds, 3600);
    assert.equal(totals.courses[1].courseCode, 'CSC102');
    assert.equal(totals.courses[1].weekSeconds, 0);
    assert.equal(totals.courses[1].monthSeconds, 1800);
  });

  it('suggests more hours for weak, high-credit courses and explains why', () => {
    const suggestions = computeSuggestedWeeklyHours(
      [
        {
          courseCode: 'CSC201',
          courseName: 'Data Structures',
          creditValue: 6,
          grade: 'F',
          percentMark: 38,
          earnsCredit: false,
          currentWeekSeconds: 3600,
        },
        {
          courseCode: 'ENG101',
          courseName: 'Technical Writing',
          creditValue: 2,
          grade: 'A',
          percentMark: 88,
          earnsCredit: true,
          currentWeekSeconds: 1800,
        },
      ],
      600, // 10 hours/week target
    );

    assert.equal(suggestions.length, 2);
    assert.equal(suggestions[0].courseCode, 'CSC201');
    assert.equal(suggestions[0].isWeak, true);
    assert.ok(suggestions[0].suggestedHours > suggestions[1].suggestedHours);
    assert.match(suggestions[0].reason, /weak/i);
    assert.match(suggestions[0].reason, /6 cr/i);
    assert.match(suggestions[1].reason, /strong/i);
  });
});
