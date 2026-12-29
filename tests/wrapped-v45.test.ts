import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { doualaLocalMidnightUtcMs } from '../server/modules/focus/doualaTime.js';
import {
  buildSemesterWrappedCards,
  buildYearlyWrappedCards,
  computeBestMonthInPeriod,
  computeCombinedYearGpa,
  computeStudyPersonality,
  evaluateYearlyWrappedUnlock,
  getWrappedPeriodBounds,
  type WrappedSessionInput,
  type WrappedVerifiedSemester,
} from '../server/modules/wrapped/wrappedEngine.js';

function watMs(year: number, month: number, day: number, hour = 0, minute = 0): number {
  return doualaLocalMidnightUtcMs(year, month, day) + (hour * 60 + minute) * 60_000;
}

describe('Part 4 & Part 5: Enriched Semester Wrapped & Yearly Wrapped', () => {
  it('computes best month accurately and skips when zero seconds exist', () => {
    assert.equal(computeBestMonthInPeriod(new Map(), '2025-10-01', '2026-02-28'), null);

    const daily = new Map<string, number>([
      ['2025-09-30', 99999], // outside start bound
      ['2025-10-05', 3600],
      ['2025-11-10', 7200],
      ['2025-11-12', 3600],
      ['2025-12-01', 1800],
    ]);
    const res = computeBestMonthInPeriod(daily, '2025-10-01', '2026-01-31');
    assert.ok(res);
    assert.equal(res.bestMonth.monthKey, '2025-11');
    assert.equal(res.bestMonth.monthLabel, 'Nov 2025');
    assert.equal(res.bestMonth.seconds, 10800);
    assert.equal(res.bestMonth.percent, 67);
    assert.equal(res.months.length, 3);
  });

  it('computes deterministic study personality from real habits and returns null under 2 sessions', () => {
    const tooFew = computeStudyPersonality({
      totalSeconds: 3600,
      sessionCount: 1,
      activeDays: 1,
      bestStreak: 1,
      dailySeconds: new Map([['2025-10-01', 3600]]),
      timeBuckets: [{ id: 'night', label: 'Night', rangeLabel: '8pm – 2am', seconds: 3600, percent: 100 }],
    });
    assert.equal(tooFew, null);

    const owl = computeStudyPersonality({
      totalSeconds: 14400,
      sessionCount: 3,
      activeDays: 3,
      bestStreak: 3,
      dailySeconds: new Map([
        ['2025-10-01', 4800],
        ['2025-10-02', 4800],
        ['2025-10-03', 4800],
      ]),
      timeBuckets: [{ id: 'night', label: 'Night', rangeLabel: '8pm – 2am', seconds: 12000, percent: 83 }],
    });
    assert.ok(owl);
    assert.equal(owl.label, 'Night Owl Deep Diver');
    assert.ok(owl.traits.some((t) => t.includes('Avg session: 80m')));
  });

  it('emits Part 4 enriched cards with real data, self-only comparison, and skips empty cards without worst copy', () => {
    const sessions: WrappedSessionInput[] = [
      {
        id: 'f-1',
        studentId: 'fake-stu-1',
        courseCode: 'FAKE201',
        courseName: 'Fake Structures',
        startedAtMs: watMs(2025, 11, 5, 21, 0),
        endedAtMs: watMs(2025, 11, 5, 22, 30),
        countedSeconds: 5400,
      },
      {
        id: 'f-2',
        studentId: 'fake-stu-1',
        courseCode: 'FAKE201',
        courseName: 'Fake Structures',
        startedAtMs: watMs(2025, 11, 6, 21, 0),
        endedAtMs: watMs(2025, 11, 6, 22, 30),
        countedSeconds: 5400,
      },
    ];

    const wrapped = buildSemesterWrappedCards({
      studentId: 'fake-stu-1',
      studentName: 'Fake Student',
      periodLabel: 'First Semester · 2025/2026',
      startDate: '2025-10-01',
      endDate: '2026-01-31',
      studentSessions: sessions,
      allFamilySessions: sessions,
      weeklyTargetMinutes: 120,
      crownsWon: [],
      matchedSemester: null,
      previousSemester: null,
      priorCourseAttempts: [],
      passedResitCount: 1,
      resitComebacks: [
        {
          courseCode: 'FAKE101',
          courseName: 'Fake Calculus',
          fromGrade: 'F',
          toGrade: 'B',
          fromSemesterLabel: '2024/2025 · Second Semester',
          toSemesterLabel: '2025/2026 · First Semester',
        },
      ],
      quizTopicsFixed: [
        {
          topic: 'Eigenvalues',
          courseCode: 'FAKE202',
          resolvedAtMs: watMs(2025, 12, 2, 10, 0),
          previousMissCount: 2,
        },
      ],
      quizSummary: { completedCount: 2, totalQuestions: 10, totalCorrect: 8 },
      previousSemesterFocusSeconds: 7200,
      previousSemesterActiveDays: 2,
    });

    const byType = new Map(wrapped.cards.map((c) => [c.type, c]));
    assert.equal(byType.get('best_month')?.heroValue, 'Nov 2025');
    assert.equal(byType.get('study_personality')?.heroValue, 'Night Owl Deep Diver');
    assert.equal(byType.get('resit_comebacks')?.heroValue, '1');
    assert.ok(byType.get('resit_comebacks')?.items?.includes('FAKE101: F → B'));
    assert.equal(byType.get('quiz_topics')?.heroValue, '1');
    assert.ok(byType.get('quiz_topics')?.items?.includes('FAKE202 · Eigenvalues'));
    assert.equal(byType.get('self_comparison')?.heroValue, '+1h');

    // Never negative/worst copy or sibling comparison
    for (const c of wrapped.cards) {
      const text = `${c.kicker} ${c.title} ${c.subtitle}`.toLowerCase();
      assert.equal(text.includes('worst'), false);
      assert.equal(text.includes('lowest'), false);
      assert.equal(text.includes('rank'), false);
    }

    // Empty optional data skips those cards completely
    const emptyExtras = buildSemesterWrappedCards({
      studentId: 'fake-stu-1',
      studentName: 'Fake Student',
      periodLabel: 'First Semester · 2025/2026',
      startDate: '2025-10-01',
      endDate: '2026-01-31',
      studentSessions: sessions,
      allFamilySessions: sessions,
      weeklyTargetMinutes: 120,
      crownsWon: [],
      matchedSemester: null,
      previousSemester: null,
      priorCourseAttempts: [],
      passedResitCount: 0,
      resitComebacks: [],
      quizTopicsFixed: [],
      previousSemesterFocusSeconds: null,
    });
    assert.equal(emptyExtras.cards.some((c) => c.type === 'resit_comebacks'), false);
    assert.equal(emptyExtras.cards.some((c) => c.type === 'quiz_topics'), false);
    assert.equal(emptyExtras.cards.some((c) => c.type === 'self_comparison'), false);
  });

  it('strictly gates Yearly Wrapped unlock on BOTH semesters ended AND BOTH verified', () => {
    const afterYearMs = watMs(2026, 8, 1, 10, 0);
    const duringSem2Ms = watMs(2026, 5, 1, 10, 0);

    // Missing Sem 2 dates
    assert.equal(
      evaluateYearlyWrappedUnlock({
        academicYear: '2025/2026',
        sem1Period: { endDate: '2026-02-01' },
        sem2Period: null,
        hasSem1VerifiedResults: true,
        hasSem2VerifiedResults: true,
        nowMs: afterYearMs,
      }).unlocked,
      false,
    );

    // Sem 2 still in progress
    assert.equal(
      evaluateYearlyWrappedUnlock({
        academicYear: '2025/2026',
        sem1Period: { endDate: '2026-02-01' },
        sem2Period: { endDate: '2026-07-15' },
        hasSem1VerifiedResults: true,
        hasSem2VerifiedResults: true,
        nowMs: duringSem2Ms,
      }).unlocked,
      false,
    );

    // Sem 2 results unverified
    assert.equal(
      evaluateYearlyWrappedUnlock({
        academicYear: '2025/2026',
        sem1Period: { endDate: '2026-02-01' },
        sem2Period: { endDate: '2026-07-15' },
        hasSem1VerifiedResults: true,
        hasSem2VerifiedResults: false,
        nowMs: afterYearMs,
      }).unlocked,
      false,
    );

    // Both ended AND both verified -> UNLOCKED
    const ok = evaluateYearlyWrappedUnlock({
      academicYear: '2025/2026',
      sem1Period: { endDate: '2026-02-01' },
      sem2Period: { endDate: '2026-07-15' },
      hasSem1VerifiedResults: true,
      hasSem2VerifiedResults: true,
      nowMs: afterYearMs,
    });
    assert.equal(ok.unlocked, true);
    assert.equal(ok.reasons.length, 0);
  });

  it('computes weighted Year GPA and builds full Yearly Wrapped deck without rankings', () => {
    const sem1: WrappedVerifiedSemester = {
      resultId: 'fake-r1',
      academicYear: '2025/2026',
      semester: 'First Semester',
      label: '2025/2026 · First Semester',
      scaleName: 'UB /4.0',
      maxGpa: 4,
      gpa: 2.5,
      creditsEarned: 12,
      totalGradePoints: 30,
      creditsForGpa: 12,
      verifiedAtMs: watMs(2026, 2, 10),
      courses: [
        { courseCode: 'FAKE101', courseName: 'Fake Math', grade: 'D', gradePoint: 1.0, mark: 42, creditValue: 3, earnsCredit: false },
      ],
    };
    const sem2: WrappedVerifiedSemester = {
      resultId: 'fake-r2',
      academicYear: '2025/2026',
      semester: 'Second Semester',
      label: '2025/2026 · Second Semester',
      scaleName: 'UB /4.0',
      maxGpa: 4,
      gpa: 3.5,
      creditsEarned: 18,
      totalGradePoints: 63,
      creditsForGpa: 18,
      verifiedAtMs: watMs(2026, 7, 20),
      courses: [
        { courseCode: 'FAKE101', courseName: 'Fake Math', grade: 'A', gradePoint: 4.0, mark: 84, creditValue: 3, earnsCredit: true },
      ],
    };

    const yearGpa = computeCombinedYearGpa(sem1, sem2);
    assert.ok(yearGpa);
    assert.equal(yearGpa.method, 'weighted');
    // (30 + 63) / (12 + 18) = 93 / 30 = 3.10
    assert.equal(yearGpa.gpa, 3.1);
    assert.equal(yearGpa.creditsEarned, 30);

    // Different scales must return null
    assert.equal(computeCombinedYearGpa(sem1, { ...sem2, scaleName: 'Other /5.0' }), null);

    const sem1Bounds = getWrappedPeriodBounds('2025-10-01', '2026-02-01');
    const sem2Bounds = getWrappedPeriodBounds('2026-02-15', '2026-07-15');
    const stuSessions: WrappedSessionInput[] = [
      {
        id: 'y-1',
        studentId: 'fake-stu-1',
        courseCode: 'FAKE101',
        courseName: 'Fake Math',
        startedAtMs: watMs(2025, 10, 10, 15, 0),
        endedAtMs: watMs(2025, 10, 10, 17, 0),
        countedSeconds: 7200,
      },
      {
        id: 'y-2',
        studentId: 'fake-stu-1',
        courseCode: 'FAKE201',
        courseName: 'Fake Physics',
        startedAtMs: watMs(2026, 4, 10, 15, 0),
        endedAtMs: watMs(2026, 4, 10, 18, 0),
        countedSeconds: 10800,
      },
    ];
    const siblingSession: WrappedSessionInput = {
      id: 'y-sib',
      studentId: 'fake-stu-2',
      courseCode: 'FAKE301',
      courseName: 'Fake Bio',
      startedAtMs: watMs(2026, 4, 11, 10, 0),
      endedAtMs: watMs(2026, 4, 11, 12, 0),
      countedSeconds: 7200,
    };

    const yearly = buildYearlyWrappedCards({
      studentId: 'fake-stu-1',
      studentName: 'Fake Student',
      academicYear: '2025/2026',
      sem1Bounds,
      sem2Bounds,
      studentSessions: stuSessions,
      allFamilySessions: [...stuSessions, siblingSession],
      weeklyTargetMinutes: 120,
      crownsWon: [],
      sem1Verified: sem1,
      sem2Verified: sem2,
      priorCourseAttempts: [],
      resitComebacks: [
        {
          courseCode: 'FAKE101',
          courseName: 'Fake Math',
          fromGrade: 'D',
          toGrade: 'A',
          fromSemesterLabel: sem1.label,
          toSemesterLabel: sem2.label,
        },
      ],
      resitsClearedCodes: ['FAKE101'],
      quizTopicsFixed: [
        { topic: 'Integrals', courseCode: 'FAKE101', resolvedAtMs: watMs(2026, 3, 2), previousMissCount: 3 },
      ],
      quizSummary: { completedCount: 3, totalQuestions: 15, totalCorrect: 12 },
    });

    const byType = new Map(yearly.cards.map((c) => [c.type, c]));
    assert.equal(byType.get('total_hours')?.heroValue, '5h');
    assert.equal(byType.get('sem_comparison')?.heroValue, '2.50 → 3.50');
    assert.equal(byType.get('year_gpa')?.heroValue, '3.10');
    assert.equal(byType.get('biggest_growth')?.heroValue, '+42 pts');
    assert.equal(byType.get('resit_comebacks')?.heroValue, '1');
    assert.equal(byType.get('resits_cleared')?.heroValue, '1');
    assert.equal(byType.get('quiz_topics')?.heroValue, '1');
    assert.equal(byType.get('family_hours')?.heroValue, '7h');
    assert.ok(byType.get('family_hours')?.subtitle.includes('2 students'));
  });
});
