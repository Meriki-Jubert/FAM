import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { doualaLocalMidnightUtcMs } from '../server/modules/focus/doualaTime.js';
import {
  buildSemesterWrappedCards,
  canonicalSemesterName,
  compareAcademicTerms,
  computeBestStreakInPeriod,
  findBiggestCourseJump,
  getDaysUntilUnlock,
  getWrappedPeriodBounds,
  isWrappedUnlocked,
  matchWrappedSemesterStrict,
  normalizeAcademicYearKey,
  type WrappedGpaReportLike,
  type WrappedSessionInput,
  type WrappedVerifiedSemester,
} from '../server/modules/wrapped/wrappedEngine.js';

function watMs(year: number, month: number, day: number, hour = 0, minute = 0): number {
  return doualaLocalMidnightUtcMs(year, month, day) + (hour * 60 + minute) * 60_000;
}

describe('Phase 9 Semester Wrapped Engine', () => {
  it('enforces inclusive Africa/Douala date bounds and post-end-date unlock rules', () => {
    const bounds = getWrappedPeriodBounds('2026-09-01', '2026-12-20');
    assert.equal(bounds.startMs, watMs(2026, 9, 1, 0, 0));
    assert.equal(bounds.endMs, watMs(2026, 12, 21, 0, 0));

    // Rejects end date before start date
    assert.throws(() => getWrappedPeriodBounds('2026-12-20', '2026-09-01'));

    // Still locked at 23:59 WAT on end date
    const onEndDateNight = watMs(2026, 12, 20, 23, 59);
    assert.equal(isWrappedUnlocked('2026-12-20', onEndDateNight), false);
    assert.equal(getDaysUntilUnlock('2026-12-20', onEndDateNight), 1);

    // Unlocks exactly at 00:00 WAT the day after end date (23:00 UTC)
    const afterEndDateMidnight = watMs(2026, 12, 21, 0, 0);
    assert.equal(isWrappedUnlocked('2026-12-20', afterEndDateMidnight), true);
    assert.equal(getDaysUntilUnlock('2026-12-20', afterEndDateMidnight), 0);
  });

  it('skips every card cleanly when there is no data and never emits zeros or worst stats', () => {
    const result = buildSemesterWrappedCards({
      studentId: 'stu-1',
      studentName: 'Amina',
      periodLabel: 'Semester 1',
      startDate: '2026-09-01',
      endDate: '2026-12-20',
      studentSessions: [],
      allFamilySessions: [],
      weeklyTargetMinutes: 600,
      crownsWon: [],
      matchedSemester: null,
      previousSemester: null,
      priorCourseAttempts: [],
      passedResitCount: 0,
    });

    assert.equal(result.hasAnyData, false);
    assert.equal(result.cards.length, 0);
  });

  it('filters sessions strictly by Africa/Douala semester bounds and computes highlights accurately', () => {
    const outsideBefore: WrappedSessionInput = {
      id: 's-before',
      studentId: 'stu-1',
      courseCode: 'OLD101',
      courseName: 'Old Course',
      startedAtMs: watMs(2026, 8, 31, 22, 0),
      endedAtMs: watMs(2026, 8, 31, 23, 30),
      countedSeconds: 5400,
    };
    const inPeriodNight: WrappedSessionInput = {
      id: 's-1',
      studentId: 'stu-1',
      courseCode: 'CSC201',
      courseName: 'Algorithms',
      startedAtMs: watMs(2026, 9, 1, 21, 0),
      endedAtMs: watMs(2026, 9, 1, 23, 0),
      countedSeconds: 7200,
      segments: [{ startedAtMs: watMs(2026, 9, 1, 21, 0), endedAtMs: watMs(2026, 9, 1, 23, 0) }],
    };
    const inPeriodDay2: WrappedSessionInput = {
      id: 's-2',
      studentId: 'stu-1',
      courseCode: 'MTH201',
      courseName: 'Linear Algebra',
      startedAtMs: watMs(2026, 9, 2, 21, 0),
      endedAtMs: watMs(2026, 9, 2, 21, 45),
      countedSeconds: 2700,
    };
    const crossingEndBoundary: WrappedSessionInput = {
      id: 's-cross',
      studentId: 'stu-1',
      courseCode: 'CSC201',
      courseName: 'Algorithms',
      startedAtMs: watMs(2026, 9, 3, 23, 30),
      endedAtMs: watMs(2026, 9, 4, 0, 30),
      countedSeconds: 3600,
      segments: [{ startedAtMs: watMs(2026, 9, 3, 23, 30), endedAtMs: watMs(2026, 9, 4, 0, 30) }],
    };
    const siblingSession: WrappedSessionInput = {
      id: 's-sib',
      studentId: 'stu-2',
      courseCode: 'BIO101',
      courseName: 'Biology',
      startedAtMs: watMs(2026, 9, 2, 14, 0),
      endedAtMs: watMs(2026, 9, 2, 16, 0),
      countedSeconds: 7200,
    };

    const result = buildSemesterWrappedCards({
      studentId: 'stu-1',
      studentName: 'Amina',
      periodLabel: 'Sem 1 2026',
      startDate: '2026-09-01',
      endDate: '2026-09-03', // Ends at 2026-09-04 00:00 WAT -> clips crossingEndBoundary to 30m
      studentSessions: [outsideBefore, inPeriodNight, inPeriodDay2, crossingEndBoundary],
      allFamilySessions: [outsideBefore, inPeriodNight, inPeriodDay2, crossingEndBoundary, siblingSession],
      weeklyTargetMinutes: 120,
      crownsWon: [{ weekLabel: '2026-08-31 to 2026-09-06', totalScore: 84.5 }],
      matchedSemester: null,
      previousSemester: null,
      priorCourseAttempts: [],
      passedResitCount: 0,
    });

    assert.equal(result.hasAnyData, true);
    const byType = new Map(result.cards.map((c) => [c.type, c]));

    // Student total = 2h + 45m + 30m = 3h 15m (excludes OLD101 and post-midnight 30m)
    assert.equal(byType.get('total_hours')?.heroValue, '3h 15m');
    assert.equal(byType.get('top_course')?.heroValue, 'CSC201');
    assert.equal(byType.get('longest_session')?.heroValue, '2h');
    assert.equal(byType.get('best_streak')?.heroValue, '3');
    assert.equal(byType.get('favourite_time')?.heroValue, 'Night');
    assert.equal(byType.get('achievements')?.heroValue, '1 crown');
    assert.ok(byType.get('achievements')?.items?.includes('Night Owl'));
    assert.ok(byType.get('achievements')?.items?.includes('Target Crusher'));

    // Family total = 3h 15m + 2h = 5h 15m
    assert.equal(byType.get('family_hours')?.heroValue, '5h 15m');

    // No verified GPA or jump data -> both cards skipped
    assert.equal(byType.has('gpa'), false);
    assert.equal(byType.has('course_jump'), false);

    // Ensure no card text contains negative/worst copy
    for (const c of result.cards) {
      const text = `${c.kicker} ${c.title} ${c.subtitle}`.toLowerCase();
      assert.equal(text.includes('worst'), false);
      assert.equal(text.includes('lowest'), false);
    }
  });

  it('includes verified GPA & biggest positive course jump while omitting drops or zero jumps', () => {
    const prev: WrappedVerifiedSemester = {
      resultId: 'r-1',
      academicYear: '2025-2026',
      semester: 'Semester 1',
      label: '2025-2026 · Semester 1',
      scaleName: 'UB /4.0',
      maxGpa: 4,
      gpa: 2.8,
      creditsEarned: 15,
      verifiedAtMs: watMs(2026, 3, 1),
      courses: [
        { courseCode: 'CSC101', courseName: 'Intro CS', grade: 'D', gradePoint: 1, mark: 42, creditValue: 3, earnsCredit: false },
        { courseCode: 'MTH101', courseName: 'Calculus', grade: 'B', gradePoint: 3, mark: 68, creditValue: 4, earnsCredit: true },
      ],
    };
    const current: WrappedVerifiedSemester = {
      resultId: 'r-2',
      academicYear: '2025-2026',
      semester: 'Semester 2',
      label: '2025-2026 · Semester 2',
      scaleName: 'UB /4.0',
      maxGpa: 4,
      gpa: 3.3,
      creditsEarned: 18,
      verifiedAtMs: watMs(2026, 7, 1),
      courses: [
        { courseCode: 'CSC101', courseName: 'Intro CS', grade: 'B+', gradePoint: 3.5, mark: 76, creditValue: 3, earnsCredit: true },
        { courseCode: 'MTH101', courseName: 'Calculus', grade: 'C+', gradePoint: 2.5, mark: 61, creditValue: 4, earnsCredit: true },
      ],
    };

    const jump = findBiggestCourseJump(current, [
      { courseCode: 'CSC101', courseName: 'Intro CS', semesterLabel: prev.label, grade: 'D', gradePoint: 1, mark: 42 },
      { courseCode: 'MTH101', courseName: 'Calculus', semesterLabel: prev.label, grade: 'B', gradePoint: 3, mark: 68 },
    ]);
    assert.ok(jump);
    assert.equal(jump.courseCode, 'CSC101');
    assert.equal(jump.jumpLabel, '+34 pts');

    const wrapped = buildSemesterWrappedCards({
      studentId: 'stu-1',
      studentName: 'Amina',
      periodLabel: 'Sem 2',
      startDate: '2026-03-01',
      endDate: '2026-07-15',
      studentSessions: [],
      allFamilySessions: [],
      weeklyTargetMinutes: 600,
      crownsWon: [],
      matchedSemester: current,
      previousSemester: prev,
      priorCourseAttempts: [
        { courseCode: 'CSC101', courseName: 'Intro CS', semesterLabel: prev.label, grade: 'D', gradePoint: 1, mark: 42 },
      ],
      passedResitCount: 1,
    });

    const gpaCard = wrapped.cards.find((c) => c.type === 'gpa');
    const jumpCard = wrapped.cards.find((c) => c.type === 'course_jump');
    const achievementsCard = wrapped.cards.find((c) => c.type === 'achievements');
    assert.equal(gpaCard?.heroValue, '3.30');
    assert.equal(gpaCard?.heroUnit, '/ 4');
    assert.ok(gpaCard?.details.some((d) => d.value === '+0.50 vs last'));
    assert.equal(jumpCard?.heroValue, '+34 pts');
    assert.ok(achievementsCard?.items?.includes('Comeback Kid'));
    // Study-only cards skipped when no sessions exist
    assert.equal(wrapped.cards.some((c) => c.type === 'total_hours'), false);
    assert.equal(wrapped.cards.some((c) => c.type === 'family_hours'), false);
  });

  it('computes best streak in period with 1 automatic freeze per Mon-Sun week', () => {
    const map = new Map<string, number>([
      ['2026-10-05', 1500], // Mon
      ['2026-10-06', 1500], // Tue
      // Wed missed -> bridged by weekly freeze
      ['2026-10-08', 1500], // Thu
      ['2026-10-09', 1500], // Fri
    ]);
    assert.equal(computeBestStreakInPeriod(map, '2026-10-01', '2026-10-31'), 4);
  });

  it('normalizes academic year keys and maps strictly to 2 semesters per year', () => {
    assert.equal(normalizeAcademicYearKey('2025-2026'), '2025/2026');
    assert.equal(normalizeAcademicYearKey('2025 / 26'), '2025/2026');
    assert.equal(normalizeAcademicYearKey('2025'), '2025/2026');
    assert.equal(normalizeAcademicYearKey('   '), null);

    assert.equal(canonicalSemesterName('First Semester'), 'First Semester');
    assert.equal(canonicalSemesterName('Semester 1'), 'First Semester');
    assert.equal(canonicalSemesterName('1st Sem'), 'First Semester');
    assert.equal(canonicalSemesterName('Second Semester'), 'Second Semester');
    assert.equal(canonicalSemesterName('Sem 2'), 'Second Semester');
    assert.equal(canonicalSemesterName('Summer Resit'), null);

    const terms = [
      { academicYear: '2025/2026', semester: 'Second Semester' },
      { academicYear: '2024/2025', semester: 'Second Semester' },
      { academicYear: '2025/2026', semester: 'First Semester' },
      { academicYear: '2024/2025', semester: 'First Semester' },
    ];
    terms.sort(compareAcademicTerms);
    assert.deepEqual(terms, [
      { academicYear: '2024/2025', semester: 'First Semester' },
      { academicYear: '2024/2025', semester: 'Second Semester' },
      { academicYear: '2025/2026', semester: 'First Semester' },
      { academicYear: '2025/2026', semester: 'Second Semester' },
    ]);
  });

  it('strictly matches Wrapped to (academicYear, semester) without verified_at fallback and orders prior term across years', () => {
    const reports: WrappedGpaReportLike[] = [
      {
        scale: { name: 'UB /4.0' },
        maxGpa: 4,
        resits: [{ courseCode: 'CSC101', effectiveStatus: 'passed' }],
        semesters: [
          {
            resultId: 'res-24-s2',
            academicYear: '2024-2025',
            semester: 'Sem 2',
            label: '2024-2025 · Sem 2',
            gpa: 2.9,
            creditsEarned: 15,
            courses: [
              {
                courseCode: 'CSC101',
                courseName: 'Intro CS',
                grade: 'D',
                gradePoint: 1.0,
                mark: 42,
                creditValue: 3,
                earnsCredit: false,
              },
            ],
          },
          {
            resultId: 'res-25-s1',
            academicYear: '2025/2026',
            semester: 'First Semester',
            label: '2025/2026 · First Semester',
            gpa: 3.4,
            creditsEarned: 18,
            courses: [
              {
                courseCode: 'CSC101',
                courseName: 'Intro CS',
                grade: 'B+',
                gradePoint: 3.5,
                mark: 75,
                creditValue: 3,
                earnsCredit: true,
              },
            ],
          },
        ],
      },
    ];

    const verifiedAt = new Map<string, number>([
      ['res-24-s2', watMs(2025, 7, 15)],
      ['res-25-s1', watMs(2026, 2, 10)],
    ]);

    // 1. Strict match finds exact semester and picks 2024/2025 Sem 2 as previous semester
    const hit = matchWrappedSemesterStrict(
      reports,
      {
        startDate: '2025-09-01',
        endDate: '2026-01-31',
        academicYear: '2025-2026',
        semesterName: 'Semester 1',
      },
      verifiedAt,
    );
    assert.equal(hit.matchedSemester?.resultId, 'res-25-s1');
    assert.equal(hit.previousSemester?.resultId, 'res-24-s2');
    assert.equal(hit.priorCourseAttempts.length, 1);
    assert.equal(hit.passedResitCount, 1);

    // 2. Unmatched (year, semester) MUST NOT fall back to res-25-s1 even when verified_at is inside window
    const miss = matchWrappedSemesterStrict(
      reports,
      {
        startDate: '2026-01-01',
        endDate: '2026-06-30',
        academicYear: '2025/2026',
        semesterName: 'Second Semester',
      },
      verifiedAt,
    );
    assert.equal(miss.matchedSemester, null);
    assert.equal(miss.previousSemester, null);
    assert.equal(miss.priorCourseAttempts.length, 0);

    // 3. Legacy period with no year/semester metadata still falls back to verified_at window
    const legacy = matchWrappedSemesterStrict(
      reports,
      {
        startDate: '2026-01-01',
        endDate: '2026-06-30',
        academicYear: null,
        semesterName: null,
      },
      verifiedAt,
    );
    assert.equal(legacy.matchedSemester?.resultId, 'res-25-s1');
  });
});
