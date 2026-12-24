import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { getDoualaWeekBounds } from '../server/modules/focus/doualaTime.js';
import {
  computeOverlapWithDoualaHourWindow,
  computeStudentStreak,
  computeStudentXp,
  computeWeeklyChampionStandings,
  evaluateEarlyBird,
  evaluateNightOwl,
  evaluateStudentBadges,
  MAX_DAILY_XP,
  rankBoardEntries,
  type LeagueSessionInput,
  type LeagueSessionSegmentInput,
} from '../server/modules/league/leagueEngine.js';

function segmentedSessionAtWat(
  studentId: string,
  segmentsWat: Array<[startIsoWat: string, endIsoWat: string]>,
): LeagueSessionInput {
  const segments: LeagueSessionSegmentInput[] = segmentsWat.map(([startIso, endIso]) => ({
    startedAtMs: Date.parse(`${startIso}+01:00`),
    endedAtMs: Date.parse(`${endIso}+01:00`),
  }));
  const countedSeconds = segments.reduce(
    (acc, seg) => acc + Math.max(0, Math.floor(((seg.endedAtMs ?? seg.startedAtMs) - seg.startedAtMs) / 1000)),
    0,
  );
  return {
    studentId,
    startedAtMs: segments[0].startedAtMs,
    endedAtMs: segments[segments.length - 1].endedAtMs,
    countedSeconds,
    segments,
  };
}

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

