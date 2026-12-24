import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { getDoualaWeekBounds } from '../server/modules/focus/doualaTime.js';
import {
  computeOverlapWithDoualaHourWindow,
  computeStudentStreak,
  computeStudentXp,
  computeWeeklyChampionStandings,
  evaluateNightOwl,
  evaluateStudentBadges,
  MAX_DAILY_XP,
  rankBoardEntries,
  type LeagueSessionInput,
} from '../server/modules/league/leagueEngine.js';

function sessionAtWat(
  studentId: string,
  isoWat: string,
  durationMinutes: number,
): LeagueSessionInput {
  // isoWat like "2026-12-21T20:30:00" in Africa/Douala (UTC+1)
  const startedAtMs = Date.parse(`${isoWat}+01:00`);
  const countedSeconds = durationMinutes * 60;
  return {
    studentId,
    startedAtMs,
    endedAtMs: startedAtMs + countedSeconds * 1000,
    countedSeconds,
  };
}

describe('Phase 5 XP calculation & daily cap', () => {
  it('awards 1 XP per focus minute capped at 180 XP per Africa/Douala day', () => {
    const nowMs = Date.parse('2026-12-23T12:00:00+01:00');
    const sessions = [
      // Monday: 240 min across two sessions -> capped at 180 XP
      sessionAtWat('s1', '2026-12-21T09:00:00', 120),
      sessionAtWat('s1', '2026-12-21T15:00:00', 120),
      // Tuesday: 45 min -> 45 XP
      sessionAtWat('s1', '2026-12-22T18:00:00', 45),
      // Wednesday (23:30 UTC Dec 22 = 00:30 WAT Dec 23 -> Wednesday in Africa/Douala): 30 min -> 30 XP
      {
        studentId: 's1',
        startedAtMs: Date.parse('2026-12-22T23:30:00Z'),
        endedAtMs: Date.parse('2026-12-23T00:00:00Z'),
        countedSeconds: 30 * 60,
      },
    ];

    const xp = computeStudentXp(sessions, nowMs);
    assert.equal(xp.dailyXpByDate.get('2026-12-21'), MAX_DAILY_XP);
    assert.equal(xp.dailyXpByDate.get('2026-12-22'), 45);
    assert.equal(xp.dailyXpByDate.get('2026-12-23'), 30);
    assert.equal(xp.todayXp, 30);
    assert.equal(xp.weekXp, 180 + 45 + 30);
    assert.equal(xp.totalXp, 255);
  });

  it('excludes deleted sessions naturally when omitted from input', () => {
    const nowMs = Date.parse('2026-12-23T12:00:00+01:00');
    const xp = computeStudentXp([], nowMs);
    assert.equal(xp.totalXp, 0);
    assert.equal(xp.weekXp, 0);
    assert.equal(xp.todayXp, 0);
  });
});

describe('Phase 5 streaks & automatic weekly freeze', () => {
  it('requires 20+ minutes/day and automatically uses 1 freeze per week', () => {
    const nowMs = Date.parse('2026-12-26T15:00:00+01:00'); // Saturday Dec 26
    const daily = new Map<string, number>([
      ['2026-12-21', 25 * 60], // Mon: qualified (1)
      ['2026-12-22', 19 * 60], // Tue: 19 min -> missed -> auto-freeze used!
      ['2026-12-23', 20 * 60], // Wed: qualified (2)
      ['2026-12-24', 30 * 60], // Thu: qualified (3)
      ['2026-12-25', 25 * 60], // Fri: qualified (4)
      // Sat (today): not studied yet -> must NOT spend freeze or break streak
    ]);

    const res = computeStudentStreak(daily, nowMs);
    assert.equal(res.currentStreak, 4);
    assert.equal(res.longestStreak, 4);
    assert.equal(res.weekStreakDays, 4);
    assert.equal(res.freezeAvailableThisWeek, false);
    assert.equal(res.freezeUsedDateThisWeek, '2026-12-22');
    assert.equal(res.todayQualified, false);
  });

  it('resets streak on a second missed day within the same Monday-Sunday week', () => {
    const nowMs = Date.parse('2026-12-26T15:00:00+01:00'); // Saturday Dec 26
    const daily = new Map<string, number>([
      ['2026-12-21', 30 * 60], // Mon: qualified (1)
      // Tue Dec 22 missed -> freeze #1 used
      ['2026-12-23', 30 * 60], // Wed: qualified (2)
      // Thu Dec 24 missed -> second miss in same week -> streak resets to 0
      ['2026-12-25', 30 * 60], // Fri: qualified (1)
    ]);

    const res = computeStudentStreak(daily, nowMs);
    assert.equal(res.currentStreak, 1);
    assert.equal(res.longestStreak, 2);
    assert.equal(res.weekStreakDays, 3); // Mon, Wed, Fri qualified this week
  });

  it('grants a fresh freeze when a new Monday week begins', () => {
    const nowMs = Date.parse('2026-12-29T12:00:00+01:00'); // Tuesday next week
    const daily = new Map<string, number>([
      ['2026-12-25', 30 * 60], // Fri week 1: qualified (1)
      // Sat week 1 missed -> uses week 1 freeze
      ['2026-12-27', 30 * 60], // Sun week 1: qualified (2)
      // Mon week 2 missed -> uses week 2 freeze!
      ['2026-12-29', 30 * 60], // Tue week 2: qualified (3)
    ]);

    const res = computeStudentStreak(daily, nowMs);
    assert.equal(res.currentStreak, 3);
    assert.equal(res.freezeUsedDateThisWeek, '2026-12-28');
    assert.equal(res.freezeAvailableThisWeek, false);
  });
});

