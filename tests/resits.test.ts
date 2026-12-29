import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildScaleGpaReport,
  summarizeResitVerifyImpact,
  type GpaScaleConfig,
  type VerifiedSemesterInput,
} from '../server/modules/gpa/gpaEngine.js';
import {
  formatUnmatchedResitError,
  matchResitRowsToFailedAttempts,
  type PreviousFailedAttemptRef,
} from '../server/modules/results/resitMatching.js';
import {
  matchWrappedSemesterStrict,
  type WrappedGpaReportLike,
} from '../server/modules/wrapped/wrappedEngine.js';

const FAKE_SCALE: GpaScaleConfig = {
  id: 'fake-4',
  name: 'Fake /4.0',
  scaleType: 'letter',
  maxScore: null,
  letterGrades: ['A', 'B+', 'B', 'C+', 'C', 'D+', 'D', 'F'],
  gradePoints: {
    A: 4,
    'B+': 3.5,
    B: 3,
    'C+': 2.5,
    C: 2,
    'D+': 1.5,
    D: 1,
    F: 0,
  },
  gradeEarnsCredit: {
    A: true,
    'B+': true,
    B: true,
    'C+': true,
    C: true,
    'D+': false,
    D: false,
    F: false,
  },
};

function makeSemester(overrides: Partial<VerifiedSemesterInput> = {}): VerifiedSemesterInput {
  return {
    resultId: 'reg-1',
    institution: 'Demo Polytechnic',
    academicYear: '2025/2026',
    semester: 'First Semester',
    verifiedAt: '2026-02-15T10:00:00.000Z',
    createdAt: '2026-02-15T09:00:00.000Z',
    printedGpa: null,
    printedGpaText: null,
    printedCreditsEarned: null,
    printedAttemptedCredits: null,
    resultKind: 'regular',
    grades: [],
    ...overrides,
  };
}

function makeGrade(
  resultId: string,
  courseCode: string,
  creditValue: number,
  grade: string,
  caMark: number | null,
  examMark: number | null,
  createdAt: string,
  overrides: Partial<VerifiedSemesterInput['grades'][number]> = {},
): VerifiedSemesterInput['grades'][number] {
  const mark = caMark !== null && examMark !== null ? caMark + examMark : null;
  return {
    resultId,
    institution: 'Demo Polytechnic',
    academicYear: '2025/2026',
    semester: 'First Semester',
    verifiedAt: '2026-02-15T10:00:00.000Z',
    createdAt,
    courseCode,
    courseName: `Fake Course ${courseCode}`,
    creditValue,
    caMark,
    examMark,
    mark,
    grade,
    ...overrides,
  };
}

describe('Part 2 resit matching helpers', () => {
  it('matches resit rows case/punctuation-insensitively and picks the latest earlier failed attempt', () => {
    const failedAttempts: PreviousFailedAttemptRef[] = [
      {
        resultId: 'old-sem-1',
        academicYear: '2024/2025',
        semester: 'First Semester',
        courseCode: 'MTH101',
        courseName: 'Fake Calculus I',
        creditValue: 4,
        caMark: 10,
        examMark: 12,
        mark: 22,
        grade: 'F',
        earnsCredit: false,
      },
      {
        resultId: 'old-sem-2',
        academicYear: '2024/2025',
        semester: 'Second Semester',
        courseCode: 'MTH 101',
        courseName: 'Fake Calculus I',
        creditValue: 4,
        caMark: 14,
        examMark: 26,
        mark: 40,
        grade: 'D',
        earnsCredit: false,
      },
      {
        resultId: 'old-sem-2',
        academicYear: '2024/2025',
        semester: 'Second Semester',
        courseCode: 'ENG102',
        courseName: 'Fake Writing',
        creditValue: 3,
        caMark: 24,
        examMark: 50,
        mark: 74,
        grade: 'B',
        earnsCredit: true, // Should be ignored because credit was earned
      },
    ];

    const plan = matchResitRowsToFailedAttempts(
      [
        { courseCode: 'mth-101' },
        { courseCode: 'ENG102' },
        { courseCode: 'PHY999' },
        { courseCode: '' },
      ],
      failedAttempts,
    );

    assert.equal(plan.matches.length, 4);
    assert.equal(plan.matches[0].matched, true);
    assert.equal(plan.matches[0].previousAttempt?.resultId, 'old-sem-2');
    assert.equal(plan.matches[0].previousAttempt?.grade, 'D');
    assert.match(plan.matches[0].reason, /2024\/2025 · Second Semester \(D\)/);

    assert.equal(plan.matches[1].matched, false);
    assert.equal(plan.matches[2].matched, false);
    assert.equal(plan.matches[3].matched, false);
    assert.deepEqual(plan.unmatchedCodes, ['ENG102', 'PHY999']);
    assert.equal(plan.unmatchedRows.length, 3);

    const singleErr = formatUnmatchedResitError([plan.matches[2]]);
    assert.match(singleErr, /PHY999 does not match any earlier failed attempt/);
    const multiErr = formatUnmatchedResitError([plan.matches[1], plan.matches[2]]);
    assert.match(multiErr, /ENG102, PHY999 do not match any earlier failed attempts/);
  });
});