describe('Phase 5 badges: Night Owl (8pm-2am) & Early Bird (4am-8am)', () => {
  it('awards Night Owl for 20+ focus min between 8pm-2am and removes old midnight-5am ban', () => {
    const weekStartKey = '2026-12-21'; // Mon Dec 21 - Sun Dec 27

    // Crossing 8pm: 19:50-20:20 WAT -> 20 min inside [20:00, 02:00) -> earned
    const cross8pmPass = evaluateNightOwl(
      [sessionAtWat('s1', '2026-12-21T19:50:00', 30)],
      weekStartKey,
    );
    assert.equal(cross8pmPass.earned, true);
    assert.equal(cross8pmPass.bestEveningMinutes, 20);
    assert.equal(cross8pmPass.bestEveningDate, '2026-12-21');

    // Crossing 8pm: 19:45-20:09 WAT -> only 9 min inside -> not earned
    const cross8pmFail = evaluateNightOwl(
      [sessionAtWat('s1', '2026-12-21T19:45:00', 24)],
      weekStartKey,
    );
    assert.equal(cross8pmFail.earned, false);
    assert.equal(cross8pmFail.bestEveningMinutes, 9);

    // Crossing midnight: 23:45-00:10 WAT -> 25 min attributed to evening started (Mon Dec 21)
    const crossMidnight = evaluateNightOwl(
      [sessionAtWat('s1', '2026-12-21T23:45:00', 25)],
      weekStartKey,
    );
    assert.equal(crossMidnight.earned, true);
    assert.equal(crossMidnight.bestEveningMinutes, 25);
    assert.equal(crossMidnight.bestEveningDate, '2026-12-21');

    // Sunday night crossing midnight into next Monday belongs to Sunday's week, NOT next week
    const sunCross = evaluateNightOwl(
      [sessionAtWat('s1', '2026-12-27T23:45:00', 30)],
      weekStartKey,
    );
    assert.equal(sunCross.earned, true);
    assert.equal(sunCross.bestEveningDate, '2026-12-27');
    const nextWeekCheck = evaluateNightOwl(
      [sessionAtWat('s1', '2026-12-27T23:45:00', 30)],
      '2026-12-28',
    );
    assert.equal(nextWeekCheck.earned, false);
    assert.equal(nextWeekCheck.bestEveningMinutes, 0);

    // Crossing 2am: 01:40-02:30 WAT -> 20 min inside -> earned (attributed to previous evening Mon Dec 21)
    const cross2amPass = evaluateNightOwl(
      [sessionAtWat('s1', '2026-12-22T01:40:00', 50)],
      weekStartKey,
    );
    assert.equal(cross2amPass.earned, true);
    assert.equal(cross2amPass.bestEveningMinutes, 20);
    assert.equal(cross2amPass.bestEveningDate, '2026-12-21');

    // Crossing 2am: 01:45-02:30 WAT -> 15 min inside -> not earned
    const cross2amFail = evaluateNightOwl(
      [sessionAtWat('s1', '2026-12-22T01:45:00', 45)],
      weekStartKey,
    );
    assert.equal(cross2amFail.earned, false);
    assert.equal(cross2amFail.bestEveningMinutes, 15);

    // Old midnight-5am disqualification is removed: 01:00-01:30 + 03:00-03:30 still earns Night Owl
    const noLateBan = evaluateNightOwl(
      [
        sessionAtWat('s1', '2026-12-22T01:00:00', 30),
        sessionAtWat('s1', '2026-12-22T03:00:00', 30),
      ],
      weekStartKey,
    );
    assert.equal(noLateBan.earned, true);
    assert.equal(noLateBan.bestEveningMinutes, 30);

    // Paused time does NOT count toward the 20 min window
    const pausedShort = evaluateNightOwl(
      [
        segmentedSessionAtWat('s1', [
          ['2026-12-21T20:00:00', '2026-12-21T20:10:00'], // 10 min
          // paused 20:10-21:00 (50 min pause excluded)
          ['2026-12-21T21:00:00', '2026-12-21T21:05:00'], // 5 min -> total 15 min
        ]),
      ],
      weekStartKey,
    );
    assert.equal(pausedShort.earned, false);
    assert.equal(pausedShort.bestEveningMinutes, 15);

    const pausedLongEnough = evaluateNightOwl(
      [
        segmentedSessionAtWat('s1', [
          ['2026-12-21T20:00:00', '2026-12-21T20:10:00'], // 10 min
          // paused 20:10-21:00
          ['2026-12-21T21:00:00', '2026-12-21T21:12:00'], // 12 min -> total 22 min
        ]),
      ],
      weekStartKey,
    );
    assert.equal(pausedLongEnough.earned, true);
    assert.equal(pausedLongEnough.bestEveningMinutes, 22);
  });

  it('awards Early Bird for 20+ focus min between 4am-8am with no past-midnight study that night', () => {
    const weekStartKey = '2026-12-21';

    // Clean morning 05:00-05:25 -> earned
    const clean = evaluateEarlyBird(
      [sessionAtWat('s1', '2026-12-22T05:00:00', 25)],
      weekStartKey,
    );
    assert.equal(clean.earned, true);
    assert.equal(clean.bestMorningMinutes, 25);
    assert.equal(clean.bestMorningDate, '2026-12-22');

    // Only 19 min inside 4am-8am -> not earned
    const tooShort = evaluateEarlyBird(
      [sessionAtWat('s1', '2026-12-22T05:00:00', 19)],
      weekStartKey,
    );
    assert.equal(tooShort.earned, false);
    assert.equal(tooShort.bestMorningMinutes, 19);

    // Crossing 4am: 03:50-04:30 WAT -> 10 min past midnight before 4am -> disqualified
    const cross4am = evaluateEarlyBird(
      [sessionAtWat('s1', '2026-12-22T03:50:00', 40)],
      weekStartKey,
    );
    assert.equal(cross4am.earned, false);
    assert.equal(cross4am.blockedDate, '2026-12-22');
    assert.equal(cross4am.blockedPastMidnightMinutes, 10);

    // Crossing 8am: 07:40-08:30 WAT -> 20 min inside [04:00, 08:00) -> earned
    const cross8amPass = evaluateEarlyBird(
      [sessionAtWat('s1', '2026-12-22T07:40:00', 50)],
      weekStartKey,
    );
    assert.equal(cross8amPass.earned, true);
    assert.equal(cross8amPass.bestMorningMinutes, 20);

    // Crossing 8am: 07:45-08:30 WAT -> 15 min inside -> not earned
    const cross8amFail = evaluateEarlyBird(
      [sessionAtWat('s1', '2026-12-22T07:45:00', 45)],
      weekStartKey,
    );
    assert.equal(cross8amFail.earned, false);
    assert.equal(cross8amFail.bestMorningMinutes, 15);

    // Crossing midnight: 23:30-00:15 blocks Early Bird the next morning (minimum-sleep rule)
    const pastMidnightBlocks = evaluateEarlyBird(
      [
        sessionAtWat('s1', '2026-12-21T23:30:00', 45), // ends Tue 00:15
        sessionAtWat('s1', '2026-12-22T05:00:00', 30), // Tue morning
      ],
      weekStartKey,
    );
    assert.equal(pastMidnightBlocks.earned, false);
    assert.equal(pastMidnightBlocks.blockedDate, '2026-12-22');
    assert.equal(pastMidnightBlocks.blockedPastMidnightMinutes, 15);

    // Studying up to EXACTLY midnight (23:00-00:00) does NOT block Early Bird that morning
    const endsAtMidnight = evaluateEarlyBird(
      [
        sessionAtWat('s1', '2026-12-21T23:00:00', 60), // ends exactly Tue 00:00:00
        sessionAtWat('s1', '2026-12-22T05:00:00', 30),
      ],
      weekStartKey,
    );
    assert.equal(endsAtMidnight.earned, true);
    assert.equal(endsAtMidnight.bestMorningDate, '2026-12-22');

    // Past-midnight study on Tuesday blocks Wednesday morning, NOT Thursday clean morning
    const otherNightOkay = evaluateEarlyBird(
      [
        sessionAtWat('s1', '2026-12-23T01:30:00', 60), // Wed 01:30-02:30 (crosses 2am)
        sessionAtWat('s1', '2026-12-23T05:00:00', 30), // Wed morning blocked
        sessionAtWat('s1', '2026-12-24T05:00:00', 25), // Thu morning clean!
      ],
      weekStartKey,
    );
    assert.equal(otherNightOkay.earned, true);
    assert.equal(otherNightOkay.bestMorningDate, '2026-12-24');

    // Paused time excluded: pausing at 23:55 and resuming at 05:00 has 0 min past midnight -> earned
    const pausedOverMidnight = evaluateEarlyBird(
      [
        segmentedSessionAtWat('s1', [
          ['2026-12-21T23:30:00', '2026-12-21T23:55:00'],
          // paused 23:55-05:00 (not studying past midnight!)
          ['2026-12-22T05:00:00', '2026-12-22T05:20:00'],
        ]),
      ],
      weekStartKey,
    );
    assert.equal(pausedOverMidnight.earned, true);
    assert.equal(pausedOverMidnight.bestMorningMinutes, 20);

    // Paused inside 4am-8am window leaves only 15 focus min -> not earned
    const pausedInMorning = evaluateEarlyBird(
      [
        segmentedSessionAtWat('s1', [
          ['2026-12-22T05:00:00', '2026-12-22T05:10:00'],
          ['2026-12-22T06:30:00', '2026-12-22T06:35:00'],
        ]),
      ],
      weekStartKey,
    );
    assert.equal(pausedInMorning.earned, false);
    assert.equal(pausedInMorning.bestMorningMinutes, 15);
  });

  it('keeps overlap helper accurate across Africa/Douala boundary', () => {
    const overlapSec = computeOverlapWithDoualaHourWindow(
      Date.parse('2026-12-21T19:30:00+01:00'),
      Date.parse('2026-12-21T20:30:00+01:00'),
      20,
      23,
    );
    assert.equal(overlapSec, 1800);
  });

  it('evaluates all 5 badges together (Night Owl, Early Bird, 7-day Fire, Comeback Kid, Target Crusher)', () => {
    const week = getDoualaWeekBounds(Date.parse('2026-12-23T12:00:00+01:00'));
    const badges = evaluateStudentBadges({
      sessions: [
        sessionAtWat('s1', '2026-12-21T20:30:00', 30), // Night Owl on Mon evening
        sessionAtWat('s1', '2026-12-24T05:30:00', 25), // Early Bird on Thu clean morning
      ],
      weekStartMs: week.startMs,
      weekEndMs: week.endMs,
      weekStartKey: '2026-12-21',
      longestStreak: 7,
      currentStreak: 7,
      passedResitCount: 1,
      goalPercent: 105,
    });
    assert.equal(badges.length, 5);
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