describe('Phase 5 badges (including Night Owl 8pm-11pm rule)', () => {
  it('awards Night Owl strictly for 8pm-11pm study with zero midnight-5am study', () => {
    const week = getDoualaWeekBounds(Date.parse('2026-12-23T12:00:00+01:00'));

    // Evening 20:30-21:30 WAT -> earns Night Owl
    const earned = evaluateNightOwl(
      [sessionAtWat('s1', '2026-12-21T20:30:00', 60)],
      week.startMs,
      week.endMs,
    );
    assert.equal(earned.earned, true);
    assert.equal(earned.eveningMinutes, 60);
    assert.equal(earned.lateNightMinutes, 0);

    // Late-night 01:00-01:30 WAT disqualifies Night Owl even with evening session
    const blocked = evaluateNightOwl(
      [
        sessionAtWat('s1', '2026-12-21T20:30:00', 45),
        sessionAtWat('s1', '2026-12-22T01:00:00', 30),
      ],
      week.startMs,
      week.endMs,
    );
    assert.equal(blocked.earned, false);
    assert.equal(blocked.lateNightMinutes, 30);

    // Afternoon 17:00-19:00 WAT does NOT count for Night Owl
    const tooEarly = evaluateNightOwl(
      [sessionAtWat('s1', '2026-12-21T17:00:00', 120)],
      week.startMs,
      week.endMs,
    );
    assert.equal(tooEarly.earned, false);
    assert.equal(tooEarly.eveningMinutes, 0);

    // Exact overlap helper check across boundary 19:30-20:30 -> 30 min in 20-23 window
    const overlapSec = computeOverlapWithDoualaHourWindow(
      Date.parse('2026-12-21T19:30:00+01:00'),
      Date.parse('2026-12-21T20:30:00+01:00'),
      20,
      23,
    );
    assert.equal(overlapSec, 1800);
  });

  it('evaluates 7-day Fire, Comeback Kid, and Target Crusher badges', () => {
    const week = getDoualaWeekBounds(Date.parse('2026-12-23T12:00:00+01:00'));
    const badges = evaluateStudentBadges({
      sessions: [sessionAtWat('s1', '2026-12-21T20:30:00', 30)],
      weekStartMs: week.startMs,
      weekEndMs: week.endMs,
      longestStreak: 7,
      currentStreak: 7,
      passedResitCount: 1,
      goalPercent: 105,
    });
    assert.equal(badges.every((b) => b.earned), true);
  });
});

describe('Phase 5 ranking, ties & Weekly Champion maths', () => {
  it('uses competition ranking (1, 1, 3), shows X to next spot, and never says "last"', () => {
    const ranked = rankBoardEntries(
      [
        { studentId: 'a', displayName: 'Alice', username: 'alice', value: 10, displayValue: '10h' },
        { studentId: 'b', displayName: 'Bob', username: 'bob', value: 10, displayValue: '10h' },
        { studentId: 'c', displayName: 'Clara', username: 'clara', value: 7.5, displayValue: '7.5h' },
      ],
      (delta) => `${delta.toFixed(1)}h`,
    );

    assert.equal(ranked[0].rank, 1);
    assert.equal(ranked[0].tied, true);
    assert.equal(ranked[1].rank, 1);
    assert.equal(ranked[1].tied, true);
    assert.equal(ranked[2].rank, 3);
    assert.equal(ranked[2].gapToNextLabel, '2.5h to next spot');
    for (const r of ranked) {
      assert.doesNotMatch(r.gapToNextLabel ?? '', /\blast\b/i);
    }
  });

  it('computes Weekly Champion with 40% XP + 40% goal % + 20% streak days and shows the maths', () => {
    const standings = computeWeeklyChampionStandings([
      { studentId: 'a', displayName: 'Alice', username: 'alice', weekXp: 630, goalPct: 100, weekStreakDays: 7 },
      { studentId: 'b', displayName: 'Bob', username: 'bob', weekXp: 630, goalPct: 100, weekStreakDays: 7 },
      { studentId: 'c', displayName: 'Clara', username: 'clara', weekXp: 315, goalPct: 50, weekStreakDays: 3 },
    ]);

    // Alice & Bob: 40%*(50%) + 40%*(100%) + 20%*(100%) = 20 + 40 + 20 = 80.0
    assert.equal(standings[0].rank, 1);
    assert.equal(standings[0].tied, true);
    assert.equal(standings[0].totalScore, 80);
    assert.equal(standings[1].rank, 1);
    assert.equal(standings[1].totalScore, 80);
    assert.match(standings[0].maths, /40%/);
    assert.match(standings[0].maths, /20%/);
    assert.equal(standings[2].rank, 3);
    assert.match(standings[2].gapToNextLabel ?? '', /to next spot$/);
  });
});