describe('Part 2 resit GPA policy, before/after impact, and weak courses', () => {
  it('sorts regular before resit in the same term, preserves original attempt, and applies retake policy', () => {
    const regular = makeSemester({
      resultId: 'reg-1',
      academicYear: '2025/2026',
      semester: 'First Semester',
      resultKind: 'regular',
      createdAt: '2026-03-01T09:00:00.000Z',
      verifiedAt: '2026-03-01T10:00:00.000Z',
      grades: [
        makeGrade('reg-1', 'CSC101', 4, 'B', 22, 42, '2026-03-01T09:00:00.000Z'), // 4 * 3.0 = 12
        makeGrade('reg-1', 'MTH101', 4, 'F', 10, 12, '2026-03-01T09:00:01.000Z'), // 4 * 0.0 = 0
        makeGrade('reg-1', 'PHY101', 2, 'D', 12, 26, '2026-03-01T09:00:02.000Z'), // 2 * 1.0 = 2
      ],
    });
    // Regular totals: 10 cr attempted, 14 pts -> GPA = 1.40

    const resit = makeSemester({
      resultId: 'resit-1',
      academicYear: '2025/2026',
      semester: 'First Semester',
      resultKind: 'resit',
      // Earlier timestamp deliberately ensures sorting uses resultKind, not timestamp
      createdAt: '2026-02-01T08:00:00.000Z',
      verifiedAt: '2026-02-01T08:30:00.000Z',
      grades: [
        makeGrade('resit-1', 'MTH101', 4, 'B', 20, 44, '2026-02-01T08:00:00.000Z'), // passed: 4 * 3.0 = 12
        makeGrade('resit-1', 'PHY101', 2, 'D+', 14, 30, '2026-02-01T08:00:01.000Z'), // still failed: 2 * 1.5 = 3
      ],
    });

    const beforeAll = buildScaleGpaReport({
      scale: FAKE_SCALE,
      semesters: [regular],
      retakePolicy: 'all_attempts',
      weakCourseThreshold: 50,
    });
    const afterAll = buildScaleGpaReport({
      scale: FAKE_SCALE,
      semesters: [resit, regular], // reversed input order
      retakePolicy: 'all_attempts',
      weakCourseThreshold: 50,
    });

    // Regular must sort before resit
    assert.deepEqual(
      afterAll.semesters.map((s) => `${s.resultId}:${s.resultKind}`),
      ['reg-1:regular', 'resit-1:resit'],
    );

    // all_attempts: (12 + 0 + 2 + 12 + 3) / (4 + 4 + 2 + 4 + 2) = 29 / 16 = 1.8125 -> 1.81
    assert.equal(beforeAll.cumulativeGpa, 1.4);
    assert.equal(afterAll.cumulativeGpa, 1.81);

    const mthAll = afterAll.resits.find((r) => r.courseCode === 'MTH101');
    const phyAll = afterAll.resits.find((r) => r.courseCode === 'PHY101');
    assert.ok(mthAll && phyAll);

    // MTH101 passed -> cleared, original F preserved in history
    assert.equal(mthAll.autoPassed, true);
    assert.equal(mthAll.effectiveStatus, 'passed');
    assert.equal(mthAll.attempts.length, 2);
    assert.equal(mthAll.attempts[0].grade, 'F');
    assert.equal(mthAll.attempts[0].attemptNumber, 1);
    assert.equal(mthAll.attempts[1].grade, 'B');
    assert.equal(mthAll.attempts[1].attemptNumber, 2);
    // Without MTH101 resit (reg + PHY101 resit): (12 + 0 + 2 + 3) / 12 = 17 / 12 = 1.42 -> 1.81 (+0.39)
    assert.equal(mthAll.cumulativeGpaBeforePass, 1.42);
    assert.equal(mthAll.cumulativeGpaAfterLatest, 1.81);
    assert.equal(mthAll.gpaDelta, 0.39);

    // PHY101 still failed -> stays open
    assert.equal(phyAll.autoPassed, false);
    assert.equal(phyAll.effectiveStatus, 'pending');
    assert.equal(phyAll.attempts.length, 2);
    assert.equal(phyAll.attempts[0].grade, 'D');
    assert.equal(phyAll.attempts[1].grade, 'D+');

    // Weak courses: MTH101 removed completely; PHY101 appears ONCE with latest failed attempt (D+)
    assert.deepEqual(
      afterAll.weakCourses.map((w) => `${w.courseCode}:${w.grade}`),
      ['PHY101:D+'],
    );

    const impactAll = summarizeResitVerifyImpact(
      beforeAll,
      afterAll,
      'all_attempts',
      ['MTH101', 'PHY101'],
    );
    assert.deepEqual(impactAll, {
      retakePolicy: 'all_attempts',
      gpaBefore: 1.4,
      gpaAfter: 1.81,
      gpaDelta: 0.41,
      clearedCourses: ['MTH101'],
      stillOpenCourses: ['PHY101'],
    });

    // latest_attempt policy: CSC101(12) + MTH101 resit(12) + PHY101 resit(3) = 27 / 10 = 2.70
    const beforeLatest = buildScaleGpaReport({
      scale: FAKE_SCALE,
      semesters: [regular],
      retakePolicy: 'latest_attempt',
      weakCourseThreshold: 50,
    });
    const afterLatest = buildScaleGpaReport({
      scale: FAKE_SCALE,
      semesters: [resit, regular],
      retakePolicy: 'latest_attempt',
      weakCourseThreshold: 50,
    });
    assert.equal(beforeLatest.cumulativeGpa, 1.4);
    assert.equal(afterLatest.cumulativeGpa, 2.7);
    const mthLatest = afterLatest.resits.find((r) => r.courseCode === 'MTH101');
    assert.ok(mthLatest);
    // Without MTH101 resit (CSC101(12) + MTH101 reg F(0) + PHY101 resit(3)) = 15 / 10 = 1.50 -> 2.70 (+1.20)
    assert.equal(mthLatest.cumulativeGpaBeforePass, 1.5);
    assert.equal(mthLatest.cumulativeGpaAfterLatest, 2.7);
    assert.equal(mthLatest.gpaDelta, 1.2);

    const impactLatest = summarizeResitVerifyImpact(
      beforeLatest,
      afterLatest,
      'latest_attempt',
      ['MTH101', 'PHY101'],
    );
    assert.deepEqual(impactLatest, {
      retakePolicy: 'latest_attempt',
      gpaBefore: 1.4,
      gpaAfter: 2.7,
      gpaDelta: 1.3,
      clearedCourses: ['MTH101'],
      stillOpenCourses: ['PHY101'],
    });
  });

  it('prefers the regular semester slip over a resit slip in Wrapped strict matching', () => {
    const report: WrappedGpaReportLike = {
      scale: { name: 'Fake /4.0' },
      maxGpa: 4,
      resits: [{ courseCode: 'MTH101', effectiveStatus: 'passed' }],
      semesters: [
        {
          resultId: 'resit-1',
          academicYear: '2025/2026',
          semester: 'First Semester',
          label: '2025/2026 · First Semester',
          gpa: 3.0,
          creditsEarned: 4,
          resultKind: 'resit',
          courses: [
            {
              courseCode: 'MTH101',
              courseName: 'Fake Calculus I',
              grade: 'B',
              gradePoint: 3,
              mark: 64,
              creditValue: 4,
              earnsCredit: true,
            },
          ],
        } as WrappedGpaReportLike['semesters'][number],
        {
          resultId: 'reg-1',
          academicYear: '2025/2026',
          semester: 'First Semester',
          label: '2025/2026 · First Semester',
          gpa: 1.4,
          creditsEarned: 4,
          resultKind: 'regular',
          courses: [
            {
              courseCode: 'CSC101',
              courseName: 'Fake Computing',
              grade: 'B',
              gradePoint: 3,
              mark: 64,
              creditValue: 4,
              earnsCredit: true,
            },
          ],
        } as WrappedGpaReportLike['semesters'][number],
      ],
    };

    const matched = matchWrappedSemesterStrict(
      [report],
      {
        startDate: '2025-10-01',
        endDate: '2026-02-10',
        academicYear: '2025/2026',
        semesterName: 'First Semester',
      },
      new Map([
        ['reg-1', Date.parse('2026-02-15T10:00:00.000Z')],
        ['resit-1', Date.parse('2026-03-10T10:00:00.000Z')],
      ]),
    );

    assert.equal(matched.matchedSemester?.resultId, 'reg-1');
    assert.equal(matched.matchedSemester?.gpa, 1.4);
    assert.equal(matched.passedResitCount, 1);
  });
});
